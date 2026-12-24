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
  /**
   * PERMISSION_EDIT: cards can be changed. Only set (false) for a board shared read-only; absent
   * means editable.
   */
  canEdit?: boolean;
  /** Unix seconds, when the server says (an uncertain create's adoption checks it). */
  lastModified?: number;
}

export interface DeckStack {
  id: number;
  title: string;
  order: number;
  cards: DeckCard[];
  /** Deck >= 1.18: moving a card into this stack marks it done on the server. */
  isDoneColumn?: boolean;
  /** Unix seconds, when the server says (an uncertain create's adoption checks it). */
  lastModified?: number;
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

/** The card fields Forgor writes: all four in every write (`done` is the completion instant or null). */
export type CardWriteFields = Pick<DeckCard, 'title' | 'description' | 'duedate' | 'done'>;

/** The PUT body of a card: every key Deck 1.19.3 would otherwise wipe (E.3), dates in UTC with Z. */
export interface CardPutBody {
  title: string;
  type: string;
  owner: string;
  description: string;
  order: number;
  duedate: string | null;
  startdate: string | null;
  done: string | null;
}

/**
 * A card read for a write (`readCard`): its route now, the card, and its PUT body as read (what a
 * write sends for every field it leaves as it is, so an unchanged field is sent exactly as read).
 */
export interface CardRead {
  ref: CardRef;
  card: DeckCard;
  put: CardPutBody;
}

/** Shared by the HTTP and demo clients. Colors are six hex digits without #. */
export interface DeckApi {
  readonly session?: import('../session').WriteSession;
  /** Request board details (?details=true) so labels are loaded even when empty. */
  listBoards(): Promise<DeckBoard[]>;
  /** One board with its labels, also when archived. A deleted board is a 403 or 404. */
  getBoard(boardId: number): Promise<DeckBoard>;
  createBoard(input: NamedColor): Promise<DeckBoard>;
  /** `current`: the board as just read (the fields not in the patch are sent as it has them; no read). */
  updateBoard(boardId: number, patch: Partial<NamedColor & { archived: boolean }>, current?: DeckBoard): Promise<DeckBoard>;
  deleteBoard(boardId: number): Promise<void>;

  createLabel(boardId: number, input: NamedColor): Promise<DeckLabel>;
  /** `current`: the label as just read (the field not in the patch is sent as it has it; no read). */
  updateLabel(boardId: number, labelId: number, patch: Partial<NamedColor>, current?: DeckLabel): Promise<DeckLabel>;
  deleteLabel(boardId: number, labelId: number): Promise<void>;
  assignLabel(card: CardRef, labelId: number): Promise<void>;
  removeLabel(card: CardRef, labelId: number): Promise<void>;

  listStacks(boardId: number): Promise<DeckStack[]>;
  createStack(boardId: number, title: string, order: number): Promise<DeckStack>;
  updateStack(boardId: number, stackId: number, patch: Partial<Pick<DeckStack, 'title' | 'order'>>): Promise<DeckStack>;
  deleteStack(boardId: number, stackId: number): Promise<void>;

  /** One card, also when archived. A deleted card is a 404. */
  getCard(card: CardRef): Promise<DeckCard>;
  createCard(boardId: number, stackId: number, input: { title: string; order: number } & Partial<CardFields>): Promise<DeckCard>;
  /** The card, and what a full PUT of it sends back unchanged (`updateCard`). A deleted card is a 404. */
  readCard(card: CardRef): Promise<CardRead>;
  /**
   * One full PUT of `fields` over the card as `read` (no read of its own: the caller read and merged
   * first), so the fields Forgor doesn't edit (start date, owner, order, ...) survive.
   */
  updateCard(read: CardRead, fields: CardWriteFields): Promise<DeckCard>;
  /** Done = completion timestamp (now); completing a done card keeps its timestamp. */
  setDone(card: CardRef, done: boolean): Promise<DeckCard>;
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
