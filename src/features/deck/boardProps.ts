import type { ReactNode } from 'react';

import type { LocalMeta } from '../../data/local';
import type { BoardSession } from '../../data/store/boardSession';
import type { Card, Column, Label } from '../../model';
import type { LeadingAction, RowLeading } from './board';
import type { Removal } from './useRemoval';

/** A column as the leading control needs it: its place in the board, its title, whether it is the done column. */
export type BoardColumn = Pick<Column, 'id' | 'title' | 'isDoneColumn'>;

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

export interface CardLinesProps {
  card: Card;
  /** The board's labels (the card's are picked by id). */
  labels: readonly Label[];
  session: BoardSession;
}

/** The leading control of a card's row (`rowLeading`). */
export interface LeadingControlProps {
  id: string;
  title: string;
  leading: RowLeading;
  columns: readonly BoardColumn[];
  accent: string;
  onPress: () => void;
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

export interface BoardSheetProps {
  alert?: ReactNode;
  panel: Panel | null;
  show: (panel: Panel | null) => void;
  actions: Actions;
  select: (id: string) => void;
}

/** The column a leading control moves the card to, in words. */
export const targetOf = ({ action }: RowLeading, columns: readonly BoardColumn[]) =>
  'Move to ' + ((action.kind === 'move' && columns.find(column => column.id === action.columnId)?.title) || 'the next column');
