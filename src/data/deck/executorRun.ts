import { AuthError, HttpError } from '../errors';
import type { CommentChanged } from './comments';
import { BOARD_GONE, COLUMN_GONE, OpConflict } from './conflicts';
import type { DeckOp, SentStamp } from './ops';
import { findCard, type BoardState } from './transforms';
import type { CardRead, CardRef, DeckApi, DeckBoard, DeckCard, DeckStack } from './types';

/** What every op runs with (executor.ts): the shared run context, ids and the board's existence checks. */

export interface ExecContext {
  /** The server id for a temporary id once its creation ran (otherwise the id itself). */
  resolveId(id: number): number;
  /** The last confirmed server state of the board. */
  confirmed(): BoardState;
  now(): Date;
  /** A creation answered (or was adopted): `tempId` is now `id`. */
  created?(tempId: number, id: number): void;
  /** The id is already another temporary id's (an adoption must not take it twice). */
  taken?(id: number): boolean;
  /** The write landed but its readback failed: read the board again later. */
  refreshLater?(): void;
  /** A comment op's write landed: how the card's comment listing changed. */
  commented?(cardId: number, change: CommentChanged): void;
}

/** The op refers to an item whose creation failed: drop it without a notice. */
export class SkipOp extends Error {}

/** At run time: the server id (the creation ran before), or skip if the creation failed. */
export function realId(ctx: ExecContext, id: number): number {
  const real = ctx.resolveId(id);
  if (real < 0) throw new SkipOp();
  return real;
}

/** Deck's answer for an id it doesn't have (or won't show): 403, or 404. */
export function missing(err: unknown): boolean {
  return err instanceof HttpError && !(err instanceof AuthError) && (err.status === 403 || err.status === 404);
}

/** The requests of one op, with the board's existence checks. */
export class Run {
  readonly boardId: number;

  constructor(readonly api: DeckApi, readonly ctx: ExecContext) {
    this.boardId = ctx.confirmed().board.id;
  }

  ref(card: Pick<DeckCard, 'id' | 'stackId'>): CardRef {
    return { boardId: this.boardId, stackId: card.stackId, cardId: card.id };
  }

  /** "Board › Column" for a card's conflict. */
  where(stackId: number): string {
    const state = this.ctx.confirmed();
    const column = state.stacks.find((s) => s.id === stackId)?.title;
    return column ? `${state.board.title} › ${column}` : state.board.title;
  }

  /** #47: the board is gone in the cloud while changes wait. */
  boardGone(): OpConflict {
    const board = this.ctx.confirmed().board;
    return new OpConflict({
      kind: 'containerGone', object: { type: 'board', id: board.id, title: board.title, where: 'Boards' },
      options: BOARD_GONE, hold: { board: true },
    });
  }

  /** The board as the cloud has it now (also archived), or undefined when it is deleted. */
  async fetchBoard(): Promise<DeckBoard | undefined> {
    try {
      return await this.api.getBoard(this.boardId);
    } catch (err) {
      if (missing(err)) return undefined;
      throw err;
    }
  }

  /** The board as the cloud has it now, its tags included; archived or deleted it is gone (#47). */
  async board(): Promise<DeckBoard> {
    const board = await this.fetchBoard();
    if (!board || board.archived) throw this.boardGone();
    return board;
  }

  async stacks(): Promise<DeckStack[]> {
    try {
      return await this.api.listStacks(this.boardId);
    } catch (err) {
      if (missing(err)) await this.board();
      throw err;
    }
  }

  /** The card as the cloud has it now (also archived), or null when it is gone. */
  async read(id: number, stackHint: number): Promise<CardRead | null> {
    const stackId = findCard(this.ctx.confirmed(), id)?.stackId ?? stackHint;
    try {
      return await this.api.readCard(this.ref({ id, stackId }));
    } catch (err) {
      if (!missing(err)) throw err;
    }
    // Deleted, or the route was stale: the listing says (a card still listed is read at its place).
    const listed = findCard({ stacks: await this.stacks() }, id);
    if (!listed) return null;
    return this.api.readCard(this.ref(listed));
  }

  /** The column's name: from the op, else as last confirmed. */
  columnTitle(id: number, named?: string): string {
    return named ?? this.ctx.confirmed().stacks.find((s) => s.id === id)?.title ?? 'Column';
  }

  /** #41: the column the op puts a card in is gone in the cloud. */
  columnGone(id: number, named: string | undefined, card: { id: number; title: string }): OpConflict {
    const title = this.columnTitle(id, named);
    return new OpConflict({
      kind: 'containerGone', object: { type: 'card', id: card.id, title: card.title, where: `${this.ctx.confirmed().board.title} › ${title}` },
      options: COLUMN_GONE, detail: { texts: [card.title] }, hold: { column: { id, title } },
    });
  }
}

export type Op<K extends DeckOp['kind']> = Extract<DeckOp, { kind: K }>;

/**
 * How far this device's clock may be off the server's. The stamp is device time and `lastModified`
 * server time: the `known` and `taken` exclusions are the main guard, the recency check only rules
 * out items much older than the POST.
 */
const CLOCK_SKEW_SECONDS = 15 * 60;

/** An item made at or after the stamp (by the server's clock, within the skew): it may be the lost one. */
export const sinceStamp = (sent: SentStamp) => (lastModified: number | undefined) =>
  lastModified === undefined || lastModified >= Math.floor(Date.parse(sent.at) / 1000) - CLOCK_SKEW_SECONDS;
