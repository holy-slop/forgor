import type { LocalMeta } from '../../data/local';
import type { BoardSession } from '../../data/store/boardSession';
import type { Card, Label } from '../../model';
import type { LeadingAction } from './board';
import type { BoardColumn } from './RowLeading';
import type { Removal } from './useRemoval';

export interface BoardProps {
  active: boolean;
  session: BoardSession;
  meta: LocalMeta;
  onOpen: (board: string, card: string) => void;
  /** Pull to refresh and Refresh: a sync pass, when there is one; otherwise they do nothing. */
  sync?: () => Promise<void>;
  /** Board Settings' Delete Board (`BoardsSource.delete`); defaults to the session's. */
  deleteBoard?: () => void;
}

/** A card's Move to… sheet. Board, column and tag commands live in Board Settings. */
export type Panel = { kind: 'Move to'; card: string };

export interface Actions {
  session: BoardSession;
  /** The board's labels (a card names its own by id). */
  labels: readonly Label[];
  /** Opens the card details sheet (the row's (i)). */
  open: (id: string) => void;
  move: (id: string) => void;
  /** A tap on the card's title: edit it in place, like a task row's title. */
  edit: (card: Card) => void;
  /** Archive or Delete (a List-view swipe), after an alert. */
  remove: (id: string, action: Removal) => void;
  /** The board's cards may be archived (`BoardSnapshot.archivable`): else no Archive swipe. */
  archivable: boolean;
  refresh: () => Promise<void>;
  accent: string;
  /**
   * The board has a done column (`hasDoneColumn`): moving a card there completes it, so rows offer
   * no Mark Done; their circle moves the card instead (`rowLeading`).
   */
  doneColumn?: boolean;
  /** The board's columns in order, without their cards (unchanged while only cards change). */
  layout: readonly BoardColumn[];
  /** The row's leading control was tapped (`rowLeading`). */
  lead: (id: string, action: LeadingAction) => void;
}
