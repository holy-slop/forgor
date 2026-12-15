import ICAL from 'ical.js';

import type { Task } from './types';

/**
 * VTODO codec: CalDAV resource text (one VCALENDAR) <-> model `Task`.
 *
 * Rules mirror the Nextcloud Tasks web app (nextcloud/tasks, src/models/task.js), so a task edited
 * here looks the same there:
 * - completed  = COMPLETED is set, or STATUS is COMPLETED or CANCELLED (the web calls that "closed").
 *   Completing writes COMPLETED + PERCENT-COMPLETE:100 + STATUS:COMPLETED; un-completing removes
 *   COMPLETED and PERCENT-COMPLETE and writes STATUS:NEEDS-ACTION.
 * - parentUid  = the first RELATED-TO whose RELTYPE is PARENT or missing (RFC 5545 default).
 * - sortOrder  = X-APPLE-SORT-ORDER, else seconds from 2001-01-01 to CREATED, else 0. The web never
 *   writes X-APPLE-SORT-ORDER on create, so most server tasks use the CREATED default.
 * - Every write also updates LAST-MODIFIED and DTSTAMP (the web does the same).
 *
 * Writes touch only the properties whose model field changed; everything else in the resource
 * (unknown X- properties, VALARMs, VTIMEZONEs, recurrence exceptions) is left exactly as parsed.
 *
 * No UI or platform imports: this runs in the app, in Jest and in the Node scripts.
 */

export const PRODID = '-//Nextcloud Tasks Spike//Expo UI//EN';

export interface ParsedTodo {
  task: Task;
  /** The master VTODO has an RRULE: completing it means "this occurrence" in Nextcloud Tasks. */
  recurring: boolean;
}

/** The fields that a write may change, as iCalendar property names (for logs and tests). */
export type ChangedField =
  | 'SUMMARY'
  | 'DESCRIPTION'
  | 'PRIORITY'
  | 'STATUS'
  | 'DUE'
  | 'RELATED-TO'
  | 'X-APPLE-SORT-ORDER';

/** 2001-01-01T00:00:00, floating: exactly what the web app subtracts from CREATED. */
const APPLE_EPOCH = () =>
  ICAL.Time.fromData({ year: 2001, month: 1, day: 1, hour: 0, minute: 0, second: 0, isDate: false });

function parseCalendar(ics: string): ICAL.Component {
  const vcal = new ICAL.Component(ICAL.parse(ics));
  // Register the resource's own VTIMEZONEs so TZID-qualified times convert correctly.
  for (const vtz of vcal.getAllSubcomponents('vtimezone')) {
    const tzid = vtz.getFirstPropertyValue('tzid');
    if (typeof tzid === 'string' && !ICAL.TimezoneService.has(tzid)) {
      ICAL.TimezoneService.register(vtz);
    }
  }
  return vcal;
}

/** The master VTODO: the one without RECURRENCE-ID (exceptions share its UID). */
function masterTodo(vcal: ICAL.Component): ICAL.Component | null {
  const todos = vcal.getAllSubcomponents('vtodo');
  return todos.find((t) => !t.hasProperty('recurrence-id')) ?? todos[0] ?? null;
}

function parentProperty(todo: ICAL.Component): ICAL.Property | undefined {
  return todo.getAllProperties('related-to').find((p) => {
    const reltype = p.getFirstParameter('reltype');
    return reltype === undefined || reltype === null || reltype.toUpperCase() === 'PARENT';
  });
}

function timeValue(todo: ICAL.Component, name: string): ICAL.Time | null {
  const value = todo.getFirstPropertyValue(name);
  return value instanceof ICAL.Time ? value : null;
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** DATE -> 'YYYY-MM-DD'; DATE-TIME -> ISO 8601 UTC. */
function timeToIso(t: ICAL.Time): string {
  if (t.isDate) return `${pad(t.year, 4)}-${pad(t.month)}-${pad(t.day)}`;
  return t.toJSDate().toISOString();
}

function isoToTime(iso: string): ICAL.Time {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return ICAL.Time.fromDateString(iso);
  return ICAL.Time.fromJSDate(new Date(iso), true);
}

function defaultSortOrder(todo: ICAL.Component): number {
  const created = timeValue(todo, 'created');
  if (!created) return 0;
  return created.subtractDate(APPLE_EPOCH()).toSeconds();
}

function readTask(todo: ICAL.Component): Task {
  const status = String(todo.getFirstPropertyValue('status') ?? '').toUpperCase();
  const completedTime = timeValue(todo, 'completed');
  const sortRaw = todo.getFirstPropertyValue('x-apple-sort-order');
  const sortParsed = sortRaw === null ? NaN : parseInt(String(sortRaw), 10);
  const priority = Number(todo.getFirstPropertyValue('priority') ?? 0);
  const notes = todo.getFirstPropertyValue('description');
  const due = timeValue(todo, 'due');
  const parent = parentProperty(todo)?.getFirstValue();

  const task: Task = {
    uid: String(todo.getFirstPropertyValue('uid') ?? ''),
    title: String(todo.getFirstPropertyValue('summary') ?? ''),
    completed: completedTime !== null || status === 'COMPLETED' || status === 'CANCELLED',
    priority: Number.isFinite(priority) ? priority : 0,
    sortOrder: Number.isFinite(sortParsed) ? sortParsed : defaultSortOrder(todo),
  };
  if (typeof parent === 'string' && parent !== '') task.parentUid = parent;
  if (typeof notes === 'string' && notes !== '') task.notes = notes;
  if (completedTime) task.completedAt = timeToIso(completedTime);
  if (due) task.due = timeToIso(due);
  return task;
}

/** Parses one CalDAV resource. Returns null if it holds no VTODO. */
export function parseTodo(ics: string): ParsedTodo | null {
  const todo = masterTodo(parseCalendar(ics));
  if (!todo) return null;
  return { task: readTask(todo), recurring: todo.hasProperty('rrule') };
}

function setOrRemove(todo: ICAL.Component, name: string, value: string | number | undefined) {
  if (value === undefined || value === '' || value === 0) todo.removeAllProperties(name);
  else todo.updatePropertyWithValue(name, value);
}

/** Replace (not update) a time property, so stale TZID/VALUE parameters never survive. */
function setTime(todo: ICAL.Component, name: string, iso: string | undefined) {
  todo.removeAllProperties(name);
  if (iso !== undefined) todo.addPropertyWithValue(name, isoToTime(iso));
}

function applyFields(
  todo: ICAL.Component,
  base: Task,
  next: Task,
  now: Date,
): ChangedField[] {
  const changed: ChangedField[] = [];

  if (base.title !== next.title) {
    todo.updatePropertyWithValue('summary', next.title);
    changed.push('SUMMARY');
  }
  if ((base.notes ?? '') !== (next.notes ?? '')) {
    // Like the web: a plain-text edit invalidates the HTML alternative.
    todo.removeAllProperties('x-alt-desc');
    setOrRemove(todo, 'description', next.notes);
    changed.push('DESCRIPTION');
  }
  if (base.priority !== next.priority) {
    setOrRemove(todo, 'priority', next.priority);
    changed.push('PRIORITY');
  }
  if (base.completed !== next.completed) {
    if (next.completed) {
      setTime(todo, 'completed', next.completedAt ?? now.toISOString());
      todo.updatePropertyWithValue('percent-complete', 100);
      todo.updatePropertyWithValue('status', 'COMPLETED');
    } else {
      todo.removeAllProperties('completed');
      todo.removeAllProperties('percent-complete');
      todo.updatePropertyWithValue('status', 'NEEDS-ACTION');
    }
    changed.push('STATUS');
  }
  if ((base.due ?? '') !== (next.due ?? '')) {
    setTime(todo, 'due', next.due);
    changed.push('DUE');
  }
  if ((base.parentUid ?? '') !== (next.parentUid ?? '')) {
    const prop = parentProperty(todo);
    if (next.parentUid) {
      if (prop) prop.setValue(next.parentUid);
      else todo.addPropertyWithValue('related-to', next.parentUid).setParameter('reltype', 'PARENT');
    } else if (prop) {
      // Only the parent link goes; RELTYPE=CHILD/SIBLING links stay.
      todo.removeProperty(prop);
    }
    changed.push('RELATED-TO');
  }
  if (!(base.sortOrder === next.sortOrder)) {
    todo.updatePropertyWithValue('x-apple-sort-order', String(Math.trunc(next.sortOrder)));
    changed.push('X-APPLE-SORT-ORDER');
  }

  if (changed.length > 0) {
    const stamp = ICAL.Time.fromJSDate(now, true);
    todo.updatePropertyWithValue('last-modified', stamp);
    todo.updatePropertyWithValue('dtstamp', stamp);
  }
  return changed;
}

/**
 * Applies the difference between `base` (what the resource holds now, i.e. `parseTodo(ics).task`)
 * and `next` (the edited task) to the resource. Only changed fields are written. Returns the new
 * resource text, or `changed: []` and the original text if nothing differs.
 */
export function updateTodoIcs(
  ics: string,
  base: Task,
  next: Task,
  now: Date = new Date(),
): { ics: string; changed: ChangedField[] } {
  const vcal = parseCalendar(ics);
  const todo = masterTodo(vcal);
  if (!todo) throw new Error('updateTodoIcs: resource has no VTODO');
  const changed = applyFields(todo, base, next, now);
  return { ics: changed.length > 0 ? vcal.toString() : ics, changed };
}

/** A new resource for `task`. Writes X-APPLE-SORT-ORDER, because the model placed it by sortOrder. */
export function createTodoIcs(task: Task, now: Date = new Date()): string {
  const vcal = new ICAL.Component(['vcalendar', [], []]);
  vcal.updatePropertyWithValue('prodid', PRODID);
  vcal.updatePropertyWithValue('version', '2.0');
  const todo = new ICAL.Component('vtodo');
  vcal.addSubcomponent(todo);
  const stamp = ICAL.Time.fromJSDate(now, true);
  todo.updatePropertyWithValue('uid', task.uid);
  todo.updatePropertyWithValue('created', stamp);
  const empty: Task = {
    uid: task.uid,
    title: '',
    completed: false,
    priority: 0,
    sortOrder: Number.NaN, // never equal: always written
  };
  applyFields(todo, empty, task, now);
  return vcal.toString();
}
