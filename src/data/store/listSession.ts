import type { Task, TaskMap } from '../../model';
import { initialState, reducer, type Action, type State } from '../../model/reducer';
import type { LocalStore } from './localStore';
import { applyTaskDiff, deleteTasks, hasGainedNothing } from './lists';

export interface ListSnapshot {
  ui: State;
  readOnly: boolean;
  notice?: string;
  noticeId?: number;
  refusedEdit?: Extract<Action, { title: string }>;
  /** The list was deleted, and not by the user on this device. It can come back. Then it is also `readOnly`. */
  gone?: true;
}

export const READ_ONLY_NOTICE = 'This list is read-only.';
const MISSING_TASK_NOTICE = 'This task is no longer in this list. Your change was not saved.';
const EMPTY: TaskMap = {};
/** Actions that only change the screen, never the tasks. */
const VIEW_ONLY = new Set<Action['type']>(['toggleCollapsed', 'setShowCompleted', 'stopEditing']);

interface Own {
  collapsed: ReadonlySet<string>;
  showCompleted: boolean;
  editingUid?: string;
  draftUid?: string;
  /** The blank draft row: never in the store until it has a title. */
  draft?: Task;
  notices: readonly { id: number; message: string }[];
  refusedEdit?: Extract<Action, { title: string }>;
}

/** One list screen's view of the local store: tasks from the store, view state kept here. */
export class ListSession {
  private own: Own = { collapsed: new Set(), showCompleted: false, notices: [] };
  private listeners = new Set<() => void>();
  private snapshot?: ListSnapshot;
  private key?: { map: TaskMap; readOnly: boolean; gone: boolean; own: Own };
  /** The user has deleted the list on this device. */
  private isDeletedHere = false;
  private nextNoticeId = 1;
  /** The stored tasks of the last emitted snapshot: what the screen's edits are relative to. */
  private seen: TaskMap = EMPTY;
  private readonly unsubscribe: () => void;

  /** `onLeft`: the last screen that showed the list has closed. */
  constructor(private readonly store: LocalStore, readonly listId: string, private readonly onLeft?: () => void) {
    this.unsubscribe = store.subscribe(() => this.emit());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      if (this.listeners.delete(listener) && !this.isWatched) this.onLeft?.();
    };
  };

  /** A screen shows the list. */
  get isWatched(): boolean {
    return this.listeners.size > 0;
  }

  /** The user is about to delete the list on this device: it isn't `gone` then. */
  deleteHere(): void {
    this.isDeletedHere = true;
  }

  private exists(): boolean {
    const row = this.store.getState().tables.lists.get(this.listId);
    return !!row && !row.sync?.deleted;
  }

  private readOnly(): boolean {
    const row = this.store.getState().tables.lists.get(this.listId);
    return !!row && !row.sync?.deleted && row.data.readOnly;
  }

  getSnapshot = (): ListSnapshot => {
    const map = this.store.getState().index.tasksByList.get(this.listId) ?? EMPTY;
    const exists = this.exists();
    if (exists) this.isDeletedHere = false;
    const gone = !exists && !this.isDeletedHere;
    const readOnly = gone || this.readOnly();
    const k = this.key;
    if (this.snapshot && k && k.map === map && k.readOnly === readOnly && k.gone === gone && k.own === this.own) return this.snapshot;
    const o = this.own;
    const tasks = o.draftUid && o.draft && !map[o.draftUid] ? { ...map, [o.draftUid]: o.draft } : map;
    const ui: State = {
      ...initialState(tasks),
      collapsed: o.collapsed,
      showCompleted: o.showCompleted,
      editingUid: o.editingUid,
      ...(o.draftUid ? { draftUid: o.draftUid } : {}),
    };
    const snap: ListSnapshot = { ui, readOnly };
    if (o.notices.length) {
      snap.notice = o.notices[0].message;
      snap.noticeId = o.notices[0].id;
    }
    if (o.refusedEdit) snap.refusedEdit = o.refusedEdit;
    if (gone) snap.gone = true;
    this.key = { map, readOnly, gone, own: o };
    this.seen = map;
    this.snapshot = snap;
    return snap;
  };

  private emit(): void {
    for (const l of [...this.listeners]) l();
  }

  private set(patch: Partial<Own>): void {
    this.own = { ...this.own, ...patch };
  }

  private addNotice(message: string): void {
    this.set({ notices: [...this.own.notices, { id: this.nextNoticeId++, message }] });
  }

  /** The notice with this id (default: the current one) was seen; an id no longer queued clears nothing. */
  clearNotice(id?: number): void {
    const target = id ?? this.own.notices[0]?.id;
    if (!this.own.notices.some((n) => n.id === target)) return;
    this.set({ notices: this.own.notices.filter((n) => n.id !== target) });
    this.emit();
  }

  /**
   * Shows a notice about the list (e.g. one from sync), told through the store (`LocalStore.touch`)
   * so a hold (`Workspace.quietly`) keeps it back with everything else.
   */
  note(message: string): void {
    this.addNotice(message);
    this.store.touch();
  }

  dispatch = (action: Action): boolean => {
    // Only `load` is a server read; `setTasks` is a user edit composed with the pure task logic.
    if (action.type === 'load') return false;
    // The screen of a list that is gone can still end an edit.
    if (!this.exists() && action.type !== 'stopEditing') return false;
    // What the screen last saw, before this call refreshes it: its edits are relative to that.
    if (!this.snapshot) this.getSnapshot();
    const seen = this.seen;
    const prev = this.getSnapshot().ui;
    const refuse = (message: string): false => {
      this.addNotice(message);
      if ('title' in action) this.set({ refusedEdit: action });
      this.emit();
      return false;
    };
    const mutation = !VIEW_ONLY.has(action.type);
    if (mutation && this.readOnly()) return refuse(READ_ONLY_NOTICE);
    if ('uid' in action && action.type !== 'toggleCollapsed' && !prev.tasks[action.uid]) return refuse(MISSING_TASK_NOTICE);

    let next = reducer(prev, action);
    // A map without the blank draft drops it.
    if (next.draftUid && !next.tasks[next.draftUid]) {
      next = { ...next, draftUid: undefined, editingUid: next.editingUid === next.draftUid ? undefined : next.editingUid };
    }
    const reapplied = 'title' in action && this.own.refusedEdit?.uid === action.uid;
    this.set({
      collapsed: next.collapsed,
      showCompleted: next.showCompleted,
      editingUid: next.editingUid,
      draftUid: next.draftUid,
      draft: next.draftUid ? next.tasks[next.draftUid] : undefined,
      ...(reapplied ? { refusedEdit: undefined } : {}),
    });
    if (next.tasks !== prev.tasks) {
      // A draft that a stored task now points at becomes a stored row, so no child has a missing parent.
      const parented = next.draftUid !== undefined && Object.values(next.tasks).some((t) => t.parentUid === next.draftUid);
      const skip = parented ? undefined : next.draftUid;
      this.store.transact((tx) => applyTaskDiff(tx, this.listId, seen, next.tasks, skip));
    }
    this.emit();
    return true;
  };

  /**
   * Drops `edit`, the refused in-place edit (a smart view's way out: it has nowhere to keep the
   * typed text), so its row stops editing and shows the stored value; a refused blank draft goes.
   * The notice stays until it is seen. Any other edit (a stale one) drops nothing.
   */
  discardRefusedEdit(edit: Extract<Action, { title: string }>): void {
    const o = this.own;
    if (edit !== o.refusedEdit) return;
    const patch: Partial<Own> = { refusedEdit: undefined };
    if (o.editingUid === edit.uid) patch.editingUid = undefined;
    if (o.draftUid === edit.uid) Object.assign(patch, { draftUid: undefined, draft: undefined });
    this.set(patch);
    this.emit();
  }

  deleteTasks(uids: readonly string[], reason: 'user' | 'clear'): boolean {
    if (!this.exists()) return false;
    if (this.readOnly()) {
      this.addNotice(READ_ONLY_NOTICE);
      this.emit();
      return false;
    }
    const gone = this.store.transact((tx) => deleteTasks(tx, this.listId, uids, reason));
    const o = this.own;
    const patch: Partial<Own> = {};
    const discard = o.draftUid !== undefined && uids.includes(o.draftUid);
    if (discard) Object.assign(patch, { draftUid: undefined, draft: undefined });
    if (o.editingUid && (discard && o.editingUid === o.draftUid || gone.includes(o.editingUid))) patch.editingUid = undefined;
    if (Object.keys(patch).length === 0) return true;
    this.set(patch);
    this.emit();
    return true;
  }

  /** `hasGainedNothing` since `saved` was in a snapshot. */
  hasGainedNothing(saved: Task): boolean {
    return hasGainedNothing(this.store.getState(), this.listId, saved);
  }

  dispose(): void {
    this.unsubscribe();
    this.listeners.clear();
  }
}
