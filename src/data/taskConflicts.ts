import {
  applyTaskChoices, copyTitle, mergeTask, needsCopy, sameFields, withMine,
  type FieldConflict, type NewUid, type Task, type TaskMap,
} from '../model';
import type { Conflict, Resolution } from './sync/conflicts';
import { structuralConflicts } from './structure';

/** A task as the server last sent it: its object URL, ETag and ICS. */
export interface ServerEntry {
  url: string;
  etag: string;
  ics: string;
  task: Task;
}

/**
 * Merging a task list's writes with the server's changes (docs/behaviour-rules.md, "Sync and
 * conflicts"): the pure decisions (`planMerge`, the structural drafts, `planResolution`), kept for
 * the sync engine.
 */

/** At most this many merges per write (the server keeps changing the task): then the write fails. */
export const MERGE_ROUNDS = 3;

const EDITED_DELETED = [
  { id: 'restore', label: 'Restore with My Edits' },
  { id: 'accept', label: 'Accept Deletion' },
];
const DELETED_EDITED = [
  { id: 'delete', label: 'Delete Anyway' },
  { id: 'keep', label: 'Keep Cloud Version' },
];

/** The conflict kinds a task list records. */
type TaskConflictKind = 'fields' | 'editedDeleted' | 'deletedEdited';

/** What a held task's conflict records besides its id, owner and object key. */
export interface ConflictDraft {
  kind: TaskConflictKind;
  title: string;
  fields?: FieldConflict[];
  options?: Conflict['options'];
  detail?: Conflict['detail'];
}

// -- structural checks after a refresh (structure.ts finds them) ---------------------------------

/** #18: deleted here while the cloud added `children` (listed by title, with their keys). */
function newChildrenDraft(task: Task, children: readonly Task[]): ConflictDraft {
  return {
    kind: 'deletedEdited',
    title: task.title,
    options: DELETED_EDITED,
    detail: { affected: children.map((t) => t.title), keys: children.map((t) => t.uid) },
  };
}

/** What a structural check holds: the task and its conflict. */
export interface StructureHold {
  uid: string;
  draft: ConflictDraft;
}

/**
 * The structure's verdict (structure.ts): `base` the server bases, `cloud` the cloud as last seen,
 * `current` and `next` the local tasks before and after a read, `deleted` the reasons of the unsent
 * deletes. `topLevel`: tasks created or moved here under a parent that is gone (#17), which go to
 * the top level without asking; `holds`: the conflicts to record. A cycle edge whose parent link
 * was kept as "mine" (`accepted`) is not asked about again.
 */
export function planStructure(
  view: { base: TaskMap; cloud: TaskMap; current: TaskMap; next: TaskMap },
  deleted: ReadonlyMap<string, 'user' | 'clear'>,
  accepted: (uid: string) => string | undefined,
): { topLevel: string[]; holds: StructureHold[] } {
  const { base, cloud, current, next } = view;
  const deletes = new Map([...deleted].filter(([uid]) => !current[uid]));
  const found = structuralConflicts(base, next, cloud, deletes);
  const holds: StructureHold[] = [];
  for (const { uid, children } of found.deletedWithNewChildren) {
    holds.push({ uid, draft: newChildrenDraft(base[uid] ?? cloud[uid], children.map((child) => next[child])) });
  }
  for (const [uid, parentUid] of found.cycles) {
    if (accepted(uid) !== parentUid) holds.push({ uid, draft: cycleDraft(base[uid], next[uid], cloud[uid]) });
  }
  return { topLevel: found.orphans, holds };
}

/** #20: the parent set here closes a cycle with the cloud's parents: a conflict on the parent. */
function cycleDraft(base: Task | undefined, local: Task, cloud: Task | undefined): ConflictDraft {
  const field: FieldConflict = {
    field: 'parentUid', label: 'Parent', type: 'scalar',
    base: base?.parentUid, mine: local.parentUid, cloud: cloud?.parentUid,
  };
  return { kind: 'fields', title: local.title, fields: [field] };
}

/** Equal for every field Forgor shows (sort order, stamps and unknown properties don't count). */
function sameShown(a: Task, b: Task): boolean {
  return sameFields(
    { ...a, sortOrder: b.sortOrder, createdAt: b.createdAt, modifiedAt: b.modifiedAt, completedAt: b.completedAt },
    b,
  );
}

/** A conflicted field's value in `task` (the field ids of `mergeTask`). */
function fieldValue(field: string, task: Task): unknown {
  switch (field) {
    case 'title':
      return task.title;
    case 'notes':
      return task.notes ?? '';
    case 'schedule':
      return { due: task.due, start: task.start, recurrence: task.recurrence };
    case 'url':
      return task.url;
    case 'parentUid':
      return task.parentUid;
    default:
      return undefined;
  }
}

/** The conflict's fields with `mine` read from the current local task (decision 12, docs/conflicts.md). */
export function liveFields(fields: readonly FieldConflict[], local: Task): FieldConflict[] {
  return fields.map((f) => withMine(f, fieldValue(f.field, local)));
}

/** The conflict's fields with `cloud` read from the server copy as last read (a newer one may have been folded in since, #22). */
export function cloudFields(fields: readonly FieldConflict[], server: Task): FieldConflict[] {
  return fields.map((f) => ({ ...f, cloud: fieldValue(f.field, server) }));
}

export interface MergeInput {
  /** The version both sides started from (undefined: unknown, the server's copy stands in). */
  base: Task | undefined;
  /** The local copy; undefined for a local delete. */
  local: Task | undefined;
  /** The server's copy; null when it is gone. */
  fresh: ServerEntry | null;
  /** The local delete's reason. */
  reason: 'user' | 'clear' | undefined;
  /** For notices: the task's title as the server base has it. */
  named: string;
  /** Conflicts can be recorded (else the server's value wins where both changed). */
  recordable: boolean;
  /** An edit arrived while this write was out (the old "left the list" notice). */
  editDuringWrite: boolean;
  /** The uid of the copy a complex conflict makes (decision 13). */
  newUid: NewUid;
}

/**
 * What to do with a task after a 412 that matched no lost write. The controller sets the server
 * base to `base` (null: none), shows `local` (null: removed; undefined: unchanged), then
 * `write`s again, `hold`s the task on `conflict`, or ends it as `settled` (no longer pending).
 * `copy` is a new task to create beside it: a complex conflict keeps both versions (decision 13).
 */
export interface MergePlan {
  base: ServerEntry | null;
  local?: Task | null;
  next: 'write' | 'hold' | 'settled';
  conflict?: ConflictDraft;
  copy?: Task;
  notice?: string;
  /** The notice is about an edit made during the write: keep it as the refused edit. */
  refusedEdit?: boolean;
}

/** Decision 13: my version of a reminder as a new one (`uid`), "… (copy)", without the original's stamps. */
export function copyOf(local: Task, uid: string): Task {
  const { createdAt: _createdAt, modifiedAt: _modifiedAt, ...mine } = local;
  return { ...mine, uid, title: copyTitle(local.title) };
}

/** Decision 13's notice: `named` is the reminder's title as last synced, `copy` the copy's. */
export const copyNotice = (named: string, copy: string) =>
  `"${named}" changed here and in the cloud in ways that can’t be merged. Yours is now "${copy}".`;

const changedNotice = (named: string) => `"${named}" was changed on the server. Showing the latest version.`;

/** `"X" <why>, so it wasn't deleted.` (Clear Completed and smart-result deletes, #24). */
export const skippedNotice = (title: string, why: string) => `"${title || 'A task'}" ${why}, so it wasn't deleted.`;

export function planMerge(input: MergeInput): MergePlan {
  const { base, local, fresh, named } = input;
  if (!local) return planDelete(input);
  if (!fresh) {
    // #14: edited here, gone from the server.
    if (input.recordable) {
      return { base: null, next: 'hold', conflict: { kind: 'editedDeleted', title: local.title || named, options: EDITED_DELETED } };
    }
    return input.editDuringWrite
      ? { base: null, local: null, next: 'settled', notice: 'This task left the list. Your newer change was not saved.', refusedEdit: true }
      : { base: null, local: null, next: 'settled', notice: `"${named}" was deleted on the server.` };
  }
  const { value, conflicts } = mergeTask(base ?? fresh.task, local, fresh.task);
  if (!conflicts.length) return { base: fresh, local: value, next: 'write' };
  const cloud = () =>
    applyTaskChoices(value, conflicts, Object.fromEntries(conflicts.map((c) => [c.field, 'cloud' as const])));
  if (!input.recordable) {
    // Nothing could resolve a hold: where both sides changed, the server's value wins.
    return { base: fresh, local: cloud(), next: 'write', notice: changedNotice(named) };
  }
  if (needsCopy(conflicts)) {
    // Not asked about (decision 13): mine is kept whole as a new reminder.
    const copy = copyOf(local, input.newUid());
    return { base: fresh, local: cloud(), next: 'write', copy, notice: copyNotice(named, copy.title) };
  }
  // The auto-merged fields apply now; the conflicted ones show the local value.
  return { base: fresh, local: value, next: 'hold', conflict: { kind: 'fields', title: value.title || named, fields: conflicts } };
}

/** Deleted here; the server's copy changed (#15, #24) or is gone too (#16). */
function planDelete({ base, fresh, reason, named, recordable }: MergeInput): MergePlan {
  if (!fresh) return { base: null, next: 'settled' };
  if (reason === 'clear' && base?.completed && !fresh.task.completed) {
    return { base: fresh, local: fresh.task, next: 'settled', notice: skippedNotice(fresh.task.title, 'was reopened on the server') };
  }
  // Only the order, stamps or properties Forgor doesn't show changed: delete anyway.
  if (base && sameShown(base, fresh.task)) return { base: fresh, next: 'write' };
  if (recordable) {
    return { base: fresh, next: 'hold', conflict: { kind: 'deletedEdited', title: fresh.task.title || named, options: DELETED_EDITED } };
  }
  return { base: fresh, local: fresh.task, next: 'settled', notice: changedNotice(named) };
}

/**
 * A resolution as a local change:
 * - `set` the task (an edit);
 * - `send` the pending write as it is (restore a deleted task, delete anyway, or fields resolved on
 *   a task deleted meanwhile), deleting the `children` (with their subtasks) along with it;
 * - `remove` the local copy (accept a deletion);
 * - `takeServer`: keep the cloud version, also of the tasks in `also`.
 * Undefined: the resolution doesn't fit the conflict or the task's state.
 */
export type ResolutionPlan =
  | { kind: 'set'; task: Task }
  | { kind: 'send'; children: readonly string[] }
  | { kind: 'remove' }
  | { kind: 'takeServer'; also: readonly string[] };

/** The task's ancestors by the server's parents (nearest first). */
export function serverAncestors(server: ReadonlyMap<string, { task: Task }>, uid: string): string[] {
  const out: string[] = [];
  const seen = new Set([uid]);
  for (let p = server.get(uid)?.task.parentUid; p && !seen.has(p); p = server.get(p)?.task.parentUid) {
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** The context `planResolution` needs, from the list's state. */
export function resolutionContext(
  uid: string,
  state: { tasks: TaskMap; server: ReadonlyMap<string, { task: Task }>; dirty: Iterable<string> },
): ResolutionContext {
  const { tasks, server } = state;
  return {
    local: tasks[uid],
    onServer: server.has(uid),
    heldDeletes: [...state.dirty].filter((d) => !tasks[d] && serverAncestors(server, d).includes(uid)),
  };
}

/** The task's state when a resolution arrives. */
export interface ResolutionContext {
  local: Task | undefined;
  onServer: boolean;
  /** Deletes here of the task's former subtasks (by the server's parents): they wait with its delete. */
  heldDeletes: readonly string[];
}

export function planResolution(
  conflict: Conflict,
  resolution: Resolution,
  { local, onServer, heldDeletes }: ResolutionContext,
): ResolutionPlan | undefined {
  if (conflict.kind === 'fields' && resolution.kind === 'fields') {
    if (!local) return { kind: 'send', children: [] };
    return { kind: 'set', task: applyTaskChoices(local, liveFields(conflict.fields ?? [], local), resolution.choices) };
  }
  const option = resolution.kind === 'option' ? resolution.option : undefined;
  if (conflict.kind === 'editedDeleted') {
    if (option === 'restore' && local) return { kind: 'send', children: [] };
    if (option === 'accept') return { kind: 'remove' };
  }
  if (conflict.kind === 'deletedEdited') {
    // The children the cloud added (#18) go with the task; the deletes waiting with it go out.
    if (option === 'delete' && !local) return { kind: 'send', children: conflict.detail?.keys ?? [] };
    // The task and the subtasks deleted with it come back as the server has them.
    if (option === 'keep' && onServer) return { kind: 'takeServer', also: heldDeletes };
  }
  return undefined;
}
