import { applyTaskChoices, mergeTask, mergeText, sameFields, type FieldConflict, type Task } from '../model';
import { errorCategory } from './errorText';
import {
  conflictId,
  ownerKey,
  type Conflict,
  type ConflictCenter,
  type ConflictOwner,
  type ConflictResolver,
  type Resolution,
} from './sync/conflicts';
import type { ServerEntry } from './taskListController';

/**
 * Merging a task list's writes with the server's changes (spec "Tasks: state-based merge"): the
 * pure decisions (`planMerge`, the structural drafts, `planResolution`) and the held tasks with
 * their conflict records (`TaskHolds`). `TaskListController` applies the decisions to its state.
 */

/** At most this many merges per write (the server keeps changing the task): then the write fails. */
export const MERGE_ROUNDS = 3;

export const EDITED_DELETED = [
  { id: 'restore', label: 'Restore with My Edits' },
  { id: 'accept', label: 'Accept Deletion' },
];
export const DELETED_EDITED = [
  { id: 'delete', label: 'Delete Anyway' },
  { id: 'keep', label: 'Keep Cloud Version' },
];
export const ORPHAN = [
  { id: 'restoreParent', label: 'Restore Parent' },
  { id: 'topLevel', label: 'Make Top-Level' },
  { id: 'discard', label: 'Discard' },
];

/** The conflict kinds a task list records. */
const TASK_KINDS = ['fields', 'editedDeleted', 'deletedEdited', 'orphan'] as const;
type TaskConflictKind = (typeof TASK_KINDS)[number];

/** What a held task's conflict records besides its id, owner and object key. */
export interface ConflictDraft {
  kind: TaskConflictKind;
  title: string;
  fields?: FieldConflict[];
  options?: Conflict['options'];
  detail?: Conflict['detail'];
}

// -- structural checks after a refresh (structure.ts finds them) ---------------------------------

/** #17: created or moved here under a parent the cloud deleted. */
export function orphanDraft(local: Task): ConflictDraft {
  return { kind: 'orphan', title: local.title, options: ORPHAN };
}

/** #18: deleted here while the cloud added children; `affected` lists all of the task's children. */
export function newChildrenDraft(base: Task, children: readonly Task[]): ConflictDraft {
  return {
    kind: 'deletedEdited',
    title: base.title,
    options: DELETED_EDITED,
    detail: { affected: children.map((t) => t.title) },
  };
}

/** #20: the parent set here closes a cycle with the cloud's parents: a conflict on the parent. */
export function cycleDraft(base: Task | undefined, local: Task, cloud: Task | undefined): ConflictDraft {
  const field: FieldConflict = {
    field: 'parentUid', label: 'Parent', type: 'scalar',
    base: base?.parentUid, mine: local.parentUid, cloud: cloud?.parentUid,
  };
  return { kind: 'fields', title: local.title, fields: [field] };
}

/** Equal for every field Forgor shows (sort order, stamps and unknown properties don't count). */
export function sameShown(a: Task, b: Task): boolean {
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

/** The conflict's fields with `mine` read from the current local task (spec decision 12). */
export function liveFields(fields: readonly FieldConflict[], local: Task): FieldConflict[] {
  return fields.map((f) => {
    const mine = fieldValue(f.field, local);
    if (f.type !== 'text') return { ...f, mine };
    const unit = f.field === 'title' ? 'words' : 'lines';
    return { ...f, mine, hunks: mergeText(String(f.base ?? ''), String(mine ?? ''), String(f.cloud ?? ''), unit).hunks };
  });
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
}

/**
 * What to do with a task after a 412 that matched no lost write. The controller sets the server
 * base to `base` (null: none), shows `local` (null: removed; undefined: unchanged), then
 * `write`s again, `hold`s the task on `conflict`, or ends it as `settled` (no longer pending).
 */
export interface MergePlan {
  base: ServerEntry | null;
  local?: Task | null;
  next: 'write' | 'hold' | 'settled';
  conflict?: ConflictDraft;
  notice?: string;
  /** The notice is about an edit made during the write: keep it as the refused edit. */
  refusedEdit?: boolean;
}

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
  if (!input.recordable) {
    // Nothing could resolve a hold: where both sides changed, the server's value wins.
    const cloud = Object.fromEntries(conflicts.map((c) => [c.field, 'cloud' as const]));
    return { base: fresh, local: applyTaskChoices(value, conflicts, cloud), next: 'write', notice: changedNotice(named) };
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
 * A resolution as a local change: `set` the task (an edit), `send` the pending write as it is
 * (restore a deleted task, delete anyway, or fields resolved on a task deleted meanwhile) and
 * delete the `children` with it, `remove` the local copy (accept a deletion), `takeServer` (keep
 * the cloud version), `release` (only end the hold), `restoreParent` (create the parent again from
 * its last server text) or `discard` (drop a local create; its subtasks move to the top level).
 * Undefined: the resolution doesn't fit the conflict or the task's state.
 */
export type ResolutionPlan =
  | { kind: 'set'; task: Task }
  | { kind: 'send'; children: readonly string[] }
  | { kind: 'remove' }
  | { kind: 'takeServer' }
  | { kind: 'release' }
  | { kind: 'restoreParent'; parentUid: string }
  | { kind: 'discard' };

/** The task's state when a resolution arrives. */
export interface ResolutionContext {
  local: Task | undefined;
  onServer: boolean;
  /** The local tasks whose parent is this task. */
  children: readonly string[];
  /** The local copy's parent: here, restorable from its last server text, or neither. */
  parent: 'present' | 'restorable' | 'missing';
}

export function planResolution(
  conflict: Conflict,
  resolution: Resolution,
  { local, onServer, children, parent }: ResolutionContext,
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
    // Every local child of a task deleted here came from the cloud (#18): it goes with the task.
    if (option === 'delete' && !local) return { kind: 'send', children };
    if (option === 'keep' && onServer) return { kind: 'takeServer' };
  }
  if (conflict.kind === 'orphan' && local) {
    if (option === 'restoreParent' && local.parentUid) {
      if (parent === 'present') return { kind: 'release' };
      if (parent === 'restorable') return { kind: 'restoreParent', parentUid: local.parentUid };
    }
    if (option === 'topLevel') return { kind: 'set', task: { ...local, parentUid: undefined } };
    if (option === 'discard') return onServer ? { kind: 'takeServer' } : { kind: 'discard' };
  }
  return undefined;
}

export interface TaskHoldsHost {
  center?: ConflictCenter;
  listName?: () => string;
  /** The task's current local copy. */
  local(uid: string): Task | undefined;
  /** The task's hold changed (it is part of the task's record). */
  changed(uid: string): void;
  log(message: string): void;
  resolve: ConflictResolver;
}

/**
 * The tasks of one list held on a conflict, and their records in the `ConflictCenter`. A conflict
 * is stored before its hold, so a crash leaves at most a conflict without a hold (resolving it
 * applies the choices); `releaseOrphans` ends holds whose conflict is missing.
 */
export class TaskHolds {
  private readonly held = new Set<string>();
  /** Held tasks edited since their conflict was last written: its "mine" side is updated. */
  private readonly edited = new Set<string>();
  /** Conflict writes, in order; failures are logged, never thrown. */
  private writes: Promise<void> = Promise.resolve();
  private readonly owner: ConflictOwner;

  constructor(listUrl: string, private readonly host: TaskHoldsHost) {
    this.owner = { kind: 'list', url: listUrl };
    host.center?.register(ownerKey(this.owner), host.resolve);
  }

  /** Conflicts can be recorded (a `ConflictCenter` is set). */
  get recordable(): boolean {
    return this.host.center !== undefined;
  }

  get size(): number {
    return this.held.size;
  }

  has(uid: string): boolean {
    return this.held.has(uid);
  }

  /** A hold restored from the task's record. */
  restore(uid: string) {
    this.held.add(uid);
  }

  /** Resolves when every conflict write made so far has finished. */
  settled(): Promise<void> {
    return this.writes;
  }

  /**
   * Holds the task and stores its conflict. The hold applies in memory at once (the task is not
   * sent, and edits meanwhile update the conflict's "mine" side once it is stored). False when the
   * conflict couldn't be stored: then the hold is undone.
   */
  async hold(uid: string, draft: ConflictDraft): Promise<boolean> {
    const center = this.host.center;
    if (!center) return false;
    const { kind, title, ...extra } = draft;
    const object = { type: 'task' as const, key: uid, title, where: this.host.listName?.() ?? '' };
    this.held.add(uid);
    this.host.changed(uid);
    let stored = true;
    this.queue(async () => {
      try {
        await center.record({ id: conflictId(this.owner, uid, kind), owner: this.owner, object, kind, ...extra });
      } catch (err) {
        stored = false;
        this.host.log(`conflict record failed: ${errorCategory(err)}`);
      }
    });
    await this.writes;
    if (!stored) {
      this.release(uid);
      return false;
    }
    this.host.log(`conflict: held (${kind})`);
    return true;
  }

  /** Ends the hold (resolved, or discarded). */
  release(uid: string) {
    this.edited.delete(uid);
    if (this.held.delete(uid)) this.host.changed(uid);
  }

  /**
   * The held task's conflict of `draft.kind` was found again (a structural check after a refresh):
   * stores what is new, i.e. fields it doesn't list yet and a changed `detail`. A task held on
   * another kind of conflict is left alone.
   */
  update(uid: string, draft: ConflictDraft) {
    const center = this.host.center;
    if (!center) return;
    this.queue(async () => {
      const id = conflictId(this.owner, uid, draft.kind);
      const conflict = center.getSnapshot().conflicts.find((c) => c.id === id);
      if (!conflict || !this.held.has(uid)) return;
      const known = new Set((conflict.fields ?? []).map((f) => f.field));
      const added = (draft.fields ?? []).filter((f) => !known.has(f.field));
      const patch: Partial<Pick<Conflict, 'fields' | 'detail'>> = {};
      if (added.length) patch.fields = [...(conflict.fields ?? []), ...added];
      if (draft.detail && JSON.stringify(draft.detail) !== JSON.stringify(conflict.detail)) patch.detail = draft.detail;
      if (patch.fields || patch.detail) await center.update(id, patch);
    });
  }

  /** The held task was edited locally. */
  noteEdit(uid: string) {
    if (this.held.has(uid)) this.edited.add(uid);
  }

  /**
   * Writes the new "mine" side of the edited held tasks' `fields` conflicts. Each reads the stored
   * conflict and the local copy when it runs (after the conflict's first record). It updates the
   * conflict in place, so a resolution in progress still removes it.
   */
  flushEdits() {
    const center = this.host.center;
    const uids = [...this.edited];
    this.edited.clear();
    if (!center) return;
    for (const uid of uids) {
      this.queue(async () => {
        const id = conflictId(this.owner, uid, 'fields');
        const conflict = center.getSnapshot().conflicts.find((c) => c.id === id);
        const local = this.host.local(uid);
        if (!conflict?.fields || !local || !this.held.has(uid)) return;
        const fields = liveFields(conflict.fields, local);
        if (JSON.stringify(fields) === JSON.stringify(conflict.fields)) return;
        await center.update(id, { fields, object: { ...conflict.object, title: local.title || conflict.object.title } });
      });
    }
  }

  /** Has pending "mine" updates (the controller flushes them when it publishes). */
  get hasEdits(): boolean {
    return this.edited.size > 0;
  }

  /** Every hold ends and the list's conflicts are dropped (its pending changes were discarded). */
  dropAll() {
    this.edited.clear();
    if (!this.held.size) return;
    const uids = [...this.held];
    this.held.clear();
    uids.forEach((uid) => this.host.changed(uid));
    const center = this.host.center;
    if (center) this.queue(() => center.dropOwner(this.owner));
  }

  /**
   * Ends the holds whose conflict the center doesn't have (all of them without a center). Call
   * after both the center and the list have hydrated. Returns the released uids.
   */
  releaseOrphans(): string[] {
    const center = this.host.center;
    const orphans = [...this.held].filter(
      (uid) => !center || !TASK_KINDS.some((kind) => center.has(conflictId(this.owner, uid, kind))),
    );
    orphans.forEach((uid) => this.release(uid));
    if (orphans.length) this.host.log(`conflict: released ${orphans.length} holds without a conflict`);
    return orphans;
  }

  private queue(write: () => Promise<void>) {
    this.writes = this.writes.then(write).catch((err) => this.host.log(`conflict write failed: ${errorCategory(err)}`));
  }
}
