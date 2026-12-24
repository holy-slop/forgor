import type { Conflict } from '../sync/conflicts';
import type { DeckBoardController } from './boardController';

/**
 * An account's live board controllers by board id (the runtime's and the demo's `controllers`),
 * which the account store counts as unsent work (`AccountStore.countPending`): the status line's
 * "Offline · N changes waiting" and the Discard warning include their queued ops. A conflict an op
 * waits on is covered by that op (counted once). Watches the controllers it holds as they come
 * and go.
 */
export class LiveBoards extends Map<number, DeckBoardController> {
  private readonly listeners = new Set<() => void>();
  /** The controllers subscribed to, with their unsubscribe. */
  private readonly watched = new Map<DeckBoardController, () => void>();

  override set(id: number, controller: DeckBoardController): this {
    super.set(id, controller);
    this.changed();
    return this;
  }

  override delete(id: number): boolean {
    const deleted = super.delete(id);
    if (deleted) this.changed();
    return deleted;
  }

  override clear(): void {
    super.clear();
    this.changed();
  }

  /** The queued ops of every controller (one moving between ids counts once). */
  pendingCount(): number {
    let count = 0;
    for (const controller of new Set(this.values())) count += controller.getSnapshot().pending;
    return count;
  }

  /** A board conflict an op of its board's controller waits on. */
  covers(conflict: Conflict): boolean {
    if (conflict.owner.kind !== 'board') return false;
    const { id } = conflict.owner;
    return [...new Set(this.values())].some((c) => c.boardId === id && c.holdsConflict(conflict.id));
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private changed() {
    // `Map`'s constructor may call `set` before the fields exist.
    if (!this.watched) return;
    const live = new Set(this.values());
    for (const [controller, unsubscribe] of this.watched) {
      if (live.has(controller)) continue;
      unsubscribe();
      this.watched.delete(controller);
    }
    for (const controller of live) {
      if (this.watched.has(controller)) continue;
      // Only what the counts read: its queued ops and the cards they hold (not every load or edit).
      let { pending, held } = controller.getSnapshot();
      this.watched.set(controller, controller.subscribe(() => {
        const snap = controller.getSnapshot();
        if (snap.pending === pending && snap.held === held) return;
        ({ pending, held } = snap);
        this.notify();
      }));
    }
    this.notify();
  }

  private notify() {
    for (const listener of [...this.listeners]) listener();
  }
}
