import ICAL from 'ical.js';

import { advancedTo, normalizeDates, parseRule, ruleValue, type AdvancedTask } from './recurrence';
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
  // ical.js resolves embedded VTIMEZONEs through the component tree.
  return new ICAL.Component(ICAL.parse(ics));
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

// ical.js canonicalizes RRULE (including dropping INTERVAL=1). Keep its lexical form too.
const todoBlock = /^BEGIN:VTODO\r?\n[\s\S]*?^END:VTODO/im;
const ruleLine = /^(RRULE(?:;[^:\r\n]*)?:)([^\r\n]*(?:\r?\n[ \t][^\r\n]*)*)/im;

function masterBlock(ics: string) {
  return ics.match(new RegExp(todoBlock, 'gim'))?.find(block => !/^RECURRENCE-ID[;:]/im.test(block));
}

function serialize(vcal: ICAL.Component, raw?: string) {
  const text = vcal.toString();
  const master = raw && masterBlock(text);
  if (raw && /[\r\n]/.test(raw)) throw new Error('Invalid RRULE');
  if (!master || !raw) return text;
  return text.replace(master, () => master.replace(ruleLine, (_, prefix) => ICAL.helpers.foldline(prefix + raw)));
}

/** Parses one CalDAV resource. Returns null if it holds no VTODO. */
export function parseTodo(ics: string): ParsedTodo | null {
  const todo = masterTodo(parseCalendar(ics));
  if (!todo) return null;
  const task = readTask(todo);
  const raw = masterBlock(ics)?.match(ruleLine)?.[2].replace(/\r?\n[ \t]/g, '');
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
): { changed: ChangedField[]; next: Task } {
  const changed: ChangedField[] = [];

  // The single write boundary for DUE/DTSTART value types and the RRULE UNTIL that follows them:
  // the caller serialises the rule from the returned task, never from its own copy.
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
    const prop = todo.getFirstProperty('rrule');
    if (prop && raw) {
      prop.setValue(ICAL.Recur.fromString(raw)); // keeps the property's own parameters
      todo.getAllProperties('rrule').slice(1).forEach(extra => todo.removeProperty(extra));
    } else {
      todo.removeAllProperties('rrule');
      if (raw) todo.addPropertyWithValue('rrule', ICAL.Recur.fromString(raw));
    }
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
  return { changed, next };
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
  const { changed, next: written } = applyFields(todo, base, next, now);
  return { ics: changed.length > 0 ? serialize(vcal, ruleValue(written)) : ics, changed };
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
  const { next } = applyFields(todo, empty, task, now);
  return serialize(vcal, ruleValue(next));
}
