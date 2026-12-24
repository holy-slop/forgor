import { descendantsOf, reparent, type TaskMap } from '../model';
import { errorCategory } from './errorText';
import { conflictId, ownerKey, type Conflict, type ConflictCenter, type Resolution } from './sync/conflicts';
import type { Connectivity } from './sync/connectivity';
import { keyOf, ownerOf, type TransferRecord, type TransferRecords } from './transferRecords';
import type { MoveResult, TransferHost, TransferList } from './transfers';

/**
 * The queue of moves made offline (decision 9), for the `TransferRunner` (transfers.ts) that owns
 * it. A queued record's subtree is locked in its source (`TaskListController.lockMoving`) while it
 * is in the queue; its conflicts (#22, owner `{ kind: 'transfer', id }`) are routed here. The
 * runner runs the moves themselves (`QueueRunner.run`); the queue decides which run, when, and
 * what a run's outcome does to the record.
 */

export const READ_ONLY = 'This list is read-only.';
export const GONE = 'The task no longer exists.';
export const UID_TAKEN = 'The target list already has a task with the same identity.';

export const queuedResult = (): MoveResult => ({ moved: [], remaining: [], placement: 'queued' });

const unheld = ({ held: _held, ...record }: TransferRecord): TransferRecord => record;

/** What the queue needs from the runner that owns it. */
export interface QueueRunner {
  /** Runs after the moves before it (moves, queue runs and resolutions never overlap). */
  serial<T>(task: () => Promise<T>): Promise<T>;
  moveTask(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveResult>;
  /** Runs the queued move with both lists held; it reads them first. */
  run(record: TransferRecord): Promise<void>;
  /** The move's message for the user; returns the refused result. */
  refuse(message: string): MoveResult;
}

export interface TransferQueueOptions {
  records: TransferRecords;
  host: TransferHost;
  conflicts?: ConflictCenter;
  connectivity?: Connectivity;
  log: (message: string) => void;
  runner: QueueRunner;
}

export class TransferQueue {
  /** Queued moves by record key. */
  private readonly queue = new Map<string, TransferRecord>();
  /** Resolver registrations of queued moves, by record key. */
  private readonly resolvers = new Map<string, () => void>();
  private seq = 0;
  private hydrating?: Promise<void>;
  /** The queued move `runAll` just ran stopped offline or on server trouble: the rest of the queue waits too. */
  stopped = false;

  constructor(private readonly options: TransferQueueOptions) {}

  get size(): number {
    return this.queue.size;
  }

  private get host(): TransferHost {
    return this.options.host;
  }

  /**
   * Loads the queued moves and locks their subtrees (once; again after a failure). Conflicts of
   * transfers no longer queued are dropped; a move held on a conflict that is gone is held no more
   * (the next run looks again).
   */
  hydrate(): Promise<void> {
    this.hydrating ??= this.load().catch((err) => {
      this.hydrating = undefined;
      throw err;
    });
    return this.hydrating;
  }

  private async load(): Promise<void> {
    for (const record of await this.options.records.all()) {
      if (record.state !== 'queued' || this.queue.has(keyOf(record))) continue;
      this.seq = Math.max(this.seq, record.seq ?? 0);
      this.enter(record);
    }
    const conflicts = this.options.conflicts;
    if (!conflicts) return;
    for (const record of [...this.queue.values()]) {
      if (record.held && !conflicts.has(conflictId(ownerOf(record), record.rootUid, record.held.kind))) {
        await this.keep(unheld(record));
      }
    }
    const live = new Set([...this.queue.values()].map((r) => ownerKey(ownerOf(r))));
    for (const { owner } of conflicts.getSnapshot().conflicts) {
      if (owner.kind === 'transfer' && !live.has(ownerKey(owner))) await conflicts.dropOwner(owner);
    }
  }

  /**
   * Runs the queued moves in the order they were made. Moves held on a conflict wait for it; a
   * move that stops offline or on server trouble stays queued, and so does the rest of the queue.
   * Never rejects.
   */
  runAll(): Promise<void> {
    return this.options.runner
      .serial(async () => {
        if (this.options.connectivity?.online === false) return;
        const order = [...this.queue.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
        for (const record of order) {
          if (this.queue.get(keyOf(record)) !== record || record.held) continue;
          this.stopped = false;
          try {
            await this.runOne(record);
          } catch (err) {
            this.options.log(`queued move failed: ${errorCategory(err)}`);
          }
          if (this.stopped) break;
        }
      })
      .catch((err) => this.options.log(`queued moves failed: ${errorCategory(err)}`));
  }

  /**
   * A list is gone for good: queued moves from or to it are dropped (their subtrees unlocked), and
   * so are its other records. Runs after the moves already asked for.
   */
  forget(url: string): Promise<void> {
    return this.options.runner.serial(async () => {
      for (const record of [...this.queue.values()]) {
        if (record.from === url || record.to === url) await this.drop(record, { unlock: record.from !== url });
      }
      for (const record of await this.options.records.all()) {
        if (record.from === url || record.to === url) await this.options.records.remove(record.from, record.rootUid, record.to);
      }
    });
  }

  /** A list moved to another URL (its create got another slug): its records follow it. */
  remap(from: string, to: string): Promise<void> {
    return this.options.runner.serial(async () => {
      const moved = (r: TransferRecord): TransferRecord => ({
        ...r,
        from: r.from === from ? to : r.from,
        to: r.to === from ? to : r.to,
      });
      for (const record of [...this.queue.values()]) {
        if (record.from !== from && record.to !== from) continue;
        // Its conflicts go with the old owner id: a held move is held no more (the next run looks again).
        const next = unheld(moved(record));
        await this.options.records.write(next, record);
        await this.leave(record, { unlock: false });
        this.enter(next);
      }
      for (const record of await this.options.records.all()) {
        if (record.state === 'running' && (record.from === from || record.to === from)) {
          await this.options.records.write(moved(record), record);
        }
      }
    });
  }

  /** The queued move of this task that leaves or comes to the list. */
  find(listUrl: string, uid: string): TransferRecord | undefined {
    return [...this.queue.values()].find((r) => r.rootUid === uid && (r.from === listUrl || r.to === listUrl));
  }

  /** Queued moves (held ones too) take tasks out of the list. */
  isSource(url: string): boolean {
    return [...this.queue.values()].some((r) => r.from === url);
  }

  /** The task is part of a queued move: locked in its source, or shown moving into this list. */
  isLocked(listUrl: string, uid: string): boolean {
    if (this.queue.size === 0) return false;
    if (this.host.list(listUrl).controller.isMoving(uid)) return true;
    return [...this.queue.values()].some((r) => r.to === listUrl && this.host.list(r.from).controller.isMoving(uid));
  }

  /** A new queued move (made offline): last in the queue. */
  async add(record: Omit<TransferRecord, 'state' | 'seq'>): Promise<MoveResult> {
    await this.keep({ ...record, state: 'queued', seq: ++this.seq });
    return queuedResult();
  }

  /** Moving a queued task again: to its source cancels the move, to another list retargets it. */
  async retarget(record: TransferRecord, toListUrl: string): Promise<MoveResult> {
    if (toListUrl === record.to) return queuedResult();
    if (toListUrl === record.from) {
      await this.drop(record);
      return { moved: [], remaining: [], placement: 'done' };
    }
    const target = this.host.list(toListUrl).controller.getSnapshot();
    if (target.readOnly) return this.options.runner.refuse(READ_ONLY);
    if (record.uids.some((u) => target.ui.tasks[u])) return this.options.runner.refuse(UID_TAKEN);
    await this.keep({ ...record, to: toListUrl, held: undefined }, record);
    return queuedResult();
  }

  /** One queued move, as `move` runs it, after reading both lists. */
  private async runOne(record: TransferRecord): Promise<void> {
    // A list created offline gets its server copy first; a list gone in the cloud is recreated or
    // forgotten. A source waiting to be deleted lets the move out first (never a target: its
    // delete would take the task along).
    const from = this.host.ready(record.from) || this.host.leaving(record.from);
    if (!from || !this.host.ready(record.to)) return;
    const source = this.host.list(record.from);
    const target = this.host.list(record.to);
    if (source.controller.getSnapshot().readOnly || target.controller.getSnapshot().readOnly) {
      await this.drop(record);
      this.options.runner.refuse(READ_ONLY);
      return;
    }
    // Restore with My Edits (#22) takes the subtree as it was before the cloud deleted it.
    const now = source.controller.getSnapshot().ui.tasks;
    if (now[record.rootUid]) {
      record.tasks = [record.rootUid, ...descendantsOf(now, record.rootUid)].map((u) => now[u]);
    }
    // The cloud may have changed, moved or deleted the subtree meanwhile: read both first.
    for (const list of [source, target]) list.reread = true;
    await this.options.runner.run(record);
  }

  /**
   * Offline (or a queued move on server trouble) part-way: what is left waits in the queue (nothing
   * is read again now; both lists are read before the queue runs). The subtree still in the source
   * stays locked, and the rest of the queue waits too.
   */
  async requeue(
    lists: readonly TransferList[],
    error: unknown,
    record: TransferRecord,
    before: TaskMap,
    moved: string[]
  ): Promise<MoveResult> {
    for (const list of lists) {
      list.reread = true;
      list.loadedCtag = undefined;
    }
    this.host.noteError(error);
    this.stopped = true;
    const tasks = record.tasks ?? record.uids.flatMap((u) => (before[u] ? [before[u]] : []));
    await this.keep({ ...record, state: 'queued', seq: record.seq ?? ++this.seq, tasks });
    this.options.log(`move: ${moved.length} of ${record.uids.length} moved, queued (${errorCategory(error)})`);
    return { moved, remaining: [], placement: 'queued' };
  }

  /**
   * The queued task is in neither list after reading them (#22): the cloud moved it to another
   * list (`moveClash`: move it to my target, or keep it where the cloud put it) or deleted it
   * (`editedDeleted`: restore it in the target, or accept the deletion). The move waits for the
   * choice. The conflict is stored before the record that holds the move.
   */
  async hold(record: TransferRecord): Promise<MoveResult> {
    const conflicts = this.options.conflicts;
    if (!conflicts) {
      await this.drop(record);
      return this.options.runner.refuse(GONE);
    }
    const uid = record.rootUid;
    const owner = ownerOf(record);
    const elsewhere = await this.host.locate(uid, [record.from, record.to]);
    if (elsewhere === undefined) {
      // Another list could not be read: the task may be there. The next run asks again.
      this.options.log('move: waiting, a list could not be read');
      return queuedResult();
    }
    if (!elsewhere && record.askedInList) {
      // Its source list asked already (its own editedDeleted) and the deletion was accepted there.
      await this.drop(record);
      this.options.log('move: dropped, the deletion was accepted in its list');
      return { moved: [], remaining: [], placement: 'none' };
    }
    const title =
      (elsewhere && this.host.list(elsewhere).controller.serverEntry(uid)?.task.title) ||
      record.tasks?.find((t) => t.uid === uid)?.title ||
      '';
    if (elsewhere) {
      await conflicts.record({
        id: conflictId(owner, uid, 'moveClash'),
        owner,
        object: { type: 'task', key: uid, title, where: this.host.listName(elsewhere) },
        kind: 'moveClash',
        options: [
          { id: 'mine', label: `Move to ${this.host.listName(record.to)}` },
          { id: 'cloud', label: `Keep in ${this.host.listName(elsewhere)}` },
        ],
      });
    } else {
      await conflicts.record({
        id: conflictId(owner, uid, 'editedDeleted'),
        owner,
        object: { type: 'task', key: uid, title, where: this.host.listName(record.to) },
        kind: 'editedDeleted',
        options: [
          { id: 'restore', label: 'Restore with My Edits' },
          { id: 'accept', label: 'Accept Deletion' },
        ],
      });
    }
    const held: TransferRecord['held'] = elsewhere ? { kind: 'moveClash', list: elsewhere } : { kind: 'editedDeleted' };
    await this.keep({ ...record, held });
    this.options.log(`move: held on ${held.kind}`);
    return queuedResult();
  }

  /** The queued move goes on as a move started online: moving the task again finishes it. */
  async unqueue(queued: TransferRecord, running: TransferRecord): Promise<void> {
    const { seq: _seq, tasks: _tasks, held: _held, askedInList: _asked, ...rest } = running;
    await this.options.records.write({ ...rest, state: 'running' });
    await this.leave(queued);
  }

  /** The queued move is over: its record is removed, then it leaves the queue. */
  async drop(record: TransferRecord, options?: { unlock?: boolean }) {
    await this.options.records.remove(record.from, record.rootUid, record.to);
    await this.leave(record, options);
  }

  /** Stores the queued record, then it joins (or stays in) the queue. */
  async keep(record: TransferRecord, replaces?: TransferRecord) {
    await this.options.records.write(record, replaces);
    if (replaces && keyOf(replaces) !== keyOf(record)) await this.leave(replaces, { unlock: false });
    this.enter(record);
  }

  /** The record joins the queue in memory: its subtree is locked and its conflicts are routed here. */
  private enter(record: TransferRecord) {
    const key = keyOf(record);
    this.queue.set(key, record);
    this.host.list(record.from).controller.lockMoving(record.uids, record.to);
    const conflicts = this.options.conflicts;
    if (conflicts && !this.resolvers.has(key)) {
      this.resolvers.set(key, conflicts.register(ownerKey(ownerOf(record)), (c, r) => this.resolve(key, c, r)));
    }
  }

  /** The record leaves the queue in memory (and its conflicts); `unlock`: its subtree is editable again. */
  private async leave(record: TransferRecord, { unlock = true } = {}) {
    const key = keyOf(record);
    const current = this.queue.get(key); // a run may have replanned it (#23)
    this.queue.delete(key);
    this.resolvers.get(key)?.();
    this.resolvers.delete(key);
    if (unlock) this.host.list(record.from).controller.unlockMoving([...record.uids, ...(current?.uids ?? [])]);
    await this.options.conflicts?.dropOwner(ownerOf(record));
  }

  /** Applies the choice on a held queued move. Mine: move it to my target, or restore it there. */
  private async resolve(key: string, _conflict: Conflict, resolution: Resolution): Promise<void> {
    const next = await this.options.runner.serial(async () => {
      const record = this.queue.get(key);
      if (!record?.held || resolution.kind !== 'option') return undefined;
      if (record.held.kind === 'editedDeleted' && resolution.option === 'restore') this.restore(record);
      await this.drop(record);
      if (record.held.kind !== 'moveClash' || resolution.option !== 'mine') return undefined;
      return { from: record.held.list, uid: record.rootUid, to: record.to };
    });
    // An ordinary move from where the cloud put it (queued again when offline).
    if (next) await this.options.runner.moveTask(next.from, next.uid, next.to);
  }

  /** Restore with My Edits: the subtree's tasks that are gone are created again at the end of the target. */
  private restore(record: TransferRecord) {
    const target = this.host.list(record.to).controller;
    const source = this.host.list(record.from).controller.getSnapshot().ui.tasks;
    const current = target.getSnapshot().ui.tasks;
    const missing = (record.tasks ?? []).filter((t) => !current[t.uid] && !source[t.uid]);
    if (missing.length === 0) return;
    let tasks: TaskMap = { ...current };
    for (const task of missing) tasks = { ...tasks, [task.uid]: task };
    if (tasks[record.rootUid] && missing.some((t) => t.uid === record.rootUid)) {
      tasks = reparent(tasks, record.rootUid, undefined, Number.MAX_SAFE_INTEGER);
    }
    if (!target.dispatch({ type: 'setTasks', tasks })) {
      throw new Error(target.getSnapshot().notice ?? 'The reminder could not be restored.');
    }
  }
}
