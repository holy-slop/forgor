import { compareSiblings, descendantsOf, type TaskMap } from '../model';
import type { TodoObject, TodoStore } from './caldav';
import { ConflictError } from './errors';
import { errorCategory, errorText } from './errorText';
import type { KeyValueStore } from './local';
import { runInSession, type WriteSession } from './session';
import type { SyncStore } from './sync/store';
import type { TaskListController, TransferLease } from './taskListController';

/**
 * Moves between lists (WebDAV MOVE), for the account store. Moves run one after another; both
 * lists are held for the whole move: edits to either are refused (`ControllerSnapshot.reserved`).
 *
 * A started move is recorded (`transfer/<id>` in the `SyncStore`) before its first MOVE, so a move
 * that stopped part-way, even in an earlier session, is finished by moving the task again. Without
 * a `SyncStore` the record stays in the account's key/value store (`transfer.v1.*`, where earlier
 * versions kept it); with one, such a record is moved into the `SyncStore` when first read.
 */

export interface MoveResult {
  /** UIDs this call put into the target list (confirmed by the server), parents before children. */
  moved: string[];
  /** UIDs of the subtree still in the source list: move the task again to finish. */
  remaining: string[];
  /**
   * The task as the last top-level task of the target list: `done` (confirmed by the server),
   * `pending` (the task reached the target but is not placed yet: move it again), `none` (the task
   * did not reach the target, or the move was refused), or `unverified` (root response and recovery unavailable).
   */
  placement: 'done' | 'pending' | 'none' | 'unverified';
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
}

export interface TransferRunnerOptions {
  todos: Pick<TodoStore, 'moveTodo' | 'getTodo'>;
  session?: WriteSession;
  /** Account-scoped storage: legacy `transfer.v1.*` records, and the records when there is no `records`. */
  local: KeyValueStore;
  /** Where transfer records live (`transfer/<id>`). */
  records?: SyncStore;
  /** Never receives task contents, credentials, URLs or raw error messages. */
  log?: (message: string) => void;
  host: TransferHost;
}

/** A started move, stored until it is done or refused (`transfer/<id>`). */
export interface TransferRecord {
  from: string;
  to: string;
  rootUid: string;
  /** The planned subtree, parents before children. */
  uids: string[];
  /** Where the root landed in the target, once known. */
  url?: string;
  state: 'running';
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

export const transferKey = (from: string, uid: string, to: string) =>
  `transfer/${[from, uid, to].map(encodeURIComponent).join('/')}`;
const legacyKey = (from: string, uid: string, to: string) => 'transfer.v1.' + JSON.stringify([from, uid, to]);

/** Transfer records: in the `SyncStore` when there is one (legacy records move there on first read), else legacy. */
class TransferRecords {
  constructor(private readonly local: KeyValueStore, private readonly records?: SyncStore) {}

  async read(from: string, uid: string, to: string): Promise<TransferRecord | undefined> {
    if (this.records) {
      const stored = await this.records.get<TransferRecord>(transferKey(from, uid, to));
      if (stored) return stored;
    }
    const raw = await this.local.get(legacyKey(from, uid, to));
    if (raw === null) return undefined;
    const legacy: { uids: string[]; url?: string } = JSON.parse(raw);
    const record: TransferRecord = { from, to, rootUid: uid, uids: legacy.uids, url: legacy.url, state: 'running' };
    if (this.records) {
      await this.records.batch([{ key: transferKey(from, uid, to), value: record }]);
      await this.local.remove(legacyKey(from, uid, to));
    }
    return record;
  }

  async write(record: TransferRecord): Promise<void> {
    const { from, rootUid, to, uids, url } = record;
    if (this.records) await this.records.batch([{ key: transferKey(from, rootUid, to), value: record }]);
    else await this.local.set(legacyKey(from, rootUid, to), JSON.stringify({ uids, url }));
  }

  async remove(from: string, uid: string, to: string): Promise<void> {
    if (this.records) await this.records.batch([], [transferKey(from, uid, to)]);
    // Also with a SyncStore: a migration interrupted after its copy left the legacy record behind.
    await this.local.remove(legacyKey(from, uid, to));
  }
}

export class TransferRunner {
  private moves: Promise<unknown> = Promise.resolve();
  /** Moves asked for and not finished (part of the account's pending count). */
  private running = 0;
  /** The placement write of the running move (already counted in its list's pending writes). */
  private placing?: { controller: TaskListController; uid: string };
  private readonly records: TransferRecords;
  private readonly host: TransferHost;

  constructor(private readonly options: TransferRunnerOptions) {
    this.records = new TransferRecords(options.local, options.records);
    this.host = options.host;
  }

  /** Moves asked for and not finished, minus a placement write its list already counts. */
  pendingCount(): number {
    const placement = this.placing;
    return this.running - (placement?.controller.hasPendingWrite(placement.uid) ? 1 : 0);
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
   */
  moveTask(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveResult> {
    this.running++;
    const run = this.moves.then(() => this.move(fromListUrl, uid, toListUrl))
      .finally(() => { this.placing = undefined; this.running--; });
    this.moves = run.catch(() => {});
    return run;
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
    const source = this.host.list(fromListUrl);
    const target = this.host.list(toListUrl);
    if (source.controller.getSnapshot().readOnly || target.controller.getSnapshot().readOnly) {
      return this.refuse(READ_ONLY);
    }

    this.host.setMoving(true);
    const [src, dst] = await Promise.allSettled([source.controller.reserve(), target.controller.reserve()]);
    try {
      if (src.status === 'rejected') throw src.reason;
      if (dst.status === 'rejected') throw dst.reason;
      return await this.transfer({ list: source, lease: src.value }, uid, { list: target, lease: dst.value }, toListUrl);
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

  private async transfer(source: Held, uid: string, target: Held, toListUrl: string): Promise<MoveResult> {
    const both = [source, target];
    const unread = both.filter((h) => h.list.reread || !h.list.controller.getSnapshot().loadedOnce);
    const readFailures = await this.readAgain(unread);
    if (readFailures.length > 0) return this.refuse(errorText(readFailures[0]));

    const src = source.list.controller;
    const dst = target.list.controller;
    const sourceTasks = src.getSnapshot().ui.tasks;
    const from = src.listUrl;
    const prior = await this.records.read(from, uid, toListUrl);
    let rootUrl = prior?.url;
    const matchesTransfer = () => {
      const destination = dst.serverEntry(uid);
      return !!destination && (!rootUrl || destination.url === rootUrl);
    };
    const plan = planMove(sourceTasks, dst.getSnapshot().ui.tasks, uid);
    if (!plan || (plan.resumed && (!prior || !matchesTransfer()))) {
      if (prior) await this.records.remove(from, uid, toListUrl);
      return this.refuse(GONE);
    }
    const savedPlan = plan.resumed ? prior?.uids : undefined;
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
    if (!plan.resumed && !toMove.includes(uid)) return this.refuse(UNSAVED);
    if (toMove.some((u) => src.isDirty(u) || !src.serverEntry(u))) return this.refuse(UNSAVED);
    if (toMove.some((u) => dst.getSnapshot().ui.tasks[u])) return this.refuse(UID_TAKEN);

    // Record intent before the first MOVE. Its reply can be lost even after the server commits.
    const uids = savedPlan ?? toMove;
    const record = (url?: string): TransferRecord => ({ from, to: toListUrl, rootUid: uid, uids, url, state: 'running' });
    if (plan.resumed) rootUrl = dst.serverEntry(uid)!.url;
    else {
      rootUrl = undefined;
      await this.records.write(record());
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
        reason = errorText(error); // already classified through the controller's onError
        failure = { error };
        await this.readAgain(both);
      }
    }

    if (!unverified && !target.list.reread && !matchesTransfer()) {
      placement = 'none';
    }
    if (placement === 'done' || placement === 'none') await this.records.remove(from, uid, toListUrl);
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
