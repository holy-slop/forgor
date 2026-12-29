import { createViewModifierEventListener, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import { requireNativeView } from 'expo';
import type { ComponentType, Ref } from 'react';

/** What the user typed, by line: Return ends one and starts the next, before JavaScript hears of it. */
export interface TypedTitle {
  line: number;
  /** The title the line started with, as far as the field knew it. */
  base: string;
  text: string;
}

export interface TitleEvent extends TypedTitle {
  /**
   * `text`: it changed. `return`, `backspace` (in a blank title) and `moved` (the `line` prop went on) end
   * the line; `text` is its last one.
   */
  kind: 'text' | 'return' | 'backspace' | 'moved' | 'focus' | 'blur';
}

export interface TitleFieldHandle {
  blur(): Promise<void>;
  /** Replaces the title of `line`, unless the user is past it. */
  setTitle(line: number, title: string): Promise<void>;
}

export interface TitleFieldProps {
  /** Counts the titles typed into this field. Raise it by one whenever the field goes to another row. */
  line: number;
  /** The title `line` starts with. Read only when `line` changes. */
  title: string;
  /** The title in the row above, which Backspace in a blank title continues. */
  above?: string;
  /** Takes the focus, once per line. */
  autoFocus: boolean;
  /** A `useNativeState`, for reading what the field holds now, also before its events have arrived. */
  typed?: { value: TypedTitle | null };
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
