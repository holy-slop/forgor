import { errorCategory, errorText } from '../errorText';
import { runInSession } from '../session';
import { isObject, isString } from '../sync/guards';
import { boardKey, opPrefix } from './boardRecords';
import { BOARDS, type BoardListCore } from './boardListCore';
import { liveListing, type BoardListing } from './tagEdits';
import type { DeckBoard } from './types';

/** The board list's listing, the boards' offline cache and its pruning (boardList.ts). */
/** A card's comment record whose composer still holds text (`StoredComments.draft`). */
function hasDraft(key: string, value: unknown): boolean {
  if (!key.startsWith('comments/') || !isObject(value) || !isObject(value.draft)) return false;
  return isString(value.draft.text) && value.draft.text.trim() !== '';
}

export class BoardListCache {
  constructor(private readonly core: BoardListCore) {}

  /** Lists the boards and stores the listing (rejects when they can't be read). */
  async list(): Promise<BoardListing> {
    let listing: BoardListing;
    try {
      listing = await liveListing(() => runInSession(this.core.options.api.session, () => this.core.options.api.listBoards()));
    } catch (err) {
      if (!this.core.disposed) {
        const error = errorCategory(err) === 'offline' ? undefined : errorText(err);
        if (error !== this.core.snapshot.error) {
          this.core.snapshot = { ...this.core.snapshot, error };
          this.core.publish();
        }
      }
      throw err;
    }
    if (this.core.disposed) return listing;
    this.core.listed = [...listing.boards];
    this.core.live = true;
    this.core.snapshot = { ...this.core.snapshot, loaded: true, error: undefined };
    this.core.mark(BOARDS);
    this.core.publish();
    for (const board of listing.boards) this.core.host?.listed?.(board);
    return listing;
  }

  /** Decision 11 (docs/conflicts.md): each non-archived board whose `lastModified` differs from its cache is read and cached. */
  async cache(boards: readonly DeckBoard[]): Promise<void> {
    const records = this.core.options.records;
    if (!records) return;
    for (const board of boards) {
      if (board.archived || this.core.disposed) continue;
      const controller = this.core.host?.controller?.(board.id);
      try {
        if (controller) {
          const shown = controller.getSnapshot();
          if (!shown.loadedOnce || shown.board.lastModified !== board.lastModified) await controller.refresh();
          continue;
        }
        const cached = await records.get<{ board?: { lastModified?: unknown } }>(boardKey(board.id)).catch(() => undefined);
        if (board.lastModified !== undefined && cached?.board?.lastModified === board.lastModified) continue;
        const stacks = await runInSession(this.core.options.api.session, () => this.core.options.api.listStacks(board.id));
        await records.batch([{ key: boardKey(board.id), value: { board, stacks } }]);
      } catch (err) {
        const category = errorCategory(err);
        this.core.log(`caching a board failed: ${category}`);
        if (category === 'offline' || category === 'auth' || category === 'cancelled') return;
      }
    }
  }

  /**
   * After a full listing: the cached cards (`board/<id>`) and comments (`comments/<id>/…`) of boards
   * no longer listed (deleted, archived or unshared in the cloud) go, unless the board still has
   * queued changes, a create or move here, conflicts, or a live controller. Unreadable rows stay,
   * and so do the comment records holding an unsent draft (its text isn't lost unasked).
   */
  async prune(listed: readonly DeckBoard[]): Promise<void> {
    const records = this.core.options.records;
    if (!records || this.core.disposed) return;
    const shown = new Set(listed.map((b) => b.id));
    const conflicts = this.core.options.conflicts?.getSnapshot().conflicts ?? [];
    const queued = async (id: number) => {
      let corrupt = false;
      const ops = await records.scan(opPrefix(id), { onCorrupt: () => { corrupt = true; } });
      return ops.length > 0 || corrupt;
    };
    const needed = async (id: number) =>
      this.core.creates.some((op) => op.tempId === id) || this.core.moves.some((m) => m.id === id || m.temp === id) ||
      conflicts.some((c) => c.owner.kind === 'board' && c.owner.id === id) || !!this.core.host?.controller?.(id) ||
      (await queued(id));
    try {
      const rows = [...(await records.scan('board/', { onCorrupt: () => undefined })),
        ...(await records.scan('comments/', { onCorrupt: () => undefined }))];
      const byBoard = new Map<number, string[]>();
      for (const { key, value } of rows) {
        const id = Number(key.split('/')[1]);
        if (!Number.isSafeInteger(id) || shown.has(id) || hasDraft(key, value)) continue;
        byBoard.set(id, [...(byBoard.get(id) ?? []), key]);
      }
      const deletes: string[] = [];
      let removed = 0;
      for (const [id, keys] of byBoard) {
        if (await needed(id)) continue;
        deletes.push(...keys);
        removed++;
      }
      if (!deletes.length || this.core.disposed) return;
      await records.batch([], deletes);
      this.core.log(`removed the cache of ${removed} boards no longer listed`);
    } catch (err) {
      this.core.log(`removing caches failed: ${errorCategory(err)}`);
    }
  }

  /** A board controller committed a change of its board (`undefined`: it was archived or deleted). */
  noteCommit(id: number, board?: DeckBoard) {
    const at = this.core.listed.findIndex((b) => b.id === id);
    if (at < 0) return;
    this.core.listed = board ? this.core.listed.map((b, i) => (i === at ? board : b)) : this.core.listed.filter((_, i) => i !== at);
    this.core.mark(BOARDS);
    this.core.publish();
  }
}
