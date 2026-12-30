import type { LocalMeta } from '../../data/local';
import type { Draft } from '../home/useHome';
import type { AccountSource, ListSource } from '../sources';
import type { Bulk, MoveBatch } from './listLogic';

/** The sheets of a list screen, for the list itself (`info`, `clear`) or the selected reminders. */
export type Panel =
  | { kind: 'clear'; months: number }
  | { kind: 'info' | 'delete' | 'tag' | 'date' | 'move' };

export interface ListPanelProps {
  panel: Panel;
  batch?: MoveBatch;
  /** Resolves with the batch's outcome: a `message` when it stopped (the sheet stays for Retry). */
  runMove: (plan: MoveBatch) => Promise<MoveBatch>;
  moving: boolean;
  source: ListSource;
  account: AccountSource;
  meta: LocalMeta;
  /** List Settings' Save: the list's name, colour and icon. */
  saveList: (draft: Draft) => Promise<void>;
  accent: string;
  ids: string[];
  apply: (ids: string[], action: Bulk) => boolean;
  onClose: (success: boolean) => void;
  icon?: string;
  /** Delete List: resolves with the message to show, or undefined once deleted. */
  deleteList?: () => Promise<string | undefined>;
  /** After a deletion, once the sheet has closed. */
  onDeleted?: () => void;
}
