import { parseTodo, retagTasks } from '../model';
import type { AccountCache } from './accountCache';
import type { ListEntry } from './accountView';
import type { TaskListInfo, TodoStore } from './caldav';
import type { CollectionController, CollectionTasksHost, ListWork } from './collections';
import { errorCategory } from './errorText';
import { LocalMeta, type KeyValueStore } from './local';
import { runInSession, type WriteSession } from './session';
import type { ConflictCenter } from './sync/conflicts';
import type { SyncStore } from './sync/store';
import { TaskListController } from './taskListController';
import type { TransferRunner } from './transfers';

export interface AccountListsHost {
  /** The list as the last listing returned it (`AccountStore.listInfo`). */
  listInfo(url: string): TaskListInfo | undefined;
  /** The browseable lists, in display order. */
  listed(): readonly TaskListInfo[];
  /** A failed request (the store classifies it). */
  noteError(err: unknown): void;
  /** A list's work changed: the account snapshot follows. */
  changed(): void;
  /** A list was forgotten or moved to another URL: Home re-reads its groups. */
  groupsChanged(): void;
  /** The store was disposed: no controller is made or kept any more. */
  disposed(): boolean;
  /** The parts below are made after the lists: read when used. */
  collections(): CollectionController;
  transfers(): TransferRunner;
  cache(): AccountCache;
}

export interface AccountListsOptions {
  session?: WriteSession;
  todos: TodoStore;
  local: KeyValueStore;
  now?: () => Date;
  log?: (message: string) => void;
  conflicts?: ConflictCenter;
  onEdit?: () => void;
  /** The store's records (closed by its `dispose`). */
  records: SyncStore | undefined;
}

/**
 * The list controllers of one account (accountStore.ts): one per list, made on first use and kept,
 * following the collections (read-only for a list gone or read-only, sending again once a list is
 * live). Also the glue the collections and the moves call: a list's work and its discard, a list
 * forgotten for good or moved to the URL its create got (`remap`), where a task the cloud moved
 * went (`locate`), and a tag renamed or removed on every list (`retag`).
 */
export class AccountLists {
  /** The list controllers by list URL. */
  private readonly byUrl = new Map<string, ListEntry>();
  /** Lists whose tasks are moving to the URL their create got (`remap`): their retiring entries. */
  private readonly moving = new Map<string, ListEntry>();
  /** Old URL -> new URL of finished remaps, until the collections lead there themselves. */
  private readonly redirects = new Map<string, string>();

  constructor(
    private readonly options: AccountListsOptions,
    private readonly host: AccountListsHost,
  ) {}

  private log(message: string) {
    this.options.log?.(message);
  }

  /** The list controllers by list URL (the moving ones not included). */
  get entries(): ReadonlyMap<string, ListEntry> {
    return this.byUrl;
  }

  /**
   * Drops the controllers of lists neither `listed` nor known to the collections and without work
   * (made read-only first: an open screen may still hold one).
   */
  dropUnlisted(listed: ReadonlySet<string>) {
    for (const [url, e] of this.byUrl) {
      if (listed.has(url) || this.host.collections().urls().includes(url) || e.controller.getSnapshot().pending) continue;
      e.controller.setReadOnly(true, { preservePending: true });
      e.unsubscribe();
      this.byUrl.delete(url);
    }
  }

  /** Stops every controller, moving ones included, and forgets them (the store is disposed). */
  disposeAll() {
    for (const e of [...this.byUrl.values(), ...this.moving.values()]) {
      e.unsubscribe();
      e.controller.dispose();
    }
    this.byUrl.clear();
  }

  /** The list's entry: its controller, created on first use (read-only when the listing says so). */
  entry(requested: string): ListEntry {
    const collections = this.host.collections();
    const at = collections.current(requested);
    const listUrl = this.redirects.get(at) ?? at;
    const moving = this.moving.get(listUrl);
    if (moving) return moving;
    let entry = this.byUrl.get(listUrl);
    if (!entry) {
      const created = { reread: false, resume: this.options.records !== undefined } as ListEntry;
      created.controller = new TaskListController(this.options.todos, listUrl, {
        session: this.options.session,
        readOnly: this.host.listInfo(listUrl)?.readOnly ?? false,
        now: this.options.now,
        log: this.options.log,
        onError: (err) => {
          created.lastError = err;
          this.host.noteError(err);
        },
        records: this.options.records,
        conflicts: this.options.conflicts,
        listName: () => this.host.listInfo(listUrl)?.displayName ?? '',
        exists: () => collections.exists(listUrl),
        onEdit: this.options.onEdit,
      });
      created.live = this.isLive(listUrl);
      created.hydrated = created.controller.hydrate();
      if (this.host.disposed()) {
        // Asked for after dispose (e.g. by a screen still unmounting): it never stores or sends.
        created.controller.dispose();
        return created;
      }
      this.host.cache().created(created.controller, created.hydrated);
      created.unsubscribe = created.controller.subscribe(() => {
        this.review(listUrl, created);
        this.host.changed();
      });
      this.byUrl.set(listUrl, created);
      entry = created;
    }
    return entry;
  }

  /** The list exists on the server and is shown: its writes can go out. */
  private isLive(url: string): boolean {
    return this.host.collections().exists(url) && this.host.listInfo(url) !== undefined;
  }

  /** The list's work changed in a way its list-level conflicts depend on. */
  private review(url: string, entry: ListEntry) {
    if (this.byUrl.get(url) !== entry) return;
    const snap = entry.controller.getSnapshot();
    const key = `${snap.pending}|${snap.refused.length}|${entry.controller.unreadableRecords()}|${snap.readOnly}`;
    if (key === entry.reviewed) return;
    entry.reviewed = key;
    this.host.collections().review(url);
  }

  /**
   * A redirect is only needed until the collections lead from the old URL themselves; after that
   * a list discovered at the old URL (another client's) is that URL's list.
   */
  pruneRedirects() {
    const collections = this.host.collections();
    for (const from of [...this.redirects.keys()]) {
      if (collections.current(from) !== from || !collections.has(from)) this.redirects.delete(from);
    }
  }

  /** The lists' controllers follow the collections: read-only, or writable and sending. */
  applyAccess() {
    const collections = this.host.collections();
    const transfers = this.host.transfers();
    const known = new Set(collections.urls());
    for (const [url, e] of this.byUrl) {
      if (!known.has(url)) continue; // never listed: load decides
      const info = this.host.listInfo(url);
      // Unsent work of a list that is gone or read-only waits for its conflict (preserved). A list
      // waiting to be deleted stays writable while queued moves leave it (they send its edits first).
      const leaving = collections.deleting(url) && transfers.isSource(url);
      e.controller.setReadOnly(info?.readOnly ?? !leaving, { preservePending: true });
      const live = this.isLive(url);
      if (live && !e.live) e.controller.resumeWrites(); // created, back, or kept
      e.live = live;
    }
  }

  /** A queued move brings the task to this list (it is still in its source). */
  movingInto(listUrl: string, uid: string): boolean {
    return [...this.byUrl.values()].some((e) => e.controller.movingTarget(uid) === listUrl);
  }

  /** How the collections see the lists' task work, and act on it. */
  tasksHost(): CollectionTasksHost {
    return {
      work: (url) => this.work(url),
      forget: (url) => this.forget(url),
      discard: (url) => this.discardWork(url),
      retry: (url) => void this.byUrl.get(url)?.controller.retry(),
      recreate: (url) => this.entry(url).controller.recreateTasks(),
      cloudChanged: (url) => this.cloudChanged(url),
      // A list's delete waits for the queued moves that leave it (`runQueued` sends it after them).
      blocked: (url) => this.host.transfers().isSource(url),
    };
  }

  private work(url: string): ListWork {
    const controller = this.byUrl.get(url)?.controller;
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
    const controller = this.byUrl.get(url)?.controller;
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
    const transfers = this.host.transfers().forget(url).catch((err) => this.log(`forgetting a list's moves failed: ${errorCategory(err)}`));
    const entry = this.byUrl.get(url);
    if (entry) {
      entry.unsubscribe();
      this.byUrl.delete(url);
      this.host.changed();
      await entry.hydrated;
      await entry.controller.retire();
    }
    try {
      await this.host.cache().forget(url);
      await this.options.conflicts?.dropOwner({ kind: 'list', url });
      // Only now: a delete held on #29 and kept, or refused, keeps the icon, preferences and group.
      await new LocalMeta(this.options.local).removeList(url);
    } catch (err) {
      this.log(`forgetting a list failed: ${errorCategory(err)}`);
    }
    await transfers;
    // Home re-reads its groups (it may hold the list's membership in memory).
    this.host.groupsChanged();
  }

  /**
   * A list created here got another URL (its slug was taken): its controller, task records, kept
   * titles and local data (icon, preferences, group) move there; the old URL leads to it. Text
   * typed in an open editor is kept for Copy (that editor ends with the old controller).
   */
  async remap(from: string, to: string) {
    // Until the move is done the old URL leads to its retiring (read-only) entry, never a new one.
    const entry = this.entry(from);
    this.moving.set(from, entry);
    try {
      entry.unsubscribe();
      this.byUrl.delete(from);
      entry.controller.setReadOnly(true, { preservePending: true });
      entry.controller.stageInput();
      await entry.hydrated;
      const tasks = entry.controller.getSnapshot().ui.tasks; // retire() refuses edits from here on
      await entry.controller.retire();
      const records = this.options.records;
      try {
        await this.host.cache().move(from, to);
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
      await this.host.transfers().remap(from, to).catch((err) => this.log(`moving a list's transfers failed: ${errorCategory(err)}`));
    } finally {
      // From here the old URL leads to the new one, until the collections lead there themselves.
      this.redirects.set(from, to);
      this.moving.delete(from);
      this.host.groupsChanged(); // its group membership moved
    }
  }

  /**
   * The browseable list other than `except` whose server copy has the task (a queued move's task
   * the cloud moved, #22). Lists never read, or whose last read failed, are read first. `null`: no
   * list has it; `undefined`: a list could not be read (it may be there).
   */
  async locate(uid: string, except: readonly string[]): Promise<string | null | undefined> {
    let unknown = false;
    for (const { url } of this.host.listed()) {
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

  /** See `AccountStore.editTag`. */
  async retag(from: string, to: string | null): Promise<{ changed: number; skippedReadOnly: number; failedLists: string[] }> {
    let changed = 0;
    let skippedReadOnly = 0;
    const writes: Promise<string | undefined>[] = [];
    const unread: string[] = [];
    for (const { url, readOnly } of this.host.listed()) {
      const controller = this.byUrl.get(url)?.controller;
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
    const failedLists = this.host.listed().map((i) => i.url).filter((url) => failed.has(url));
    return { changed, skippedReadOnly, failedLists };
  }
}
