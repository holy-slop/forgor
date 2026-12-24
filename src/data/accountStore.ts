import { runInSession, type WriteSession } from './session';
import { flattenVisible, parseTodo, retagTasks, type Action, type ListTask, type Task, type TaskMap } from '../model';
import { AccountCache } from './accountCache';
import { PendingTagEdits } from './deck/tagEdits';
import type { TaskListInfo, TaskListsApi, TodoStore } from './caldav';
import { CollectionController, type CollectionTasksHost, type ListWork } from './collections';
import type { DueItem, DueItemsSource } from './dueItems';
import { AuthError, OfflineError, toAppError } from './errors';
import { errorCategory, errorText, OFFLINE_TEXT } from './errorText';
import { LocalMeta, type KeyValueStore } from './local';
import { arriving, NO_LOCKS, STILL_MOVING, withoutMoving, type MovingLocks } from './movingLocks';
import { ClosableSyncStore, MemorySyncStore, type SyncStore } from './sync/store';
import { ConflictCenter, type Conflict } from './sync/conflicts';
import type { Connectivity } from './sync/connectivity';
import { TaskListController, type KeptTitle } from './taskListController';
import { TransferRunner, type MoveResult, type TransferList } from './transfers';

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
 * - `moveTask` moves a task and its subtree to another list (`TransferRunner`, transfers.ts). Both
 *   lists are held for the whole move: edits to either are refused (`moving`, `ControllerSnapshot.reserved`).
 *   Offline (with `records`) the move is queued and `runQueued` runs it later. Until then `tasks`
 *   shows the subtree at the end of the target (`moving: true`) instead of in its source, and an
 *   edit of it made through the target (`dispatch`) is refused by its source.
 * - Account-level failures from any request: `AuthError` sets `signedOut` (the app password is no
 *   longer valid: sign in again), `OfflineError` sets `offline` until a later listing succeeds in a
 *   refresh without network failures. In the app the sync scheduler owns `offline` (`followSync`):
 *   the failure goes to it, and its state is shown. Offline is a state, not an error: it sets no `error` or
 *   `dueItemsError` text, and while the account is offline a list's failure to reach the server is
 *   no `listErrors` text either (screens show the offline status line, `waitingCount`).
 * - Cold start (with `records`): `hydrate()` restores the conflicts, the lists (their last
 *   discovery), queued moves, every list's tasks and the due items before any request, so the
 *   account shows offline as it was (accountCache.ts). `refresh` hydrates first.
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
   * src/model/queries. Lists retained only for recovery are left out. A subtree a queued move
   * takes to another list is listed at the end of that list, its top task top level and last, with
   * `moving: true` (not in the list it leaves).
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
  /** Unsent work that will sync (`pendingCount` without kept titles): the offline status line counts it. */
  waitingCount: number;
  /** The device store's trouble with the lists themselves (their changes wait): the status line's, never dismissed. */
  storageError?: string;
  /** Why the list of lists could not be loaded (display text; never for being offline). */
  error?: string;
  /** Why the Deck due items could not be loaded (display text). */
  dueItemsError?: string;
  /** The moves made offline couldn't be read on this device (display text): list deletes wait. */
  movesError?: string;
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

/** Unsent work kept outside the account store that it counts (`countPending`). */
export interface PendingSource {
  pendingCount(): number;
  subscribe(listener: () => void): () => void;
  /** Its device store's trouble, for the status line (`storageError`). */
  storageError?(): string | undefined;
  /** The conflict holds work counted in `pendingCount` (so it isn't counted again). */
  covers?(conflict: Conflict): boolean;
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
  /** Offline (`online === false`), a move between lists is queued without trying (needs `records`). */
  connectivity?: Connectivity;
  /** A local edit of a task or of a list itself (the sync scheduler's `noteEdit`). */
  onEdit?: () => void;
}

/** The sync scheduler's offline state, as the store follows it (`followSync`). */
export interface OfflineFeed {
  getSnapshot(): { offline: boolean };
  subscribe(listener: () => void): () => void;
  /** A request failed: the scheduler classifies it (offline failures set its state and back off). */
  noteFailure(err: unknown): void;
}

const unsupported = () => Promise.reject(new Error('Changing task lists is not supported here'));

interface ListEntry extends TransferList {
  controller: TaskListController;
  unsubscribe: () => void;
  /** The controller's hydration (resolved at once without `records`). */
  hydrated: Promise<void>;
  /** Writes restored by hydration are resumed after the first successful refresh. */
  resume: boolean;
  /** The list existed and was shown when last checked: a change of either resumes its writes. */
  live: boolean;
  /** What the list-level conflicts depend on, when last reviewed. */
  reviewed?: string;
  /**
   * Cached pre-order of the controller's tasks (by identity of its task map and locks), without the
   * subtrees queued moves take away, and those subtrees per list they move to.
   */
  order?: { tasks: TaskMap; locks: MovingLocks; items: ListTask[]; leaving: Map<string, ListTask[]> };
}

const MOVES_UNREADABLE = "Moves made offline couldn't be read on this device. Deleted lists wait until they can.";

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
  /** The sync scheduler, once followed: it owns `offline` (`followSync`). */
  private feed: OfflineFeed | undefined;
  private dueRequest = 0;
  private homePending = 0;
  private noticeSeq = 0;

  /**
   * Unsent work (the Discard warning): the lists' (kept titles too), Home's writes, queued moves, tag
   * edits not planned onto boards (planned ones are their boards' ops), the other sources (the board
   * list, the live board controllers) and conflicts no counted work stands behind.
   */
  pendingCount() {
    return this.snapshot.pending + this.homePending + this.transfers.pendingCount() + this.tagEdits.unplanned +
      this.otherPending() + this.bareConflicts();
  }

  /**
   * Open conflicts that hold no work counted elsewhere ("Conflicts count toward pending", each item
   * once). A conflicted task or card is held and stays pending in its list or board, so it counts
   * there; a list conflict is its list's own change or the tasks' work it keeps; a move's conflict
   * is its queued move; the board list's are its creates and moves. Restored ones without their work (e.g. a board with no live controller) count here.
   */
  private bareConflicts(): number {
    let count = 0;
    for (const conflict of this.conflicts?.getSnapshot().conflicts ?? []) if (!this.covered(conflict)) count++;
    return count;
  }

  private covered(conflict: Conflict): boolean {
    const { owner, object } = conflict;
    switch (owner.kind) {
      case 'list': {
        const controller = this.entries.get(owner.url)?.controller;
        return !!controller && (controller.hasPendingWrite(object.key) || controller.isHeld(object.key));
      }
      case 'collections': {
        // The list's own change, or its tasks' work the conflict keeps (gone or read-only lists).
        if (this.collections?.hasChange(object.key)) return true;
        return (this.entries.get(object.key)?.controller.getSnapshot().pending ?? 0) > 0;
      }
      case 'transfer':
        return this.transfers?.holds(owner.id) ?? false;
      default:
        for (const source of this.others ?? []) if (source.covers?.(conflict)) return true;
        return false;
    }
  }

  /** Other unsent work the account counts (the board list's queued creates, deck/boardList.ts). */
  private readonly others = new Set<PendingSource>();

  /** Counts `source`'s unsent work toward `pendingCount` and the waiting count. Returns the undo. */
  countPending(source: PendingSource): () => void {
    this.others.add(source);
    const unsubscribe = source.subscribe(() => this.set({})); // waitingCount
    this.set({});
    return () => {
      unsubscribe();
      if (this.others.delete(source)) this.set({});
    };
  }

  private otherPending(): number {
    let count = 0;
    for (const source of this.others ?? []) count += source.pendingCount();
    return count;
  }

  private otherStorageError(): string | undefined {
    for (const source of this.others ?? []) {
      const error = source.storageError?.();
      if (error) return error;
    }
    return undefined;
  }

  async homeWrite(write: () => Promise<void>) {
    this.homePending++;
    this.set({}); // waitingCount
    try {
      await runInSession(this.options.session, write);
    } finally {
      this.homePending--;
      this.set({});
    }
  }

  private snapshot: AccountSnapshot = {
    lists: [],
    tasks: [],
    dueItems: [],
    loading: false,
    loadedOnce: false,
    signedOut: false,
    offline: false,
    waitingCount: 0,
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
  private readonly transfers: TransferRunner;
  /** Tag edits made everywhere without a live board listing: planned again over the next one (deck/tagEdits.ts). */
  readonly tagEdits: PendingTagEdits;
  private readonly unsubscribeTagEdits: () => void;
  private readonly unsubscribeCollections: () => void;
  private readonly unsubscribeConflicts: () => void;
  private shownLists: readonly TaskListInfo[] = [];
  /** `options.records`, closed by `dispose`: nothing is stored after it. */
  private readonly records: ClosableSyncStore | undefined;
  private readonly cache: AccountCache;
  /** `dispose` was called: no controller is made or kept any more. */
  private disposed = false;

  constructor(private readonly options: AccountStoreOptions) {
    this.records = options.records && new ClosableSyncStore(options.records);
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
      records: this.records ?? new MemorySyncStore(),
      conflicts: this.conflicts,
      session: options.session,
      now: options.now,
      log: options.log,
      onError: (err) => this.noteError(err),
      onRemap: (from, to) => this.remap(from, to),
      onEdit: options.onEdit,
      tasks: this.collectionHost(),
    });
    this.unsubscribeCollections = this.collections.subscribe(() => this.collectionsChanged());
    this.tagEdits = new PendingTagEdits(this.records, options.log);
    this.unsubscribeTagEdits = this.tagEdits.subscribe(() => this.set({})); // waitingCount
    this.unsubscribeConflicts = this.conflicts.subscribe(() => this.set({})); // waitingCount
    this.transfers = new TransferRunner({
      todos: options.todos,
      session: options.session,
      local: options.local,
      records: this.records,
      conflicts: this.conflicts,
      connectivity: options.connectivity,
      log: options.log,
      host: {
        list: (url) => this.entry(url),
        noteError: (err) => this.noteError(err),
        setMoving: (moving) => this.set({ moving }),
        setNotice: (notice) => this.setNotice(notice),
        ready: (url) => this.collections.exists(url) && this.isBrowseable(url),
        leaving: (url) => this.collections.exists(url) && this.collections.deleting(url),
        keepList: (url) => this.collections.keep(url),
        listName: (url) => this.listInfo(url)?.displayName ?? this.collections.name(url) ?? '',
        locate: (uid, except) => this.locate(uid, except),
      },
    });
    this.cache = new AccountCache(this.records, {
      conflicts: this.conflicts,
      collections: this.collections,
      hydrateQueue: () => this.hydrateQueue(),
      list: (url) => this.entry(url),
      disposed: () => this.disposed,
      lists: () => [...this.entries],
      restored: (dueItems, lists) => {
        this.applyAccess(); // restored lists that are gone or read-only send nothing
        this.set({ ...(dueItems ? { dueItems } : {}), ...(lists ? { loadedOnce: true } : {}) });
      },
      log: (message) => this.log(message),
    });
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): AccountSnapshot => this.snapshot;

  private set(patch: Partial<AccountSnapshot>) {
    const next = { ...this.snapshot, ...patch };
    this.snapshot = { ...next, ...this.merged(next.offline) };
    for (const l of this.listeners) l();
  }

  private log(message: string) {
    this.options.log?.(message);
  }

  /** The notice with this id (default: the current one) was seen. A stale id clears nothing. */
  clearNotice(id = this.snapshot.noticeId) {
    if (id === this.snapshot.noticeId) this.set({ notice: undefined, noticeId: undefined });
  }

  private setNotice(notice: string | undefined) {
    this.set({ notice, noticeId: notice === undefined ? undefined : ++this.noticeSeq });
  }

  /**
   * Stops listening to the controllers and stops their retry timers (the store is not used
   * afterwards). Nothing is stored from here on, so a store cleared at sign-out stays empty.
   */
  dispose() {
    this.disposed = true;
    this.records?.close();
    for (const e of [...this.entries.values(), ...this.moving.values()]) {
      e.unsubscribe();
      e.controller.dispose();
    }
    this.entries.clear();
    this.unsubscribeCollections();
    this.unsubscribeTagEdits();
    this.unsubscribeConflicts();
    this.collections.dispose();
    this.listeners.clear();
  }

  /**
   * Restores the account from its records once, before any request (`AccountCache`; later calls
   * share the run, `refresh` calls it first). Never rejects.
   */
  hydrate(): Promise<void> {
    return Promise.all([this.cache.hydrate(), this.tagEdits.hydrate()]).then(() => undefined);
  }

  /**
   * The sync scheduler owns `offline` from now on (the status line's one source): the store shows
   * its state and reports offline failures to it instead of keeping its own. Returns the undo.
   * Without one (scripts, tests) the store keeps its own: set by a network failure, cleared by a
   * refresh without one.
   */
  followSync(feed: OfflineFeed): () => void {
    this.feed = feed;
    const follow = () => {
      const { offline } = feed.getSnapshot();
      if (this.feed === feed && offline !== this.snapshot.offline) this.set({ offline });
    };
    const unsubscribe = feed.subscribe(follow);
    follow();
    return () => {
      unsubscribe();
      if (this.feed === feed) this.feed = undefined;
    };
  }

  /** The conflicts were read by `hydrate`: a board's holds whose conflict is missing may be released. */
  conflictsLoaded(): boolean {
    return this.cache.conflictsReady;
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
      const created = { reread: false, resume: this.records !== undefined } as ListEntry;
      created.controller = new TaskListController(this.options.todos, listUrl, {
        session: this.options.session,
        readOnly: this.listInfo(listUrl)?.readOnly ?? false,
        now: this.options.now,
        log: this.options.log,
        onError: (err) => {
          created.lastError = err;
          this.noteError(err);
        },
        records: this.records,
        conflicts: this.options.conflicts,
        listName: () => this.listInfo(listUrl)?.displayName ?? '',
        exists: () => this.collections.exists(listUrl),
        onEdit: this.options.onEdit,
      });
      created.live = this.isLive(listUrl);
      created.hydrated = created.controller.hydrate();
      if (this.disposed) {
        // Asked for after dispose (e.g. by a screen still unmounting): it never stores or sends.
        created.controller.dispose();
        return created;
      }
      this.cache.created(created.controller, created.hydrated);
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
    this.applyAccess();
    this.set({ lists: this.infos });
  }

  /** The lists' controllers follow the collections: read-only, or writable and sending. */
  private applyAccess() {
    const known = new Set(this.collections.urls());
    for (const [url, e] of this.entries) {
      if (!known.has(url)) continue; // never listed: load decides
      const info = this.listInfo(url);
      // Unsent work of a list that is gone or read-only waits for its conflict (preserved). A list
      // waiting to be deleted stays writable while queued moves leave it (they send its edits first).
      const leaving = this.collections.deleting(url) && this.transfers.isSource(url);
      e.controller.setReadOnly(info?.readOnly ?? !leaving, { preservePending: true });
      const live = this.isLive(url);
      if (live && !e.live) e.controller.resumeWrites(); // created, back, or kept
      e.live = live;
    }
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
      // A list's delete waits for the queued moves that leave it (`runQueued` sends it after them).
      blocked: (url) => this.transfers.isSource(url),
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
    // Queued moves from or to it are dropped (their subtrees editable again), before a queued run reaches them.
    const transfers = this.transfers.forget(url).catch((err) => this.log(`forgetting a list's moves failed: ${errorCategory(err)}`));
    const entry = this.entries.get(url);
    if (entry) {
      entry.unsubscribe();
      this.entries.delete(url);
      this.set({});
      await entry.hydrated;
      await entry.controller.retire();
    }
    try {
      await this.cache.forget(url);
      await this.options.conflicts?.dropOwner({ kind: 'list', url });
      // Only now: a delete held on #29 and kept, or refused, keeps the icon, preferences and group.
      await new LocalMeta(this.options.local).removeList(url);
    } catch (err) {
      this.log(`forgetting a list failed: ${errorCategory(err)}`);
    }
    await transfers;
    // Home re-reads its groups (it may hold the list's membership in memory).
    this.set({ groupsRevision: this.snapshot.groupsRevision + 1 });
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
      const records = this.records;
      try {
        await this.cache.move(from, to);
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
      // Queued moves from or to the list follow it (their subtrees are locked again there).
      await this.transfers.remap(from, to).catch((err) => this.log(`moving a list's transfers failed: ${errorCategory(err)}`));
    } finally {
      // From here the old URL leads to the new one, until the collections lead there themselves.
      this.redirects.set(from, to);
      this.moving.delete(from);
      this.set({ groupsRevision: this.snapshot.groupsRevision + 1 }); // its group membership moved
    }
  }

  /**
   * The browseable list other than `except` whose server copy has the task (a queued move's task
   * the cloud moved, #22). Lists never read, or whose last read failed, are read first. `null`: no
   * list has it; `undefined`: a list could not be read (it may be there).
   */
  private async locate(uid: string, except: readonly string[]): Promise<string | null | undefined> {
    let unknown = false;
    for (const { url } of this.infos) {
      if (except.includes(url)) continue;
      const { controller, hydrated } = this.entry(url);
      if (controller.unread()) {
        await hydrated;
        await controller.refresh().catch(() => undefined); // reported through onError
        if (controller.unread()) {
          unknown = true;
          continue;
        }
      }
      if (controller.serverEntry(uid)) return url;
    }
    return unknown ? undefined : null;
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
   * A task shown moving into the list can't be edited until it has synced (a notice on this list).
   */
  dispatch(listUrl: string, action: Action): boolean {
    const controller = this.controllerFor(listUrl);
    if ('uid' in action && !controller.getSnapshot().ui.tasks[action.uid] && this.isMovingInto(listUrl, action.uid)) {
      controller.note(STILL_MOVING);
      return false;
    }
    return controller.dispatch(action);
  }

  /** A queued move brings the task to this list (it is still in its source). */
  private isMovingInto(listUrl: string, uid: string): boolean {
    return [...this.entries.values()].some((e) => e.controller.movingTarget(uid) === listUrl);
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

  /** A list's writes wait after a failure another try may get past (`TaskListController.stalled`): the sync backoff retries. */
  stalled(): boolean {
    return [...this.entries.values()].some((e) => e.controller.stalled());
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
      const { ui } = controller.getSnapshot();
      const retagged = retagTasks(ui.tasks, from, to);
      const uids = retagged.changed;
      if (!uids.length) continue;
      const tasks = { ...ui.tasks };
      for (const uid of uids) tasks[uid] = retagged.tasks[uid];
      if (!writable) {
        skippedReadOnly++;
        continue;
      }
      // Also a subtree a queued move takes away: the edit is sent before its move.
      if (!controller.dispatchWithMoving({ type: 'setTasks', tasks })) {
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
   * by every fresh request made meanwhile. `due: false`: the Deck due items are left out (the sync
   * scheduler reads them last; a joined run may still read them). Never rejects: failures land in
   * the snapshot.
   */
  refresh(options: { full?: boolean; fresh?: boolean; due?: boolean } = {}): Promise<void> {
    const fresh = options.fresh ?? false;
    const full = fresh || (options.full ?? false);
    if (!this.refreshing) {
      const run = this.load(full, options.due ?? true).finally(() => {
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

  private async load(full: boolean, due: boolean): Promise<void> {
    this.set({ loading: true });
    const offlineBefore = this.offlineFailures;
    // Cold start first (conflicts, lists, records); then, spec run order: the lists' own changes
    // (create, fields, delete) go before discovery.
    await this.hydrate();
    if (this.disposed) return;
    // Queued moves lock their subtrees before the lists show them.
    await this.hydrateQueue();
    await this.collections.flush();
    const [lists] = await Promise.all([this.listLists(), due ? this.refreshDueItems() : undefined]);
    if (!lists) {
      this.set({ loading: false });
      return;
    }

    const listed = new Set(lists.map((info) => info.url));
    // Lists known from before (e.g. restored records) count their work once they are hydrated.
    if (this.records) for (const url of this.collections.urls()) if (!listed.has(url)) this.entry(url);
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
    // The listing worked; a network failure elsewhere in this run (e.g. Deck) still counts. (A
    // followed scheduler clears `offline` itself, after a whole pass.)
    this.set({ lists: this.infos, error: undefined, ...(this.feed ? {} : { offline: this.offlineFailures !== offlineBefore }) });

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
          if (this.records) await e.hydrated;
          // A REPORT that protected local writes may have skipped newer remote data.
          const complete = await e.controller.refresh();
          await this.cache.read(info.url);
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
      this.set({ error: this.shownError(err) });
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
      await this.cache.due(dueItems);
    } catch (err) {
      if (request !== this.dueRequest) return;
      this.log(`due items failed: ${errorCategory(err)}`);
      this.set({ dueItemsError: this.shownError(err) });
    }
  }

  /** Notes the failure (`noteError`); its display text, none for being offline (a state, not an error). */
  private shownError(err: unknown): string | undefined {
    const text = this.noteError(err);
    return text === OFFLINE_TEXT ? undefined : text;
  }

  /** Classifies a failure into the account-level flags; returns its display text. */
  private noteError(err: unknown): string {
    const e = toAppError(err);
    if (e instanceof AuthError && !this.snapshot.signedOut) this.set({ signedOut: true });
    if (e instanceof OfflineError) {
      this.offlineFailures++;
      if (this.feed) this.feed.noteFailure(e);
      else if (!this.snapshot.offline) this.set({ offline: true });
    }
    return errorText(e);
  }

  // -- merged snapshot -------------------------------------------------------------------------

  /** The derived parts of the snapshot; keeps `tasks` identical while no list's tasks changed. */
  private merged(offline: boolean): Pick<AccountSnapshot, 'tasks' | 'listErrors' | 'pending' | 'keptLists' | 'waitingCount' | 'storageError'> {
    const keptLists: { url: string; name: string; count: number }[] = [];
    const chunks = new Map<string, ListTask[]>();
    const arrivals = new Map<string, ListTask[]>();
    const listErrors: Record<string, string> = {};
    let pending = this.collections?.getSnapshot().pending ?? 0;
    let kept = 0;
    for (const url of this.orderedUrls()) {
      const e = this.entries.get(url)!;
      const snap = e.controller.getSnapshot();
      if (e.order?.tasks !== snap.ui.tasks || e.order.locks !== snap.movingTo) e.order = listView(url, snap.ui.tasks, snap.movingTo);
      pending += snap.pending;
      kept += snap.kept.length;
      // Also from a list that is not shown (e.g. waiting to be deleted): its moves still arrive.
      for (const [to, rows] of e.order.leaving) arrivals.set(to, [...(arrivals.get(to) ?? []), ...rows]);
      const info = this.listInfo(url);
      if (!info) {
        // Retained for its conflict only; its kept titles stay reachable.
        if (snap.kept.length) keptLists.push({ url, name: this.collections.name(url) ?? 'List', count: snap.kept.length });
        continue;
      }
      chunks.set(url, e.order.items);
      // Display text (the controller never keeps raw messages). Offline, it is the status line's.
      if (snap.error && !(offline && snap.error === OFFLINE_TEXT)) listErrors[url] = snap.error;
    }
    const prev = this.snapshot?.tasks;
    const flat = [...chunks].flatMap(([url, items]) => [...items, ...(arrivals.get(url) ?? [])]);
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
      // As `pendingCount`, without the kept titles (they never sync), and with every remembered tag
      // edit (a planned one also waits to be planned again over the next listing, D4).
      waitingCount: pending - kept + this.homePending + (this.transfers?.pendingCount() ?? 0) + (this.tagEdits?.count ?? 0) +
        this.otherPending() + this.bareConflicts(),
      storageError: this.collections?.getSnapshot().error ?? this.otherStorageError(),
    };
  }

  /** Listed lists in display order, then controllers for lists the listing does not know (yet). */
  private orderedUrls(): string[] {
    const listed = this.infos.map((l) => l.url).filter((url) => this.entries.has(url));
    const known = new Set(listed);
    return [...listed, ...[...this.entries.keys()].filter((url) => !known.has(url))];
  }

  // -- moving between lists --------------------------------------------------------------------

  /** Moves a task with all its subtasks to the end of another list's top level (`TransferRunner.moveTask`). */
  moveTask(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveResult> {
    return this.transfers.moveTask(fromListUrl, uid, toListUrl);
  }

  /**
   * Runs the moves queued offline, in FIFO order (`TransferRunner.runQueued`; the scheduler calls
   * it), then sends the list deletes that waited for them. Never rejects.
   */
  async runQueued(): Promise<void> {
    await this.hydrateQueue();
    await this.transfers.runQueued();
    await this.collections.flush();
  }

  /** Loads the queued moves (their subtrees lock); the lists they leave stay writable for them. */
  private async hydrateQueue() {
    try {
      await this.transfers.hydrate();
      if (this.snapshot.movesError) this.set({ movesError: undefined });
    } catch (err) {
      // Every list delete waits until the queue can be read (`isSource`); tried again each run.
      this.log(`loading queued moves failed: ${errorCategory(err)}`);
      this.set({ movesError: MOVES_UNREADABLE });
    }
    this.applyAccess();
  }
}

/** Every task of a list in tree pre-order (completed included). */
function preorder(listUrl: string, tasks: TaskMap, moving = false): ListTask[] {
  const rows = flattenVisible(tasks, { collapsed: new Set(), showCompleted: true });
  return rows.map((r) => (moving ? { listUrl, task: r.task, moving } : { listUrl, task: r.task }));
}

/** A list's rows without the subtrees queued moves take away, and those subtrees per list they move to. */
function listView(url: string, tasks: TaskMap, locks: MovingLocks): NonNullable<ListEntry['order']> {
  if (locks === NO_LOCKS) return { tasks, locks, items: preorder(url, tasks), leaving: new Map() };
  const leaving = new Map([...arriving(tasks, locks)].map(([to, moving]) => [to, preorder(to, moving, true)]));
  return { tasks, locks, items: preorder(url, withoutMoving(tasks, locks)), leaving };
}
