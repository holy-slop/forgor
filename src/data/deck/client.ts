import type { NextcloudAccount } from '../account';
import { runInSession } from '../session';
import { AuthError, OfflineError, HttpError } from '../errors';
import { normalizeColor, toDeckDate } from './dates';
import {
  buildCardPutBody,
  mapBoard,
  mapCard,
  mapComment,
  mapLabel,
  mapStack,
  mapStacks,
  patchCardPutBody,
  type CardPatch,
  type RawBoard,
  type RawCard,
  type RawComment,
  type RawLabel,
  type RawStack,
} from './raw';
import { httpTransport, type DeckRequest, type DeckTransport } from './transport';
import type {
  CardRead,
  CardRef,
  CardWriteFields,
  DeckApi,
  DeckBoard,
  DeckCard,
  DeckComment,
  DeckLabel,
  DeckStack,
} from './types';

export type * from './types';

/**
 * Nextcloud Deck, read-write (R3 Part A; live results in Part E), over a transport: HTTP for a
 * server (`createDeckClient`), memory for the demo and tests (`MemoryDeckStore`).
 *
 * - A card write is one PUT of the whole object (Deck 1.19.3 wipes omitted fields) over a read
 *   (`readCard`), to the stack the card was in then. It doesn't merge: the board controller reads,
 *   merges (executor.ts) and writes its merged field set; a field it leaves goes out as read.
 * - Board and tag PUTs need every field: given the item as just read, they write without reading again.
 * - Dates go out as UTC with Z (dates.ts). Done is a timestamp set with the card PUT.
 * - Moves use the OCS reorder (body stackId decides, E.4) and fall back to the REST reorder with
 *   the destination in the URL when the server has no OCS route.
 * - Labels are assigned only when the fresh card does not have them yet (Deck would duplicate).
 * - Comments are OCS, paged 50 at a time. `listUpcomingCards` uses overview/upcoming and falls back
 *   to boards + stacks (N+1).
 */
export interface DeckClientOptions {
  session?: NextcloudAccount['session'];
  /** Clock for completion timestamps. */
  now?: () => Date;
  /** Never receives contents, credentials, URLs or raw error messages. */
  log?: (message: string) => void;
}

export class DeckClient implements DeckApi {
  readonly session?: NextcloudAccount['session'];
  private userId?: Promise<string | undefined>;
  private readonly now: () => Date;
  private readonly log?: (message: string) => void;

  constructor(private readonly send: DeckTransport, options: DeckClientOptions = {}) {
    this.session = options.session;
    this.now = options.now ?? (() => new Date());
    this.log = options.log;
  }

  private rest<T>(method: DeckRequest['method'], path: string, body?: unknown): Promise<T> {
    return this.send({ api: 'rest', method, path, body }) as Promise<T>;
  }

  private ocs<T>(method: DeckRequest['method'], path: string, body?: unknown): Promise<T> {
    return this.send({ api: 'ocs', method, path: `/apps/deck/api/v1.0${path}`, body }) as Promise<T>;
  }

  // -- boards ----------------------------------------------------------------------------------

  /** Active boards (not archived, not deleted) with their labels, sorted by title. */
  async listBoards(): Promise<DeckBoard[]> {
    const raw = await this.rest<RawBoard[]>('GET', '/boards?details=true');
    return raw
      .filter((b) => !b.archived && !b.deletedAt)
      .map((b) => {
        if (!Array.isArray(b.labels)) throw new Error('Deck board details missing labels');
        return mapBoard(b);
      })
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  async createBoard(input: { title: string; color: string }): Promise<DeckBoard> {
    return mapBoard(await this.rest<RawBoard>('POST', '/boards', { title: input.title, color: normalizeColor(input.color) }));
  }

  /**
   * One board with its labels (also archived). A board the server returns deleted is a 404. An
   * answer without labels takes them from the board listing (the request pattern before getBoard).
   */
  async getBoard(boardId: number): Promise<DeckBoard> {
    const raw = await this.rest<RawBoard>('GET', `/boards/${boardId}`);
    if (raw.id !== boardId) throw new Error('Invalid Deck board reference');
    if (raw.deletedAt) throw new HttpError('The board was deleted on the server.', 404);
    if (Array.isArray(raw.labels)) return mapBoard(raw);
    this.log?.('Deck board read without labels: took them from the board list');
    const listed = (await this.listBoards()).find((b) => b.id === boardId);
    return mapBoard(raw, listed?.labels ?? []);
  }

  /**
   * PUT needs title, colour and archived (omitted archived un-archives): the fields not in the patch
   * go out as `current` has them (the board as the caller just read it), else as read here first.
   */
  async updateBoard(
    boardId: number, patch: Partial<{ title: string; color: string; archived: boolean }>, current?: DeckBoard,
  ): Promise<DeckBoard> {
    const fresh = current ?? mapBoard(await this.rest<RawBoard>('GET', `/boards/${boardId}`));
    const res = await this.rest<RawBoard>('PUT', `/boards/${boardId}`, {
      title: patch.title ?? fresh.title,
      color: patch.color !== undefined ? normalizeColor(patch.color) : fresh.color,
      archived: patch.archived ?? fresh.archived,
    });
    return mapBoard(res, fresh.labels);
  }

  async deleteBoard(boardId: number): Promise<void> {
    await this.rest('DELETE', `/boards/${boardId}`);
  }

  // -- labels ----------------------------------------------------------------------------------

  async createLabel(boardId: number, input: { title: string; color: string }): Promise<DeckLabel> {
    return mapLabel(await this.rest<RawLabel>('POST', `/boards/${boardId}/labels`, {
      title: input.title,
      color: normalizeColor(input.color),
    }));
  }

  /**
   * PUT needs both title and colour: the field not in the patch goes out as `current` has it (the
   * label as the caller just read it), else as read here first.
   */
  async updateLabel(
    boardId: number, labelId: number, patch: Partial<{ title: string; color: string }>, current?: DeckLabel,
  ): Promise<DeckLabel> {
    const path = `/boards/${boardId}/labels/${labelId}`;
    const fresh = current ?? mapLabel(await this.rest<RawLabel>('GET', path));
    return mapLabel(await this.rest<RawLabel>('PUT', path, {
      title: patch.title ?? fresh.title,
      color: patch.color !== undefined ? normalizeColor(patch.color) : fresh.color,
    }));
  }

  async deleteLabel(boardId: number, labelId: number): Promise<void> {
    await this.rest('DELETE', `/boards/${boardId}/labels/${labelId}`);
  }

  private readonly labelWrites = new Map<string, Promise<void>>();

  private async queueLabel(card: CardRef, labelId: number, write: () => Promise<void>) {
    const key = card.cardId + '/' + labelId;
    const previous = this.labelWrites.get(key) ?? Promise.resolve();
    const next = previous.then(write, write);
    this.labelWrites.set(key, next);
    try {
      await next;
    } finally {
      if (this.labelWrites.get(key) === next) this.labelWrites.delete(key);
    }
  }

  /** No-op when the card already has the label: Deck would add it a second time (E.6). */
  async assignLabel(card: CardRef, labelId: number): Promise<void> {
    return this.queueLabel(card, labelId, async () => {
      const fresh = await this.rest<RawCard>('GET', cardPath(card));
      if (fresh.labels?.some((l) => l.id === labelId)) return;
      await this.rest('PUT', `${cardPath({ ...card, stackId: fresh.stackId ?? card.stackId })}/assignLabel`, { labelId });
    });
  }

  /** Removes every assignment of the label (also duplicates). */
  async removeLabel(card: CardRef, labelId: number): Promise<void> {
    return this.queueLabel(card, labelId, async () => {
      await this.rest('PUT', `${cardPath(card)}/removeLabel`, { labelId });
    });
  }

  // -- stacks ----------------------------------------------------------------------------------

  async listStacks(boardId: number): Promise<DeckStack[]> {
    return mapStacks(await this.rest<RawStack[]>('GET', `/boards/${boardId}/stacks`));
  }

  async createStack(boardId: number, title: string, order: number): Promise<DeckStack> {
    return mapStack(await this.rest<RawStack>('POST', `/boards/${boardId}/stacks`, { title, order }));
  }

  /**
   * PUT needs both title and order, so the stack is read first. Deck does not shift the other
   * stacks: to reorder, write the new order of every stack that moves.
   */
  async updateStack(boardId: number, stackId: number, patch: Partial<{ title: string; order: number }>): Promise<DeckStack> {
    const path = `/boards/${boardId}/stacks/${stackId}`;
    const fresh = await this.rest<RawStack>('GET', path);
    if (fresh.deletedAt) throw new HttpError('The stack was deleted on the server.', 404);
    const res = await this.rest<RawStack>('PUT', path, {
      title: patch.title ?? fresh.title,
      order: patch.order ?? fresh.order ?? 0,
    });
    return mapStack({ ...res, cards: res.cards ?? fresh.cards });
  }

  async deleteStack(boardId: number, stackId: number): Promise<void> {
    await this.rest('DELETE', `/boards/${boardId}/stacks/${stackId}`);
  }

  // -- cards -----------------------------------------------------------------------------------

  async getCard(card: CardRef): Promise<DeckCard> {
    return (await this.readCard(card)).card;
  }

  async readCard(card: CardRef): Promise<CardRead> {
    const raw = await this.rest<RawCard>('GET', cardPath(card));
    if (raw.id !== card.cardId || !Number.isSafeInteger(raw.stackId)) throw new Error('Invalid Deck card reference');
    if (raw.deletedAt) throw new HttpError('The card was deleted on the server.', 404);
    // The URL stack becomes the card's stack on PUT: write where the card is, not to a stale ref.
    return { ref: { ...card, stackId: raw.stackId! }, card: mapCard(raw), put: buildCardPutBody(raw) };
  }

  async createCard(
    boardId: number,
    stackId: number,
    input: { title: string; order: number; description?: string; duedate?: string | null },
  ): Promise<DeckCard> {
    const body: Record<string, unknown> = { title: input.title, type: 'plain', order: input.order };
    if (input.description !== undefined) body.description = input.description;
    if (input.duedate) body.duedate = toDeckDate(input.duedate);
    const res = await this.rest<RawCard>('POST', `/boards/${boardId}/stacks/${stackId}/cards`, body);
    return mapCard(res, { stackId });
  }

  async updateCard(read: CardRead, fields: CardWriteFields): Promise<DeckCard> {
    const { ref, card, put } = read;
    const patch: CardPatch = {};
    for (const field of ['title', 'description', 'duedate', 'done'] as const) {
      if (fields[field] !== card[field]) (patch as Record<string, unknown>)[field] = fields[field];
    }
    const res = await this.rest<RawCard>('PUT', cardPath(ref), patchCardPutBody(put, patch));
    return mapCard(res, { stackId: ref.stackId, labels: card.labels, commentsCount: card.commentsCount });
  }

  /** Done = completion timestamp (now); completing a done card keeps its timestamp. */
  async setDone(card: CardRef, done: boolean): Promise<DeckCard> {
    const read = await this.readCard(card);
    const { title, description, duedate } = read.card;
    return this.updateCard(read, { title, description, duedate, done: done ? (read.card.done ?? this.now().toISOString()) : null });
  }

  /** The archive/unarchive endpoints (no body, nothing else can be wiped). */
  async setArchived(card: CardRef, archived: boolean): Promise<DeckCard> {
    const res = await this.rest<RawCard>('PUT', `${cardPath(card)}/${archived ? 'archive' : 'unarchive'}`);
    return mapCard(res, { stackId: card.stackId });
  }

  async deleteCard(card: CardRef): Promise<void> {
    await this.rest('DELETE', cardPath(card));
  }

  /**
   * `target.order` is the index in the target stack; Deck renumbers that stack (order.ts). The OCS
   * route reads the target from the body; the REST route ignores a body stackId and moves to the
   * stack in the URL (E.4), so the fallback puts the destination there (and in the body).
   */
  async moveCard(card: CardRef, target: { stackId: number; order: number }): Promise<void> {
    try {
      await this.ocs('PUT', `/cards/${card.cardId}/reorder`, { stackId: target.stackId, order: target.order });
    } catch (err) {
      if (!(err instanceof HttpError) || (err.status !== 404 && err.status !== 405)) throw err;
      await this.rest('PUT', `${cardPath({ ...card, stackId: target.stackId })}/reorder`, {
        order: target.order,
        stackId: target.stackId,
      });
    }
  }

  // -- comments --------------------------------------------------------------------------------

  /** The signed-in user's id (to mark own comments); undefined when it cannot be read. */
  private currentUserId(): Promise<string | undefined> {
    // This lookup also follows successful comment writes. Resume only the lookup.
    this.userId ??= runInSession(this.session, () =>
      this.send({ api: 'ocs', method: 'GET', path: '/cloud/user' })).then(
      (data) => {
        const id = (data as { id?: unknown } | null)?.id;
        if (typeof id === 'string' && id.trim()) return id;
        this.userId = undefined;
        return undefined;
      },
      () => {
        this.userId = undefined; // try again next time
        return undefined;
      },
    );
    return this.userId;
  }

  async listComments(card: CardRef): Promise<DeckComment[]> {
    const limit = 50;
    const raw: RawComment[] = [];
    for (;;) {
      const page = await this.ocs<RawComment[]>('GET', `/cards/${card.cardId}/comments?limit=${limit}&offset=${raw.length}`);
      raw.push(...(page ?? []));
      if (!page || page.length < limit) break;
    }
    const uid = await this.currentUserId();
    return raw.map((c) => mapComment(c, uid));
  }

  async createComment(card: CardRef, message: string): Promise<DeckComment> {
    const res = await this.ocs<RawComment>('POST', `/cards/${card.cardId}/comments`, { message, parentId: 0 });
    return mapComment(res, await this.currentUserId());
  }

  async updateComment(card: CardRef, commentId: number, message: string): Promise<DeckComment> {
    const res = await this.ocs<RawComment>('PUT', `/cards/${card.cardId}/comments/${commentId}`, { message });
    return mapComment(res, await this.currentUserId());
  }

  async deleteComment(card: CardRef, commentId: number): Promise<void> {
    await this.ocs('DELETE', `/cards/${card.cardId}/comments/${commentId}`);
  }

  // -- due cards across boards -----------------------------------------------------------------

  /**
   * Open cards with a due date on every active board (overview/upcoming: not done, not archived,
   * assigned to the user or to nobody). Falls back to boards + stacks when the overview fails for
   * another reason than sign-in or connectivity.
   */
  async listUpcomingCards(): Promise<UpcomingCard[]> {
    try {
      return await this.listOverviewCards();
    } catch (err) {
      if (err instanceof AuthError || err instanceof OfflineError || (err instanceof Error && err.name === 'AbortError')) throw err;
      return this.listUpcomingCardsViaBoards();
    }
  }

  /** Strict overview read for the integration check. */
  async listOverviewCards(): Promise<UpcomingCard[]> {
    const buckets = await this.ocs<Record<string, RawCard[]> | null>('GET', '/overview/upcoming');
    const out: UpcomingCard[] = [];
    for (const key of ['overdue', 'today', 'tomorrow', 'nextSevenDays', 'later']) {
      for (const raw of buckets?.[key] ?? []) {
        const card = mapCard(raw);
        if (!card.duedate || card.done || card.archived || raw.deletedAt) continue;
        const boardId = raw.boardId ?? raw.board?.id ?? 0;
        out.push({ ...card, duedate: card.duedate, boardId, boardTitle: raw.board?.title ?? '' });
      }
    }
    return out;
  }

  /** Preserve assignments until personal membership has been determined. */
  async listUpcomingCardsViaBoards(): Promise<UpcomingCard[]> {
    const boards = await this.listBoards();
    const perBoard = await Promise.all(boards.map(async (board) => {
      const raw = await this.rest<RawStack[]>('GET', `/boards/${board.id}/stacks`);
      const assignments = new Map(raw.flatMap(stack =>
        (stack.cards ?? []).map(card => [card.id, card.assignedUsers] as const)));
      const stacks = mapStacks(raw);
      const assigned = stacks.some(s => s.cards.some(c => c.duedate && !c.done && assignments.get(c.id)?.length));
      const uid = assigned ? await this.currentUserId() : undefined;
      if (assigned && !uid) throw new Error('Cannot determine the current user for Deck assignments.');
      return stacks.flatMap((s) => s.cards)
        .filter((c): c is DeckCard & { duedate: string } => !!c.duedate && !c.done)
        .filter(c => {
          const users = assignments.get(c.id);
          return !users?.length || users.some(({ participant, type }) =>
            (type === undefined || type === 0) &&
            (typeof participant === 'string' ? participant : participant?.uid) === uid);
        })
        .map((c) => ({ ...c, boardId: board.id, boardTitle: board.title }));
    }));
    return perBoard.flat();
  }
}

export type UpcomingCard = DeckCard & { boardId: number; boardTitle: string; duedate: string };

/**
 * Reads the card and writes `fields` over it, the others as read: one edit made by hand (the scripts,
 * and tests standing in for another client). The app's edits go through the board controller,
 * which merges with the read first.
 */
export async function writeCardFields(
  api: Pick<DeckApi, 'readCard' | 'updateCard'>, ref: CardRef, fields: Partial<CardWriteFields>,
): Promise<DeckCard> {
  const read = await api.readCard(ref);
  const { title, description, duedate, done } = read.card;
  return api.updateCard(read, { title, description, duedate, done, ...fields });
}

function cardPath(card: CardRef): string {
  return `/boards/${card.boardId}/stacks/${card.stackId}/cards/${card.cardId}`;
}

/** The Deck client for a Nextcloud account. */
export function createDeckClient(account: NextcloudAccount, fetchImpl?: typeof fetch, options?: DeckClientOptions): DeckClient {
  return new DeckClient(httpTransport(account, fetchImpl), { ...options, session: account.session });
}
