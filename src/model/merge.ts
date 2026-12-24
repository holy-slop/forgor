import { isAllDay } from './due';
import { advance } from './recurrence';
import { tagKey } from './tags';
import { mergeText, type TextHunk, type TextUnit } from './textMerge';
import type { Recurrence, Task } from './types';

/**
 * Three-way merge of one task: the base both sides started from, the local edit (`mine`) and
 * the cloud version. Rules in CONTRACT.md (merge.ts) and the offline-sync spec.
 */
export type TaskField = 'title' | 'notes' | 'schedule' | 'url' | 'parentUid';

export interface FieldConflict {
  field: string;
  label: string;
  type: 'scalar' | 'text';
  /** type 'text': the unit the text was merged in (joinHunks and re-plans use it). */
  unit?: TextUnit;
  base: unknown;
  mine: unknown;
  cloud: unknown;
  hunks?: TextHunk[];
}

/** `value` has every auto-merged field applied; conflicted fields hold mine. */
export interface MergeResult<T> {
  value: T;
  conflicts: FieldConflict[];
}

export interface Schedule {
  due?: string;
  start?: string;
  recurrence?: Recurrence;
}

export type FieldChoice = 'mine' | 'cloud' | { text: string };

const LABELS: Record<TaskField, string> = {
  title: 'Title',
  notes: 'Notes',
  schedule: 'Date and Repeat',
  url: 'URL',
  parentUid: 'Parent',
};

/**
 * Equal sides give that value (the cloud's when both changed alike), a one-sided change wins,
 * and differing changes are a conflict whose value is mine.
 */
export function scalar3<T>(
  base: T,
  mine: T,
  cloud: T,
  equal: (a: T, b: T) => boolean = (a, b) => a === b,
): { value: T; conflict: boolean } {
  if (equal(mine, base) || equal(mine, cloud)) return { value: cloud, conflict: false };
  if (equal(cloud, base)) return { value: mine, conflict: false };
  return { value: mine, conflict: true };
}

/**
 * Set merge by `key`: base minus removals on either side, plus additions on either side. Cloud
 * order and spelling first, local additions appended. A one-sided change is taken exactly.
 */
export function mergeTagSets(
  base: string[],
  mine: string[],
  cloud: string[],
  key: (t: string) => string = tagKey,
): string[] {
  return mergeSets(base, mine, cloud, key);
}

/**
 * Set merge: base minus what either side removed plus what either added, by `key` (identity by
 * default). Cloud order first, then my additions; a side that changed nothing takes the other.
 */
export function mergeSets<T>(base: T[], mine: T[], cloud: T[], key: (t: T) => unknown = (t) => t): T[] {
  const same = (a: T[], b: T[]) => a.length === b.length && a.every((t, i) => t === b[i]);
  if (same(mine, base) || same(mine, cloud)) return [...cloud];
  if (same(cloud, base)) return [...mine];
  const baseKeys = new Set(base.map(key));
  const mineKeys = new Set(mine.map(key));
  const out = cloud.filter((t) => !(baseKeys.has(key(t)) && !mineKeys.has(key(t))));
  const seen = new Set(out.map(key));
  for (const item of mine) {
    const k = key(item);
    if (baseKeys.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

/** All-day dates compare as strings, instants by epoch (another spelling of the same instant is equal). */
function sameDate(a: string | undefined, b: string | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || isAllDay(a) || isAllDay(b)) return false;
  const x = Date.parse(a);
  return !Number.isNaN(x) && x === Date.parse(b);
}

/** Structured rules compare by their fields (not `raw`), custom rules by `raw`. */
function sameRecurrence(a: Recurrence | undefined, b: Recurrence | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.kind === 'custom' || b.kind === 'custom') {
    return a.kind === b.kind && a.raw === b.raw;
  }
  const days = (r: Recurrence) =>
    r.kind === 'structured' && r.frequency === 'weekly' ? [...(r.weekdays ?? [])].sort().join() : '';
  const end = (r: typeof a) =>
    r.end.kind === 'onDate' ? `d${r.end.date}` : r.end.kind === 'after' ? `c${r.end.count}` : 'n';
  return (
    a.frequency === b.frequency && a.interval === b.interval && end(a) === end(b) && days(a) === days(b)
  );
}

function sameSchedule(a: Schedule, b: Schedule): boolean {
  return sameDate(a.due, b.due) && sameDate(a.start, b.start) && sameRecurrence(a.recurrence, b.recurrence);
}

const schedule = (t: Task): Schedule => ({ due: t.due, start: t.start, recurrence: t.recurrence });
const optional = (a: string | undefined, b: string | undefined) => (a ?? '') === (b ?? '');

/** `side` completed `base` without touching its schedule. */
function plainlyCompleted(base: Task, side: Task): boolean {
  return side.completed && !base.completed && sameSchedule(schedule(side), schedule(base));
}

/** `side` advanced the open recurring `base` to its next occurrence (and stays open). */
function advancedFrom(base: Task, side: Task): boolean {
  if (!base.recurrence || base.completed || side.completed) return false;
  if (sameSchedule(schedule(side), schedule(base))) return false;
  const next = advance(base);
  return !!next && sameSchedule(schedule(side), schedule(next));
}

/** One side advanced a recurring task, the other completed it plainly: the same occurrence. */
function sameOccurrenceDone(base: Task, mine: Task, cloud: Task): boolean {
  return (
    (plainlyCompleted(base, cloud) && advancedFrom(base, mine)) ||
    (plainlyCompleted(base, mine) && advancedFrom(base, cloud))
  );
}

/** Sets or, for undefined, removes keys, so absent optional fields stay absent. */
function assign(task: Task, patch: Partial<Task>): Task {
  const out: Record<string | symbol, unknown> = { ...task, ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete out[k];
  return out as unknown as Task;
}

/** Text three-way: a one-sided change wins, otherwise a text merge, otherwise a conflict (mine kept). */
export function mergeTextField(
  field: string,
  label: string,
  unit: TextUnit,
  base: string,
  mine: string,
  cloud: string,
  conflicts: FieldConflict[],
): string {
  const simple = scalar3(base, mine, cloud);
  if (!simple.conflict) return simple.value;
  const { merged, hunks } = mergeText(base, mine, cloud, unit);
  if (merged !== undefined) return merged;
  conflicts.push({ field, label, type: 'text', unit, base, mine, cloud, hunks });
  return mine;
}

/** Scalar three-way (`scalar3`); a conflict is recorded and mine kept. */
export function mergeScalarField<T>(
  field: string,
  label: string,
  base: T,
  mine: T,
  cloud: T,
  conflicts: FieldConflict[],
  equal?: (a: T, b: T) => boolean,
): T {
  const r = scalar3(base, mine, cloud, equal);
  if (r.conflict) conflicts.push({ field, label, type: 'scalar', base, mine, cloud });
  return r.value;
}

/** The conflict with "mine" as the item is now; a text conflict's hunks are recomputed. */
export function withMine(conflict: FieldConflict, mine: unknown): FieldConflict {
  if (conflict.type !== 'text') return { ...conflict, mine };
  const { base, cloud, unit = 'words' } = conflict;
  return { ...conflict, mine, hunks: mergeText(String(base ?? ''), String(mine ?? ''), String(cloud ?? ''), unit).hunks };
}

/**
 * Per-field three-way merge. The result starts from `mine`, so the model's internal edit intents
 * (recurrence advancement, day moves) travel with a local change that wins.
 */
export function mergeTask(base: Task, mine: Task, cloud: Task): MergeResult<Task> {
  const conflicts: FieldConflict[] = [];
  const title = mergeTextField('title', LABELS.title, 'words', base.title, mine.title, cloud.title, conflicts);
  const notes = mergeTextField('notes', LABELS.notes, 'lines', base.notes ?? '', mine.notes ?? '', cloud.notes ?? '', conflicts);
  const dates = mergeScalarField('schedule', LABELS.schedule, schedule(base), schedule(mine), schedule(cloud), conflicts, sameSchedule);
  const url = mergeScalarField('url', LABELS.url, base.url, mine.url, cloud.url, conflicts, optional);
  const parentUid = mergeScalarField('parentUid', LABELS.parentUid, base.parentUid, mine.parentUid, cloud.parentUid, conflicts, optional);
  // A boolean cannot diverge three-way: both sides flipping means the same value. An advance on
  // one side and a plain completion on the other completed the same occurrence: keep the advance.
  const completed = sameOccurrenceDone(base, mine, cloud)
    ? false
    : mine.completed !== base.completed ? mine.completed : cloud.completed;
  const completedAt = !completed ? undefined : cloud.completed ? cloud.completedAt : mine.completedAt;
  const value = assign(mine, {
    title,
    notes: notes || undefined,
    ...dates,
    url,
    parentUid,
    completed,
    completedAt,
    tags: mergeTagSets(base.tags, mine.tags, cloud.tags),
    sortOrder: mine.sortOrder !== base.sortOrder ? mine.sortOrder : cloud.sortOrder,
    createdAt: cloud.createdAt,
    modifiedAt: cloud.modifiedAt,
  });
  return { value, conflicts };
}

/**
 * Resolves `conflicts` from `mergeTask`: 'mine' or 'cloud' takes that side's value, `{ text }`
 * sets a text field (ignored for scalar conflicts), and `schedule` sets due, start and recurrence together. A missing choice
 * keeps the merged value (mine).
 */
export function applyTaskChoices(
  merged: Task,
  conflicts: FieldConflict[],
  choices: Record<string, FieldChoice>,
): Task {
  let task = merged;
  for (const c of conflicts) {
    const choice = choices[c.field];
    if (choice === undefined || (typeof choice === 'object' && c.type !== 'text')) continue;
    const picked = typeof choice === 'object' ? choice.text : choice === 'mine' ? c.mine : c.cloud;
    if (c.field === 'schedule') {
      const s = picked as Schedule;
      task = assign(task, { due: s.due, start: s.start, recurrence: s.recurrence });
    } else if (c.field === 'notes') {
      task = assign(task, { notes: (picked as string) || undefined });
    } else {
      task = assign(task, { [c.field]: picked } as Partial<Task>);
    }
  }
  return task;
}

/** Equal for every field the codec writes (completedAt uses server precision). */
export function sameFields(a: Task, b: Task): boolean {
  return (
    a.title === b.title &&
    (a.notes ?? '') === (b.notes ?? '') &&
    a.completed === b.completed &&
    (a.due ?? '') === (b.due ?? '') &&
    a.start === b.start && a.url === b.url &&
    a.createdAt === b.createdAt && a.modifiedAt === b.modifiedAt &&
    a.completedAt?.slice(0, 19) === b.completedAt?.slice(0, 19) &&
    JSON.stringify(a.tags) === JSON.stringify(b.tags) &&
    JSON.stringify(a.recurrence) === JSON.stringify(b.recurrence) &&
    (a.parentUid ?? '') === (b.parentUid ?? '') &&
    a.sortOrder === b.sortOrder
  );
}
