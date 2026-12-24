import type { CollectionController } from './collections';
import { runInSession, type WriteSession } from './session';
import type { Conflict } from './sync/conflicts';
import type { TaskListController } from './taskListController';
import type { TransferRunner } from './transfers';

/** Unsent work kept outside the account store that it counts (`countPending`). */
export interface PendingSource {
  pendingCount(): number;
  subscribe(listener: () => void): () => void;
  /** Its device store's trouble, for the status line (`storageError`). */
  storageError?(): string | undefined;
  /** The conflict holds work counted in `pendingCount` (so it isn't counted again). */
  covers?(conflict: Conflict): boolean;
}

export interface AccountPendingHost {
  /** The count changed: the account snapshot's `waitingCount` follows. */
  changed(): void;
  session(): WriteSession | undefined;
  /** The list's controller, if the store has one. */
  controller(url: string): TaskListController | undefined;
  collections(): CollectionController | undefined;
  transfers(): TransferRunner | undefined;
  /** The open conflicts. */
  conflicts(): readonly Conflict[];
}

/**
 * The unsent work an account counts besides its lists' own (the Discard warning's `pendingCount`
 * and the status line's `waitingCount`): Home's writes running now, queued moves, the other
 * sources (the board list, the live board controllers), and the conflicts no counted work stands
 * behind (each item is counted once).
 */
export class AccountPending {
  /** Other unsent work the account counts (the board list's queued creates, deck/boardList.ts). */
  private readonly others = new Set<PendingSource>();
  private homePending = 0;

  constructor(private readonly host: AccountPendingHost) {}

  /**
   * Unsent work outside the lists: Home's writes, queued moves, `tagEdits` (the tag edits the
   * caller counts), the other sources and the bare conflicts.
   */
  outside(tagEdits: number): number {
    return this.homePending + (this.host.transfers()?.pendingCount() ?? 0) + tagEdits + this.otherPending() + this.bareConflicts();
  }

  /** See `AccountStore.countPending`. */
  countPending(source: PendingSource): () => void {
    this.others.add(source);
    const unsubscribe = source.subscribe(() => this.host.changed()); // waitingCount
    this.host.changed();
    return () => {
      unsubscribe();
      if (this.others.delete(source)) this.host.changed();
    };
  }

  /** See `AccountStore.homeWrite`. */
  async homeWrite(write: () => Promise<void>) {
    this.homePending++;
    this.host.changed(); // waitingCount
    try {
      await runInSession(this.host.session(), write);
    } finally {
      this.homePending--;
      this.host.changed();
    }
  }

  /** The first other source's device store trouble. */
  otherStorageError(): string | undefined {
    for (const source of this.others) {
      const error = source.storageError?.();
      if (error) return error;
    }
    return undefined;
  }

  private otherPending(): number {
    let count = 0;
    for (const source of this.others) count += source.pendingCount();
    return count;
  }

  /**
   * Open conflicts that hold no work counted elsewhere ("Conflicts count toward pending", each item
   * once). A conflicted task or card is held and stays pending in its list or board, so it counts
   * there; a list conflict is its list's own change or the tasks' work it keeps; a move's conflict
   * is its queued move; the board list's are its creates and moves. Restored ones without their work (e.g. a board with no live controller) count here.
   */
  private bareConflicts(): number {
    let count = 0;
    for (const conflict of this.host.conflicts()) if (!this.covered(conflict)) count++;
    return count;
  }

  private covered(conflict: Conflict): boolean {
    const { owner, object } = conflict;
    switch (owner.kind) {
      case 'list': {
        const controller = this.host.controller(owner.url);
        return !!controller && (controller.hasPendingWrite(object.key) || controller.isHeld(object.key));
      }
      case 'collections': {
        // The list's own change, or its tasks' work the conflict keeps (gone or read-only lists).
        if (this.host.collections()?.hasChange(object.key)) return true;
        return (this.host.controller(object.key)?.getSnapshot().pending ?? 0) > 0;
      }
      case 'transfer':
        return this.host.transfers()?.holds(owner.id) ?? false;
      default:
        for (const source of this.others) if (source.covers?.(conflict)) return true;
        return false;
    }
  }
}
