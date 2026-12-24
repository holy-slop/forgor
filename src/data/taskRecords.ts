import { parseTodo, type Task } from '../model';
import type { KeptTitle } from './taskListController';

/**
 * The persisted state of one task of a list (spec "Persistence (SyncStore)", key
 * `task/<listUrl>/<uid>`). `base` is the server version the local copy was made from (its task is
 * re-parsed from `ics` on hydrate), `local` the unsent local copy (only while `dirty`), `deleted` an
 * unsent local delete. `uncertain` holds the payloads of writes whose answer was never seen (a PUT
 * in flight is recorded before it is sent), `acknowledged` a PUT answered without an ETag,
 * `filename` the object name chosen after a create collision. `held` marks a task waiting on a
 * conflict (written by the merge, C2). `seed` is the text a create starts from: a parent the cloud
 * deleted under a local task (#17) keeps its last server text there (alone while it waits for the
 * conflict's resolution), and Restore Parent creates it from that text (C3). `acceptedParent` is a
 * parent link kept as "mine" on a cycle conflict (#20): it isn't asked about again until it is sent.
 */
export interface TaskRecord {
  base?: { url: string; etag: string; ics: string };
  local?: Task;
  deleted?: { reason: 'user' | 'clear' };
  dirty: boolean;
  rev: number;
  uncertain?: Task[];
  acknowledged?: { url: string; task: Task };
  filename?: string;
  held?: 'conflict';
  seed?: string;
  acceptedParent?: string;
}

/** A task's state in a list controller, the input of `toRecord`. */
export interface TaskRecordState {
  base?: { url: string; etag: string; ics: string };
  /** The local copy; absent when the task is deleted locally (or never existed here). */
  local?: Task;
  dirty: boolean;
  rev: number;
  uncertain?: readonly Task[];
  acknowledged?: { url: string; task: Task };
  filename?: string;
  held?: 'conflict';
  seed?: string;
  acceptedParent?: string;
  /** Why a dirty task without a local copy is deleted. Default `user`. */
  deletedReason?: 'user' | 'clear';
}

/** A task as `fromRecords` restores it: the base carries its parsed task again. */
export interface HydratedTask extends Omit<TaskRecord, 'base'> {
  uid: string;
  base?: { url: string; etag: string; ics: string; task: Task };
}

/**
 * Keys. The list URL is encoded so it holds no `/`: a scan of one list's prefix can never match a
 * list whose URL extends it (uids may contain `/`, so the rest of a key can't be checked instead).
 */
const listPart = (listUrl: string) => encodeURIComponent(listUrl);
export const taskPrefix = (listUrl: string) => `task/${listPart(listUrl)}/`;
export const taskKey = (listUrl: string, uid: string) => taskPrefix(listUrl) + uid;
export const keptPrefix = (listUrl: string) => `kept/${listPart(listUrl)}/`;
export const keptKey = (listUrl: string, id: number) => keptPrefix(listUrl) + id;
/** The last `KeptTitle.id` handed out for the list, so ids are never reused across restarts. */
export const keptSeqKey = (listUrl: string) => `keptseq/${listPart(listUrl)}`;

/** The record to store for a task, or undefined when there is nothing worth keeping (delete it). */
export function toRecord(state: TaskRecordState): TaskRecord | undefined {
  const { base, local, dirty, rev, acknowledged, filename, held, seed, acceptedParent } = state;
  const uncertain = state.uncertain?.length ? [...state.uncertain] : undefined;
  const extra =
    uncertain !== undefined || acknowledged !== undefined || filename !== undefined || held !== undefined ||
    seed !== undefined;
  if (!base && !extra) {
    // A local-only task is worth keeping only once it can be sent: blank rows are never sent, and
    // a task created and deleted before it was sent leaves nothing behind.
    if (!dirty || !local || !local.title.trim()) return undefined;
  }
  const record: TaskRecord = { ...(base ? { base: { url: base.url, etag: base.etag, ics: base.ics } } : {}), dirty, rev };
  if (dirty && local) record.local = local;
  if (dirty && !local) record.deleted = { reason: state.deletedReason ?? 'user' };
  if (uncertain) record.uncertain = uncertain;
  if (acknowledged) record.acknowledged = acknowledged;
  if (filename !== undefined) record.filename = filename;
  if (held) record.held = held;
  if (seed !== undefined) record.seed = seed;
  if (acceptedParent !== undefined) record.acceptedParent = acceptedParent;
  return record;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const OPTIONAL_TEXT = ['parentUid', 'notes', 'completedAt', 'due', 'start', 'url', 'createdAt', 'modifiedAt'] as const;

/** Enough of a `Task` to show and write it; `uid`, when given, must match. */
function isTask(v: unknown, uid?: string): v is Task {
  return (
    isObject(v) && typeof v.uid === 'string' && (uid === undefined || v.uid === uid) &&
    typeof v.title === 'string' && typeof v.completed === 'boolean' &&
    Array.isArray(v.tags) && v.tags.every((tag) => typeof tag === 'string') &&
    typeof v.sortOrder === 'number' && Number.isFinite(v.sortOrder) &&
    OPTIONAL_TEXT.every((field) => v[field] === undefined || typeof v[field] === 'string') &&
    (v.recurrence === undefined || isObject(v.recurrence))
  );
}

function parseIcs(ics: string) {
  try {
    return parseTodo(ics);
  } catch {
    return null;
  }
}

/** One stored record, or null when it is malformed. */
function restore(uid: string, v: unknown): HydratedTask | null {
  if (!isObject(v) || typeof v.dirty !== 'boolean' || typeof v.rev !== 'number' || !Number.isFinite(v.rev)) return null;
  const task: HydratedTask = { uid, dirty: v.dirty, rev: v.rev };
  if (v.base !== undefined) {
    const b = v.base;
    if (!isObject(b) || typeof b.url !== 'string' || typeof b.etag !== 'string' || typeof b.ics !== 'string') return null;
    const parsed = parseIcs(b.ics);
    if (!parsed || parsed.task.uid !== uid) return null;
    task.base = { url: b.url, etag: b.etag, ics: b.ics, task: parsed.task };
  }
  if (v.local !== undefined) {
    if (!v.dirty || !isTask(v.local, uid)) return null;
    task.local = v.local;
  }
  if (v.deleted !== undefined) {
    const d = v.deleted;
    if (!v.dirty || task.local || !isObject(d) || (d.reason !== 'user' && d.reason !== 'clear')) return null;
    task.deleted = { reason: d.reason };
  }
  // A dirty task is either a local copy or a delete.
  if (v.dirty && !task.local && !task.deleted) return null;
  if (v.uncertain !== undefined) {
    if (!Array.isArray(v.uncertain) || !v.uncertain.every((u) => isTask(u, uid))) return null;
    task.uncertain = v.uncertain;
  }
  if (v.acknowledged !== undefined) {
    const a = v.acknowledged;
    if (!isObject(a) || typeof a.url !== 'string' || !isTask(a.task, uid)) return null;
    task.acknowledged = { url: a.url, task: a.task };
  }
  if (v.filename !== undefined) {
    if (typeof v.filename !== 'string' || !v.filename) return null;
    task.filename = v.filename;
  }
  if (v.held !== undefined) {
    if (v.held !== 'conflict') return null;
    task.held = v.held;
  }
  if (v.seed !== undefined) {
    if (typeof v.seed !== 'string' || parseIcs(v.seed)?.task.uid !== uid) return null;
    task.seed = v.seed;
  }
  if (v.acceptedParent !== undefined) {
    if (typeof v.acceptedParent !== 'string' || !v.acceptedParent) return null;
    task.acceptedParent = v.acceptedParent;
  }
  return task;
}

/**
 * The tasks of one list from its scanned `task/` rows. A malformed record is reported in
 * `corrupt` (by uid) instead of being guessed at; the owner blocks sending for the list.
 */
export function fromRecords(
  listUrl: string,
  rows: readonly { key: string; value: unknown }[],
): { tasks: HydratedTask[]; corrupt: string[] } {
  const prefix = taskPrefix(listUrl);
  const tasks: HydratedTask[] = [];
  const corrupt: string[] = [];
  for (const { key, value } of rows) {
    if (!key.startsWith(prefix)) continue;
    const uid = key.slice(prefix.length);
    const task = uid ? restore(uid, value) : null;
    if (task) tasks.push(task);
    else corrupt.push(uid);
  }
  return { tasks, corrupt };
}

/**
 * The kept titles of one list from its scanned `kept/` rows, by id. A malformed row (or one whose
 * id differs from its key) is reported in `corrupt` by its key's id.
 */
export function keptFromRecords(
  listUrl: string,
  rows: readonly { key: string; value: unknown }[],
): { titles: KeptTitle[]; corrupt: string[] } {
  const prefix = keptPrefix(listUrl);
  const titles: KeptTitle[] = [];
  const corrupt: string[] = [];
  for (const { key, value: v } of rows) {
    if (!key.startsWith(prefix)) continue;
    const id = key.slice(prefix.length);
    const valid =
      isObject(v) && typeof v.id === 'number' && Number.isInteger(v.id) && String(v.id) === id &&
      typeof v.uid === 'string' && v.listUrl === listUrl && typeof v.title === 'string' && typeof v.at === 'string';
    if (valid) titles.push({ id: v.id as number, uid: v.uid as string, listUrl, title: v.title as string, at: v.at as string });
    else corrupt.push(id);
  }
  return { titles: titles.sort((a, b) => a.id - b.id), corrupt };
}
