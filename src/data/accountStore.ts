import { descendantsOf, flattenVisible, type Action, type ListTask, type Task, type TaskMap } from '../model';
import type { ListCollections, TaskListInfo, TodoObject, TodoStore } from './caldav';
import type { DueItem, DueItemsSource } from './dueItems';
import { AuthError, OfflineError, toAppError } from './errors';
import { TaskListController } from './taskListController';

/**
 * Every task list of one account. UI-agnostic, `useSyncExternalStore` protocol like
 * `TaskListController`: screens subscribe to the merged snapshot (smart lists, search, tags) or to
 * one list's controller (`controllerFor`).
 *
 * - One `TaskListController` per list, kept for the store's lifetime (list screens keep their
 *   state across pushes).
 * - `refresh()` lists the collections, then fetches the lists in parallel. A list is fetched again
 *   only when its ctag changed since its last successful load (or it never loaded, or the server
 *   sends no ctag); `refresh({ full: true })` fetches every list.
 * - Edits made from a smart list go to the owning list's controller (`dispatch(listUrl, action)`).
 * - `moveTask` moves a task and its subtree to another list (WebDAV MOVE).
 * - Account-level failures from any request: `AuthError` sets `signedOut` (the app password is no
 *   longer valid: sign in again), `OfflineError` sets `offline` until the next successful listing.
 */

export interface AccountSnapshot {
  /** Display order: `order` ascending (lists without one last), then name. */
  lists: readonly TaskListInfo[];
  /** Every task of every loaded list: list by list, each list in tree pre-order. Feed to src/model/queries. */
  tasks: readonly ListTask[];
  /** Deck cards with a due date (for Today and Scheduled). */
  dueItems: readonly DueItem[];
  loading: boolean;
  loadedOnce: boolean;
  /** A request was refused with 401: the stored sign-in no longer works. */
  signedOut: boolean;
  /** The last listing (or a later request) could not reach the server. */
  offline: boolean;
  /** Why the list of lists could not be loaded. */
  error?: string;
  dueItemsError?: string;
  /** List URL -> the error of that list's last load or write. */
  listErrors: Readonly<Record<string, string>>;
  /** Unsynced task writes over all lists. */
  pending: number;
  moving: boolean;
  /** Last user-facing message from a move; cleared by `clearNotice`. */
  notice?: string;
}

export interface AccountStoreOptions {
  todos: TodoStore;
  lists: Pick<ListCollections, 'listTaskLists'>;
  /** Deck cards with a due date; omitted when Deck is unavailable (e.g. the demo without boards). */
  dueItems?: DueItemsSource;
  now?: () => Date;
  /** Never receives task contents or credentials. */
  log?: (message: string) => void;
}

export interface MoveResult {
  /** UIDs now in the target list, in the order they were moved (the task first, then its subtasks). */
  moved: string[];
  /** Why the move was refused or stopped (`uid`: the task that failed to move). */
  failed?: { uid?: string; message: string };
}

const READ_ONLY = 'This list is read-only.';
const GONE = 'The task no longer exists.';
const UNSAVED = 'Changes to this task are not saved yet. Try again.';
const UID_TAKEN = 'The target list already has a task with the same identity.';

interface ListEntry {
  controller: TaskListController;
  unsubscribe: () => void;
  /** ctag of the listing that preceded the last successful load. */
  loadedCtag?: string;
  /** Cached pre-order of the controller's tasks (by identity of its task map). */
  order?: { tasks: TaskMap; items: ListTask[] };
}

export class AccountStore {
  private readonly listeners = new Set<() => void>();
  private readonly entries = new Map<string, ListEntry>();
  private infos: TaskListInfo[] = [];
  private refreshing: Promise<void> | null = null;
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
    moving: false,
  };

  constructor(private readonly options: AccountStoreOptions) {}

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

  clearNotice() {
    this.set({ notice: undefined });
  }

  /** Stops listening to the controllers (the store is not used afterwards). */
  dispose() {
    for (const e of this.entries.values()) e.unsubscribe();
    this.entries.clear();
    this.listeners.clear();
  }

  // -- lists and controllers ---------------------------------------------------------------------

  listInfo(listUrl: string): TaskListInfo | undefined {
    return this.infos.find((l) => l.url === listUrl);
  }

  /** The list's controller (created on first use; read-only when the listing says so). */
  controllerFor(listUrl: string): TaskListController {
    return this.entry(listUrl).controller;
  }

  private entry(listUrl: string): ListEntry {
    let entry = this.entries.get(listUrl);
    if (!entry) {
      const controller = new TaskListController(this.options.todos, listUrl, {
        readOnly: this.listInfo(listUrl)?.readOnly ?? false,
        now: this.options.now,
        log: this.options.log,
        onError: (err) => this.noteError(err),
      });
      entry = { controller, unsubscribe: controller.subscribe(() => this.set({})) };
      this.entries.set(listUrl, entry);
    }
    return entry;
  }

  /** The current local copy of a task. */
  task(listUrl: string, uid: string): Task | undefined {
    return this.entries.get(listUrl)?.controller.getSnapshot().ui.tasks[uid];
  }

  /** An edit made outside the list screen (smart list, search, tag view) goes to the owning list. */
  dispatch(listUrl: string, action: Action): void {
    this.controllerFor(listUrl).dispatch(action);
  }

  /** Resolves when every list's pending writes were sent (or failed). */
  async flush(): Promise<void> {
    await Promise.all([...this.entries.values()].map((e) => e.controller.flush()));
  }

  // -- loading ---------------------------------------------------------------------------------

  /** Concurrent calls share one run. Never rejects: failures land in the snapshot. */
  refresh(options: { full?: boolean } = {}): Promise<void> {
    if (!this.refreshing) {
      this.refreshing = this.load(options.full ?? false).finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async load(full: boolean): Promise<void> {
    this.set({ loading: true });
    const [lists] = await Promise.all([this.listLists(), this.refreshDueItems()]);
    if (!lists) {
      this.set({ loading: false });
      return;
    }

    this.infos = sortLists(lists);
    const urls = new Set(this.infos.map((l) => l.url));
    for (const [url, e] of this.entries) {
      if (!urls.has(url)) {
        e.unsubscribe();
        this.entries.delete(url);
      }
    }
    this.set({ lists: this.infos, error: undefined, offline: false });

    const stale = this.infos.filter((info) => {
      const e = this.entry(info.url);
      return full || info.ctag === undefined || e.loadedCtag !== info.ctag || !e.controller.getSnapshot().loadedOnce;
    });
    await Promise.all(
      stale.map(async (info) => {
        const e = this.entry(info.url);
        try {
          await e.controller.refresh();
          e.loadedCtag = info.ctag;
        } catch {
          e.loadedCtag = undefined; // already reported through onError; retried next time
        }
      })
    );
    this.log(`refresh: ${stale.length} of ${this.infos.length} lists fetched`);
    this.set({ loading: false, loadedOnce: true });
  }

  private async listLists(): Promise<TaskListInfo[] | null> {
    try {
      return await this.options.lists.listTaskLists();
    } catch (err) {
      this.set({ error: this.noteError(err).message });
      return null;
    }
  }

  /** Fetches the Deck due items again (e.g. after a card was changed). Never rejects. */
  async refreshDueItems(): Promise<void> {
    const source = this.options.dueItems;
    if (!source) return;
    try {
      const dueItems = await source.listDueItems();
      this.set({ dueItems, dueItemsError: undefined });
    } catch (err) {
      this.set({ dueItemsError: this.noteError(err).message });
    }
  }

  /** Classifies a failure into the account-level flags; returns the classified error. */
  private noteError(err: unknown): Error {
    const e = toAppError(err);
    if (e instanceof AuthError && !this.snapshot.signedOut) this.set({ signedOut: true });
    if (e instanceof OfflineError && !this.snapshot.offline) this.set({ offline: true });
    return e;
  }

  // -- merged snapshot -------------------------------------------------------------------------

  /** The derived parts of the snapshot; keeps `tasks` identical while no list's tasks changed. */
  private merged(): Pick<AccountSnapshot, 'tasks' | 'listErrors' | 'pending'> {
    const chunks: ListTask[][] = [];
    const listErrors: Record<string, string> = {};
    let pending = 0;
    for (const url of this.orderedUrls()) {
      const e = this.entries.get(url)!;
      const snap = e.controller.getSnapshot();
      if (e.order?.tasks !== snap.ui.tasks) e.order = { tasks: snap.ui.tasks, items: preorder(url, snap.ui.tasks) };
      chunks.push(e.order.items);
      if (snap.error) listErrors[url] = snap.error;
      pending += snap.pending;
    }
    const prev = this.snapshot?.tasks;
    const flat = chunks.flat();
    const same = prev && prev.length === flat.length && flat.every((t, i) => t === prev[i]);
    const prevErrors = this.snapshot?.listErrors;
    const errorsSame =
      prevErrors &&
      Object.keys(prevErrors).length === Object.keys(listErrors).length &&
      Object.entries(listErrors).every(([k, v]) => prevErrors[k] === v);
    return { tasks: same ? prev : flat, listErrors: errorsSame ? prevErrors : listErrors, pending };
  }

  /** Listed lists in display order, then controllers for lists the listing does not know (yet). */
  private orderedUrls(): string[] {
    const listed = this.infos.map((l) => l.url).filter((url) => this.entries.has(url));
    const known = new Set(listed);
    return [...listed, ...[...this.entries.keys()].filter((url) => !known.has(url))];
  }

  // -- moving between lists --------------------------------------------------------------------

  /**
   * Moves a task with all its subtasks to the end of another list's top level. Pending edits are
   * saved first. The task moves first, then its descendants (pre-order); UIDs and RELATED-TO stay
   * as they are, so the subtree stays intact. Then the task is made top level and last in the
   * target (one PUT). If a MOVE fails, the rest is not attempted, both lists are fetched again and
   * the result names what moved. Moves run one after another.
   */
  moveTask(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveResult> {
    const run = this.moves.then(() => this.move(fromListUrl, uid, toListUrl));
    this.moves = run.catch(() => {});
    return run;
  }

  private refuse(message: string): MoveResult {
    this.set({ notice: message });
    return { moved: [], failed: { message } };
  }

  private async move(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveResult> {
    if (fromListUrl === toListUrl) return { moved: [] };
    if (this.listInfo(fromListUrl)?.readOnly || this.listInfo(toListUrl)?.readOnly) return this.refuse(READ_ONLY);

    this.set({ moving: true });
    try {
      const source = this.controllerFor(fromListUrl);
      const target = this.controllerFor(toListUrl);
      try {
        await Promise.all(
          [source, target].filter((c) => !c.getSnapshot().loadedOnce).map((c) => c.refresh())
        );
      } catch (err) {
        return this.refuse(this.noteError(err).message);
      }

      await source.flush();
      const tasks = source.getSnapshot().ui.tasks;
      if (!tasks[uid]) return this.refuse(GONE);
      const subtree = [uid, ...descendantsOf(tasks, uid)];
      // Rows still being typed (empty title, never created on the server) are dropped.
      const toMove = subtree.filter((u) => source.serverEntry(u) || tasks[u].title.trim() !== '');
      if (!toMove.includes(uid) || toMove.some((u) => source.isDirty(u) || !source.serverEntry(u))) {
        return this.refuse(UNSAVED);
      }
      const targetTasks = target.getSnapshot().ui.tasks;
      if (toMove.some((u) => targetTasks[u])) return this.refuse(UID_TAKEN);

      const moved: TodoObject[] = [];
      for (const u of toMove) {
        const entry = source.serverEntry(u)!;
        try {
          const res = await this.options.todos.moveTodo(entry, toListUrl);
          moved.push({ url: res.url, etag: res.etag ?? '', ics: entry.ics });
        } catch (err) {
          const message = this.noteError(err).message;
          this.log(`move: stopped after ${moved.length} of ${toMove.length} tasks`);
          await Promise.allSettled([source.refresh(), target.refresh()]);
          this.set({ notice: `Moved ${moved.length} of ${toMove.length} tasks. ${message}` });
          return { moved: toMove.slice(0, moved.length), failed: { uid: u, message } };
        }
      }

      // A MOVE response has no ETag header; when none was known, take the object as the server has it.
      const objects: TodoObject[] = [];
      for (const obj of moved) objects.push(obj.etag ? obj : ((await this.options.todos.getTodo(obj.url)) ?? obj));
      source.release(subtree);
      target.adopt(objects, uid);
      await target.flush();
      this.log(`move: ${toMove.length} tasks`);
      return { moved: toMove };
    } finally {
      this.set({ moving: false });
    }
  }
}

/** `order` ascending (lists without one last), then display name. */
function sortLists(lists: readonly TaskListInfo[]): TaskListInfo[] {
  const order = (l: TaskListInfo) => l.order ?? Number.POSITIVE_INFINITY;
  return [...lists].sort((a, b) => order(a) - order(b) || a.displayName.localeCompare(b.displayName));
}

/** Every task of a list in tree pre-order (completed included); tasks in a parent cycle last. */
function preorder(listUrl: string, tasks: TaskMap): ListTask[] {
  const rows = flattenVisible(tasks, { collapsed: new Set(), showCompleted: true });
  const items = rows.map((r) => ({ listUrl, task: r.task }));
  if (items.length < Object.keys(tasks).length) {
    const seen = new Set(rows.map((r) => r.uid));
    for (const uid in tasks) if (!seen.has(uid)) items.push({ listUrl, task: tasks[uid] });
  }
  return items;
}
