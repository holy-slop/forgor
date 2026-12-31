import type { ReactNode } from 'react';

export interface FrameProps {
  isPresented: boolean;
  /** Discard the draft and close. With unsaved changes it runs only after the user confirms, with `isDiscarded`. */
  onCancel(isDiscarded?: true): void;
  /** Save and close. What was left in Add Tag and Add Subtask has been added. */
  onDone(): void;
  /** The sheet has fully gone. */
  onDismiss?(): void;
  doneDisabled?: boolean;
  cancelDisabled?: boolean;
  /** The draft has unsaved changes: swipe-down is blocked and Cancel asks first. */
  dirty: boolean;
  /**
   * The same as of the last event, which may not have been drawn yet. Android asks it when the user leaves,
   * after the fields have reported their last letters.
   */
  isDirty?(): boolean;
  /** Other reasons to block swipe-down (a save in progress, a nested draft). */
  dismissDisabled?: boolean;
  /** Disables everything in the form (read-only, saving). */
  formDisabled?: boolean;
  /** Accent colour of the controls. */
  tint?: string;
  /** Changing it remounts the header and the form (a different draft, e.g. a subtask). */
  contentKey?: string;
  /** Anchors that sit next to the form, not in it (alerts). */
  footer?: ReactNode;
  /** `${testIDPrefix}-cancel` (unless `cancelTestID`), `-done`, and the discard dialog's `-discard` and `-keep`. */
  testIDPrefix: string;
  /** The leading button's id when it isn't `${testIDPrefix}-cancel` (the conflict editor's Later). */
  cancelTestID?: string;
  /** The headline; "Details" by default. */
  title?: string;
  /** The leading button's word; "Cancel" by default (the conflict editor's "Later"). */
  cancelLabel?: string;
  /**
   * While presented the sheet counts as an editor (`editingActivity`), so the conflict editor
   * doesn't open over it. Off for the conflict editor itself.
   */
  editing?: boolean;
  /** The form's sections. */
  children: ReactNode;
}

/** The ids of the header's controls and of the discard dialog's buttons. */
export interface HeaderTestIDs { cancel: string; done: string; discard: string; keep: string }

export interface SheetHeaderProps {
  title: string;
  cancelLabel?: string;
  /** Discard and close. With `dirty` it runs only after the user confirms, with `isDiscarded`. */
  onCancel(isDiscarded?: true): void;
  onDone(): void;
  doneDisabled?: boolean;
  cancelDisabled?: boolean;
  dirty: boolean;
  testIDs: HeaderTestIDs;
}
