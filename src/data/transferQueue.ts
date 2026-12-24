import { descendantsOf, reparent, type TaskMap } from '../model';
import { errorCategory } from './errorText';
import { conflictId, ownerKey, ResolutionRefused, type Conflict, type ConflictCenter, type ConflictOption, type Resolution } from './sync/conflicts';
import type { Connectivity } from './sync/connectivity';
import { READ_ONLY_LIST } from './sync/messages';
import { keyOf, ownerOf, type TransferHold, type TransferRecord, type TransferRecords } from './transferRecords';
import type { MoveResult, TransferHost, TransferList } from './transfers';

/**
 * The queue of moves made offline (decision 9, docs/conflicts.md), for the `TransferRunner`
 * (transfers.ts) that owns it. A queued record's subtree is locked in its source
 * (`TaskListController.lockMoving`) while it is in the queue; its conflicts (#22, owner `{ kind:
 * 'transfer', id }`) are routed here. The runner runs the moves themselves (`QueueRunner.run`); the
 * queue decides which run, when, and what a run's outcome does to the record.
 *
 * A move that stops on a failure that may pass waits for the next run, and so does the rest of
 * the queue; after `MAX_ATTEMPTS` such runs (not counting offline or sign-in) it is held like a
 * refusal (decision 10, docs/conflicts.md). A refused move ends, unless its source list waits to be
 * deleted: that delete would take the subtree along, so the move is held for the user
 * (`containerDeleteChanged`: Keep List or Delete Anyway). The source's delete waits while any move
 * leaves it (`isSource`), and every delete waits until the queue was loaded.
 */

export const GONE = 'The task no longer exists.';
export const UID_TAKEN = 'The target list already has a task with the same identity.';

export const queuedResult = (): MoveResult => ({ moved: [], remaining: [], placement: 'queued' });

const unheld = ({ held: _held, ...record }: TransferRecord): TransferRecord => record;
/** Held again for a fresh try: the failures so far no longer count. */
const retried = ({ held: _held, attempts: _attempts, ...record }: TransferRecord): TransferRecord => record;

/** Runs in a row that stopped on a failure that may pass before the move is held (decision 10, docs/conflicts.md). */
export const MAX_ATTEMPTS = 5;
/** Offline, signed out or cancelled the move just waits: those runs are not attempts. */
const counts = (error: unknown) => !['offline', 'auth', 'cancelled'].includes(errorCategory(error));
const UNKNOWN_PLACE = "Another list couldn't be read, so where the reminder is now isn't known.";
const option = (id: string, label: string): ConflictOption => ({ id, label });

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
  /** The queued move `runAll` just ran stopped on a failure that may pass: the rest of the queue waits too. */
  private stopped = false;
  /** The stored queue was read: until then every list delete waits (`isSource`). */
  private loaded = false;
  /** The last run stopped on a failure another try may get past (`stalled`). */
  private retryWanted = false;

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
    if (!conflicts) {
      this.loaded = true;
      return;
    }
    for (const record of [...this.queue.values()]) {
      if (record.held && !conflicts.has(conflictId(ownerOf(record), record.rootUid, record.held.kind))) {
        await this.keep(unheld(record));
      }
    }
    const live = new Set([...this.queue.values()].map((r) => ownerKey(ownerOf(r))));
    for (const { owner } of conflicts.getSnapshot().conflicts) {
      if (owner.kind === 'transfer' && !live.has(ownerKey(owner))) await conflicts.dropOwner(owner);
    }
    this.loaded = true;
  }

  /**
   * A queued move waits after a failure another try may get past (offline, server trouble): the
   * sync scheduler's backoff retries. Held moves (they wait for the user) and a paused sign-in are
   * not stalled; after `MAX_ATTEMPTS` counted runs the move is held.
   */
  stalled(): boolean {
    return this.retryWanted && [...this.queue.values()].some((r) => !r.held);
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
        this.retryWanted = false;
        const order = [...this.queue.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
        for (const record of order) {
          if (this.queue.get(keyOf(record)) !== record || record.held) continue;
          this.stopped = false;
          try {
            await this.runOne(record);
          } catch (err) {
            this.options.log(`queued move failed: ${errorCategory(err)}`);
            const current = this.queue.get(keyOf(record));
            if (current && !current.held) await this.requeue([], err, current, {}, []);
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

  /** A queued move (held ones too) whose conflicts have this owner id. */
  holds(id: string): boolean {
    const key = ownerKey({ kind: 'transfer', id });
    return [...this.queue.values()].some((r) => ownerKey(ownerOf(r)) === key);
  }

  /** Queued moves (held ones too) take tasks out of the list; also any list until the queue was read. */
  isSource(url: string): boolean {
    return !this.loaded || [...this.queue.values()].some((r) => r.from === url);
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
    if (target.readOnly) return this.options.runner.refuse(READ_ONLY_LIST);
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
      await this.refused(record, READ_ONLY_LIST);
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
   * The move stopped on a failure that may pass (offline, sign-in, server trouble; also part-way):
   * what is left waits in the queue (nothing is read again now; both lists are read before the
   * queue runs), and so does the rest of the queue. The subtree still in the source stays locked.
   * The reason is the move's notice (not offline or signed out); after `MAX_ATTEMPTS` runs it is
   * held instead (`refused`, with Try Again).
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
    const reason = this.host.noteError(error);
    const tasks = record.tasks ?? record.uids.flatMap((u) => (before[u] ? [before[u]] : []));
    this.options.log(`move: ${moved.length} of ${record.uids.length} moved, queued (${errorCategory(error)})`);
    const category = errorCategory(error);
    await this.tryLater({ ...record, state: 'queued', seq: record.seq ?? ++this.seq, tasks }, reason, counts(error),
      category !== 'auth' && category !== 'cancelled');
    return { moved, remaining: [], placement: 'queued' };
  }

  /**
   * The queued move waits for the next run, and so does the rest of the queue. `counted`: the run
   * is an attempt, with `reason` as the move's notice; the last one holds the move instead.
   */
  private async tryLater(record: TransferRecord, reason: string, counted: boolean, retry = counted): Promise<void> {
    this.stopped = true;
    const attempts = (record.attempts ?? 0) + (counted ? 1 : 0);
    const next: TransferRecord = { ...record, ...(attempts ? { attempts } : {}) };
    if (attempts >= MAX_ATTEMPTS) {
      await this.refused(next, `Could not move “${this.titleOf(record)}”. ${reason}`, { retry: true });
      return;
    }
    this.retryWanted ||= retry;
    await this.keep(next);
    if (counted) this.host.setNotice(`“${this.titleOf(record)}” is not moved yet. ${reason} It will be tried again.`);
  }

  /**
   * The queued move can't go on: the server refused it (`message`), or (`retry`) it kept failing.
   * While its source list waits to be deleted it is held on `containerDeleteChanged` (Keep List,
   * Delete Anyway; Try Again when it kept failing), so the delete can't take the subtree along.
   * Otherwise one that kept failing is held on `readOnly` (Try Again, Cancel Move) and a refused
   * one ends: the notice says why and the subtree stays in its list. Without conflicts it ends.
   */
  async refused(record: TransferRecord, message: string, { retry = false } = {}): Promise<MoveResult> {
    const leaving = this.host.leaving(record.from);
    if (this.options.conflicts && (leaving || retry)) {
      await this.holdOn(record, leaving ? { kind: 'containerDeleteChanged', ...(retry ? { retry } : {}) } : { kind: 'readOnly' });
      this.host.setNotice(message);
      return queuedResult();
    }
    await this.drop(record);
    return this.options.runner.refuse(message);
  }

  /**
   * The queued task is in neither list after reading them (#22): the cloud moved it to another
   * list (`moveClash`: move it to my target, or keep it where the cloud put it) or deleted it
   * (`editedDeleted`: restore it in the target, or accept the deletion). The move waits for the
   * choice. While another list could not be read it can't be told: the move waits for the next run.
   */
  async hold(record: TransferRecord): Promise<MoveResult> {
    if (!this.options.conflicts) {
      await this.drop(record);
      return this.options.runner.refuse(GONE);
    }
    const elsewhere = await this.host.locate(record.rootUid, [record.from, record.to]);
    if (elsewhere === undefined) {
      // Another list could not be read: the task may be there. The next run asks again.
      this.options.log('move: waiting, a list could not be read');
      await this.tryLater(record, UNKNOWN_PLACE, true);
      return queuedResult();
    }
    if (!elsewhere && record.askedInList) {
      // Its source list asked already (its own editedDeleted) and the deletion was accepted there.
      await this.drop(record);
      this.options.log('move: dropped, the deletion was accepted in its list');
      return { moved: [], remaining: [], placement: 'none' };
    }
    await this.holdOn(record, elsewhere ? { kind: 'moveClash', list: elsewhere } : { kind: 'editedDeleted' });
    return queuedResult();
  }

  /** Holds the move on its conflict: the conflict is stored before the record that holds the move. */
  private async holdOn(record: TransferRecord, held: TransferHold) {
    await this.options.conflicts!.record(this.conflictOf(record, held));
    await this.keep({ ...record, held });
    this.options.log(`move: held on ${held.kind}`);
  }

  private conflictOf(record: TransferRecord, held: TransferHold): Omit<Conflict, 'detectedAt'> {
    const uid = record.rootUid;
    const owner = ownerOf(record);
    const name = (url: string) => this.host.listName(url);
    const cloudTitle = held.kind === 'moveClash' ? this.host.list(held.list).controller.serverEntry(uid)?.task.title : undefined;
    const conflict = (where: string, options: ConflictOption[]) => ({
      id: conflictId(owner, uid, held.kind),
      owner,
      object: { type: 'task' as const, key: uid, title: cloudTitle || this.titleOf(record), where },
      kind: held.kind,
      options,
    });
    switch (held.kind) {
      case 'moveClash':
        return conflict(name(held.list), [option('mine', `Move to ${name(record.to)}`), option('cloud', `Keep in ${name(held.list)}`)]);
      case 'editedDeleted':
        return conflict(name(record.to), [option('restore', 'Restore with My Edits'), option('accept', 'Accept Deletion')]);
      case 'readOnly':
        return conflict(name(record.from), [option('retry', 'Try Again'), option('cancel', 'Cancel Move')]);
      case 'containerDeleteChanged':
        return conflict(name(record.from), [
          ...(held.retry ? [option('retry', 'Try Again')] : []),
          option('keep', 'Keep List'),
          option('delete', 'Delete Anyway'),
        ]);
    }
  }

  private titleOf(record: TransferRecord): string {
    const uid = record.rootUid;
    return record.tasks?.find((t) => t.uid === uid)?.title || this.host.list(record.from).controller.getSnapshot().ui.tasks[uid]?.title || '';
  }

  /** The queued move goes on as a move started online: moving the task again finishes it. */
  async unqueue(queued: TransferRecord, running: TransferRecord): Promise<void> {
    const { seq: _seq, tasks: _tasks, held: _held, askedInList: _asked, attempts: _attempts, ...rest } = running;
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

  /**
   * Applies the choice on a held queued move. Moved by the cloud: move it to my target, or keep it
   * there. Deleted by the cloud: restore it in the target, or accept. Refused or failing: Try Again
   * (queued again, a fresh count) or Cancel Move (it stays in its list). Its list waits to be
   * deleted: Keep List (the delete is cancelled and the subtree stays; part-way, moving the task
   * again finishes it) or Delete Anyway (the move is dropped and the delete goes out).
   */
  private async resolve(key: string, _conflict: Conflict, resolution: Resolution): Promise<void> {
    const next = await this.options.runner.serial(async () => {
      const record = this.queue.get(key);
      if (!record?.held || resolution.kind !== 'option') return undefined;
      const choice = resolution.option;
      const { held } = record;
      if (choice === 'retry' && (held.kind === 'readOnly' || held.kind === 'containerDeleteChanged')) {
        await this.keep(retried(record));
        return undefined;
      }
      if (held.kind === 'containerDeleteChanged' && choice === 'keep') {
        this.host.keepList(record.from);
        if (record.url) await this.unqueue(record, record);
        else await this.drop(record);
        await this.released(record.from);
        return undefined;
      }
      if (held.kind === 'editedDeleted' && choice === 'restore') this.restore(record);
      await this.drop(record);
      if (held.kind !== 'moveClash' || choice !== 'mine') return undefined;
      return { from: held.list, uid: record.rootUid, to: record.to };
    });
    // An ordinary move from where the cloud put it (queued again when offline).
    if (next) await this.options.runner.moveTask(next.from, next.uid, next.to);
  }

  /**
   * The list no longer waits to be deleted (Keep List): its other moves held on that question are
   * queued again, or (one that kept failing) asked about with Try Again / Cancel Move.
   */
  private async released(url: string) {
    for (const record of [...this.queue.values()]) {
      if (record.from !== url || record.held?.kind !== 'containerDeleteChanged') continue;
      await this.options.conflicts?.dropOwner(ownerOf(record));
      if (record.held.retry) await this.holdOn(record, { kind: 'readOnly' });
      else await this.keep(unheld(record));
    }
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
      throw new ResolutionRefused(target.getSnapshot().notice ?? 'The reminder could not be restored.');
    }
  }
}
