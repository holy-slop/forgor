import type { ConflictCenter } from '../sync/conflicts';
import type { SyncStore } from '../sync/store';
import type { Timers } from '../sync/writeBehind';
import type { DeckBoard, DeckCard, DeckStack } from './types';

/** The public shapes of a Deck board controller (boardController.ts). */

export interface DescriptionDraft {
  original: string;
  markdown: string;
  plain: boolean;
}

export interface RefusedOp {
  opId: string;
  /** E.g. `Couldn't save "Title". This board is archived.` */
  message: string;
}

export interface DeckBoardSnapshot {
  board: DeckBoard;
  removed?: boolean;
  /** Stacks in board order, each with its cards in order, including pending edits. */
  stacks: DeckStack[];
  loading: boolean;
  loadedOnce: boolean;
  /** Queued + in-flight writes (held and refused ones included). */
  pending: number;
  /** Writes the server refused: shown with Retry (`retryOp`) and Discard (`discardOp`). */
  refused: RefusedOp[];
  /** Cards with an op held on a conflict. */
  held: number[];
  /** Last user-facing message (a failed comment, a recovered title); cleared by `clearNotice`. */
  notice?: string;
  /** Identifies this publication even when consecutive messages have the same text. */
  noticeId?: number;
  /** Offered in the next Add field if the edited card disappeared. */
  recoveredTitle?: string;
  /** Loading failed, or the board is gone. */
  error?: string;
  /** The device store's trouble while it lasts (records unreadable, or saving them fails): nothing is sent meanwhile. */
  storage?: string;
}

export interface DeckBoardControllerOptions {
  /** When supplied, the signed-in presenter owns failure notices across navigation. */
  onWriteFailure?: (message: string) => void;
  onBoardCommit?: (board?: DeckBoard) => void;
  now?: () => Date;
  /** Called with a message for logs; never receives card contents or credentials. */
  log?: (message: string) => void;
  /** Persists the queue, the id map and the confirmed board (see `hydrate`). Absent: memory only. */
  records?: SyncStore;
  /** Where the board's conflicts go. Absent: a conflict refuses its op. */
  conflicts?: ConflictCenter;
  /** The records' retry timers (tests). */
  timers?: Timers;
  /** A local change was queued (the sync scheduler's `noteEdit`). */
  onEdit?: () => void;
}

export type CardEdit = Partial<Pick<DeckCard, 'title' | 'description' | 'duedate'>>;

export type CommentChange =
  | { kind: 'add'; message: string }
  /** `base`: the message the edit started from. */
  | { kind: 'edit'; id: number; message: string; base: string }
  | { kind: 'delete'; id: number };
