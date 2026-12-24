import { tagKey } from '../../model';
import { errorCategory } from '../errorText';
import type { SyncStore } from '../sync/store';
import type { DeckBoardController } from './boardController';
import { planLabelEdit } from './labels';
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

/**
 * Queues the tag edit's plan on each board the user can manage, then sends what can go now. Each
 * board plans with its tags as shown here (its queued changes on top): over `boards` when they are
 * a `fresh` listing, else over its own last read (its cache) when it has one. Returns how many
 * boards refused a change (offline the changes wait in their queues: not counted).
 */
export async function queueTagEdit(
  controllerFor: BoardControllerFor,
  boards: readonly DeckBoard[],
  fresh: boolean,
  from: string,
  to: string | null,
): Promise<number> {
  const key = tagKey(from);
  const queued: { controller: DeckBoardController; ids: string[] }[] = [];
  for (const listed of boards) {
    if (!listed.canManage) continue;
    const controller = controllerFor(listed);
    await controller.hydrate();
    const view = controller.getSnapshot();
    const board = fresh ? controller.boardOver(listed)
      : view.loadedOnce ? { ...view.board, canManage: listed.canManage } : listed;
    // The tag as shown: also one that exists only through queued changes (an unsent rename or create).
    if (!board.labels.some((l) => tagKey(l.title) === key)) continue;
    const ids = controller.queueOps(planLabelEdit(board, from, to));
    if (ids.length) queued.push({ controller, ids });
  }
  await Promise.all(queued.map(({ controller }) => controller.flush()));
  return queued.filter(({ controller, ids }) => controller.getSnapshot().refused.some((r) => ids.includes(r.opId))).length;
}

/** A tag renamed (`to`) or deleted (`to: null`) everywhere without a live board listing. */
export interface PendingTagEdit {
  from: string;
  to: string | null;
}

export const TAG_EDIT_PREFIX = 'tagedit/';

const isPendingTagEdit = (v: unknown): v is PendingTagEdit =>
  typeof v === 'object' && v !== null && typeof (v as PendingTagEdit).from === 'string' &&
  (typeof (v as PendingTagEdit).to === 'string' || (v as PendingTagEdit).to === null);

/** Keys sort as the edits were made (time, then a random part for uniqueness across restarts). */
const newKey = () =>
  `${TAG_EDIT_PREFIX}${Date.now().toString(36).padStart(10, '0')}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * The account's tag edits made without a live board listing, oldest first. Without `records` they
 * live as long as this object. Counted as waiting work (`count`); `replay` plans them again over a
 * live listing and forgets them. Discard (sign-out) clears them with the account's records.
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

  /** Remembers an edit planned without a live listing (stored; kept in memory if that fails). */
  async add(edit: PendingTagEdit): Promise<void> {
    await this.hydrate();
    const key = newKey();
    this.edits.push({ key, edit: { from: edit.from, to: edit.to } });
    this.changed();
    await this.records?.batch([{ key, value: edit }])
      .catch((err) => this.log?.(`storing a pending tag edit failed: ${errorCategory(err)}`));
  }

  /**
   * A live listing arrived: each remembered edit is planned again over it (`queueTagEdit`), then
   * forgotten. Runs one replay at a time. Returns how many boards refused a change.
   */
  replay(listing: readonly DeckBoard[], controllerFor: BoardControllerFor): Promise<number> {
    const run = this.replaying.then(() => this.replayNow(listing, controllerFor));
    this.replaying = run.catch(() => undefined);
    return run;
  }

  private async replayNow(listing: readonly DeckBoard[], controllerFor: BoardControllerFor): Promise<number> {
    await this.hydrate();
    let refused = 0;
    for (const pending of [...this.edits]) {
      refused += await queueTagEdit(controllerFor, listing, true, pending.edit.from, pending.edit.to);
      this.edits = this.edits.filter((e) => e !== pending);
      this.changed();
      await this.records?.batch([], [pending.key])
        .catch((err) => this.log?.(`forgetting a pending tag edit failed: ${errorCategory(err)}`));
    }
    return refused;
  }
}
