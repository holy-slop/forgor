import { runInSession, type WriteSession } from './session';
import {
  compareSiblings, descendantsOf, flattenVisible, parseTodo, retagTasks, type Action, type ListTask, type Task, type TaskMap,
} from '../model';
import type { TaskListInfo, TaskListsApi, TodoObject, TodoStore } from './caldav';
import { CollectionController, type CollectionTasksHost, type ListWork } from './collections';
import type { DueItem, DueItemsSource } from './dueItems';
import { AuthError, ConflictError, OfflineError, toAppError } from './errors';
import { errorCategory, errorText } from './errorText';
import { LocalMeta, type KeyValueStore } from './local';
import { MemorySyncStore, type SyncStore } from './sync/store';
import { ConflictCenter } from './sync/conflicts';
import { TaskListController, type KeptTitle, type TransferLease } from './taskListController';
import { keptPrefix, keptSeqKey, taskPrefix } from './taskRecords';

/**
 * Every task list of one account. UI-agnostic, `useSyncExternalStore` protocol like
 * `TaskListController`: screens subscribe to the merged snapshot (smart lists, search, tags) or to
 * one list's controller (`controllerFor`).
 *
 * - One `TaskListController` per list, kept for the store's lifetime (list screens keep their
 *   state across pushes; permission changes from the listing are applied to it in place).
 * - `refresh()` lists the collections, then fetches the lists in parallel. A list is fetched again
 *   only when its ctag changed since its last successful load (or it never loaded, or the server
 *   sends no ctag); `refresh({ full: true })` fetches every list. Reads of one list never overlap
 *   (the controller serializes them, whoever asks), so an older answer never wins.
 * - Edits made from a smart list go to the owning list's controller (`dispatch(listUrl, action)`).
 * - `moveTask` moves a task and its subtree to another list (WebDAV MOVE). Both lists are held for
 *   the whole move: edits to either are refused (`moving`, `ControllerSnapshot.reserved`).
 * - Account-level failures from any request: `AuthError` sets `signedOut` (the app password is no
 *   longer valid: sign in again), `OfflineError` sets `offline` until a later listing succeeds in a
 *   refresh without network failures.
 * - Everything shown or logged is safe: fixed texts, error categories and HTTP status codes, never
 *   a raw exception message (those can carry the server URL or the login name).
 * - The lists themselves go through `collections` (`CollectionController`): created, renamed,
 *   recoloured, reordered and deleted offline, sent before discovery on each refresh. The
 *   browseable inventory is `lists`: its local view (lists created here included, lists deleted
 *   here left out). Tasks, list errors and so every count and smart result come only from
 *   browseable lists. A list created here holds its task writes until the list exists.
 * - A list that left the listing (or became read-only) with unsaved work keeps its controller,
 *   read-only, for its `containerGone` (or `readOnly`) conflict: Recreate List or Discard. Refused
 *   task writes and unreadable records are offered as a `readOnly` conflict too (Try Again or
 *   Discard). A list without work is forgotten: its controller (still held by an open screen)
 *   refuses edits, and its records and conflicts are removed.
 */

export interface AccountSnapshot {
  /**
   * The browseable lists: what the last listing returned as present. Display order: `order`
   * ascending (lists without one last), then name and URL.
   */
  lists: readonly TaskListInfo[];
  /**
   * Every task of every loaded browseable list: list by list, each list in tree pre-order. Feed to
   * src/model/queries. Lists retained only for recovery are left out.
   */
  tasks: readonly ListTask[];
  /** Deck cards with a due date (for Today and Scheduled). */
  dueItems: readonly DueItem[];
  loading: boolean;
  loadedOnce: boolean;
  /** A request was refused with 401: the stored sign-in no longer works. */
  signedOut: boolean;
  /** The last refresh (or a later request) could not reach the server. */
  offline: boolean;
  /** Why the list of lists could not be loaded (display text). */
  error?: string;
  /** Why the Deck due items could not be loaded (display text). */
  dueItemsError?: string;
  /** Browseable list URL -> why that list's last read or write failed (display text). */
  listErrors: Readonly<Record<string, string>>;
  /** Unsynced task writes over all lists, plus lists with unsent changes of their own. */
  pending: number;
  /** Lists that are not browseable but still hold kept titles (Copy or Discard them). */
  keptLists: readonly { url: string; name: string; count: number }[];
  /**
   * Counts the account store's changes to the stored groups: a list forgotten for good (it left its
   * group) or moved to the URL its create got. Home re-reads its groups when it changes.
   */
  groupsRevision: number;
  /** A move between lists is running: its two lists refuse edits until it ends. */
  moving: boolean;
  /** Last user-facing message from a move; cleared by `clearNotice`. */
  notice?: string;
  /** Identity of `notice`: pass it to `clearNotice` so only that message is acknowledged. */
  noticeId?: number;
}

export interface AccountStoreOptions {
  session?: WriteSession;
  todos: TodoStore;
  /** Account-scoped storage shared by successive instances. */
  local: KeyValueStore;
  /** The task lists. Only a listing (e.g. a script reading lists): changes to lists fail. */
  lists: Pick<TaskListsApi, 'listTaskLists'> & Partial<TaskListsApi>;
  /** Deck cards with a due date; omitted when Deck is unavailable (e.g. the demo without boards). */
  dueItems?: DueItemsSource;
  now?: () => Date;
  /** Never receives task contents, credentials, URLs or raw error messages. */
  log?: (message: string) => void;
  /**
   * Persists each list's tasks (`TaskListController` `records`). Each controller is hydrated from
   * it before its first refresh, and its restored writes are resumed after that refresh.
   */
  records?: SyncStore;
  /**
   * Records each list's merge conflicts and routes their resolutions (`TaskListController`
   * `conflicts`), and the list-level conflicts (`CollectionController`). Absent: list-level
   * conflicts go to a center of the store's own (`AccountStore.conflicts`), task overlaps take the
   * server's value.
   */
  conflicts?: ConflictCenter;
}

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

const READ_ONLY = 'This list is read-only.';
const GONE = 'The task no longer exists.';
const UNSAVED = 'Changes to this task are not saved yet. Try again.';
const UID_TAKEN = 'The target list already has a task with the same identity.';

const unsupported = () => Promise.reject(new Error('Changing task lists is not supported here'));

interface ListEntry {
  controller: TaskListController;
  unsubscribe: () => void;
  /** The controller's hydration (resolved at once without `records`). */
  hydrated: Promise<void>;
  /** Writes restored by hydration are resumed after the first successful refresh. */
  resume: boolean;
  /** ctag of the listing that preceded the last successful load. */
  loadedCtag?: string;
  /** The list existed and was shown when last checked: a change of either resumes its writes. */
  live: boolean;
  /** What the list-level conflicts depend on, when last reviewed. */
  reviewed?: string;
  /** A move could not read the list after a failure: it is read before the next move. */
  reread: boolean;
  /** The controller's last failure (a move checks it after placing the task). */
  lastError?: unknown;
  /** Cached pre-order of the controller's tasks (by identity of its task map). */
  order?: { tasks: TaskMap; items: ListTask[] };
}

/** A list held by a move. */
interface Held {
  entry: ListEntry;
  lease: TransferLease;
}

export class AccountStore {
  private readonly listeners = new Set<() => void>();
  private readonly entries = new Map<string, ListEntry>();
  /** Lists whose tasks are moving to the URL their create got (`remap`): their retiring entries. */
  private readonly moving = new Map<string, ListEntry>();
  /** Old URL -> new URL of finished remaps, until the collections lead there themselves. */
  private readonly redirects = new Map<string, string>();
  private infos: TaskListInfo[] = [];
  private refreshing: { run: Promise<void>; full: boolean } | null = null;
  private queuedFull: Promise<void> | null = null;
  /** Counts network failures: a refresh clears `offline` only if none happened while it ran. */
  private offlineFailures = 0;
  private dueRequest = 0;
  private homePending = 0;
  private movePending = 0;
  private placing?: { controller: TaskListController; uid: string };
  private noticeSeq = 0;

  pendingCount() {
    const placement = this.placing;
    const placementWrites = placement?.controller.hasPendingWrite(placement.uid) ? 1 : 0;
    return this.snapshot.pending + this.homePending + this.movePending - placementWrites;
  }

  async homeWrite(write: () => Promise<void>) {
    this.homePending++;
    try {
      await runInSession(this.options.session, write);
    } finally {
      this.homePending--;
    }
  }

  private moves: Promise<unknown> = Promise.resolve();
  private snapshot: AccountSnapshot = {
    lists: [],
    tasks: [],
    dueItems: [],
    loading: false,
    loadedOnce: false,
    signedOut: false,
    offline: false,
    listErrors: {},
    pending: 0,
    keptLists: [],
    groupsRevision: 0,
    moving: false,
  };
  /** The task lists themselves (create, rename, recolour, reorder, delete; offline too). */
  readonly collections: CollectionController;
  /** Where list-level conflicts go (`options.conflicts`, or the store's own). */
  readonly conflicts: ConflictCenter;
  private readonly unsubscribeCollections: () => void;
  private shownLists: readonly TaskListInfo[] = [];

  constructor(private readonly options: AccountStoreOptions) {
    this.conflicts = options.conflicts ?? new ConflictCenter(new MemorySyncStore());
    const { lists } = options;
    const api: TaskListsApi = {
      listTaskLists: () => lists.listTaskLists(),
      createList: (input, slug) => lists.createList?.(input, slug) ?? unsupported(),
      updateList: (url, patch) => lists.updateList?.(url, patch) ?? unsupported(),
      deleteList: (url) => lists.deleteList?.(url) ?? unsupported(),
    };
    this.collections = new CollectionController({
      api,
      records: options.records ?? new MemorySyncStore(),
      conflicts: this.conflicts,
      session: options.session,
      now: options.now,
      log: options.log,
      onError: (err) => this.noteError(err),
      onRemap: (from, to) => this.remap(from, to),
      tasks: this.collectionHost(),
    });
    this.unsubscribeCollections = this.collections.subscribe(() => this.collectionsChanged());
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): AccountSnapshot => this.snapshot;

  private set(patch: Partial<AccountSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch, ...this.merged() };
    for (const l of this.listeners) l();
  }

  private log(message: string) {
    this.options.log?.(message);
  }

  /** The notice with this id (default: the current one) was seen. A stale id clears nothing. */
  clearNotice(id = this.snapshot.noticeId) {
    if (id === this.snapshot.noticeId) this.set({ notice: undefined, noticeId: undefined });
  }

  private setNotice(notice: string) {
    this.set({ notice, noticeId: ++this.noticeSeq });
  }

  /** Stops listening to the controllers (the store is not used afterwards). */
  dispose() {
    for (const e of this.entries.values()) e.unsubscribe();
    this.entries.clear();
    this.unsubscribeCollections();
    this.collections.dispose();
    this.listeners.clear();
  }

  // -- lists and controllers ---------------------------------------------------------------------

  listInfo(listUrl: string): TaskListInfo | undefined {
    return this.infos.find((l) => l.url === listUrl);
  }

  /** The last listing returned this list (see `AccountSnapshot.lists`). */
  isBrowseable(listUrl: string): boolean {
    return this.listInfo(listUrl) !== undefined;
  }

  /** The list's controller (created on first use; read-only when the listing says so). */
  controllerFor(listUrl: string): TaskListController {
    return this.entry(listUrl).controller;
  }

  private entry(requested: string): ListEntry {
    const at = this.collections.current(requested);
    const listUrl = this.redirects.get(at) ?? at;
    const moving = this.moving.get(listUrl);
    if (moving) return moving;
    let entry = this.entries.get(listUrl);
    if (!entry) {
      const created = { reread: false, resume: this.options.records !== undefined } as ListEntry;
      created.controller = new TaskListController(this.options.todos, listUrl, {
        session: this.options.session,
        readOnly: this.listInfo(listUrl)?.readOnly ?? false,
        now: this.options.now,
        log: this.options.log,
        onError: (err) => {
          created.lastError = err;
          this.noteError(err);
        },
        records: this.options.records,
        conflicts: this.options.conflicts,
        listName: () => this.listInfo(listUrl)?.displayName ?? '',
        exists: () => this.collections.exists(listUrl),
      });
      created.live = this.isLive(listUrl);
      created.hydrated = created.controller.hydrate();
      created.unsubscribe = created.controller.subscribe(() => {
        this.review(listUrl, created);
        this.set({});
      });
      this.entries.set(listUrl, created);
      entry = created;
    }
    return entry;
  }

  /** The list exists on the server and is shown: its writes can go out. */
  private isLive(url: string): boolean {
    return this.collections.exists(url) && this.listInfo(url) !== undefined;
  }

  /** The list's work changed in a way its list-level conflicts depend on. */
  private review(url: string, entry: ListEntry) {
    if (this.entries.get(url) !== entry) return;
    const snap = entry.controller.getSnapshot();
    const key = `${snap.pending}|${snap.refused.length}|${entry.controller.unreadableRecords()}|${snap.readOnly}`;
    if (key === entry.reviewed) return;
    entry.reviewed = key;
    this.collections.review(url);
  }

  /** The collections' view changed: lists shown, gone or back, created or read-only. */
  private collectionsChanged() {
    // A redirect is only needed until the collections lead from the old URL themselves; after
    // that a list discovered at the old URL (another client's) is that URL's list.
    for (const from of [...this.redirects.keys()]) {
      if (this.collections.current(from) !== from || !this.collections.has(from)) this.redirects.delete(from);
    }
    const lists = this.collections.getSnapshot().lists;
    if (lists === this.shownLists) return this.set({});
    this.shownLists = lists;
    this.infos = [...lists];
    const known = new Set(this.collections.urls());
    for (const [url, e] of this.entries) {
      if (!known.has(url)) continue; // never listed: load decides
      const info = this.listInfo(url);
      // Unsent work of a list that is gone or read-only waits for its conflict (preserved).
      e.controller.setReadOnly(info?.readOnly ?? true, { preservePending: true });
      const live = this.isLive(url);
      if (live && !e.live) e.controller.resumeWrites(); // created, back, or kept
      e.live = live;
    }
    this.set({ lists: this.infos });
  }

  /** How the collections see the lists' task work, and act on it. */
  private collectionHost(): CollectionTasksHost {
    return {
      work: (url) => this.work(url),
      forget: (url) => this.forget(url),
      discard: (url) => this.discardWork(url),
      retry: (url) => void this.entries.get(url)?.controller.retry(),
      recreate: (url) => this.entry(url).controller.recreateTasks(),
      cloudChanged: (url) => this.cloudChanged(url),
    };
  }

  private work(url: string): ListWork {
    const controller = this.entries.get(url)?.controller;
    if (!controller) return { pending: 0, texts: [], refused: 0, unreadable: 0 };
    const snap = controller.getSnapshot();
    const titles = Object.values(snap.ui.tasks)
      .filter((t) => controller.hasPendingWrite(t.uid) && t.title.trim())
      .map((t) => t.title);
    return {
      pending: snap.pending,
      texts: [...titles, ...snap.kept.map((k) => k.title)],
      refused: snap.refused.length,
      unreadable: controller.unreadableRecords(),
    };
  }

  /** Discard on a `readOnly` conflict: unreadable records, then pending work (read-only) or refused writes. */
  private async discardWork(url: string) {
    const controller = this.entries.get(url)?.controller;
    if (!controller) return;
    await controller.discardUnreadable().catch((err) => this.log(`discard failed: ${errorCategory(err)}`));
    if (controller.getSnapshot().readOnly) {
      controller.discardPending();
      return;
    }
    for (const { uid } of controller.getSnapshot().refused) {
      await controller.revert(uid).catch(() => undefined); // reported through the controller
    }
  }

  /**
   * The list is gone for good (deleted, or discarded after the cloud deleted it): its controller
   * stops (an open screen still holding it can't edit), its records and its conflicts go.
   */
  private async forget(url: string) {
    const entry = this.entries.get(url);
    if (entry) {
      entry.unsubscribe();
      this.entries.delete(url);
      this.set({});
      await entry.hydrated;
      await entry.controller.retire();
    }
    try {
      await this.clearRecords(url);
      await this.options.conflicts?.dropOwner({ kind: 'list', url });
      // Only now: a delete held on #29 and kept, or refused, keeps the icon, preferences and group.
      await new LocalMeta(this.options.local).removeList(url);
    } catch (err) {
      this.log(`forgetting a list failed: ${errorCategory(err)}`);
    }
    // Home re-reads its groups (it may hold the list's membership in memory).
    this.set({ groupsRevision: this.snapshot.groupsRevision + 1 });
  }

  private async clearRecords(url: string) {
    const records = this.options.records;
    if (!records) return;
    const keys: string[] = [keptSeqKey(url)];
    for (const prefix of [taskPrefix(url), keptPrefix(url)]) {
      const rows = await records.scan<unknown>(prefix, { onCorrupt: (key) => keys.push(key) });
      keys.push(...rows.map((r) => r.key));
    }
    await records.batch([], keys);
  }

  /**
   * A list created here got another URL (its slug was taken): its controller, task records, kept
   * titles and local data (icon, preferences, group) move there; the old URL leads to it. Text
   * typed in an open editor is kept for Copy (that editor ends with the old controller).
   */
  private async remap(from: string, to: string) {
    // Until the move is done the old URL leads to its retiring (read-only) entry, never a new one.
    const entry = this.entry(from);
    this.moving.set(from, entry);
    try {
      entry.unsubscribe();
      this.entries.delete(from);
      entry.controller.setReadOnly(true, { preservePending: true });
      entry.controller.stageInput();
      await entry.hydrated;
      const tasks = entry.controller.getSnapshot().ui.tasks; // retire() refuses edits from here on
      await entry.controller.retire();
      const records = this.options.records;
      try {
        if (records) await moveRecords(records, from, to);
        await this.options.conflicts?.dropOwner({ kind: 'list', url: from });
        await new LocalMeta(this.options.local).renameList(from, to);
      } catch (err) {
        this.log(`moving a list's records failed: ${errorCategory(err)}`);
      }
      const moved = this.entry(to);
      await moved.hydrated;
      // Without records its tasks (all unsent creates: the list was new) are taken over here.
      if (!records && Object.keys(tasks).length) moved.controller.dispatch({ type: 'setTasks', tasks });
      moved.controller.releaseOrphanHolds();
      moved.controller.resumeWrites();
    } finally {
      // From here the old URL leads to the new one, until the collections lead there themselves.
      this.redirects.set(from, to);
      this.moving.delete(from);
      this.set({ groupsRevision: this.snapshot.groupsRevision + 1 }); // its group membership moved
    }
  }

  /**
   * The cloud list (at a ctag its tasks weren't fully read at) has tasks Forgor didn't know: new
   * ones, or changed since the last read (#29). Compared with the list's restored server copies.
   */
  private async cloudChanged(url: string): Promise<boolean> {
    const { controller, hydrated } = this.entry(url);
    await hydrated;
    const objects = await runInSession(this.options.session, () => this.options.todos.listTodos(url));
    return objects.some((obj) => {
      const uid = parseTodo(obj.ics)?.task.uid;
      const known = uid ? controller.serverEntry(uid) : undefined;
      return !known || known.etag !== obj.etag;
    });
  }

  /** The current local copy of a task. */
  task(listUrl: string, uid: string): Task | undefined {
    return this.entries.get(listUrl)?.controller.getSnapshot().ui.tasks[uid];
  }

  /**
   * An edit made outside the list screen (smart list, search, tag view) goes to the owning list.
   * Refused there (with a notice on that controller) while the list is read-only or held by a move.
   */
  dispatch(listUrl: string, action: Action): boolean {
    return this.controllerFor(listUrl).dispatch(action);
  }

  /** Kept titles over all lists (part of `pendingCount`): they are never sent. */
  keptCount(): number {
    let count = 0;
    for (const { controller } of this.entries.values()) count += controller.getSnapshot().kept.length;
    return count;
  }

  /** Titles kept for Copy/Discard in this list (FX6), e.g. of a list that is gone. Creates nothing. */
  keptTitles(url: string): readonly KeptTitle[] {
    return this.entries.get(url)?.controller.getSnapshot().kept ?? [];
  }

  /** Discards one kept title of the list, or all of them when no id is given (other work stays). */
  discardKept(url: string, id?: number) {
    this.entries.get(url)?.controller.discardKept(id);
  }

  resumeWrites() {
    for (const { controller } of this.entries.values()) controller.resumeWrites();
  }

  /**
   * Resolves when every list's pending writes were sent (or failed). `retry`: writes the server
   * refused are sent again too (the user asked for it, like Retry on the list screen).
   */
  async flush({ retry = false }: { retry?: boolean } = {}): Promise<void> {
    // Together: a list created here holds its task writes until its own create is sent.
    await Promise.all([
      this.collections.flush(),
      ...[...this.entries.values()].map((e) => (retry ? e.controller.retry() : e.controller.flush())),
    ]);
  }

  /**
   * Renames a tag (`to`) or removes it (`to === null`) on every task of every browseable list,
   * matched by trimmed lower-case key (`retagTasks`). Only tasks carrying the tag are written, each
   * with only its CATEGORIES changed. Read-only lists carrying it are not touched and are counted in
   * `skippedReadOnly`. A list whose edit is refused or whose writes did not all go through is in
   * `failedLists` (its URL; the edit stays queued there, like any failed write); the other lists
   * are still written. So is a writable list that never loaded or whose last read failed: its tasks
   * are missing or may be out of date (what it has is still written). `changed` counts the tasks
   * edited.
   */
  async editTag(from: string, to: string | null): Promise<{ changed: number; skippedReadOnly: number; failedLists: string[] }> {
    let changed = 0;
    let skippedReadOnly = 0;
    const writes: Promise<string | undefined>[] = [];
    const unread: string[] = [];
    for (const { url, readOnly } of this.infos) {
      const controller = this.entries.get(url)?.controller;
      const writable = !readOnly && !controller?.getSnapshot().readOnly;
      if (writable && (!controller || controller.unread())) unread.push(url);
      if (!controller) continue;
      const { tasks, changed: uids } = retagTasks(controller.getSnapshot().ui.tasks, from, to);
      if (!uids.length) continue;
      if (!writable) {
        skippedReadOnly++;
        continue;
      }
      if (!this.dispatch(url, { type: 'setTasks', tasks })) {
        writes.push(Promise.resolve(url));
        continue;
      }
      changed += uids.length;
      writes.push(controller.flush().then(() => (uids.some((uid) => controller.hasPendingWrite(uid)) ? url : undefined)));
    }
    const failed = new Set([...unread, ...(await Promise.all(writes))]);
    const failedLists = this.infos.map((i) => i.url).filter((url) => failed.has(url));
    return { changed, skippedReadOnly, failedLists };
  }

  /**
   * Refresh as the list screen does it: read every list first (spec run order: the structural
   * checks see the cloud before anything is sent), then send pending (and refused) writes.
   */
  async sync(): Promise<void> {
    await this.refresh({ full: true });
    await this.flush({ retry: true });
  }

  // -- loading ---------------------------------------------------------------------------------

  /**
   * Concurrent calls share one run; a full refresh asked for while an incremental one runs gets its
   * own run afterwards. `fresh` (implies `full`): the reads must start after this call, e.g. after
   * writes that just landed, so a run already reading is not joined; one full run follows it, shared
   * by every fresh request made meanwhile. Never rejects: failures land in the snapshot.
   */
  refresh(options: { full?: boolean; fresh?: boolean } = {}): Promise<void> {
    const fresh = options.fresh ?? false;
    const full = fresh || (options.full ?? false);
    if (!this.refreshing) {
      const run = this.load(full).finally(() => {
        this.refreshing = null;
      });
      this.refreshing = { run, full };
      return run;
    }
    if (!fresh && (!full || this.refreshing.full)) return this.refreshing.run;
    if (!this.queuedFull) {
      const followUp = () => {
        this.queuedFull = null;
        return this.refresh({ full: true });
      };
      // Also after a rejected run, or `queuedFull` would stay set and every fresh request get it.
      this.queuedFull = this.refreshing.run.then(followUp, followUp);
    }
    return this.queuedFull;
  }

  private async load(full: boolean): Promise<void> {
    this.set({ loading: true });
    const offlineBefore = this.offlineFailures;
    // Spec run order: the lists' own changes (create, fields, delete) go before discovery.
    await this.collections.hydrate();
    await this.collections.flush();
    const [lists] = await Promise.all([this.listLists(), this.refreshDueItems()]);
    if (!lists) {
      this.set({ loading: false });
      return;
    }

    const listed = new Set(lists.map((info) => info.url));
    // Lists known from before (e.g. restored records) count their work once they are hydrated.
    if (this.options.records) for (const url of this.collections.urls()) if (!listed.has(url)) this.entry(url);
    await Promise.all([...this.entries.values()].map((e) => e.hydrated));
    for (const [url, e] of this.entries) {
      if (listed.has(url) || !this.collections.exists(url)) continue;
      e.controller.setReadOnly(true, { preservePending: true }); // nothing more is sent
      if (this.isBrowseable(url)) {
        // Leaving the inventory: text typed into an open editor is kept for Copy/Discard (C1)
        // instead of being lost with the screen, and that editor is retired (it can never commit
        // the text). A blank draft goes (P10). Only at the transition, so a later refresh can't
        // repeat or revive a title the user discarded.
        e.controller.stageInput();
      }
    }
    // Merges fields, records gone and read-only lists' conflicts, forgets lists gone without work.
    this.collections.applyDiscovery(lists);
    for (const [url, e] of this.entries) {
      if (listed.has(url) || this.collections.urls().includes(url) || e.controller.getSnapshot().pending) continue;
      // Never listed and without work: an open screen may still hold the (read-only) controller.
      e.controller.setReadOnly(true, { preservePending: true });
      e.unsubscribe();
      this.entries.delete(url);
    }
    // The listing worked; a network failure elsewhere in this run (e.g. Deck) still counts.
    this.set({ lists: this.infos, error: undefined, offline: this.offlineFailures !== offlineBefore });

    const stale = this.infos.filter((info) => {
      const e = this.entry(info.url);
      return (
        full ||
        info.ctag === undefined ||
        e.reread ||
        e.loadedCtag !== info.ctag ||
        !e.controller.getSnapshot().loadedOnce
      );
    });
    await Promise.all(
      stale.map(async (info) => {
        const e = this.entry(info.url);
        try {
          if (this.options.records) await e.hydrated;
          // A REPORT that protected local writes may have skipped newer remote data.
          const complete = await e.controller.refresh();
          e.loadedCtag = complete ? info.ctag : undefined;
          // Persisted with the list: a later delete skips its task check only at this ctag.
          this.collections.noteLoaded(info.url, e.loadedCtag);
          e.reread = false;
          if (e.resume) {
            // Spec run order: a list's restored writes go after its refresh.
            e.resume = false;
            e.controller.resumeWrites();
          }
        } catch {
          e.loadedCtag = undefined; // already reported through onError; retried next time
          this.collections.noteLoaded(info.url, undefined);
        }
      })
    );
    this.log(`refresh: ${stale.length} of ${this.infos.length} lists fetched`);
    this.set({ loading: false, loadedOnce: true });
  }

  private async listLists(): Promise<TaskListInfo[] | null> {
    try {
      return await runInSession(this.options.session, () => this.options.lists.listTaskLists());
    } catch (err) {
      this.log(`listing lists failed: ${errorCategory(err)}`);
      this.set({ error: this.noteError(err) });
      return null;
    }
  }

  /** Fetches the Deck due items again (e.g. after a card was changed). Never rejects. */
  async refreshDueItems(): Promise<void> {
    const source = this.options.dueItems;
    if (!source) return;
    const request = ++this.dueRequest;
    try {
      const dueItems = await runInSession(this.options.session, () => source.listDueItems());
      if (request !== this.dueRequest) return;
      this.set({ dueItems, dueItemsError: undefined });
    } catch (err) {
      if (request !== this.dueRequest) return;
      this.log(`due items failed: ${errorCategory(err)}`);
      this.set({ dueItemsError: this.noteError(err) });
    }
  }

  /** Classifies a failure into the account-level flags; returns its display text. */
  private noteError(err: unknown): string {
    const e = toAppError(err);
    if (e instanceof AuthError && !this.snapshot.signedOut) this.set({ signedOut: true });
    if (e instanceof OfflineError) {
      this.offlineFailures++;
      if (!this.snapshot.offline) this.set({ offline: true });
    }
    return errorText(e);
  }

  // -- merged snapshot -------------------------------------------------------------------------

  /** The derived parts of the snapshot; keeps `tasks` identical while no list's tasks changed. */
  private merged(): Pick<AccountSnapshot, 'tasks' | 'listErrors' | 'pending' | 'keptLists'> {
    const keptLists: { url: string; name: string; count: number }[] = [];
    const chunks: ListTask[][] = [];
    const listErrors: Record<string, string> = {};
    let pending = this.collections?.getSnapshot().pending ?? 0;
    for (const url of this.orderedUrls()) {
      const e = this.entries.get(url)!;
      const snap = e.controller.getSnapshot();
      if (e.order?.tasks !== snap.ui.tasks) e.order = { tasks: snap.ui.tasks, items: preorder(url, snap.ui.tasks) };
      pending += snap.pending;
      const info = this.listInfo(url);
      if (!info) {
        // Retained for its conflict only; its kept titles stay reachable.
        if (snap.kept.length) keptLists.push({ url, name: this.collections.name(url) ?? 'List', count: snap.kept.length });
        continue;
      }
      chunks.push(e.order.items);
      // Display text (the controller never keeps raw messages).
      if (snap.error) listErrors[url] = snap.error;
    }
    const prev = this.snapshot?.tasks;
    const flat = chunks.flat();
    const same = prev && prev.length === flat.length && flat.every((t, i) => t === prev[i]);
    const prevErrors = this.snapshot?.listErrors;
    const errorsSame =
      prevErrors &&
      Object.keys(prevErrors).length === Object.keys(listErrors).length &&
      Object.entries(listErrors).every(([k, v]) => prevErrors[k] === v);
    return {
      tasks: same ? prev : flat,
      listErrors: errorsSame ? prevErrors : listErrors,
      pending,
      keptLists,
    };
  }

  /** Listed lists in display order, then controllers for lists the listing does not know (yet). */
  private orderedUrls(): string[] {
    const listed = this.infos.map((l) => l.url).filter((url) => this.entries.has(url));
    const known = new Set(listed);
    return [...listed, ...[...this.entries.keys()].filter((url) => !known.has(url))];
  }

  // -- moving between lists --------------------------------------------------------------------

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
    this.movePending++;
    const run = this.moves.then(() => this.move(fromListUrl, uid, toListUrl))
      .finally(() => { this.placing = undefined; this.movePending--; });
    this.moves = run.catch(() => {});
    return run;
  }

  private refuse(message: string): MoveResult {
    this.setNotice(message);
    return { moved: [], remaining: [], placement: 'none', failed: { message } };
  }

  private async move(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveResult> {
    if (fromListUrl === toListUrl) return { moved: [], remaining: [], placement: 'none' };
    const source = this.entry(fromListUrl);
    const target = this.entry(toListUrl);
    if (source.controller.getSnapshot().readOnly || target.controller.getSnapshot().readOnly) {
      return this.refuse(READ_ONLY);
    }

    this.set({ moving: true });
    const [src, dst] = await Promise.allSettled([source.controller.reserve(), target.controller.reserve()]);
    try {
      if (src.status === 'rejected') throw src.reason;
      if (dst.status === 'rejected') throw dst.reason;
      return await this.transfer({ entry: source, lease: src.value }, uid, { entry: target, lease: dst.value }, toListUrl);
    } finally {
      try {
        if (src.status === 'fulfilled') src.value.end();
      } finally {
        try {
          if (dst.status === 'fulfilled') dst.value.end();
        } finally {
          this.set({ moving: false });
        }
      }
    }
  }

  private async transfer(source: Held, uid: string, target: Held, toListUrl: string): Promise<MoveResult> {
    const both = [source, target];
    const unread = both.filter((h) => h.entry.reread || !h.entry.controller.getSnapshot().loadedOnce);
    const readFailures = await this.readAgain(unread);
    if (readFailures.length > 0) return this.refuse(errorText(readFailures[0]));

    const src = source.entry.controller;
    const dst = target.entry.controller;
    const sourceTasks = src.getSnapshot().ui.tasks;
    const { local } = this.options;
    const key = 'transfer.v1.' + JSON.stringify([src.listUrl, uid, toListUrl]);
    const raw = await local.get(key);
    const prior: { uids: string[]; url?: string } | null = raw === null ? null : JSON.parse(raw);
    let rootUrl = prior?.url;
    const matchesTransfer = () => {
      const destination = dst.serverEntry(uid);
      return !!destination && (!rootUrl || destination.url === rootUrl);
    };
    const plan = planMove(sourceTasks, dst.getSnapshot().ui.tasks, uid);
    if (!plan || (plan.resumed && (!prior || !matchesTransfer()))) {
      if (prior) await local.remove(key);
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
    if (plan.resumed) rootUrl = dst.serverEntry(uid)!.url;
    else {
      rootUrl = undefined;
      await local.set(key, JSON.stringify({ uids }));
    }

    // MOVE, parents first. Stops at the first failure.
    let failure: { uid?: string; error: unknown } | undefined;
    const confirmed: string[] = [];
    const arrived: TodoObject[] = [];
    for (const u of toMove) {
      const entry = src.serverEntry(u)!;
      try {
        const res = await runInSession(this.options.session, () => this.options.todos.moveTodo(entry, toListUrl));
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
          const fetched = await runInSession(this.options.session, () => this.options.todos.getTodo(obj.url));
          if (!fetched) throw new ConflictError();
          adopted.push(fetched);
        } catch (error) {
          failure = { error };
        }
      }
    }
    source.lease.release(confirmed.length === toMove.length ? [...confirmed, ...drafts] : confirmed);
    target.lease.adopt(adopted);

    let reason = failure ? this.noteError(failure.error) : undefined;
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
    if (rootArrived && moved.length === toMove.length && matchesTransfer() && !target.entry.reread) {
      target.entry.lastError = undefined;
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
        const error = target.entry.lastError ?? new ConflictError();
        reason = errorText(error); // already classified through the controller's onError
        failure = { error };
        await this.readAgain(both);
      }
    }

    if (!unverified && !target.entry.reread && !matchesTransfer()) {
      placement = 'none';
    }
    if (placement === 'done' || placement === 'none') await local.remove(key);
    else if (rootUrl) await local.set(key, JSON.stringify({ uids, url: rootUrl }));
    this.log(
      `move: ${moved.length} of ${toMove.length} moved, ${remaining.length} left, placement ${placement}` +
        (failure ? ` (${errorCategory(failure.error)})` : '')
    );
    if (remaining.length === 0 && placement === 'done') {
      this.set({ notice: undefined, noticeId: undefined });
      return { moved, remaining, placement };
    }
    const message = reason ?? errorText(new ConflictError());
    let notice = moveNotice({ moved: moved.length, total: toMove.length, remaining, resumed: plan.resumed, message });
    if (unverified) notice = `Partially moved: could not verify the transfer. ${message} Move the task again to check.`;
    else if (recovered && moved.length + remaining.length < toMove.length) {
      notice = `Partially moved: an expected task could not be found. ${message}`;
    }
    this.setNotice(notice);
    const failedUid = failure?.uid;
    return { moved, remaining, placement, failed: failedUid === undefined ? { message } : { uid: failedUid, message } };
  }

  /**
   * Reads the held lists (in parallel). A list that cannot be read is marked to be read before the
   * next move (and by the next refresh). Returns the failures.
   */
  private async readAgain(lists: readonly Held[]): Promise<unknown[]> {
    const results = await Promise.allSettled(lists.map((h) => runInSession(this.options.session, () => h.lease.refresh())));
    const failures: unknown[] = [];
    results.forEach((r, i) => {
      const entry = lists[i].entry;
      if (r.status === 'fulfilled') {
        entry.reread = false;
      } else {
        entry.reread = true;
        entry.loadedCtag = undefined;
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
function planMove(source: TaskMap, target: TaskMap, uid: string): { uids: string[]; resumed: boolean } | undefined {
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

/** Every task of a list in tree pre-order (completed included). */
function preorder(listUrl: string, tasks: TaskMap): ListTask[] {
  const rows = flattenVisible(tasks, { collapsed: new Set(), showCompleted: true });
  return rows.map((r) => ({ listUrl, task: r.task }));
}

/** Moves a list's task records and kept titles to another list URL (one batch). */
async function moveRecords(records: SyncStore, from: string, to: string) {
  const puts: { key: string; value: unknown }[] = [];
  const deletes: string[] = [];
  const tasks = await records.scan<unknown>(taskPrefix(from), { onCorrupt: () => undefined });
  for (const { key, value } of tasks) {
    puts.push({ key: taskPrefix(to) + key.slice(taskPrefix(from).length), value });
    deletes.push(key);
  }
  const kept = await records.scan<KeptTitle>(keptPrefix(from), { onCorrupt: () => undefined });
  for (const { key, value } of kept) {
    puts.push({ key: keptPrefix(to) + key.slice(keptPrefix(from).length), value: { ...value, listUrl: to } });
    deletes.push(key);
  }
  const seq = await records.get<unknown>(keptSeqKey(from)).catch(() => undefined);
  if (seq !== undefined) {
    puts.push({ key: keptSeqKey(to), value: seq });
    deletes.push(keptSeqKey(from));
  }
  await records.batch(puts, deletes);
}
