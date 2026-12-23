export interface DeckLabel {
  id: number;
  title: string;
  color: string;
}

export interface DeckBoard {
  id: number;
  title: string;
  color: string;
  archived: boolean;
  labels: DeckLabel[];
  /**
   * PERMISSION_MANAGE: labels, columns and the board itself can be changed (a board shared with
   * edit rights only cannot). True when the server does not say.
   */
  canManage: boolean;
}

export interface DeckStack {
  id: number;
  title: string;
  order: number;
  cards: DeckCard[];
  /** Deck >= 1.18: moving a card into this stack marks it done on the server. */
  isDoneColumn?: boolean;
}

/**
 * Description is Markdown. `duedate` uses the task model's due format (src/model/due.ts):
 * "YYYY-MM-DD" for a date without a time (Deck stores local 23:59 as a UTC instant), otherwise a
 * UTC ISO instant ending in Z. `done` is a UTC ISO instant. lastModified is Unix seconds.
 */
export interface DeckCard {
  id: number;
  title: string;
  description: string;
  stackId: number;
  order: number;
  duedate: string | null;
  done: string | null;
  archived: boolean;
  labels: DeckLabel[];
  commentsCount: number;
  lastModified: number;
  etag?: string;
  ownerUid: string;
}

export interface DeckComment {
  id: number;
  message: string;
  authorId: string;
  authorDisplayName: string;
  created: string;
  isOwn?: boolean;
}

type NamedColor = Pick<DeckLabel, 'title' | 'color'>;
type CardFields = Pick<DeckCard, 'title' | 'description' | 'duedate'>;

/** Card routes use the current board and stack, including before a move. */
export interface CardRef {
  boardId: number;
  stackId: number;
  cardId: number;
}

/** The version of a card an edit was based on (from the last read or write). */
export type CardVersion = Pick<DeckCard, 'lastModified' | 'etag'> & { openedDescription?: string };

/**
 * A card write's result. `changedOnServer`: the card had changed on the server since `basedOn`;
 * the edit was still applied on top of the latest version (fields not in the patch kept).
 */
export type CardWriteResult = DeckCard & { changedOnServer: boolean };

/** Shared by the HTTP and demo clients. Colors are six hex digits without #. */
export interface DeckApi {
  readonly session?: import('../session').WriteSession;
  /** Request board details (?details=true) so labels are loaded even when empty. */
  listBoards(): Promise<DeckBoard[]>;
  createBoard(input: NamedColor): Promise<DeckBoard>;
  updateBoard(boardId: number, patch: Partial<NamedColor & { archived: boolean }>): Promise<DeckBoard>;
  deleteBoard(boardId: number): Promise<void>;

  createLabel(boardId: number, input: NamedColor): Promise<DeckLabel>;
  updateLabel(boardId: number, labelId: number, patch: Partial<NamedColor>): Promise<DeckLabel>;
  deleteLabel(boardId: number, labelId: number): Promise<void>;
  assignLabel(card: CardRef, labelId: number): Promise<void>;
  removeLabel(card: CardRef, labelId: number): Promise<void>;

  listStacks(boardId: number): Promise<DeckStack[]>;
  createStack(boardId: number, title: string, order: number): Promise<DeckStack>;
  updateStack(boardId: number, stackId: number, patch: Partial<Pick<DeckStack, 'title' | 'order'>>): Promise<DeckStack>;
  deleteStack(boardId: number, stackId: number): Promise<void>;

  /** One card, also when archived. */
  getCard(card: CardRef): Promise<DeckCard>;
  createCard(boardId: number, stackId: number, input: { title: string; order: number } & Partial<CardFields>): Promise<DeckCard>;
  /** Merge with the current full server representation before PUT, preserving owner, dates and done. */
  updateCard(card: CardRef, patch: Partial<CardFields>, basedOn?: CardVersion): Promise<CardWriteResult>;
  setDone(card: CardRef, done: boolean, basedOn?: CardVersion): Promise<CardWriteResult>;
  setArchived(card: CardRef, archived: boolean): Promise<DeckCard>;
  deleteCard(card: CardRef): Promise<void>;
  /** `order` is the card's index in the target stack (Deck renumbers that stack around it). */
  moveCard(card: CardRef, target: { stackId: number; order: number }): Promise<void>;

  /** All comments of the card, newest first (the server's order). */
  listComments(card: CardRef): Promise<DeckComment[]>;
  createComment(card: CardRef, message: string): Promise<DeckComment>;
  updateComment(card: CardRef, commentId: number, message: string): Promise<DeckComment>;
  deleteComment(card: CardRef, commentId: number): Promise<void>;

  /** Flatten overview buckets, including overdue cards. Consumers determine the local day. */
  listUpcomingCards(): Promise<(DeckCard & { boardId: number; boardTitle: string; duedate: string })[]>;
}
