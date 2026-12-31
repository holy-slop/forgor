import { createViewModifierEventListener, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import { requireNativeView } from 'expo';
import type { ComponentType, Ref } from 'react';
import type { ColorValue } from 'react-native';

/** Something was typed (`text`), or Return has ended the line and emptied the field (`return`). AddLines.kt has the rules. */
export interface AddEvent {
  /** Counts the events. */
  n: number;
  /** Counts the lines. */
  line: number;
  /** How many `use` calls the field had carried out. */
  uses: number;
  kind: 'text' | 'return' | 'focus' | 'blur';
  /** The whole line now. */
  text: string;
}

export interface AddFieldHandle {
  /** Takes `text`, the beginning of this line, out of the field. Nothing happens once the line has ended. */
  use(line: number, text: string): Promise<void>;
  blur(): Promise<void>;
}

export interface AddFieldProps {
  placeholder: string;
  enabled?: boolean;
  autoCorrect?: boolean;
  cursorColor?: ColorValue;
  /** The `n` of the last Return that was dealt with, however it was heard of. */
  heard: number;
  /** A `useNativeState`: the lines after `heard`, then the one still typed, for reading them without waiting for the events. */
  typed?: { value: AddEvent[] | null };
  onAdd(event: AddEvent): void;
  modifiers?: ModifierConfig[];
  ref?: Ref<AddFieldHandle>;
}

type NativeProps = Omit<AddFieldProps, 'typed' | 'onAdd'> & {
  typed?: number;
  onAdd(event: { nativeEvent: AddEvent }): void;
};

const NativeField: ComponentType<NativeProps> = requireNativeView('ForgorCompose', 'AddFieldView');

/** How `@expo/ui` passes a native state to a view (`getStateId`, which it doesn't export). */
const idOf = (state: object | undefined) => (state as { __expo_shared_object_id__?: number } | undefined)?.__expo_shared_object_id__;

/** A text field that adds what is typed with Return and is empty again at once, for the next. */
export function AddField({ typed, onAdd, modifiers, ...props }: AddFieldProps) {
  return (
    <NativeField
      {...props}
      typed={idOf(typed)}
      modifiers={modifiers}
      {...(modifiers && createViewModifierEventListener(modifiers))}
      onAdd={({ nativeEvent }) => onAdd(nativeEvent)}
    />
  );
}
