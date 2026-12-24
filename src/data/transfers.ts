import { compareSiblings, descendantsOf, reparent, type Task, type TaskMap } from '../model';
import type { TodoObject, TodoStore } from './caldav';
import { ConflictError } from './errors';
import { errorCategory, errorText } from './errorText';
import type { KeyValueStore } from './local';
import { STILL_MOVING } from './movingLocks';
import { runInSession, type WriteSession } from './session';
import { conflictId, ownerKey, type Conflict, type ConflictCenter, type ConflictOwner, type Resolution } from './sync/conflicts';
import type { Connectivity } from './sync/connectivity';
import type { SyncStore } from './sync/store';
import type { TaskListController, TransferLease } from './taskListController';

/**
 * Moves between lists (WebDAV MOVE), for the account store. Moves run one after another; both
 * lists are held for the whole move: edits to either are refused (`ControllerSnapshot.reserved`).
 *
 * A started move is recorded (`transfer/<id>` in the `SyncStore`) before its first MOVE, so a move
 * that stopped part-way, even in an earlier session, is finished by moving the task again. Without
 * a `SyncStore` the record stays in the account's key/value store (`transfer.v1.*`, where earlier
 * versions kept it); with one, such a record is moved into the `SyncStore` when first read. A
 * legacy record that can't be read is reported and dropped (the move then starts afresh).
 *
 * Queued moves (decision 9; only with a `SyncStore`, which keeps them across restarts). A move
 * made offline (connectivity says so, or a request fails offline) resolves `placement: 'queued'`
 * at once: its record gets state `queued`, and the subtree still in the source list is locked
 * there (`TaskListController.lockMoving`): views show it at the end of the target, and edits,
 * deletes and completion of it are refused. Moving the queued task again retargets the record;
 * moving it back to its source cancels it. `runQueued` (the scheduler calls it after the lists'
 * refresh and flush) runs the queue in FIFO order: it reserves both lists (which sends the
 * subtree's pending edits through the normal merge path, #21), reads both, then MOVEs and places
 * the task as it is at run time (#23). A task the cloud moved to the same target merges; one the
 * cloud moved elsewhere or deleted holds the record on a `moveClash` or `editedDeleted` conflict
 * (#22, owner `{ kind: 'transfer', id }`). Other failures end the queued move as an online move
 * ends (a notice; move the task again to finish). A list that is forgotten drops the queued moves
 * from or to it; a list remapped to another URL takes them along.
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
  /** The list's display name (for conflicts). */
  listName(url: string): string;
  /** A loaded list other than these whose server copy has the task (the cloud moved it there). */
  locate(uid: string, except: readonly string[]): string | undefined;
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

/** A started or queued move, stored until it is done or refused (`transfer/<id>`). */
export interface TransferRecord {
  from: string;
  to: string;
  rootUid: string;
  /** The planned subtree, parents before children (queued: the part locked in the source). */
  uids: string[];
  /** Where the root landed in the target, once known. */
  url?: string;
  /** `running`: finished by moving the task again. `queued`: made offline, run by `runQueued`. */
  state: 'running' | 'queued';
  /** Queued: position in the queue (FIFO). */
  seq?: number;
  /** Queued: the subtree's local copies, parents first (Restore with My Edits, #22). */
  tasks?: Task[];
  /** Queued and held on a conflict until it is resolved: the cloud moved the task (to `list`) or deleted it. */
  held?: { kind: 'moveClash'; list: string } | { kind: 'editedDeleted' };
}

const READ_ONLY = 'This list is read-only.';
const GONE = 'The task no longer exists.';
const UNSAVED = 'Changes to this task are not saved yet. Try again.';
const UID_TAKEN = 'The target list already has a task with the same identity.';

/** A list held by a move. */
interface Held {
  list: TransferList;
  lease: TransferLease;
}

const PREFIX = 'transfer/';
/** The record's id (also its conflicts' owner id): from, uid and to. */
export const transferId = (from: string, uid: string, to: string) => [from, uid, to].map(encodeURIComponent).join('/');
export const transferKey = (from: string, uid: string, to: string) => PREFIX + transferId(from, uid, to);
const keyOf = (r: TransferRecord) => transferKey(r.from, r.rootUid, r.to);
const ownerOf = (r: TransferRecord): ConflictOwner => ({ kind: 'transfer', id: transferId(r.from, r.rootUid, r.to) });
const legacyKey = (from: string, uid: string, to: string) => 'transfer.v1.' + JSON.stringify([from, uid, to]);
const INVALID = 'move: an invalid transfer record was dropped';

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((u) => typeof u === 'string');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Shape check for a stored record; anything else is reported and left out. */
function isTransferRecord(v: unknown): v is TransferRecord {
  if (!isObject(v)) return false;
  const { from, to, rootUid, uids, url, state, seq, tasks, held } = v;
  if (typeof from !== 'string' || typeof to !== 'string' || typeof rootUid !== 'string' || !isStrings(uids)) return false;
  if (url !== undefined && typeof url !== 'string') return false;
  if (state !== 'running' && state !== 'queued') return false;
  if (seq !== undefined && typeof seq !== 'number') return false;
  if (tasks !== undefined && !(Array.isArray(tasks) && tasks.every((t) => isObject(t) && typeof t.uid === 'string'))) return false;
  return held === undefined || (isObject(held) && (held.kind === 'editedDeleted' || (held.kind === 'moveClash' && typeof held.list === 'string')));
}

/** A legacy `transfer.v1.*` value (`{ uids, url? }`), or undefined when it can't be read. */
function parseLegacy(raw: string): { uids: string[]; url?: string } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObject(value) || !isStrings(value.uids)) return undefined;
  if (value.url !== undefined && typeof value.url !== 'string') return undefined;
  return { uids: value.uids, url: value.url };
}

/** Transfer records: in the `SyncStore` when there is one (legacy records move there on first read), else legacy. */
class TransferRecords {
  constructor(
    private readonly local: KeyValueStore,
    private readonly log: (message: string) => void,
    private readonly records?: SyncStore
  ) {}

  async read(from: string, uid: string, to: string): Promise<TransferRecord | undefined> {
    if (this.records) {
      const key = transferKey(from, uid, to);
      const stored = await this.records.get<unknown>(key);
      if (stored !== undefined) {
        if (isTransferRecord(stored)) return stored;
        this.log(INVALID);
        await this.records.batch([], [key]);
      }
    }
    const raw = await this.local.get(legacyKey(from, uid, to));
    if (raw === null) return undefined;
    const legacy = parseLegacy(raw);
    if (!legacy) {
      this.log(INVALID);
      await this.local.remove(legacyKey(from, uid, to));
      return undefined;
    }
    const record: TransferRecord = { from, to, rootUid: uid, uids: legacy.uids, url: legacy.url, state: 'running' };
    if (this.records) {
      await this.records.batch([{ key: transferKey(from, uid, to), value: record }]);
      await this.local.remove(legacyKey(from, uid, to));
    }
    return record;
  }

  /** Every record in the `SyncStore` (none without one); unreadable ones are reported and left out. */
  async all(): Promise<TransferRecord[]> {
    if (!this.records) return [];
    const rows = await this.records.scan<unknown>(PREFIX, { onCorrupt: () => this.log(INVALID) });
    return rows.flatMap((row) => {
      if (isTransferRecord(row.value) && keyOf(row.value) === row.key) return [row.value];
      this.log(INVALID);
      return [];
    });
  }

  /** Stores the record; `replaces` (another key) is removed in the same batch. */
  async write(record: TransferRecord, replaces?: TransferRecord): Promise<void> {
    const { from, rootUid, to, uids, url } = record;
    const old = replaces && keyOf(replaces) !== keyOf(record) ? [keyOf(replaces)] : [];
    if (this.records) await this.records.batch([{ key: keyOf(record), value: record }], old);
    else await this.local.set(legacyKey(from, rootUid, to), JSON.stringify({ uids, url }));
  }

  async remove(from: string, uid: string, to: string): Promise<void> {
    if (this.records) await this.records.batch([], [transferKey(from, uid, to)]);
    // Also with a SyncStore: a migration interrupted after its copy left the legacy record behind.
    await this.local.remove(legacyKey(from, uid, to));
  }
}

const isOffline = (err: unknown) => errorCategory(err) === 'offline';
const queuedResult = (): MoveResult => ({ moved: [], remaining: [], placement: 'queued' });

export class TransferRunner {
  private moves: Promise<unknown> = Promise.resolve();
  /** Moves asked for and not finished (part of the account's pending count). */
  private running = 0;
  /** The placement write of the running move (already counted in its list's pending writes). */
  private placing?: { controller: TaskListController; uid: string };
  private readonly records: TransferRecords;
  private readonly host: TransferHost;
  /** Queued moves by record key (the SyncStore's `queued` records). */
  private readonly queue = new Map<string, TransferRecord>();
  /** Resolver registrations of queued moves, by record key. */
  private readonly resolvers = new Map<string, () => void>();
  private seq = 0;
  private hydrating?: Promise<void>;
  /** The queued move `runQueued` just ran stopped offline: the rest of the queue waits too. */
  private stoppedOffline = false;

  constructor(private readonly options: TransferRunnerOptions) {
    this.records = new TransferRecords(options.local, (m) => this.log(m), options.records);
    this.host = options.host;
  }

  /** Moves are queued offline only where the queue survives a restart. */
  private get queueing(): boolean {
    return this.options.records !== undefined;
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
    this.hydrating ??= this.load().catch((err) => {
      this.hydrating = undefined;
      throw err;
    });
    return this.hydrating;
  }

  private async load(): Promise<void> {
    for (const record of await this.records.all()) {
      if (record.state !== 'queued' || this.queue.has(keyOf(record))) continue;
      this.seq = Math.max(this.seq, record.seq ?? 0);
      this.enter(record);
    }
    const conflicts = this.options.conflicts;
    if (!conflicts) return;
    const live = new Set([...this.queue.values()].map((r) => ownerKey(ownerOf(r))));
    for (const { owner } of conflicts.getSnapshot().conflicts) {
      if (owner.kind === 'transfer' && !live.has(ownerKey(owner))) await conflicts.dropOwner(owner);
    }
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
    return this.serial(async () => {
      if (this.options.connectivity?.online === false) return;
      const order = [...this.queue.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      for (const record of order) {
        if (this.queue.get(keyOf(record)) !== record || record.held) continue;
        this.stoppedOffline = false;
        try {
          await this.runOne(record);
        } catch (err) {
          this.log(`queued move failed: ${errorCategory(err)}`);
        }
        if (this.stoppedOffline) break;
      }
    }).catch((err) => this.log(`queued moves failed: ${errorCategory(err)}`));
  }

  /**
   * A list is gone for good: queued moves from or to it are dropped (their subtrees unlocked), and
   * so are its other records. Runs after the moves already asked for.
   */
  forget(url: string): Promise<void> {
    return this.serial(async () => {
      for (const record of [...this.queue.values()]) {
        if (record.from === url || record.to === url) await this.drop(record, { unlock: record.from !== url });
      }
      for (const record of await this.records.all()) {
        if (record.from === url || record.to === url) await this.records.remove(record.from, record.rootUid, record.to);
      }
    });
  }

  /** A list moved to another URL (its create got another slug): its records follow it. */
  remap(from: string, to: string): Promise<void> {
    return this.serial(() => this.remapRecords(from, to));
  }

  private async remapRecords(from: string, to: string): Promise<void> {
    const moved = (r: TransferRecord): TransferRecord => ({
      ...r,
      from: r.from === from ? to : r.from,
      to: r.to === from ? to : r.to,
    });
    for (const record of [...this.queue.values()]) {
      if (record.from !== from && record.to !== from) continue;
      const next = moved(record);
      await this.records.write(next, record);
      await this.leave(record, { unlock: false });
      this.enter(next);
    }
    for (const record of await this.records.all()) {
      if (record.state === 'running' && (record.from === from || record.to === from)) {
        await this.records.write(moved(record), record);
      }
    }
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
    const queued = [...this.queue.values()].find((r) => r.rootUid === uid && (r.from === fromListUrl || r.to === fromListUrl));
    if (queued) return queued.url === undefined && !queued.held ? this.retarget(queued, toListUrl) : this.refuse(STILL_MOVING);
    if (this.isLocked(fromListUrl, uid)) return this.refuse(STILL_MOVING);

    const source = this.host.list(fromListUrl);
    const target = this.host.list(toListUrl);
    if (source.controller.getSnapshot().readOnly || target.controller.getSnapshot().readOnly) {
      return this.refuse(READ_ONLY);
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

  /** The task is part of a queued move: locked in its source, or shown moving into this list. */
  private isLocked(listUrl: string, uid: string): boolean {
    if (this.queue.size === 0) return false;
    if (this.host.list(listUrl).controller.isMoving(uid)) return true;
    return [...this.queue.values()].some((r) => r.to === listUrl && this.host.list(r.from).controller.isMoving(uid));
  }

  // -- the queue ---------------------------------------------------------------------------------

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

  /** The queued move is over: its record is removed, then it leaves the queue. */
  private async drop(record: TransferRecord, options?: { unlock?: boolean }) {
    await this.records.remove(record.from, record.rootUid, record.to);
    await this.leave(record, options);
  }

  /** Stores the queued record, then it joins (or stays in) the queue. */
  private async keep(record: TransferRecord, replaces?: TransferRecord) {
    await this.records.write(record, replaces);
    if (replaces && keyOf(replaces) !== keyOf(record)) await this.leave(replaces, { unlock: false });
    this.enter(record);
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
    await this.keep({ from, to: toListUrl, rootUid: uid, uids, url: prior?.url, state: 'queued', seq: ++this.seq, tasks });
    return queuedResult();
  }

  /** Moving a queued task again: to its source cancels the move, to another list retargets it. */
  private async retarget(record: TransferRecord, toListUrl: string): Promise<MoveResult> {
    if (toListUrl === record.to) return queuedResult();
    if (toListUrl === record.from) {
      await this.drop(record);
      return { moved: [], remaining: [], placement: 'done' };
    }
    const target = this.host.list(toListUrl).controller.getSnapshot();
    if (target.readOnly) return this.refuse(READ_ONLY);
    if (record.uids.some((u) => target.ui.tasks[u])) return this.refuse(UID_TAKEN);
    await this.keep({ ...record, to: toListUrl, held: undefined }, record);
    return queuedResult();
  }

  /** One queued move, as `move` runs it, after reading both lists. */
  private async runOne(record: TransferRecord): Promise<void> {
    // A list created offline gets its server copy first; a list gone in the cloud is recreated or forgotten.
    if (!this.host.ready(record.from) || !this.host.ready(record.to)) return;
    const source = this.host.list(record.from);
    const target = this.host.list(record.to);
    if (source.controller.getSnapshot().readOnly || target.controller.getSnapshot().readOnly) {
      await this.drop(record);
      this.refuse(READ_ONLY);
      return;
    }
    // Restore with My Edits (#22) takes the subtree as it was before the cloud deleted it.
    const now = source.controller.getSnapshot().ui.tasks;
    if (now[record.rootUid]) {
      record.tasks = [record.rootUid, ...descendantsOf(now, record.rootUid)].map((u) => now[u]);
    }
    // The cloud may have changed, moved or deleted the subtree meanwhile: read both first.
    for (const list of [source, target]) list.reread = true;
    await this.holding(source, target, (src, dst) => this.transfer(src, record.rootUid, dst, record.to, record));
  }

  /**
   * Offline part-way: what is left waits in the queue (nothing is read again now; both lists are
   * read before the queue runs). The subtree still in the source stays locked.
   */
  private async requeue(
    both: readonly Held[],
    error: unknown,
    record: TransferRecord,
    before: TaskMap,
    moved: string[]
  ): Promise<MoveResult> {
    for (const { list } of both) {
      list.reread = true;
      list.loadedCtag = undefined;
    }
    this.host.noteError(error);
    this.stoppedOffline = true;
    const tasks = record.tasks ?? record.uids.flatMap((u) => (before[u] ? [before[u]] : []));
    await this.keep({ ...record, state: 'queued', seq: record.seq ?? ++this.seq, tasks });
    this.log(`move: ${moved.length} of ${record.uids.length} moved, queued (offline)`);
    return { moved, remaining: [], placement: 'queued' };
  }

  /**
   * The queued task is in neither list after reading them (#22): the cloud moved it to another
   * list (`moveClash`: move it to my target, or keep it where the cloud put it) or deleted it
   * (`editedDeleted`: restore it in the target, or accept the deletion). The move waits for the
   * choice. The conflict is stored before the record that holds the move.
   */
  private async hold(record: TransferRecord): Promise<MoveResult> {
    const conflicts = this.options.conflicts;
    if (!conflicts) {
      await this.drop(record);
      return this.refuse(GONE);
    }
    const uid = record.rootUid;
    const owner = ownerOf(record);
    const elsewhere = this.host.locate(uid, [record.from, record.to]);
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
    this.log(`move: held on ${held.kind}`);
    return queuedResult();
  }

  /** Applies the choice on a held queued move. Mine: move it to my target, or restore it there. */
  private async resolve(key: string, _conflict: Conflict, resolution: Resolution): Promise<void> {
    const next = await this.serial(async () => {
      const record = this.queue.get(key);
      if (!record?.held || resolution.kind !== 'option') return undefined;
      if (record.held.kind === 'editedDeleted' && resolution.option === 'restore') this.restore(record);
      await this.drop(record);
      if (record.held.kind !== 'moveClash' || resolution.option !== 'mine') return undefined;
      return { from: record.held.list, uid: record.rootUid, to: record.to };
    });
    // An ordinary move from where the cloud put it (queued again when offline).
    if (next) await this.moveTask(next.from, next.uid, next.to);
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
      if (queued) {
        // Retried by the next run; offline, the rest of the queue waits too.
        this.stoppedOffline = isOffline(readFailures[0]);
        return queuedResult();
      }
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
    if (queued && !plan) return this.hold(queued);
    if (!plan || (plan.resumed && (!prior || !matchesTransfer()))) {
      if (queued) await this.drop(queued);
      else if (prior) await this.records.remove(from, uid, toListUrl);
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
    if (unsaved) return queued ? queuedResult() : this.refuse(UNSAVED);
    if (toMove.some((u) => dst.getSnapshot().ui.tasks[u])) {
      if (queued) await this.drop(queued);
      return this.refuse(UID_TAKEN);
    }

    // Record intent before the first MOVE. Its reply can be lost even after the server commits.
    const uids = savedPlan ?? toMove;
    const record = (url?: string): TransferRecord =>
      queued ? { ...queued, uids, url } : { from, to: toListUrl, rootUid: uid, uids, url, state: 'running' };
    if (plan.resumed) rootUrl = dst.serverEntry(uid)!.url;
    else {
      rootUrl = undefined;
      if (queued) await this.keep(record());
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
    if (failure && this.queueing && isOffline(failure.error)) {
      return this.requeue(both, failure.error, record(rootUrl), sourceTasks, confirmed);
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
        if (this.queueing && isOffline(error)) return this.requeue(both, error, record(rootUrl), sourceTasks, moved);
        reason = errorText(error); // already classified through the controller's onError
        failure = { error };
        await this.readAgain(both);
      }
    }

    if (!unverified && !target.list.reread && !matchesTransfer()) {
      placement = 'none';
    }
    if (queued) {
      // Over as a queued move: done, refused, or (part-way) finished by moving the task again.
      if (placement === 'done' || placement === 'none') await this.drop(queued);
      else {
        const { seq: _seq, tasks: _tasks, held: _held, ...running } = record(rootUrl ?? queued.url);
        await this.records.write({ ...running, state: 'running' });
        await this.leave(queued);
      }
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
    const message = reason ?? errorText(new ConflictError());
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

export function moveNotice(o: {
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
