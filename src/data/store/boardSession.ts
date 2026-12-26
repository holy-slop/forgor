import type { Board, Card, Column, Comment, Label } from '../../model';
import * as ops from './boards';
import type { LocalStore } from './localStore';

export interface ColumnView extends Column {
  cards: readonly Card[];
}

export interface BoardSnapshot {
  board: Board;
  columns: readonly ColumnView[];
  labels: readonly Label[];
  /**
   * The board and its cards may be archived: only while the board syncs with a backend, whose
   * archive is the way back. A board kept only on the device has no archive view and no unarchive.
   */
  archivable: boolean;
  removed?: 'deleted' | 'archived';
  notice?: string;
  noticeId?: number;
  recoveredTitle?: string;
}

export interface CardEdit {
  title?: string;
  description?: string;
  due?: string | null;
}

export type CommentChange =
  | { kind: 'add'; message: string }
  | { kind: 'edit'; id: string; message: string }
  | { kind: 'delete'; id: string };

export interface DescriptionDraft {
  original: string;
  markdown: string;
  plain: boolean;
}

const EMPTY_COLUMNS: readonly Column[] = [];
const EMPTY_LABELS: readonly Label[] = [];
const READ_ONLY = 'This board is read-only.';
const NO_CARD = 'Couldn’t save description. Card unavailable.';
const RECOVER = 'This card is no longer available. Tap Add to resume your title in a new card.';

/**
 * One board over the local store, for the Deck screens. Every method checks its target first: a
 * target deleted meanwhile is a no-op (creations return ''), never a throw.
 */
export class BoardSession {
  private listeners = new Set<() => void>();
  private unsubscribe?: () => void;
  private lastBoard?: Board;
  private notice?: { text: string; id: number };
  private noticeCount = 0;
  private recovered?: string;
  private own = 0;
  private cached?: { deps: readonly unknown[]; snapshot: BoardSnapshot };

  constructor(
    private readonly store: LocalStore,
    readonly boardId: string,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.board();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.unsubscribe ??= this.store.subscribe(() => this.emit());
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private bump(): void {
    this.own++;
    this.emit();
  }

  private say(text: string): void {
    this.notice = { text, id: ++this.noticeCount };
    this.bump();
  }

  getSnapshot = (): BoardSnapshot => {
    const state = this.store.getState();
    const live = this.board();
    const board = live ?? this.lastBoard ?? this.placeholder();
    const columns = state.index.columnsByBoard.get(this.boardId) ?? EMPTY_COLUMNS;
    const labels = state.index.labelsByBoard.get(this.boardId) ?? EMPTY_LABELS;
    const cards = columns.map((c) => state.index.cardsByColumn.get(c.id));
    const archivable = this.archivable();
    const deps = [board, live === undefined, archivable, columns, labels, this.own, ...cards];
    const hit = this.cached;
    if (hit && hit.deps.length === deps.length && hit.deps.every((d, i) => d === deps[i])) return hit.snapshot;
    const snapshot: BoardSnapshot = {
      board,
      columns: columns.map((c, i) => ({ ...c, cards: cards[i] ?? [] })),
      labels,
      archivable,
    };
    if (!live) snapshot.removed = 'deleted';
    else if (live.archived) snapshot.removed = 'archived';
    if (this.notice) {
      snapshot.notice = this.notice.text;
      snapshot.noticeId = this.notice.id;
    }
    if (this.recovered !== undefined) snapshot.recoveredTitle = this.recovered;
    this.cached = { deps, snapshot };
    return snapshot;
  };

  private placeholder(): Board {
    return { id: this.boardId, title: '', color: '', archived: false, canManage: false, canEdit: false };
  }

  // -- guards --------------------------------------------------------------------------------

  private board(): Board | undefined {
    const row = this.store.getState().tables.boards.get(this.boardId);
    const live = row && !row.sync?.deleted ? row.data : undefined;
    if (live) this.lastBoard = live;
    return live;
  }

  /**
   * The board's row syncs with a backend (set by sync) and isn't moving to the device; see
   * `BoardSnapshot.archivable`.
   */
  private archivable(): boolean {
    const row = this.store.getState().tables.boards.get(this.boardId);
    return !!row && !row.sync?.deleted && !!row.sync?.backend && !row.sync.relocating;
  }

  /** The board when cards may be edited; otherwise undefined (with a notice if read-only). */
  private editable(): Board | undefined {
    const board = this.board();
    if (!board) return undefined;
    if (!board.canEdit) return void this.say(READ_ONLY);
    return board;
  }

  private manageable(): Board | undefined {
    const board = this.board();
    if (!board) return undefined;
    if (!board.canManage) return void this.say(READ_ONLY);
    return board;
  }

  private ownCard(id: string): Card | undefined {
    const row = this.store.getState().tables.cards.get(id);
    return row && !row.sync?.deleted && row.data.boardId === this.boardId ? row.data : undefined;
  }

  private ownColumn(id: string): Column | undefined {
    const row = this.store.getState().tables.columns.get(id);
    return row && !row.sync?.deleted && row.data.boardId === this.boardId ? row.data : undefined;
  }

  private ownLabel(id: string): Label | undefined {
    const row = this.store.getState().tables.labels.get(id);
    return row && !row.sync?.deleted && row.data.boardId === this.boardId ? row.data : undefined;
  }

  private cardWrite(cardId: string, fn: (tx: Parameters<Parameters<LocalStore['transact']>[0]>[0], card: Card) => void): void {
    if (!this.editable()) return;
    const card = this.ownCard(cardId);
    if (card) this.store.transact((tx) => fn(tx, card));
  }

  // -- reads ---------------------------------------------------------------------------------

  card(id: string): Card | undefined {
    return this.ownCard(id);
  }

  cardsOf(columnId: string): readonly Card[] {
    return this.store.getState().index.cardsByColumn.get(columnId) ?? [];
  }

  comments(cardId: string): readonly Comment[] {
    return this.store.getState().index.commentsByCard.get(cardId) ?? [];
  }

  // -- cards ---------------------------------------------------------------------------------

  createCard(columnId: string, title: string, fields: Pick<CardEdit, 'description' | 'due'> = {}): string {
    if (!this.editable() || !this.ownColumn(columnId)) return '';
    return this.store.transact((tx) => ops.createCard(tx, columnId, title, fields, this.now()));
  }

  updateCard(cardId: string, patch: CardEdit): void {
    this.cardWrite(cardId, (tx) => ops.updateCard(tx, cardId, patch));
  }

  setDone(cardId: string, done: boolean): void {
    this.cardWrite(cardId, (tx) => ops.setCardDone(tx, cardId, done ? this.now() : null));
  }

  /** A no-op unless the board is `archivable`. */
  archiveCard(cardId: string): void {
    if (!this.archivable()) return;
    this.cardWrite(cardId, (tx) => ops.archiveCard(tx, cardId));
  }

  deleteCard(cardId: string): void {
    this.cardWrite(cardId, (tx) => ops.deleteCard(tx, cardId));
  }

  moveCard(cardId: string, columnId: string, index: number): void {
    if (!this.ownColumn(columnId)) return;
    this.cardWrite(cardId, (tx) => ops.moveCard(tx, cardId, columnId, index));
  }

  moveCardToColumnEnd(cardId: string, columnId: string): void {
    if (!this.ownColumn(columnId)) return;
    const others = this.cardsOf(columnId).filter((c) => c.id !== cardId);
    this.moveCard(cardId, columnId, others.length);
  }

  // -- columns -------------------------------------------------------------------------------

  createColumn(title: string): string {
    if (!this.manageable()) return '';
    return this.store.transact((tx) => ops.createColumn(tx, this.boardId, title));
  }

  renameColumn(id: string, title: string): void {
    if (!this.manageable() || !this.ownColumn(id)) return;
    this.store.transact((tx) => ops.renameColumn(tx, id, title));
  }

  deleteColumn(id: string): void {
    if (!this.manageable() || !this.ownColumn(id)) return;
    this.store.transact((tx) => ops.deleteColumn(tx, id));
  }

  moveColumn(id: string, toIndex: number): void {
    if (!this.manageable() || !this.ownColumn(id)) return;
    this.store.transact((tx) => ops.moveColumn(tx, id, toIndex));
  }

  // -- board ---------------------------------------------------------------------------------

  updateBoard(edit: { title?: string; color?: string }): void {
    if (!this.manageable()) return;
    this.store.transact((tx) => ops.updateBoard(tx, this.boardId, edit));
  }

  /** A no-op unless the board is `archivable`. */
  archiveBoard(): void {
    if (!this.archivable() || !this.manageable()) return;
    this.store.transact((tx) => ops.updateBoard(tx, this.boardId, { archived: true }));
  }

  deleteBoard(): void {
    if (!this.manageable()) return;
    this.store.transact((tx) => ops.deleteBoard(tx, this.boardId));
  }

  // -- labels --------------------------------------------------------------------------------

  createLabel(title: string, color: string): string {
    if (!this.manageable()) return '';
    return this.store.transact((tx) => ops.createLabel(tx, this.boardId, title, color));
  }

  updateLabel(id: string, edit: { title?: string; color?: string }): void {
    if (!this.manageable() || !this.ownLabel(id)) return;
    this.store.transact((tx) => ops.updateLabel(tx, id, edit));
  }

  deleteLabel(id: string): void {
    if (!this.manageable() || !this.ownLabel(id)) return;
    this.store.transact((tx) => ops.deleteLabel(tx, id));
  }

  assignLabel(cardId: string, labelId: string): void {
    if (!this.ownLabel(labelId)) return;
    this.cardWrite(cardId, (tx, card) => {
      if (!card.labelIds.includes(labelId)) ops.updateCard(tx, cardId, { labelIds: [...card.labelIds, labelId] });
    });
  }

  unassignLabel(cardId: string, labelId: string): void {
    this.cardWrite(cardId, (tx, card) => {
      if (card.labelIds.includes(labelId)) {
        ops.updateCard(tx, cardId, { labelIds: card.labelIds.filter((l) => l !== labelId) });
      }
    });
  }

  // -- comments and drafts -------------------------------------------------------------------

  writeComment(cardId: string, change: CommentChange): void {
    this.cardWrite(cardId, (tx) => {
      if (change.kind === 'add') {
        ops.addComment(tx, cardId, change.message, this.now());
        return;
      }
      const row = tx.get('comments', change.id);
      if (!row || row.data.cardId !== cardId) return;
      if (change.kind === 'edit') ops.editComment(tx, change.id, change.message);
      else ops.deleteComment(tx, change.id);
    });
  }

  commentDraft(cardId: string): string {
    return this.store.getState().tables.drafts.get(`comment:${cardId}`)?.data.text ?? '';
  }

  /**
   * The composer's text. A board that can't be edited takes none (it could never be sent); a draft
   * kept from before it became read-only stays until cleared ('').
   */
  setCommentDraft(cardId: string, text: string): void {
    if (!this.ownCard(cardId)) return;
    if (text !== '' && !this.board()?.canEdit) return;
    this.store.transact((tx) => ops.setDraft(tx, `comment:${cardId}`, text === '' ? null : { text }));
  }

  descriptionDraft(cardId: string): DescriptionDraft | undefined {
    const row = this.store.getState().tables.drafts.get(`description:${cardId}`);
    if (!row || row.sync?.deleted) return undefined;
    const { text, original, plain } = row.data;
    return { markdown: text, original: original ?? '', plain: plain ?? false };
  }

  /** Writes the description into the card and drops the draft. */
  saveDescription(cardId: string, draft: DescriptionDraft): void {
    if (!this.editable()) return;
    if (!this.ownCard(cardId)) {
      this.say(NO_CARD);
      return;
    }
    this.store.transact((tx) => {
      ops.updateCard(tx, cardId, { description: draft.markdown });
      ops.setDraft(tx, `description:${cardId}`, null);
    });
  }

  discardDescription(cardId: string): void {
    this.store.transact((tx) => ops.setDraft(tx, `description:${cardId}`, null));
  }

  // -- session state -------------------------------------------------------------------------

  recoverTitle(title: string): void {
    this.recovered = title;
    this.say(RECOVER);
  }

  clearRecoveredTitle(): void {
    if (this.recovered === undefined) return;
    this.recovered = undefined;
    this.bump();
  }

  /** Shows a notice about the board (e.g. one from sync). */
  note(message: string): void {
    this.say(message);
  }

  clearNotice(id: number | undefined = this.notice?.id): void {
    if (id === undefined || id !== this.notice?.id) return;
    this.notice = undefined;
    this.bump();
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.listeners.clear();
  }
}
