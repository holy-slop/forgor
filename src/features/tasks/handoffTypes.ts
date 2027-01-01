import type { RefObject } from 'react';
import type { State, Task, VisibleRow } from '../../model';
import type { ListSource } from '../sources';

/** What the keyboard hand-off needs of a list: the rows that are typed into. A board's cards can be such rows, too. */
export type TitleSource = Pick<ListSource, 'getSnapshot' | 'dispatch' | 'hasGainedNothing'>;

/** The latest state and visible rows, for event handlers (kept current by the screen). */
export type LatestList = RefObject<{ state: State; rows: readonly VisibleRow[] }>;

/** What a row's title editor calls (see EditableTitle). */
export type NativeField = {
  blur(): Promise<void>;
  current?(): string | undefined;
  /** Hands over what was typed and hasn't been reported yet. Android's field can be rows ahead. */
  settle?(): void;
};

/** The row being edited now, and its title. Android's field, which is there already, waits for this. */
export interface EditedRow {
  uid: string;
  title: string;
}

export interface TitleEditing {
  registerField: (uid: string, field: NativeField | null, detached?: NativeField) => void;
  blocked: () => boolean;
  suspend: () => Promise<boolean>;
  resume: () => void;
  /** What was typed and isn't in `stored`, the reminders before their list was deleted elsewhere. */
  unsaved: (stored: State['tasks']) => string;
  /** The list is gone: nothing is edited any more. */
  abandon: () => void;
  startEditing: (uid: string) => void;
  /** `orAdd`: the user is typing in the next row already. It comes last if this one has been deleted meanwhile. */
  submitTitle: (uid: string, title: string, orAdd?: boolean) => EditedRow | undefined;
  blurTitle: (uid: string, title: string, field?: NativeField) => void;
  focusTitle: (uid: string, field?: NativeField) => void;
  /**
   * Backspace in an empty title: discard a new draft, delete a stored reminder, and continue editing the previous
   * one. One with subtasks stays, and so does any while the key `isHeld`. `to` is the row the field has gone to
   * already.
   */
  backspaceEmpty: (uid: string, to?: string, isHeld?: boolean) => EditedRow | undefined;
  /** The edited row has been stored with this title, and not by the keyboard. */
  hasStored: (uid: string, title: string) => void;
  /** Call before the + button adds a row, so the keyboard moves straight to the new row. */
  handOffToNewRow: () => Task | undefined;
}
