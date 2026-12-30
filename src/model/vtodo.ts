import ICAL from 'ical.js';

import { advancedTo, normalizeDates, normalizeUntilUtc, parseRule, ruleValue, type AdvancedTask } from './recurrence';
import { dueZone, movedDue, resolveWall, type DayMovedTask, type ZoneClock } from './due';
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
 * (unknown X- properties, PRIORITY, VALARMs, VTIMEZONEs, recurrence exceptions) is left exactly as
 * parsed. The app has no flag or priority, so PRIORITY is never read or written.
 *
 * No UI or platform imports: this runs in the app, in Jest and in the Node scripts.
 */

export const PRODID = '-//Forgor//Forgor for iOS//EN';

export interface ParsedTodo {
  task: Task;
  /** The master VTODO has an RRULE: completing it means "this occurrence" in Nextcloud Tasks. */
  recurring: boolean;
}

/** The fields that a write may change, as iCalendar property names (for logs and tests). */
export type ChangedField =
  | 'SUMMARY'
  | 'DESCRIPTION'
  | 'STATUS'
  | 'DTSTART'
  | 'URL'
  | 'CATEGORIES'
  | 'RRULE'
  | 'DUE'
  | 'RELATED-TO'
  | 'X-APPLE-SORT-ORDER';

/** 2001-01-01T00:00:00, floating: exactly what the web app subtracts from CREATED. */
const APPLE_EPOCH = () =>
  ICAL.Time.fromData({ year: 2001, month: 1, day: 1, hour: 0, minute: 0, second: 0, isDate: false });

function parseCalendar(ics: string): ICAL.Component {
  // The full-calendar parser has no per-call design set. Wrap the recurrence value parser for
  // this synchronous call, after ical.js has unfolded lines and separated property parameters.
  const recur = ICAL.design.icalendar.value.recur;
  const fromICAL = recur.fromICAL;
  recur.fromICAL = (value: string) => fromICAL(normalizeUntilUtc(value));
  try {
    // ical.js resolves embedded VTIMEZONEs through the component tree.
    return new ICAL.Component(ICAL.parse(ics));
  } finally {
    recur.fromICAL = fromICAL;
  }
}

/** The master VTODO: the one without RECURRENCE-ID (exceptions share its UID). */
function masterTodo(vcal: ICAL.Component): ICAL.Component | null {
  const todos = vcal.getAllSubcomponents('vtodo');
  return todos.find((t) => !t.hasProperty('recurrence-id')) ?? null;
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

function zoneClock(timeZone: string) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  return (instant: number) => {
    const p = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, Number(part.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  };
}

// ical.js convertToZone looks up an offset using local fields, which can
// choose the wrong side of an overlap. Embedded transitions are in UTC.
function embeddedClock(zone: ICAL.Timezone): ZoneClock {
  return instant => {
    const utc = ICAL.Time.fromJSDate(new Date(instant), true);
    zone.utcOffset(utc); // Expand recurring observances through this year.
    const changes = zone.changes;
    let offset = changes[0]?.prevUtcOffset ?? 0;
    for (const change of changes) {
      const { year, month, day, hour, minute, second } = change;
      if (Date.UTC(year, month - 1, day, hour, minute, second) > instant) break;
      offset = change.utcOffset;
    }
    return instant + offset * 1000;
  };
}

function propertyClock(todo: ICAL.Component, name: string, t: ICAL.Time) {
  const tzid = todo.getFirstProperty(name)?.getFirstParameter('tzid');
  if (!tzid || t.isDate) return;
  if (t.zone !== ICAL.Timezone.localTimezone) return embeddedClock(t.zone);
  try {
    return zoneClock(tzid);
  } catch {
    return undefined; // Unknown zone, use the device clock.
  }
}

function taskDate(t: ICAL.Time, clock?: ZoneClock): string {
  if (!clock) return timeToIso(t);
  const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  return new Date(resolveWall(clock, wall)).toISOString();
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
  const notes = todo.getFirstPropertyValue('description');
  const due = timeValue(todo, 'due');
  const parent = parentProperty(todo)?.getFirstValue();

  const task: DayMovedTask = {
    uid: String(todo.getFirstPropertyValue('uid') ?? ''),
    title: String(todo.getFirstPropertyValue('summary') ?? ''),
    tags: todo.getAllProperties('categories').flatMap(p => p.getValues().map(String)).filter(Boolean),
    completed: completedTime !== null || status === 'COMPLETED' || status === 'CANCELLED',
    sortOrder: Number.isFinite(sortParsed) ? sortParsed : defaultSortOrder(todo),
  };
  if (typeof parent === 'string' && parent !== '') task.parentUid = parent;
  if (typeof notes === 'string' && notes !== '') task.notes = notes;
  if (completedTime) task.completedAt = timeToIso(completedTime);
  if (due) {
    const clock = propertyClock(todo, 'due', due);
    task.due = taskDate(due, clock);
    if (clock) task[dueZone] = { due: task.due, clock };
  }
  for (const [key, name] of [['start', 'dtstart'], ['createdAt', 'created'], ['modifiedAt', 'last-modified']] as const) {
    const value = timeValue(todo, name);
    if (value) task[key] = taskDate(value, propertyClock(todo, name, value));
  }
  const url = todo.getFirstPropertyValue('url');
  if (typeof url === 'string') task.url = url;
  return task;
}

/**
 * The master's RRULE value as ical.js holds it. Its jCal keeps every rule part in order, unknown and X-
 * parts and an explicit INTERVAL=1 included, so reading and writing through the property keeps them.
 * The property's parameters are ical.js's too: folding and quoting are never handled as text here.
 */
function ruleText(todo: ICAL.Component): string | undefined {
  const value = todo.getFirstProperty('rrule')?.jCal[3];
  return value ? ICAL.stringify.value(value as never, 'recur', ICAL.design.icalendar, false) : undefined;
}

/**
 * Writes the master's RRULE. Unchanged rule: nothing. A rule that only needs its UNTIL retargeted to the
 * anchor's new value type changes just that part of the existing property. Any other change replaces the
 * rule (as before FX4) and keeps only the property's parameters.
 */
function writeRule(todo: ICAL.Component, raw: string | undefined, untilOnly: boolean) {
  const prop = todo.getFirstProperty('rrule');
  if (!raw) return todo.removeAllProperties('rrule');
  if (/[\r\n]/.test(raw)) throw new Error('Invalid RRULE');
  const parts = new ICAL.Property(ICAL.parse.property('RRULE:' + normalizeUntilUtc(raw)));
  if (prop && untilOnly) {
    (prop.jCal[3] as Record<string, unknown>).until = (parts.jCal[3] as Record<string, unknown>).until;
    return;
  }
  const params = prop ? { ...(prop.jCal[1] as object) } : {};
  todo.removeAllProperties('rrule');
  parts.jCal[1] = params as never;
  todo.addProperty(parts);
}

function serialize(vcal: ICAL.Component) {
  return vcal.toString();
}

/** Parses one CalDAV resource. Returns null if it holds no VTODO. */
export function parseTodo(ics: string): ParsedTodo | null {
  const todo = masterTodo(parseCalendar(ics));
  if (!todo) return null;
  const task = readTask(todo);
  const raw = ruleText(todo);
  if (raw) task.recurrence = parseRule(raw);
  return { task, recurring: !!raw };
}

function setOrRemove(todo: ICAL.Component, name: string, value: string | undefined) {
  if (name === 'url' && value && /[\r\n]/.test(value)) throw new Error('Invalid URL');
  if (value === undefined || value === '') todo.removeAllProperties(name);
  else todo.updatePropertyWithValue(name, value);
}

/** Replace (not update) a time property, so stale TZID/VALUE parameters never survive. */
function setTime(todo: ICAL.Component, name: string, iso: string | undefined) {
  todo.removeAllProperties(name);
  if (iso !== undefined) todo.addPropertyWithValue(name, isoToTime(iso));
}

// Only a selection day move retains the previous DUE representation.
function writeDue(todo: ICAL.Component, next: DayMovedTask) {
  const prop = todo.getFirstProperty('due');
  const previous = timeValue(todo, 'due');
  if (!next.due || next[movedDue] !== next.due || !prop || !previous || previous.isDate) {
    setTime(todo, 'due', next.due);
    return;
  }
  const instant = new Date(next.due);
  const clock = propertyClock(todo, 'due', previous);
  if (clock) {
    const wall = new Date(clock(instant.getTime()));
    prop.setValue(ICAL.Time.fromDateTimeString(wall.toISOString().slice(0, 19)));
  } else {
    prop.setValue(ICAL.Time.fromJSDate(instant, previous.zone === ICAL.Timezone.utcTimezone));
  }
}

function writeTags(todo: ICAL.Component, tags: string[]) {
  const props = todo.getAllProperties('categories');
  if (!tags.length) return todo.removeAllProperties('categories');
  if (!props.length) {
    const prop = new ICAL.Property('categories');
    prop.setValues(tags);
    todo.addProperty(prop);
  } else if (props.length === 1) {
    props[0].setValues(tags);
  } else {
    const existing = new Set(props.flatMap(p => p.getValues()));
    const added = tags.filter(t => !existing.has(t));
    for (const [i, prop] of props.entries()) {
      const kept = prop.getValues().map(String).filter(t => tags.includes(t));
      if (!i) kept.push(...added);
      if (kept.length) prop.setValues(kept);
      else todo.removeProperty(prop);
    }
  }
}

function applyFields(
  todo: ICAL.Component,
  base: Task,
  next: Task,
  now: Date,
): ChangedField[] {
  const changed: ChangedField[] = [];

  // The single write boundary for DUE/DTSTART value types and the RRULE UNTIL that follows them.
  const requested = next;
  next = normalizeDates(base, next, now.toISOString());
  if (base.start !== next.start) {
    setTime(todo, 'dtstart', next.start);
    changed.push('DTSTART');
  }
  if (base.url !== next.url) {
    setOrRemove(todo, 'url', next.url);
    changed.push('URL');
  }
  if (JSON.stringify(base.tags) !== JSON.stringify(next.tags)) {
    writeTags(todo, next.tags);
    changed.push('CATEGORIES');
  }
  const raw = ruleValue(next);
  if (ruleValue(base) !== raw) {
    writeRule(todo, raw, ruleValue(requested) === ruleValue(base));
    changed.push('RRULE');
  }
  if (base.title !== next.title) {
    todo.updatePropertyWithValue('summary', next.title);
    changed.push('SUMMARY');
  }
  if ((base.notes ?? '') !== (next.notes ?? '')) {
    // Like the web: a plain-text edit invalidates the HTML alternative.
    todo.removeAllProperties('x-alt-desc');
    todo.removeAllProperties('description');
    setOrRemove(todo, 'description', next.notes);
    changed.push('DESCRIPTION');
  }
  const target = (next as AdvancedTask)[advancedTo];
  if (target && target === (next.due ?? next.start) && target !== (base.due ?? base.start) && !next.completed) {
    for (const field of ['status', 'completed', 'percent-complete']) todo.removeAllProperties(field);
    changed.push('STATUS');
  } else if (base.completed !== next.completed) {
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
    writeDue(todo, next);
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
  return { ics: changed.length > 0 ? serialize(vcal) : ics, changed };
}

/**
 * The resource with the UID of every top-level VTODO (the master and its RRULE exceptions, which
 * must share it) set to `uid`, everything else byte for byte (nested components such as VALARM
 * keep theirs). A VTODO without a UID gets one. For a create from another task's resource: the
 * text is edited, not re-serialized, so nothing else in it changes.
 */
export function withUid(ics: string, uid: string): string {
  if (/[\r\n]/.test(uid)) throw new Error('Invalid UID');
  const lines = ics.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const todos: { begin: number; uid?: [number, number]; exception: boolean }[] = [];
  const stack: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^[ \t]/.test(line)) continue; // a folded continuation
    const name = /^[^:;\r\n]*/.exec(line)![0].toUpperCase();
    if (name === 'BEGIN') {
      const component = line.slice(6).trim().toUpperCase();
      stack.push(component);
      if (component === 'VTODO' && stack.length === 2) todos.push({ begin: i, exception: false });
    } else if (name === 'END') {
      stack.pop();
    } else if (stack.length === 2 && stack[1] === 'VTODO') {
      const todo = todos[todos.length - 1];
      if (name === 'RECURRENCE-ID') todo.exception = true;
      if (name === 'UID' && !todo.uid) {
        let end = i + 1;
        while (end < lines.length && /^[ \t]/.test(lines[end])) end++;
        todo.uid = [i, end];
      }
    }
  }
  if (!todos.some((t) => !t.exception)) throw new Error('withUid: resource has no VTODO');
  const out = [...lines];
  // From the last VTODO back, so the earlier line numbers stay right.
  for (const todo of [...todos].reverse()) {
    if (!todo.uid) {
      const begin = lines[todo.begin];
      out.splice(todo.begin + 1, 0, `UID:${uid}${/\r?\n$/.exec(begin)?.[0] ?? '\r\n'}`);
      continue;
    }
    const [from, to] = todo.uid;
    const ending = /\r?\n$/.exec(lines[to - 1])?.[0] ?? '';
    out.splice(from, to - from, `UID:${uid}${ending}`);
  }
  return out.join('');
}

/** What a new row with only a title can have in its resource, and the values that say nothing. */
const SAYS_NOTHING = new Map([
  ['uid', 'any'], ['summary', 'any'], ['dtstamp', 'any'], ['created', 'any'], ['last-modified', 'any'], ['sequence', 'any'],
  ['x-apple-sort-order', 'any'], ['status', 'NEEDS-ACTION'], ['priority', '0'], ['percent-complete', '0'],
]);

/** The resource says nothing about its task but the title, the parent and the place. False in doubt, as for any property not known here. */
export function hasOnlyTitleAndPlace(ics: string): boolean {
  try {
    const todos = parseCalendar(ics).getAllSubcomponents('vtodo');
    if (todos.length !== 1 || todos[0].getAllSubcomponents().length) return false;
    const parent = parentProperty(todos[0]);
    return todos[0].getAllProperties().every(prop => {
      if (prop === parent) return true;
      const value = SAYS_NOTHING.get(prop.name);
      return value === 'any' || value === String(prop.getFirstValue()).toUpperCase();
    });
  } catch {
    return false;
  }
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
    tags: [],
    completed: false,
    sortOrder: Number.NaN, // never equal: always written
  };
  applyFields(todo, empty, task, now);
  return serialize(vcal);
}
