import { EditableTitle } from '../tasks/EditableTitle';
import type { RowsAround } from '../tasks/rowsAround';
import type { BoardSession } from '../../data/store/boardSession';
import type { Label } from '../../model';
import { useCardEntryState, type EntryRow } from './useCardEntryState';

export type { EntryRow } from './useCardEntryState';

/**
 * Typing cards: a new one at the end of a column (the + button), or a card's title in its place (a tap on
 * it), then on from row to row with Return and Backspace. The board has one title field, which stays mounted
 * and goes along, as on a task list; so a list passes `active.key` as its `editing` and renders `editor` in
 * that row, unkeyed.
 */
export function useCardEntry(session: BoardSession, { onActiveFocus, onDelete }: {
  accent: string;
  labels: readonly Label[];
  /** The active field reported focus (the board closes its search then). */
  onActiveFocus?: () => void;
  /** iOS: the (i) of an edited card. Here every row has the board's own. */
  onInfo?: (card: string) => void;
  /** Backspace in a card's emptied title: asks whether to delete it. */
  onDelete?: (card: string) => void;
}) {
  return useCardEntryState(session, { onActiveFocus, onDelete });
}

export type CardEntry = ReturnType<typeof useCardEntry>;

/** What the row being edited needs of the entry. */
export interface Editing extends Pick<CardEntry, 'drafts' | 'field'> {
  title: string;
  around: RowsAround;
  onType?: () => void;
}

/** The title field in the row being edited. */
export function CardTitle({ row, columnTitle, editing: { drafts, field, title, around, onType } }: {
  row: EntryRow; columnTitle: string; editing: Editing;
}) {
  return (
    <EditableTitle uid={row.key} initialTitle={title} drafts={drafts} around={around} onType={onType}
      label={(row.card ? 'Edit card title in ' : 'New card title in ') + columnTitle}
      blocked={field.blocked} registerField={field.registerField} onSubmitTitle={field.submitTitle} onBlurTitle={field.blurTitle}
      onFocusTitle={field.focusTitle} onBackspaceEmpty={field.backspaceEmpty} onAskDelete={field.askDelete} />
  );
}
