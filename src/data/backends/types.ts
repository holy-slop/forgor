import type { ListFields, Task } from '../../model';
import type { CardRead, CardRef, CardWriteFields } from '../deck/types';

export type { CardRead, CardRef, CardWriteFields, ListFields };

/**
 * A place lists and boards can also live, as the sync engine sees it. An adapter does I/O and wire
 * formats only: no merging and no storing (the engine does both). Every `href` is opaque to the
 * engine: it stores what the adapter returned and gives it back.
 */
export interface BackendAdapter {
  readonly id: string;            // 'nextcloud' | 'demo' | …
  readonly label: string;         // 'Nextcloud' | 'Demo Server'
  readonly lists?: ListsBackend;
  readonly boards?: BoardsBackend;
}

export interface ListRef { href: string }
export interface RemoteList { ref: ListRef; fields: ListFields; readOnly: boolean; token?: string }
export interface TaskAddress { list: string; href: string }          // list = the list's href
export interface TaskRef extends TaskAddress { etag: string }
export interface RemoteTask { ref: TaskRef; task: Task; origin: { ics: string } }

export type Outcome = 'stale' | 'gone' | 'taken' | 'refused' | 'offline' | 'auth' | 'transient';
/**
 * `holdsOther` (`removeList`): refused here, before the DELETE, as the list holds more than reminders
 * (`shared`: it is someone else's). `unwanted`: no DELETE was sent, as the caller no longer wanted it.
 * `unchecked`: no DELETE was sent, as that check failed. `noAnswer`: the request timed out or its connection broke off, so it may have landed.
 */
export type WriteResult<T> = { ok: true; value: T } | { ok: false; outcome: Outcome; message?: string; holdsOther?: true; shared?: true; unwanted?: true; unchecked?: true; noAnswer?: true };

export interface ListsBackend {
  readonly supports: { listIcons: boolean; subtasks: boolean; recurrence: boolean };
  /** Reads throw; the engine maps errors with `outcomeOf`. */
  listContainers(): Promise<RemoteList[]>;
  readContents(list: ListRef): Promise<RemoteTask[]>;
  readTask(address: TaskAddress): Promise<RemoteTask | 'gone'>;
  /** A fresh address for a new list, chosen locally (no request). */
  claimList(name: string): ListRef;
  /**
   * MKCALENDAR at `ref`. On "address taken": adopts the list there when `attempt.attempted`
   * (an earlier try at this address may have landed), else claims a new address, awaits
   * `attempt.claim(newRef)` (the engine stores it) and tries there; at most 3 new addresses.
   */
  createList(ref: ListRef, fields: ListFields, attempt: { attempted: boolean; claim(ref: ListRef): Promise<void> }): Promise<WriteResult<RemoteList>>;
  /** `iconRefused`: the server refused the icon (a dead property); the rest was saved. */
  updateList(ref: ListRef, patch: Partial<ListFields>): Promise<WriteResult<RemoteList & { iconRefused?: boolean }>>;
  /**
   * The list holds more than reminders now (events, journal entries), which deleting it would delete
   * too: `own`, or `shared` when it is someone else's and a DELETE only takes it from the user. Asked
   * for every list, also one listed for reminders only: another client can move an event into it.
   * Throws when it can't be told.
   */
  holdsOther(ref: ListRef): Promise<false | 'own' | 'shared'>;
  /**
   * Asks `holdsOther` directly before the DELETE, whoever deletes: a list that does is refused
   * (`holdsOther`), and a check that fails sends no DELETE (offline and sign-in as such, a missing
   * list is gone already, anything else is a failure another try may get past). `wanted` is asked after
   * the check: the user can have changed their mind while it was out.
   */
  removeList(ref: ListRef, wanted?: () => boolean): Promise<WriteResult<void>>;
  /** The address a new task gets (`fresh`: a new file name after a collision). */
  claimTask(list: ListRef, uid: string, fresh?: boolean): TaskAddress;
  createTask(address: TaskAddress, task: Task, origin?: { ics: string }): Promise<WriteResult<RemoteTask>>;
  updateTask(ref: TaskRef, origin: { ics: string }, base: Task, next: Task): Promise<WriteResult<RemoteTask>>;
  removeTask(ref: TaskRef): Promise<WriteResult<void>>;
  moveTask?(ref: TaskRef, to: ListRef): Promise<WriteResult<RemoteTask>>;
}

export interface BoardRef { id: number }
/** `token` is the board's lastModified (comments don't move it); `origin` is the board as the server gave it. */
export interface RemoteBoard {
  ref: BoardRef;
  fields: { title: string; color: string };
  archived: boolean;
  canEdit: boolean;
  canManage: boolean;
  token?: string;
  origin: unknown;
}
export interface RemoteColumn {
  id: number;
  boardId: number;
  title: string;
  order: number;
  isDoneColumn?: boolean;
  lastModified?: number;
  origin: unknown;
}
export interface RemoteLabel { id: number; boardId: number; title: string; color: string }
export interface RemoteCard {
  ref: CardRef;
  card: CardWriteFields & { order: number; archived: boolean; labelIds: number[]; commentsCount?: number };
  lastModified?: number;
  /** The PUT body as read (`readCard`); from a listing or a write's answer, the card as the server gave it. */
  origin: unknown;
}
export interface RemoteComment { id: number; cardId: number; message: string; author: string; createdAt: string; mine: boolean }
export interface BoardContents { columns: RemoteColumn[]; cards: RemoteCard[]; labels: RemoteLabel[] }

/**
 * Deck has no conditional writes: the engine reads an item right before writing it and merges. A
 * write to an item that turns out to be gone answers `gone`, one the server forbids `refused`; a
 * removal of something already gone is ok.
 */
export interface BoardsBackend {
  readonly supports: { comments: boolean; labels: boolean; doneColumns: boolean };
  /** Reads throw; the engine maps errors with `outcomeOf`. Archived and deleted boards are not listed. */
  listContainers(): Promise<RemoteBoard[]>;
  /** Active columns and cards, and the tags. `gone`: the board was deleted, archived or unshared. */
  readContents(board: BoardRef): Promise<BoardContents | 'gone'>;
  /** A card to write over; `read` is what `updateCard` takes. A stale `stackId` is followed. */
  readCard(card: CardRef): Promise<{ card: RemoteCard; read: CardRead } | 'gone' | 'archived'>;
  createBoard(input: { title: string; color: string }): Promise<WriteResult<RemoteBoard>>;
  /** `current`: the board as just listed (the fields not in the patch are sent as it has them). */
  updateBoard(ref: BoardRef, patch: { title?: string; color?: string }, current?: RemoteBoard): Promise<WriteResult<RemoteBoard>>;
  archiveBoard(ref: BoardRef, current?: RemoteBoard): Promise<WriteResult<void>>;
  /**
   * What deleting the board would delete that the app doesn't keep (`losses.ts`: archived cards,
   * attachments, assigned people, start dates), and who else would lose it as it is shared, a key for each thing. Throws when it can't be told.
   */
  readLosses(board: BoardRef): Promise<string[]>;
  removeBoard(ref: BoardRef): Promise<WriteResult<void>>;
  createColumn(board: BoardRef, input: { title: string; order: number }): Promise<WriteResult<RemoteColumn>>;
  updateColumn(board: BoardRef, columnId: number, patch: { title?: string; order?: number }): Promise<WriteResult<RemoteColumn>>;
  removeColumn(board: BoardRef, columnId: number): Promise<WriteResult<void>>;
  createLabel(board: BoardRef, input: { title: string; color: string }): Promise<WriteResult<RemoteLabel>>;
  updateLabel(board: BoardRef, labelId: number, patch: { title?: string; color?: string }, current?: RemoteLabel): Promise<WriteResult<RemoteLabel>>;
  removeLabel(board: BoardRef, labelId: number): Promise<WriteResult<void>>;
  createCard(board: BoardRef, columnId: number, input: { title: string; order: number; description?: string; due?: string | null }): Promise<WriteResult<RemoteCard>>;
  /** One full PUT over `read`. The answer's `labelIds` are the read's (tags go through `setLabels`). */
  updateCard(read: CardRead, fields: CardWriteFields): Promise<WriteResult<RemoteCard>>;
  /** `dropped`: added tags the board no longer has (#36); the others are applied. */
  setLabels(card: CardRef, add: number[], remove: number[]): Promise<WriteResult<{ dropped: number[] }>>;
  /** `index` is the card's place in the target column; the server renumbers that column. */
  moveCard(card: CardRef, target: { columnId: number; index: number }): Promise<WriteResult<void>>;
  setArchived(card: CardRef, archived: boolean): Promise<WriteResult<void>>;
  removeCard(card: CardRef): Promise<WriteResult<void>>;
  listComments?(card: CardRef): Promise<RemoteComment[]>;
  createComment?(card: CardRef, message: string): Promise<WriteResult<RemoteComment>>;
  updateComment?(card: CardRef, commentId: number, message: string): Promise<WriteResult<RemoteComment>>;
  removeComment?(card: CardRef, commentId: number): Promise<WriteResult<void>>;
}
