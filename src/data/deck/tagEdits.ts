import { tagKey } from '../../model';
import { errorCategory } from '../errorText';
import type { SyncStore } from '../sync/store';
import type { DeckBoardController } from './boardController';
import { planLabelEdit } from './labels';
import { commitMark } from './tagLog';
import type { DeckBoard } from './types';

/**
 * A tag renamed or deleted everywhere, on the boards (spec "Deck: one serializable queue", "Tag
 * rename everywhere"): each board's plan (`planLabelEdit`) goes into its controller's queue.
 *
 * Planned without a live board listing (offline), an edit can't see a tag the cloud added since the
 * boards were last read. It is remembered (`PendingTagEdits`, `tagedit/<id>` in the account's
 * records) and planned again over the next live listing; boards already changed plan nothing.
 */

export type BoardControllerFor = (board: DeckBoard) => DeckBoardController;

/** A live board listing, and the `commitMark()` taken before it was asked for. */
export interface BoardListing {
  boards: readonly DeckBoard[];
  since: number;
}

/** Lists the boards (`list`), noting which tag changes committed here the answer may predate. */
export async function liveListing(list: () => Promise<DeckBoard[]>): Promise<BoardListing> {
  const since = commitMark();
  return { boards: await list(), since };
}

export interface QueuedTagEdit {
  /** Boards whose changes were queued. */
  boards: number;
  /** Boards that refused a change (offline the changes wait in their queues: not counted). */
  refused: number;
  /** Every queued change is stored on the device (`DeckBoardController.stored`). */
  stored: boolean;
}

/**
 * Queues the tag edit's plan on each board the user can manage, then sends what can go now. Each
 * board plans with its tags as shown here (its queued changes on top): over a live `listing` (with
 * the tag changes committed since it was asked for, `boardOver`), else over `boards` as last read
 * (a board's own cache when it has one).
 */
export async function queueTagEdit(
  controllerFor: BoardControllerFor,
  source: BoardListing | { cached: readonly DeckBoard[] },
  from: string,
  to: string | null,
): Promise<QueuedTagEdit> {
  const key = tagKey(from);
  const queued: { controller: DeckBoardController; ids: string[] }[] = [];
  for (const listed of 'cached' in source ? source.cached : source.boards) {
    if (!listed.canManage) continue;
    const controller = controllerFor(listed);
    await controller.hydrate();
    const view = controller.getSnapshot();
    const board = 'since' in source ? controller.boardOver(listed, source.since)
      : view.loadedOnce ? { ...view.board, canManage: listed.canManage } : listed;
    // The tag as shown: also one that exists only through queued changes (an unsent rename or create).
    if (!board.labels.some((l) => tagKey(l.title) === key)) continue;
    const ids = controller.queueOps(planLabelEdit(board, from, to));
    if (ids.length) queued.push({ controller, ids });
  }
  await Promise.all(queued.map(({ controller }) => controller.flush()));
  const stored = await Promise.all(queued.map(({ controller }) => controller.stored()));
  return {
    boards: queued.length,
    refused: queued.filter(({ controller, ids }) => controller.getSnapshot().refused.some((r) => ids.includes(r.opId))).length,
    stored: stored.every(Boolean),
  };
}

/** A tag renamed (`to`) or deleted (`to: null`) everywhere without a live board listing. */
export interface PendingTagEdit {
  from: string;
  to: string | null;
  /** Some board queued its changes then (they count as that board's pending work). */
  planned: boolean;
}

export const TAG_EDIT_PREFIX = 'tagedit/';

const isPendingTagEdit = (v: unknown): v is PendingTagEdit =>
  typeof v === 'object' && v !== null && typeof (v as PendingTagEdit).from === 'string' &&
  (typeof (v as PendingTagEdit).to === 'string' || (v as PendingTagEdit).to === null) &&
  typeof (v as PendingTagEdit).planned === 'boolean';

/** Keys sort as the edits were made (time, then a random part for uniqueness across restarts). */
const newKey = () =>
  `${TAG_EDIT_PREFIX}${Date.now().toString(36).padStart(10, '0')}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * The account's tag edits made without a live board listing, oldest first. Without `records` they
 * live as long as this object. Counted as waiting work (`count`; toward the Discard warning only
 * those no board queued changes for, `unplanned`: the others count as the boards' pending work);
 * `replay` plans them again over a live listing and forgets them once their changes are stored.
 * Discard (sign-out) clears them with the account's records.
 */
export class PendingTagEdits {
  private edits: { key: string; edit: PendingTagEdit }[] = [];
  private readonly listeners = new Set<() => void>();
  private hydration: Promise<void> | undefined;
  private replaying: Promise<unknown> = Promise.resolve();

  constructor(private readonly records?: SyncStore, private readonly log?: (message: string) => void) {}

  get count(): number {
    return this.edits.length;
  }

  get unplanned(): number {
    return this.edits.filter(({ edit }) => !edit.planned).length;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }

  /** Reads the stored edits once (later calls share the run). Never rejects. */
  hydrate(): Promise<void> {
    this.hydration ??= this.read();
    return this.hydration;
  }

  private async read() {
    if (!this.records) return;
    try {
      const rows = await this.records.scan<unknown>(TAG_EDIT_PREFIX, {
        onCorrupt: () => this.log?.('a pending tag edit could not be read'),
      });
      const restored = rows.flatMap(({ key, value }) => (isPendingTagEdit(value) ? [{ key, edit: value }] : []));
      if (!restored.length) return;
      this.edits = [...restored, ...this.edits];
      this.changed();
    } catch (err) {
      this.log?.(`loading pending tag edits failed: ${errorCategory(err)}`);
    }
  }

  /**
   * Remembers an edit planned without a live listing (`planned`: a board queued changes for it).
   * Stored; kept in memory if that fails.
   */
  async add({ from, to }: Omit<PendingTagEdit, 'planned'>, { planned }: { planned: boolean }): Promise<void> {
    await this.hydrate();
    const key = newKey();
    const edit = { from, to, planned };
    this.edits.push({ key, edit });
    this.changed();
    await this.records?.batch([{ key, value: edit }])
      .catch((err) => this.log?.(`storing a pending tag edit failed: ${errorCategory(err)}`));
  }

  /**
   * A live listing arrived: each remembered edit is planned again over it (`queueTagEdit`), then
   * forgotten once its changes are stored on the device (kept for the next listing otherwise). Runs
   * one replay at a time. Returns how many boards refused a change.
   */
  replay(listing: BoardListing, controllerFor: BoardControllerFor): Promise<number> {
    const run = this.replaying.then(() => this.replayNow(listing, controllerFor));
    this.replaying = run.catch(() => undefined);
    return run;
  }

  private async replayNow(listing: BoardListing, controllerFor: BoardControllerFor): Promise<number> {
    await this.hydrate();
    let refused = 0;
    for (const pending of [...this.edits]) {
      const queued = await queueTagEdit(controllerFor, listing, pending.edit.from, pending.edit.to);
      refused += queued.refused;
      if (!queued.stored) continue;
      this.edits = this.edits.filter((e) => e !== pending);
      this.changed();
      await this.records?.batch([], [pending.key])
        .catch((err) => this.log?.(`forgetting a pending tag edit failed: ${errorCategory(err)}`));
    }
    return refused;
  }
}
