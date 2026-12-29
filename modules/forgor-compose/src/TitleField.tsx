import { createViewModifierEventListener, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import { requireNativeView } from 'expo';
import type { ComponentType, Ref } from 'react';

/** Which row the field is in. TitleLines.kt has the rules. */
export interface TitlePlace {
  /** Counts the times the app itself moved the field to another row, not in answer to an event. */
  move: number;
  /** Counts the titles ended with Return since that move. The field counts them; the app follows. */
  line: number;
  /** So many of the letters deleted in this line were in the rows below this one, a blank row being one. */
  used: number;
}

/**
 * What was typed since the line began. `return` and `moved` (the app moved the field) end the line; `text`
 * says that there is more. It is never the whole title: the field may only have guessed what was there.
 */
export interface TitleEvent {
  /** Counts the events. */
  n: number;
  move: number;
  line: number;
  kind: 'text' | 'return' | 'moved' | 'focus' | 'blur';
  /** So many letters were deleted from the end, and then these added. */
  deleted: number;
  added: string;
}

export interface TitleFieldHandle {
  blur(): Promise<void>;
  /** Replaces the title of this row, unless the user is past it. */
  setTitle(move: number, line: number, used: number, title: string): Promise<void>;
}

export interface TitleFieldProps extends TitlePlace {
  /** The row's title when the field came to it. Read only when the place changes. */
  title: string;
  /** The title in the row above, which Backspace in a blank title continues. */
  above?: string;
  /** Takes the focus, once per line. */
  autoFocus: boolean;
  /** A `useNativeState`: the events the app may not have heard of yet, for reading them without waiting. */
  typed?: { value: TitleEvent[] | null };
  textStyle: { fontSize: number; lineHeight: number; letterSpacing: number };
  onTitle(event: TitleEvent): void;
  modifiers?: ModifierConfig[];
  ref?: Ref<TitleFieldHandle>;
}

type NativeProps = Omit<TitleFieldProps, 'above' | 'typed' | 'onTitle'> & {
  above: string | null;
  typed?: number;
  onTitle(event: { nativeEvent: TitleEvent }): void;
};

const NativeField: ComponentType<NativeProps> = requireNativeView('ForgorCompose', 'TitleFieldView');

/** How `@expo/ui` passes a native state to a view (`getStateId`, which it doesn't export). */
const idOf = (state: object | undefined) => (state as { __expo_shared_object_id__?: number } | undefined)?.__expo_shared_object_id__;

/** The text field for titles in a `ReorderableList`. It goes from row to row with the list's `editing`. */
export function TitleField({ above, typed, onTitle, modifiers, ...props }: TitleFieldProps) {
  return (
    <NativeField
      {...props}
      above={above ?? null}
      typed={idOf(typed)}
      modifiers={modifiers}
      {...(modifiers && createViewModifierEventListener(modifiers))}
      onTitle={({ nativeEvent }) => onTitle(nativeEvent)}
    />
  );
}
