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
}

export interface DeckStack {
  id: number;
  title: string;
  order: number;
  cards: DeckCard[];
}

/** Description is Markdown. Dates are ISO instants, lastModified is Unix seconds. */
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

/** Shared by the HTTP and demo clients. Colors are six hex digits without #. */
export interface DeckApi {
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

  createCard(boardId: number, stackId: number, input: { title: string; order: number } & Partial<CardFields>): Promise<DeckCard>;
  /** Merge with the current full server representation before PUT, preserving owner, dates and done. */
  updateCard(card: CardRef, patch: Partial<CardFields>): Promise<DeckCard>;
  setDone(card: CardRef, done: boolean): Promise<DeckCard>;
  setArchived(card: CardRef, archived: boolean): Promise<DeckCard>;
  deleteCard(card: CardRef): Promise<void>;
  moveCard(card: CardRef, target: { stackId: number; order: number }): Promise<void>;

  listComments(card: CardRef): Promise<DeckComment[]>;
  createComment(card: CardRef, message: string): Promise<DeckComment>;
  updateComment(card: CardRef, commentId: number, message: string): Promise<DeckComment>;
  deleteComment(card: CardRef, commentId: number): Promise<void>;

  /** Flatten overview buckets, including overdue cards. Consumers determine the local day. */
  listUpcomingCards(): Promise<(DeckCard & { boardId: number; boardTitle: string; duedate: string })[]>;
}
