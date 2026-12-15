import {
  initialState,
  parseTodo,
  reducer,
  reparent,
  createTodoIcs,
  updateTodoIcs,
  type Action,
  type State,
  type Task,
  type TaskMap,
} from '../model';
import { PreconditionFailedError, type TodoObject, type TodoStore } from './caldav';

/**
 * One task list, backed by a CalDAV collection. UI-agnostic: the screen subscribes with
 * useSyncExternalStore; the Node integration script drives it directly.
 *
 * Model actions go through the existing reducer. Afterwards every task whose object identity
 * changed (the model keeps identity for unchanged tasks) is marked dirty, and a single
 * sequential worker reconciles dirty tasks with the server:
 *   local only      -> PUT If-None-Match:* (skipped while the title is still empty)
 *   server only     -> DELETE If-Match
 *   both, differing -> PUT If-Match with only the changed properties (updateTodoIcs)
 * A 412 refetches that task, replaces the local copy with the server's and shows a notice
 * (no merge yet).
 */

export interface ServerEntry {
  url: string;
  etag: string;
  ics: string;
  task: Task;
}

export interface ControllerSnapshot {
  ui: State;
  loading: boolean;
  /** Dirty + in-flight task writes. */
  pending: number;
  /** Last user-facing message (conflict, refused action, error); cleared by `clearNotice`. */
  notice?: string;
  error?: string;
  readOnly: boolean;
  loadedOnce: boolean;
}

export interface ControllerOptions {
  /** The list cannot be edited (e.g. read-only on the server). Default false. */
  readOnly?: boolean;
  now?: () => Date;
  /** Called with a message for logs; never receives task contents or credentials. */
  log?: (message: string) => void;
  /** Every failed refresh or write, as thrown by the store (the account store classifies them). */
  onError?: (err: unknown) => void;
}

const READ_ONLY_NOTICE = 'This list is read-only.';

function depthOf(tasks: TaskMap, uid: string): number {
  let depth = 0;
  let cursor = tasks[uid]?.parentUid;
  const seen = new Set<string>();
  while (cursor && tasks[cursor] && !seen.has(cursor)) {
    seen.add(cursor);
    depth++;
    cursor = tasks[cursor].parentUid;
  }
  return depth;
}

export class TaskListController {
  private snapshot: ControllerSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly server = new Map<string, ServerEntry>();
  private readonly dirty = new Set<string>();
  private inFlight = 0;
  private working: Promise<void> | null = null;
  private readonly now: () => Date;

  constructor(
    private readonly store: TodoStore,
    readonly listUrl: string,
    private readonly options: ControllerOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.snapshot = {
      ui: initialState({}),
      loading: false,
      pending: 0,
      readOnly: options.readOnly ?? false,
      loadedOnce: false,
    };
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ControllerSnapshot => this.snapshot;

  private set(patch: Partial<ControllerSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch, pending: this.dirty.size + this.inFlight };
    for (const l of this.listeners) l();
  }

  private log(message: string) {
    this.options.log?.(message);
  }

  clearNotice() {
    this.set({ notice: undefined, error: undefined });
  }

  serverEntry(uid: string): ServerEntry | undefined {
    return this.server.get(uid);
  }

  /** The task has a local change that is not on the server yet (e.g. after a failed write). */
  isDirty(uid: string): boolean {
    return this.dirty.has(uid);
  }

  // -- moving between lists (the account store drives these) ------------------------------------

  /** The tasks were moved to another list: forget them here without any request. */
  release(uids: readonly string[]): void {
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    for (const uid of uids) {
      delete tasks[uid];
      this.server.delete(uid);
      this.dirty.delete(uid);
    }
    let ui = reducer(this.snapshot.ui, { type: 'setTasks', tasks });
    if (ui.editingUid && !tasks[ui.editingUid]) ui = { ...ui, editingUid: undefined };
    this.set({ ui });
  }

  /**
   * Objects that were moved into this list: take them as the server has them (no request). With
   * `placeAtEnd`, that task becomes the last top-level task (written like any other edit).
   */
  adopt(objects: readonly TodoObject[], placeAtEnd?: string): void {
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    for (const obj of objects) {
      const entry = this.entryFrom(obj);
      if (!entry) continue;
      this.server.set(entry.task.uid, entry);
      this.dirty.delete(entry.task.uid);
      tasks[entry.task.uid] = entry.task;
    }
    this.set({ ui: reducer(this.snapshot.ui, { type: 'setTasks', tasks }) });
    if (placeAtEnd === undefined || !tasks[placeAtEnd] || this.options.readOnly) return;
    const placed = reparent(tasks, placeAtEnd, undefined, Number.MAX_SAFE_INTEGER);
    for (const uid in placed) if (placed[uid] !== tasks[uid]) this.dirty.add(uid);
    this.set({ ui: reducer(this.snapshot.ui, { type: 'setTasks', tasks: placed }) });
    void this.flush();
  }

  // -- loading ---------------------------------------------------------------------------------

  /** Fetches the whole list. Local tasks with unsynced changes are kept. */
  async refresh(): Promise<void> {
    this.set({ loading: true, error: undefined });
    try {
      const objects = await this.store.listTodos(this.listUrl);
      const fresh = new Map<string, ServerEntry>();
      for (const obj of objects) {
        const entry = this.entryFrom(obj);
        if (entry) fresh.set(entry.task.uid, entry);
      }
      this.server.clear();
      for (const [uid, e] of fresh) this.server.set(uid, e);

      const current = this.snapshot.ui.tasks;
      const next: Record<string, Task> = {};
      for (const [uid, e] of fresh) {
        // Keep the identity of unchanged tasks so memoised rows don't re-render.
        const local = current[uid];
        next[uid] = local && !this.dirty.has(uid) && sameFields(local, e.task) ? local : e.task;
      }
      for (const uid of this.dirty) {
        // Unsynced local edits win over the fetched state until they are written.
        if (current[uid]) next[uid] = current[uid];
        else delete next[uid];
      }
      for (const uid in current) {
        // Brand-new local tasks (still empty, not created yet) stay.
        if (!fresh.has(uid) && !this.server.has(uid) && current[uid].title.trim() === '') next[uid] = current[uid];
      }
      const ui = this.snapshot.loadedOnce
        ? reducer(this.snapshot.ui, { type: 'setTasks', tasks: next })
        : reducer(this.snapshot.ui, { type: 'load', tasks: next });
      this.set({ ui, loading: false, loadedOnce: true });
      this.log(`refresh: ${fresh.size} tasks`);
    } catch (err) {
      this.set({ loading: false, error: errorMessage(err) });
      this.options.onError?.(err);
      throw err;
    }
  }

  private entryFrom(obj: TodoObject): ServerEntry | null {
    const parsed = parseTodo(obj.ics);
    if (!parsed || !parsed.task.uid) return null;
    return { url: obj.url, etag: obj.etag, ics: obj.ics, task: parsed.task };
  }

  // -- actions ---------------------------------------------------------------------------------

  dispatch = (action: Action): void => {
    const prev = this.snapshot.ui;

    if (this.options.readOnly && action.type === 'startEditing') {
      this.set({ notice: READ_ONLY_NOTICE });
      return;
    }

    const next = reducer(prev, action);
    if (next.tasks !== prev.tasks && action.type !== 'load') {
      if (this.options.readOnly) {
        this.set({ ui: { ...next, tasks: prev.tasks }, notice: READ_ONLY_NOTICE });
        return;
      }
      for (const uid of new Set([...Object.keys(prev.tasks), ...Object.keys(next.tasks)])) {
        if (prev.tasks[uid] !== next.tasks[uid]) this.dirty.add(uid);
      }
    }
    this.set({ ui: next });
    if (this.dirty.size > 0) void this.flush();
  };

  /** Resolves when every dirty task has been written (or failed). */
  flush(): Promise<void> {
    if (!this.working) {
      this.working = this.work().finally(() => {
        this.working = null;
        this.set({});
      });
    }
    return this.working;
  }

  private nextDirty(): string | undefined {
    const tasks = this.snapshot.ui.tasks;
    // Creates/updates parents-first, then deletes.
    const live = [...this.dirty].filter((uid) => tasks[uid]);
    if (live.length > 0) {
      return live.sort((a, b) => depthOf(tasks, a) - depthOf(tasks, b))[0];
    }
    return this.dirty.values().next().value;
  }

  private async work(): Promise<void> {
    for (let uid = this.nextDirty(); uid !== undefined; uid = this.nextDirty()) {
      this.dirty.delete(uid);
      this.inFlight++;
      this.set({});
      try {
        await this.reconcile(uid);
      } catch (err) {
        this.dirty.add(uid); // retry with the next flush (refresh, next edit)
        this.inFlight--;
        this.set({ error: errorMessage(err) });
        this.log(`write failed: ${errorMessage(err)}`);
        this.options.onError?.(err);
        return;
      }
      this.inFlight--;
      this.set({});
    }
  }

  private async reconcile(uid: string): Promise<void> {
    const local = this.snapshot.ui.tasks[uid];
    const srv = this.server.get(uid);

    if (!local) {
      if (!srv) return;
      try {
        await this.store.deleteTodo(srv);
        this.server.delete(uid);
        this.log('deleted 1 task');
      } catch (err) {
        if (err instanceof PreconditionFailedError) return this.resolveConflict(uid, srv.url);
        throw err;
      }
      return;
    }

    if (local.title.trim() === '') return; // still being typed (or about to be dropped)

    if (!srv) {
      const ics = createTodoIcs(local, this.now());
      const res = await this.store.createTodo(this.listUrl, uid, ics);
      await this.remember(uid, res.url, res.etag, ics);
      this.log('created 1 task');
      return;
    }

    const { ics, changed } = updateTodoIcs(srv.ics, srv.task, local, this.now());
    if (changed.length === 0) return;
    try {
      const res = await this.store.updateTodo(srv, ics);
      await this.remember(uid, srv.url, res.etag, ics);
      this.log(`updated 1 task: ${changed.join(', ')}`);
    } catch (err) {
      if (err instanceof PreconditionFailedError) return this.resolveConflict(uid, srv.url);
      throw err;
    }
  }

  /** After a successful write: the sent text is the new base. Without an ETag header, GET it. */
  private async remember(uid: string, url: string, etag: string | undefined, sent: string) {
    let obj: TodoObject = { url, etag: etag ?? '', ics: sent };
    if (!etag) {
      const fetched = await this.store.getTodo(url);
      if (fetched) obj = fetched;
      this.log('write returned no ETag: refetched');
    }
    const entry = this.entryFrom(obj);
    if (entry) this.server.set(uid, entry);
  }

  /** 412: take the server's version (or its absence) and tell the user. */
  private async resolveConflict(uid: string, url: string) {
    const fresh = await this.store.getTodo(url);
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    const title = this.server.get(uid)?.task.title || tasks[uid]?.title || 'A task';
    const entry = fresh ? this.entryFrom(fresh) : null;
    if (entry) {
      this.server.set(uid, entry);
      tasks[uid] = entry.task;
    } else {
      this.server.delete(uid);
      delete tasks[uid];
    }
    this.dirty.delete(uid);
    this.set({
      ui: reducer(this.snapshot.ui, { type: 'setTasks', tasks }),
      notice: entry
        ? `"${title}" was changed on the server. Showing the latest version.`
        : `"${title}" was deleted on the server.`,
    });
    this.log('conflict (412): took the server version');
  }
}

/** Equal for every field the codec writes (completedAt uses server precision). */
function sameFields(a: Task, b: Task): boolean {
  return (
    a.title === b.title &&
    (a.notes ?? '') === (b.notes ?? '') &&
    a.completed === b.completed &&
    (a.due ?? '') === (b.due ?? '') &&
    a.start === b.start && a.url === b.url &&
    a.createdAt === b.createdAt && a.modifiedAt === b.modifiedAt &&
    a.completedAt?.slice(0, 19) === b.completedAt?.slice(0, 19) &&
    JSON.stringify(a.tags) === JSON.stringify(b.tags) &&
    JSON.stringify(a.recurrence) === JSON.stringify(b.recurrence) &&
    (a.parentUid ?? '') === (b.parentUid ?? '') &&
    a.sortOrder === b.sortOrder
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
