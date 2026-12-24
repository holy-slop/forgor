import type { RefObject } from 'react';
import type { State, Task, VisibleRow } from '../../model';

/** The latest state and visible rows, for event handlers (kept current by the screen). */
export type LatestList = RefObject<{ state: State; rows: readonly VisibleRow[] }>;

/** What a row's title editor calls (see EditableTitle). */
export type NativeField = { blur(): Promise<void>; current?(): string | undefined };

export interface TitleEditing {
  registerField: (uid: string, field: NativeField | null, detached?: NativeField) => void;
  blocked: () => boolean;
  suspend: () => Promise<boolean>;
  resume: () => void;
  startEditing: (uid: string) => void;
  submitTitle: (uid: string, title: string) => void;
  blurTitle: (uid: string, title: string, field?: NativeField) => void;
  focusTitle: (uid: string, field?: NativeField) => void;
  /** Backspace in an empty title: discard a new draft, continue editing the previous one. */
  backspaceEmpty: (uid: string) => void;
  /** Call before the + button adds a row, so the keyboard moves straight to the new row. */
  handOffToNewRow: () => Task | undefined;
}
