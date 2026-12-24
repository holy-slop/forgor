import { descendantsOf, type Task, type TaskMap } from '../model';
import type { TodoObject } from './caldav';
import { errorCategory } from './errorText';
import { ResolutionRefused, type Conflict, type Resolution } from './sync/conflicts';
import { PERSIST_FAILED, READ_ONLY_LIST } from './sync/messages';
import { planMerge, planResolution, planStructure, resolutionContext } from './taskConflicts';
import { entryFrom, type TaskListState } from './taskListState';
import { ConflictNotStoredError, type TaskListStorage } from './taskListStorage';
import { UNREADABLE_RECORDS } from './taskListTypes';

export interface TaskListConflictsHost {
  /** A move holds the list (`TaskListMoves.reservation`): resolutions wait for its end. */
  reservation(): { ended: Promise<void> } | null;
  /** Applies a task map like a user edit (changed tasks become dirty, the worker is kicked). */
  dispatchTasks(tasks: TaskMap): void;
  /** `TaskListController.deleteTasks`. */
  deleteTasks(uids: readonly string[], reason: 'user' | 'clear'): boolean;
  resumeWrites(): void;
}

/**
 * A task list's conflicts (docs/behaviour-rules.md, "Sync and conflicts"; the decisions are in
 * taskConflicts.ts and structure.ts, applied here to the list's state):
 *
 * - `merge`: after a 412 that matched no lost write, the server's copy is merged three-way with
 *   the base. Overlaps, an edit of a task deleted on the server (`editedDeleted`) and a delete of
 *   a task changed on the server (`deletedEdited`) are recorded in the `ConflictCenter` and hold
 *   the task. A Clear of a task the server reopened, or that got an open subtask, is skipped with a
 *   notice. Without a center an overlap takes the server's value, with a notice.
 * - `checkStructure` (C3): a task created or moved here under a parent that is gone is held on an
 *   `orphan` conflict (a parent seen leaving the server keeps its last text as a seed, so Restore
 *   Parent creates it again), a delete here of a task that got new children in the cloud is held
 *   on `deletedEdited` listing them, and a parent set here that closes a cycle with the cloud's is
 *   held on a `fields` conflict on the parent.
 * - `resolve`: the center's resolution, applied as a local change.
 */
export class TaskListConflicts {
  constructor(
    private readonly state: TaskListState,
    private readonly storage: TaskListStorage,
    private readonly host: TaskListConflictsHost,
  ) {}

  /**
   * The server's copy (`obj`, null when gone) after a 412 that matched no lost write, merged
   * three-way with `base`. Returns true when the result (the merged task, or the delete) is to be
   * written now; otherwise the task was settled or held on a conflict.
   *
   * A hold stores the conflict before the task's record, so a crash in between leaves the record
   * as it was (the next write merges again). When the conflict can't be stored nothing is held:
   * the base is restored, so the next write meets the 412 again, and `ConflictNotStoredError` stops
   * the write with an error.
   */
  async merge(uid: string, base: Task | undefined, obj: TodoObject | null): Promise<boolean> {
    const s = this.state;
    const candidate = obj && entryFrom(obj);
    const previous = s.server.get(uid);
    const local = s.snapshot.ui.tasks[uid];
    const plan = planMerge({
      base,
      local,
      fresh: candidate?.task.uid === uid ? candidate : null,
      reason: s.deletedReasons.get(uid),
      named: previous?.task.title || local?.title || 'A task',
      recordable: s.holds.recordable,
      editDuringWrite: s.editDuringWrite !== undefined,
    });
    if (plan.next !== 'hold') {
      s.applyPlan(uid, plan);
      return plan.next === 'write';
    }
    const held = await s.holds.holdDeferred(uid, plan.conflict!, [], () => s.applyPlan(uid, plan), () => {
      if (previous) s.server.set(uid, previous);
      else s.server.delete(uid);
    });
    s.set({});
    if (!held) throw new ConflictNotStoredError();
    return false;
  }

  /**
   * Checks the structure (`base`: the server bases, `cloud`: the cloud as last seen, `current` and
   * `next`: the local tasks before and after a read). Holds what it finds (except `skip`: the kind
   * of conflict a resolution of that task just ended, e.g. a cycle kept on purpose); a task
   * already held on the same kind of conflict gets that conflict updated instead (a task held on
   * another kind is checked again once it is released). A parent seen leaving the server keeps its
   * text while a task here needs it. Resolves when the conflicts are stored; never fails.
   */
  checkStructure(view: {
    base: TaskMap; cloud: TaskMap; current: TaskMap; next: TaskMap; skip?: { uid: string; kind: Conflict['kind'] };
  }): Promise<void> {
    const s = this.state;
    const pending = s.dirty.size || s.holds.size || s.writing !== undefined;
    if (!s.holds.recordable || s.readOnly || s.blocked || !pending) {
      return Promise.resolve();
    }
    const holds: Promise<boolean>[] = [];
    let updated = false;
    s.holds.recheck();
    try {
      const reasons = new Map([...s.dirty].map((uid) => [uid, s.deletedReasons.get(uid) ?? ('user' as const)]));
      const found = planStructure(
        view, reasons, (uid) => s.server.get(uid)?.ics, (uid) => s.seeds.has(uid), (uid) => s.holds.acceptedParent(uid),
      );
      for (const { uid, draft, seed } of found) {
        const keepSeed = () => {
          if (seed) s.seeds.keep(seed.uid, seed.ics);
        };
        const skipped = view.skip?.uid === uid && view.skip.kind === draft.kind;
        // Only a pending change that is not being sent right now can wait.
        if (skipped || !s.dirty.has(uid) || s.writing === uid) keepSeed();
        else if (s.holds.has(uid)) {
          keepSeed();
          s.holds.update(uid, draft);
          updated = true;
        } else {
          const held = s.holds.holdDeferred(uid, draft, seed ? [seed.uid] : [], keepSeed, () => s.seeds.prune());
          holds.push(held.then((ok) => (ok ? ok : this.notChecked(uid))));
        }
      }
    } catch (err) {
      s.log(`structure check failed: ${errorCategory(err)}`);
    }
    if (!holds.length && !updated) return Promise.resolve();
    return Promise.all([...holds, s.holds.settled()])
      .then(() => s.set({}))
      .catch((err) => s.log(`structure check failed: ${errorCategory(err)}`));
  }

  /** The task's structural conflict couldn't be stored: it isn't sent until a later check (no retry loop). */
  private notChecked(uid: string): boolean {
    const s = this.state;
    s.holds.unstoredHold(uid);
    s.writeError = { uid, message: PERSIST_FAILED };
    s.set(s.errorState());
    return false;
  }

  /**
   * The resolver registered with the ConflictCenter. Applies the resolution as a local change: sets
   * the task, ends the hold and kicks the worker. A write that meets yet another server change
   * merges again (and may record a new conflict). Refused, keeping the conflict, while the list
   * can't be edited or sent.
   */
  async resolve(conflict: Conflict, resolution: Resolution): Promise<void> {
    const s = this.state;
    await this.storage.hydrate();
    for (let r = this.host.reservation(); r; r = this.host.reservation()) await r.ended;
    if (s.readOnly) throw new ResolutionRefused(READ_ONLY_LIST);
    if (s.blocked) throw new ResolutionRefused(UNREADABLE_RECORDS);
    const uid = conflict.object.key;
    const local = s.snapshot.ui.tasks[uid];
    const entry = s.server.get(uid);
    // A task this list no longer knows (its list is gone) is left to the owner's cleanup.
    if (!local && !entry) throw new ResolutionRefused('This task is no longer in this list.');
    const tasks = s.snapshot.ui.tasks;
    const seeded = (parentUid: string) => s.seeds.has(parentUid);
    const context = resolutionContext(uid, { tasks, server: s.server, dirty: s.dirty, seeded });
    const plan = planResolution(conflict, resolution, context);
    if (!plan) throw new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
    s.holds.release(uid);
    switch (plan.kind) {
      case 'set':
        // A parent link kept (mine) on a cycle conflict (#20) sticks until it is sent.
        if (resolution.kind === 'fields' && resolution.choices.parentUid === 'mine' && plan.task.parentUid) {
          s.holds.accept(uid, plan.task.parentUid);
        }
        this.host.dispatchTasks({ ...tasks, [uid]: plan.task });
        break;
      case 'send':
        s.touch(uid); // e.g. no server copy: created again
        s.set({});
        if (plan.children.length) {
          // The subtrees go with the deleted task.
          // Only those still under it (a listed child moved away since stays).
          const present = plan.children.filter((child) => tasks[child]?.parentUid === uid);
          this.host.deleteTasks([...new Set(present.flatMap((child) => [child, ...descendantsOf(tasks, child)]))], 'user');
        }
        break;
      case 'release':
        s.set({});
        break;
      case 'restoreParent':
        this.host.dispatchTasks({ ...tasks, [plan.parentUid]: s.seeds.task(plan.parentUid)! });
        break;
      case 'discard': {
        const rest: Record<string, Task> = { ...tasks };
        delete rest[uid];
        for (const [child, parent] of plan.moves) rest[child] = { ...rest[child], parentUid: parent };
        s.dirty.delete(uid);
        this.host.dispatchTasks(rest);
        break;
      }
      case 'remove':
        s.dirty.delete(uid);
        s.showLocal(uid, null);
        break;
      case 'takeServer':
        for (const restored of [uid, ...plan.also]) {
          const server = s.server.get(restored);
          if (!server) continue;
          s.dirty.delete(restored);
          s.deletedReasons.delete(restored);
          s.showLocal(restored, server.task);
        }
        break;
    }
    s.seeds.prune();
    // What the resolution released is checked against the known server state before it is sent.
    const now = s.snapshot.ui.tasks;
    const known = s.serverTasks();
    const structure = this.checkStructure({ base: known, cloud: known, current: now, next: now, skip: { uid, kind: conflict.kind } });
    this.host.resumeWrites();
    await structure;
  }
}
