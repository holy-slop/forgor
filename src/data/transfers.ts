import { compareSiblings, descendantsOf, type TaskMap } from '../model';
import type { TodoObject, TodoStore } from './caldav';
import { ConflictError } from './errors';
import { errorCategory, errorText, isTransient } from './errorText';
import type { KeyValueStore } from './local';
import { STILL_MOVING } from './movingLocks';
import { runInSession, type WriteSession } from './session';
import type { ConflictCenter } from './sync/conflicts';
import type { Connectivity } from './sync/connectivity';
import { READ_ONLY_LIST } from './sync/messages';
import type { SyncStore } from './sync/store';
import type { TaskListController, TransferLease } from './taskListController';
import { GONE, queuedResult, TransferQueue, UID_TAKEN } from './transferQueue';
import { TransferRecords, type TransferRecord } from './transferRecords';

export { transferId, transferKey, type TransferRecord } from './transferRecords';

/**
 * Moves between lists (WebDAV MOVE), for the account store. Moves run one after another; both
 * lists are held for the whole move: edits to either are refused (`ControllerSnapshot.reserved`).
 *
 * A started move is recorded (`transfer/<id>`, transferRecords.ts) before its first MOVE, so a
 * move that stopped part-way, even in an earlier session, is finished by moving the task again.
 *
 * Queued moves (decision 9 in docs/conflicts.md; only with a `SyncStore`, which keeps them across
 * restarts; the queue is transferQueue.ts). A move made offline (connectivity says so, or a request
 * fails offline) resolves `placement: 'queued'` at once: its record gets state `queued`, and the
 * subtree still in the source list is locked there (`TaskListController.lockMoving`): views show it
 * at the end of the target, and edits, deletes and completion of it are refused. Moving the queued
 * task again retargets the record; moving it back to its source cancels it. `runQueued` (the
 * scheduler calls it after the lists' refresh and flush) runs the queue in FIFO order: it reserves
 * both lists (which sends the subtree's pending edits through the normal merge path, #21), reads
 * both, then MOVEs and places the task as it is at run time (#23). A task the cloud moved to the
 * same target merges; one the cloud moved elsewhere or deleted holds the record on a `moveClash` or
 * `editedDeleted` conflict (#22, owner `{ kind: 'transfer', id }`), unless its source list asked
 * about it first. A failure that may pass (offline, sign-in, server trouble) keeps the move queued
 * (held after 5 such runs); a refusal ends it as an online move ends (a notice; move the task again
 * to finish), or holds it while its source list waits to be deleted. A list that
 * is forgotten drops the queued moves from or to it; a list remapped to another URL takes them
 * along; a list deleted here waits for the moves that leave it (`isSource`).
 */

export interface MoveResult {
  /** UIDs this call put into the target list (confirmed by the server), parents before children. */
  moved: string[];
  /** UIDs of the subtree still in the source list: move the task again to finish. */
  remaining: string[];
  /**
   * The task as the last top-level task of the target list: `done` (confirmed by the server),
   * `pending` (the task reached the target but is not placed yet: move it again), `none` (the task
   * did not reach the target, or the move was refused), `unverified` (root response and recovery
   * unavailable), or `queued` (offline: the move waits in the queue; see `runQueued`).
   */
  placement: 'done' | 'pending' | 'none' | 'unverified' | 'queued';
  /**
   * Why the move was refused or did not finish (display text). `uid`: the task whose MOVE failed.
   * Absent when everything moved and the task was placed.
   */
  failed?: { uid?: string; message: string };
}

/** A list as a move sees it: its controller and the host's read bookkeeping for it. */
export interface TransferList {
  readonly controller: TaskListController;
  /** A move could not read the list after a failure: it is read before the next move. */
  reread: boolean;
  /** ctag of the listing that preceded the last successful load (cleared when a move's read fails). */
  loadedCtag?: string;
  /** The controller's last failure (a move checks it after placing the task). */
  lastError?: unknown;
}

/** What a `TransferRunner` needs from the account store that runs it. */
export interface TransferHost {
  /** The list's entry (created on first use). */
  list(url: string): TransferList;
  /** Classifies a failure into the account-level flags; returns its display text. */
  noteError(err: unknown): string;
  /** A move started (true) or ended (false). */
  setMoving(moving: boolean): void;
  /** The move's message for the user; undefined clears it. */
  setNotice(notice: string | undefined): void;
  /**
   * A queued move to or from the list can run: it has a server copy (a list created offline gets
   * one when its create is sent) and is shown (one gone in the cloud is recreated or forgotten).
   */
  ready(url: string): boolean;
  /**
   * The list waits to be deleted and has a server copy: queued moves out of it still run (its
   * delete waits for them, `isSource`), with its tasks writable for them.
   */
  leaving(url: string): boolean;
  /** Keep List: the list's queued delete is cancelled (it shows again). */
  keepList(url: string): void;
  /** The list's display name (for conflicts). */
  listName(url: string): string;
  /**
   * Where the cloud put the task: a list other than these whose server copy has it (lists not read
   * yet, or whose last read failed, are read first). `null`: no list has it. `undefined`: a list
   * could not be read, so it can't be told yet.
   */
  locate(uid: string, except: readonly string[]): Promise<string | null | undefined>;
}

export interface TransferRunnerOptions {
  todos: Pick<TodoStore, 'moveTodo' | 'getTodo'>;
  session?: WriteSession;
  /** Account-scoped storage: legacy `transfer.v1.*` records, and the records when there is no `records`. */
  local: KeyValueStore;
  /** Where transfer records live (`transfer/<id>`). Moves made offline are queued only with one. */
  records?: SyncStore;
  /** Records the conflicts of queued moves and routes their resolutions here. */
  conflicts?: ConflictCenter;
  /** Offline (`online === false`): a move is queued without trying. */
  connectivity?: Connectivity;
  /** Never receives task contents, credentials, URLs or raw error messages. */
  log?: (message: string) => void;
  host: TransferHost;
}

const UNSAVED = 'Changes to this task are not saved yet. Try again.';

/** A list held by a move. */
interface Held {
  list: TransferList;
  lease: TransferLease;
}

const isOffline = (err: unknown) => errorCategory(err) === 'offline';

export class TransferRunner {
  private moves: Promise<unknown> = Promise.resolve();
  /** Moves asked for and not finished (part of the account's pending count). */
  private running = 0;
  /** The placement write of the running move (already counted in its list's pending writes). */
  private placing?: { controller: TaskListController; uid: string };
  private readonly records: TransferRecords;
  private readonly host: TransferHost;
  /** Moves made offline (transferQueue.ts). */
  private readonly queue: TransferQueue;

  constructor(private readonly options: TransferRunnerOptions) {
    this.records = new TransferRecords(options.local, (m) => this.log(m), options.records);
    this.host = options.host;
    this.queue = new TransferQueue({
      records: this.records,
      host: options.host,
      conflicts: options.conflicts,
      connectivity: options.connectivity,
      log: (m) => this.log(m),
      runner: {
        serial: (task) => this.serial(task),
        moveTask: (from, uid, to) => this.moveTask(from, uid, to),
        run: (record) => this.runQueuedMove(record),
        refuse: (message) => this.refuse(message),
      },
    });
  }

  /** Moves are queued offline only where the queue survives a restart. */
  private get queueing(): boolean {
    return this.options.records !== undefined;
  }

  /** A queued move with this conflict owner id (`{ kind: 'transfer', id }`): it counts in `pendingCount`. */
  holds(id: string): boolean {
    return this.queue.holds(id);
  }

  /** Moves asked for and not finished, and queued moves, minus a placement write its list already counts. */
  pendingCount(): number {
    const placement = this.placing;
    return this.running + this.queue.size - (placement?.controller.hasPendingWrite(placement.uid) ? 1 : 0);
  }

  /**
   * Loads the queued moves and locks their subtrees (once; again after a failure). Conflicts of
   * transfers no longer queued are dropped. Moves and `runQueued` wait for it.
   */
  hydrate(): Promise<void> {
    return this.queue.hydrate();
  }

  /** Runs after the moves before it (moves, queue runs and conflict resolutions never overlap). */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.moves.then(async () => {
      await this.hydrate();
      return task();
    });
    this.moves = run.catch(() => {});
    return run;
  }

  /**
   * Moves a task with all its subtasks to the end of another list's top level. Moves run one after
   * another.
   *
   * 1. Both lists are reserved: edits to either are refused from now on, the running read finishes
   *    and pending writes are saved (a write that fails refuses the move). Lists never loaded, or
   *    left unread by an earlier failed move, are read.
   * 2. The task moves first, then its descendants (pre-order); UIDs and RELATED-TO stay as they
   *    are, so the subtree stays intact. Objects whose ETag is unknown are fetched.
   * 3. The task is made top level and last in the target (one PUT) and checked against the
   *    server's answer.
   *
   * After any failure both lists are read again (a list that cannot be read is read before the
   * next move), the result says what really moved and a "Partially moved" notice is shown. Moving
   * the task again finishes the job: when the task is already in the target, the call moves the
   * rest of its subtree (under their moved parents, never promoted to top level) and places it.
   *
   * Offline (with a `SyncStore`) the move is queued instead (`placement: 'queued'`). A queued task
   * moved again goes to the new list instead, or stays where it is when moved back to its source.
   */
  moveTask(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveResult> {
    this.running++;
    return this.serial(() => this.move(fromListUrl, uid, toListUrl)).finally(() => {
      this.placing = undefined;
      this.running--;
    });
  }

  /**
   * Runs the queued moves in the order they were made (the scheduler calls it after every list's
   * refresh and flush). Moves held on a conflict wait for it; a move that stops offline stays
   * queued, and so does the rest of the queue. Never rejects: failures are logged.
   */
  runQueued(): Promise<void> {
    return this.queue.runAll();
  }

  /** See `TransferQueue.stalled`. */
  stalled(): boolean {
    return this.queue.stalled();
  }

  /**
   * A list is gone for good: queued moves from or to it are dropped (their subtrees unlocked), and
   * so are its other records. Runs after the moves already asked for.
   */
  forget(url: string): Promise<void> {
    return this.queue.forget(url);
  }

  /** A list moved to another URL (its create got another slug): its records follow it. */
  remap(from: string, to: string): Promise<void> {
    return this.queue.remap(from, to);
  }

  /**
   * Queued moves (held ones too) take tasks out of the list: its delete waits for them. Until the
   * stored queue was read, every list counts (without a `SyncStore` nothing is ever queued).
   */
  isSource(url: string): boolean {
    return this.queueing && this.queue.isSource(url);
  }

  private log(message: string) {
    this.options.log?.(message);
  }

  private refuse(message: string): MoveResult {
    this.host.setNotice(message);
    return { moved: [], remaining: [], placement: 'none', failed: { message } };
  }

  private async move(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveResult> {
    if (fromListUrl === toListUrl) return { moved: [], remaining: [], placement: 'none' };
    const queued = this.queue.find(fromListUrl, uid);
    if (queued) return queued.url === undefined && !queued.held ? this.queue.retarget(queued, toListUrl) : this.refuse(STILL_MOVING);
    if (this.queue.isLocked(fromListUrl, uid)) return this.refuse(STILL_MOVING);

    const source = this.host.list(fromListUrl);
    const target = this.host.list(toListUrl);
    if (source.controller.getSnapshot().readOnly || target.controller.getSnapshot().readOnly) {
      return this.refuse(READ_ONLY_LIST);
    }
    if (this.queueing && this.options.connectivity?.online === false) return this.enqueue(source, uid, target, toListUrl);
    return this.holding(source, target, (src, dst) => this.transfer(src, uid, dst, toListUrl));
  }

  /** Reserves both lists for the move (`moving` meanwhile) and ends both leases after it. */
  private async holding<T>(source: TransferList, target: TransferList, run: (source: Held, target: Held) => Promise<T>): Promise<T> {
    this.host.setMoving(true);
    const [src, dst] = await Promise.allSettled([source.controller.reserve(), target.controller.reserve()]);
    try {
      if (src.status === 'rejected') throw src.reason;
      if (dst.status === 'rejected') throw dst.reason;
      return await run({ list: source, lease: src.value }, { list: target, lease: dst.value });
    } finally {
      try {
        if (src.status === 'fulfilled') src.value.end();
      } finally {
        try {
          if (dst.status === 'fulfilled') dst.value.end();
        } finally {
          this.host.setMoving(false);
        }
      }
    }
  }

  /** Queues the move without a request (offline): the planned subtree is locked in the source. */
  private async enqueue(source: TransferList, uid: string, target: TransferList, toListUrl: string): Promise<MoveResult> {
    const src = source.controller;
    const dst = target.controller;
    const from = src.listUrl;
    const prior = await this.records.read(from, uid, toListUrl);
    const sourceTasks = src.getSnapshot().ui.tasks;
    const targetTasks = dst.getSnapshot().ui.tasks;
    const plan = planMove(sourceTasks, targetTasks, uid);
    if (!plan || (plan.resumed && !prior)) return this.refuse(GONE);
    // Rows still being typed (empty title, never created on the server) are not moved.
    const uids = plan.uids.filter((u) => src.serverEntry(u) || sourceTasks[u].title.trim() !== '');
    if (!plan.resumed && !uids.includes(uid)) return this.refuse(UNSAVED);
    if (uids.some((u) => targetTasks[u])) return this.refuse(UID_TAKEN);
    const root = sourceTasks[uid] ?? targetTasks[uid];
    const tasks = [root, ...uids.filter((u) => u !== uid).map((u) => sourceTasks[u])];
    return this.queue.add({ from, to: toListUrl, rootUid: uid, uids, url: prior?.url, tasks });
  }

  /**
   * The move stops and waits in the queue: offline, or (a queued move) on any failure that may
   * pass, such as server trouble (`isTransient`). Refusals end a queued move as they end any move.
   */
  private waits(error: unknown, queued?: TransferRecord): boolean {
    return this.queueing && (isOffline(error) || (queued !== undefined && isTransient(error)));
  }

  /** A queued move run by the queue: both lists held, read first. */
  private async runQueuedMove(record: TransferRecord): Promise<void> {
    const source = this.host.list(record.from);
    const target = this.host.list(record.to);
    await this.holding(source, target, (src, dst) => this.transfer(src, record.rootUid, dst, record.to, record));
  }

  // -- moving ------------------------------------------------------------------------------------

  /**
   * Moves the task between the held lists. `queued`: the queued move `runQueued` runs (it stays
   * queued offline, takes the subtree as it is now, and is held on a conflict when the task left
   * both lists).
   */
  private async transfer(
    source: Held,
    uid: string,
    target: Held,
    toListUrl: string,
    queued?: TransferRecord
  ): Promise<MoveResult> {
    const both = [source, target];
    const src = source.list.controller;
    const dst = target.list.controller;
    const from = src.listUrl;
    const unread = both.filter((h) => h.list.reread || !h.list.controller.getSnapshot().loadedOnce);
    const readFailures = await this.readAgain(unread);
    if (readFailures.length > 0) {
      // A queued move is retried by the next run (the rest of the queue waits too).
      if (queued) return this.queue.requeue([], readFailures[0], queued, {}, []);
      if (this.queueing && isOffline(readFailures[0])) return this.enqueue(source.list, uid, target.list, toListUrl);
      return this.refuse(errorText(readFailures[0]));
    }

    const sourceTasks = src.getSnapshot().ui.tasks;
    const prior = queued ?? (await this.records.read(from, uid, toListUrl));
    let rootUrl = prior?.url;
    const matchesTransfer = () => {
      const destination = dst.serverEntry(uid);
      return !!destination && (!rootUrl || destination.url === rootUrl);
    };
    const plan = planMove(sourceTasks, dst.getSnapshot().ui.tasks, uid);
    if (queued && !plan) return this.queue.hold(queued);
    if (!plan || (plan.resumed && (!prior || !matchesTransfer()))) {
      if (queued) return this.queue.refused(queued, GONE);
      if (prior) await this.records.remove(from, uid, toListUrl);
      return this.refuse(GONE);
    }
    // A queued move takes the subtree as it is now (#23).
    const savedPlan = plan.resumed && !queued ? prior?.uids : undefined;
    if (savedPlan) {
      // Only resume the planned subtree. Do not silently finish if a member disappeared.
      const linked = new Set(plan.uids);
      if (savedPlan.some((u) => !linked.has(u) && !dst.serverEntry(u))) {
        return this.refuse('Partially moved: an expected task could not be found.');
      }
      plan.uids = savedPlan.filter((u) => linked.has(u));
    }
    // Rows still being typed (empty title, never created on the server) are not moved.
    const isDraft = (u: string) => !src.serverEntry(u) && sourceTasks[u].title.trim() === '';
    const toMove = plan.uids.filter((u) => !isDraft(u));
    const drafts = plan.uids.filter(isDraft);
    const unsaved = (!plan.resumed && !toMove.includes(uid)) || toMove.some((u) => src.isDirty(u) || !src.serverEntry(u));
    // A queued move waits for its edits to be saved (a failed write, or one held on a conflict).
    if (unsaved) {
      if (!queued) return this.refuse(UNSAVED);
      // Its list asks about the root first (#22): a deletion accepted there ends the move quietly.
      if (src.isHeld(uid) && !queued.askedInList) await this.queue.keep({ ...queued, askedInList: true });
      return queuedResult();
    }
    if (toMove.some((u) => dst.getSnapshot().ui.tasks[u])) return queued ? this.queue.refused(queued, UID_TAKEN) : this.refuse(UID_TAKEN);

    // Record intent before the first MOVE. Its reply can be lost even after the server commits.
    const uids = savedPlan ?? toMove;
    const record = (url?: string): TransferRecord =>
      queued ? { ...queued, uids, url, askedInList: undefined } : { from, to: toListUrl, rootUid: uid, uids, url, state: 'running' };
    if (plan.resumed) rootUrl = dst.serverEntry(uid)!.url;
    else {
      rootUrl = undefined;
      if (queued) await this.queue.keep(record());
      else await this.records.write(record());
    }

    // MOVE, parents first. Stops at the first failure.
    const { session, todos } = this.options;
    let failure: { uid?: string; error: unknown } | undefined;
    const confirmed: string[] = [];
    const arrived: TodoObject[] = [];
    for (const u of toMove) {
      const entry = src.serverEntry(u)!;
      try {
        const res = await runInSession(session, () => todos.moveTodo(entry, toListUrl));
        if (u === uid) rootUrl = res.url;
        confirmed.push(u);
        arrived.push({ url: res.url, etag: res.etag ?? '', ics: entry.ics });
      } catch (error) {
        failure = { uid: u, error };
        break;
      }
    }
    // A MOVE response has no ETag header; when none was known, take the object as the server has
    // it. After a failure the lists are read again instead.
    const adopted: TodoObject[] = [];
    for (const obj of arrived) {
      if (obj.etag) adopted.push(obj);
      else if (!failure) {
        try {
          const fetched = await runInSession(session, () => todos.getTodo(obj.url));
          if (!fetched) throw new ConflictError();
          adopted.push(fetched);
        } catch (error) {
          failure = { error };
        }
      }
    }
    source.lease.release(confirmed.length === toMove.length ? [...confirmed, ...drafts] : confirmed);
    target.lease.adopt(adopted);
    if (failure && this.waits(failure.error, queued)) {
      return this.queue.requeue([source.list, target.list], failure.error, record(rootUrl), sourceTasks, confirmed);
    }

    let reason = failure ? this.host.noteError(failure.error) : undefined;
    let moved = confirmed;
    let remaining = toMove.filter((u) => !confirmed.includes(u));
    const recovered = failure && (await this.readAgain(both)).length === 0;
    const unverified = failure?.uid === uid && !recovered;
    if (unverified) remaining = remaining.filter((u) => u !== uid);
    if (recovered) {
      // Both lists as the server has them now: a lost MOVE response shows up here.
      const inSource = src.getSnapshot().ui.tasks;
      const inTarget = dst.getSnapshot().ui.tasks;
      moved = toMove.filter((u) => inTarget[u] && !inSource[u]);
      if (failure?.uid === uid) {
        if (!inSource[uid] && matchesTransfer()) {
          rootUrl = dst.serverEntry(uid)!.url;
        } else {
          moved = [];
        }
      }
      remaining = toMove.filter((u) => inSource[u]);
    }

    const rootArrived = plan.resumed || moved.includes(uid);
    let placement: MoveResult['placement'] = unverified ? 'unverified' : rootArrived ? 'pending' : 'none';
    if (rootArrived && moved.length === toMove.length && matchesTransfer() && !target.list.reread) {
      target.list.lastError = undefined;
      // Placement is the last step of this move, already counted in the dirty queue.
      this.placing = { controller: dst, uid };
      const placed = target.lease.placeAtEnd(uid);
      await target.lease.flush();
      const srv = dst.serverEntry(uid);
      if (
        placed &&
        !dst.isDirty(uid) &&
        srv !== undefined &&
        srv.task.parentUid === undefined &&
        srv.task.sortOrder === placed.sortOrder
      ) {
        placement = 'done';
      } else {
        // Offline, a missing ETag whose GET failed, or (no failure reported) a 412 the controller
        // could not merge (deleted elsewhere, held on a conflict, or the server's version taken).
        // Everything moved, so this is the failure to report (an earlier one was recovered from).
        const error = target.list.lastError ?? new ConflictError();
        if (this.waits(error, queued)) return this.queue.requeue([source.list, target.list], error, record(rootUrl), sourceTasks, moved);
        reason = errorText(error); // already classified through the controller's onError
        failure = { error };
        await this.readAgain(both);
      }
    }

    if (!unverified && !target.list.reread && !matchesTransfer()) {
      placement = 'none';
    }
    const message = reason ?? errorText(new ConflictError());
    const leftBehind = remaining.length > 0 || placement === 'unverified';
    if (queued && placement !== 'done' && leftBehind && this.host.leaving(queued.from)) {
      // Refused while its source waits to be deleted: held, so the delete can't take the rest along.
      this.log(`move: ${moved.length} of ${toMove.length} moved, refused while its list waits to be deleted`);
      return this.queue.refused(record(rootUrl ?? queued.url), message);
    }
    if (queued) {
      // Over as a queued move: done, refused, or (part-way) finished by moving the task again.
      if (placement === 'done' || placement === 'none') await this.queue.drop(queued);
      else await this.queue.unqueue(queued, record(rootUrl ?? queued.url));
    } else if (placement === 'done' || placement === 'none') await this.records.remove(from, uid, toListUrl);
    else if (rootUrl) await this.records.write(record(rootUrl));
    this.log(
      `move: ${moved.length} of ${toMove.length} moved, ${remaining.length} left, placement ${placement}` +
        (failure ? ` (${errorCategory(failure.error)})` : '')
    );
    if (remaining.length === 0 && placement === 'done') {
      this.host.setNotice(undefined);
      return { moved, remaining, placement };
    }
    let notice = moveNotice({ moved: moved.length, total: toMove.length, remaining, resumed: plan.resumed, message });
    if (unverified) notice = `Partially moved: could not verify the transfer. ${message} Move the task again to check.`;
    else if (recovered && moved.length + remaining.length < toMove.length) {
      notice = `Partially moved: an expected task could not be found. ${message}`;
    }
    this.host.setNotice(notice);
    const failedUid = failure?.uid;
    return { moved, remaining, placement, failed: failedUid === undefined ? { message } : { uid: failedUid, message } };
  }

  /**
   * Reads the held lists (in parallel). A list that cannot be read is marked to be read before the
   * next move (and by the next refresh). Returns the failures.
   */
  private async readAgain(lists: readonly Held[]): Promise<unknown[]> {
    const { session } = this.options;
    const results = await Promise.allSettled(lists.map((h) => runInSession(session, () => h.lease.refresh())));
    const failures: unknown[] = [];
    results.forEach((r, i) => {
      const list = lists[i].list;
      if (r.status === 'fulfilled') {
        list.reread = false;
      } else {
        list.reread = true;
        list.loadedCtag = undefined;
        failures.push(r.reason);
      }
    });
    return failures;
  }
}

/**
 * What is left to move, parents before children. Normally the task and its subtree. When the task
 * is already in the target (an earlier move stopped part-way), the tasks still in the source whose
 * parent chain (through either list) leads to it, each with its subtree. Undefined: the task is in
 * neither list.
 */
export function planMove(source: TaskMap, target: TaskMap, uid: string): { uids: string[]; resumed: boolean } | undefined {
  if (source[uid]) return { uids: [uid, ...descendantsOf(source, uid)], resumed: false };
  if (!target[uid]) return undefined;
  const leadsToTask = (start: string | undefined) => {
    const seen = new Set<string>();
    for (let p = start; p !== undefined && !seen.has(p); p = (source[p] ?? target[p])?.parentUid) {
      if (p === uid) return true;
      seen.add(p);
    }
    return false;
  };
  const tops = Object.values(source)
    .filter((t) => !(t.parentUid && source[t.parentUid]) && leadsToTask(t.parentUid))
    .sort(compareSiblings);
  return { uids: tops.flatMap((t) => [t.uid, ...descendantsOf(source, t.uid)]), resumed: true };
}

function moveNotice(o: {
  moved: number;
  total: number;
  remaining: readonly string[];
  resumed: boolean;
  message: string;
}): string {
  const again = 'Move the task again to finish.';
  if (o.remaining.length === 0) return `Partially moved: the task is not at the end of the list yet. ${o.message} ${again}`;
  if (o.resumed) {
    const left = o.remaining.length === 1 ? '1 subtask is' : `${o.remaining.length} subtasks are`;
    return `Partially moved: ${left} still in the old list. ${o.message} ${again}`;
  }
  if (o.moved === 0) return `Could not move the task. ${o.message}`;
  return `Partially moved: ${o.moved} of ${o.total} tasks. ${o.message} ${again}`;
}
