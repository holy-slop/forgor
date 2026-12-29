import { createViewModifierEventListener, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import { requireNativeView } from 'expo';
import type { ComponentType, Ref } from 'react';

/** A row that Backspace can reach. */
export interface RowAbove {
  /** `null`: there are more rows, which the field isn't told of. */
  uid: string | null;
  title: string;
  /** A new row made with Return here shows right below this one, not below its subtasks. */
  isNextHere: boolean;
  /** And it is still there once it has been left. */
  staysHere: boolean;
}

/** Which row the field is in. TitleLines.kt has the rules. */
export interface TitlePlace {
  /** Counts the times the app itself moved the field to another row, not in answer to an event. */
  move: number;
  /** Counts the rows the user has gone to with Return and Backspace since then. The field counts; the app follows. */
  line: number;
}

/**
 * Something was typed (`text`), or the user went to another row (`return`; `up`: Backspace in a blank one),
 * or the app moved the field (`moved`).
 */
export interface TitleEvent extends TitlePlace {
  /** Counts the events. */
  n: number;
  kind: 'text' | 'return' | 'up' | 'moved' | 'focus' | 'blur';
  /**
   * The row it was typed in: its `uid`, or "+move.line" of a new one the app hasn't named yet. `null` when
   * the field is in no row, because the user has ended editing.
   */
  row: string | null;
  /** Its whole title now. */
  text: string;
  /** The row that `up` went to, if there is one. */
  to: string | null;
}

export interface TitleFieldHandle {
  blur(): Promise<void>;
  /** Replaces the title of this row, unless the user is past it. */
  setTitle(move: number, line: number, title: string): Promise<void>;
}

export interface TitleFieldProps extends TitlePlace {
  uid: string;
  /** The row's title when the field came to it. Read only when the place changes. */
  title: string;
  /** The rows above, nearest last; those above a new row made here; and the same once that one has been left. */
  above: RowAbove[];
  next: RowAbove[];
  kept: RowAbove[];
  /** Takes the focus, once per row. */
  autoFocus: boolean;
  /** A `useNativeState`: the events the app may not have heard of yet, for reading them without waiting. */
  typed?: { value: TitleEvent[] | null };
  textStyle: { fontSize: number; lineHeight: number; letterSpacing: number };
  onTitle(event: TitleEvent): void;
  modifiers?: ModifierConfig[];
  ref?: Ref<TitleFieldHandle>;
}

type NativeProps = Omit<TitleFieldProps, 'typed' | 'onTitle'> & {
  typed?: number;
  onTitle(event: { nativeEvent: TitleEvent }): void;
};

const NativeField: ComponentType<NativeProps> = requireNativeView('ForgorCompose', 'TitleFieldView');

/** How `@expo/ui` passes a native state to a view (`getStateId`, which it doesn't export). */
const idOf = (state: object | undefined) => (state as { __expo_shared_object_id__?: number } | undefined)?.__expo_shared_object_id__;

/** The text field for titles in a `ReorderableList`. It goes from row to row with the list's `editing`. */
export function TitleField({ typed, onTitle, modifiers, ...props }: TitleFieldProps) {
  return (
    <NativeField
      {...props}
      typed={idOf(typed)}
      modifiers={modifiers}
      {...(modifiers && createViewModifierEventListener(modifiers))}
      onTitle={({ nativeEvent }) => onTitle(nativeEvent)}
    />
  );
}
