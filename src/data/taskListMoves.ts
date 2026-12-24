import { reducer, reparent, type Task } from '../model';
import type { TodoObject } from './caldav';
import { movingRoot, NO_LOCKS } from './movingLocks';
import { entryFrom, type TaskListState } from './taskListState';
import type { TransferLease } from './taskListTypes';

export interface TaskListMovesHost {
  /** The read running now, if any (`TaskListReader.currentRead`). */
  currentRead(): Promise<boolean> | null;
  readAlone(): Promise<boolean>;
  flush(): Promise<void>;
}

/**
 * A task list's side of moves between lists (driven by the account store, transfers.ts). A move
 * reserves the list: `reserve()` waits for the running read and drains the worker, then hands out
 * a `TransferLease`. While reserved, edits are refused (`snapshot.reserved`) and refreshes wait.
 * A move queued offline locks its subtree instead (`lockMoving`, `snapshot.movingTo`,
 * movingLocks.ts): edits, deletes and completion of it are refused, the rest of the list stays
 * editable.
 */
export class TaskListMoves {
  /** The running move's hold on the list. */
  reservation: { ended: Promise<void> } | null = null;

  constructor(private readonly state: TaskListState, private readonly host: TaskListMovesHost) {}

  /** A queued move locks these tasks (and whatever comes to be under them) until `unlockMoving`. */
  lockMoving(uids: readonly string[], target: string): void {
    const movingTo: Record<string, string> = { ...this.state.snapshot.movingTo };
    for (const uid of uids) movingTo[uid] = target;
    this.state.set({ movingTo });
  }

  unlockMoving(uids: readonly string[]): void {
    const movingTo: Record<string, string> = { ...this.state.snapshot.movingTo };
    for (const uid of uids) delete movingTo[uid];
    this.state.set({ movingTo: Object.keys(movingTo).length ? movingTo : NO_LOCKS });
  }

  /** The list a queued move takes the task to (it or an ancestor is locked), if any. */
  movingTarget(uid: string): string | undefined {
    const { movingTo, ui } = this.state.snapshot;
    if (movingTo === NO_LOCKS) return undefined;
    const root = movingRoot(ui.tasks, movingTo, uid);
    return root === undefined ? undefined : movingTo[root];
  }

  /**
   * Reserves the list for a move: edits are refused from now on, then the running read finishes
   * and the worker is drained (a write that fails stays dirty; check `isDirty`).
   */
  async reserve(): Promise<TransferLease> {
    while (this.reservation) await this.reservation.ended;
    let finish!: () => void;
    this.reservation = { ended: new Promise<void>((resolve) => (finish = resolve)) };
    const releaseReservation = () => {
      this.reservation = null;
      finish();
      this.state.set({ reserved: false });
    };
    try {
      this.state.set({ reserved: true });
      const currentRead = this.host.currentRead();
      if (currentRead) await currentRead.catch(() => {});
      await this.host.flush();
    } catch (error) {
      releaseReservation();
      throw error;
    }

    let ended = false;
    const live = () => {
      if (ended) throw new Error('The transfer lease has ended');
    };
    return {
      refresh: () => {
        live();
        return this.host.readAlone().then(() => {});
      },
      release: (uids) => {
        live();
        this.release(uids);
      },
      adopt: (objects) => {
        live();
        this.adopt(objects);
      },
      placeAtEnd: (uid) => {
        live();
        return this.placeAtEnd(uid);
      },
      flush: () => this.host.flush(),
      end: () => {
        if (ended) return;
        ended = true;
        releaseReservation();
      },
    };
  }

  private release(uids: readonly string[]): void {
    const s = this.state;
    const tasks: Record<string, Task> = { ...s.snapshot.ui.tasks };
    for (const uid of uids) {
      delete tasks[uid];
      s.server.delete(uid);
      s.dirty.delete(uid);
      s.forgetFailure(uid);
      s.holds.done(uid);
    }
    let ui = reducer(s.snapshot.ui, { type: 'setTasks', tasks });
    if (ui.editingUid && !tasks[ui.editingUid]) ui = { ...ui, editingUid: undefined };
    s.set({ ui });
    s.seeds.prune();
  }

  private adopt(objects: readonly TodoObject[]): void {
    const s = this.state;
    const tasks: Record<string, Task> = { ...s.snapshot.ui.tasks };
    for (const obj of objects) {
      const entry = entryFrom(obj);
      if (!entry) continue;
      s.server.set(entry.task.uid, entry);
      s.dirty.delete(entry.task.uid);
      s.forgetFailure(entry.task.uid);
      tasks[entry.task.uid] = entry.task;
    }
    s.set({ ui: reducer(s.snapshot.ui, { type: 'setTasks', tasks }) });
  }

  private placeAtEnd(uid: string): { sortOrder: number } | undefined {
    const s = this.state;
    const tasks = s.snapshot.ui.tasks;
    if (!tasks[uid] || s.readOnly) return undefined;
    const placed = reparent(tasks, uid, undefined, Number.MAX_SAFE_INTEGER);
    for (const key in placed) if (placed[key] !== tasks[key]) s.touch(key);
    s.set({ ui: reducer(s.snapshot.ui, { type: 'setTasks', tasks: placed }) });
    void this.host.flush();
    return { sortOrder: placed[uid].sortOrder };
  }
}
