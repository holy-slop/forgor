import {
  createModifier, createModifierWithEventListener, createViewModifierEventListener, type ModifierConfig,
} from '@expo/ui/swift-ui/modifiers';
import { requireNativeView } from 'expo';
import { useState, type ComponentType, type ReactElement, type ReactNode, type Ref } from 'react';

/** A drop, or Move Up / Move Down. `before` is absent at the end, `parent` at the top level. */
export interface DragMove {
  id: string;
  collection: string;
  before?: string;
  parent?: string;
}

/** On the list or stack around every `DragRows`. With `nesting`, dragging sideways changes a row's level. */
export function dragContainer({ onMove, nesting = false, enabled = true }: {
  onMove: (move: DragMove) => void;
  nesting?: boolean;
  enabled?: boolean;
}): ModifierConfig {
  return createModifierWithEventListener('dragContainer', onMove, { nesting, enabled });
}

/**
 * On a title or a whole column: a drop on a title, or anywhere in an empty column, goes to `collection`.
 * `placeholder`: on the row that an empty collection shows until it has one. The dropped row takes its place.
 */
export const dropZone = (collection: string, { placeholder = false } = {}): ModifierConfig =>
  createModifier('dropZone', { collection, placeholder });

/**
 * On a text field: while it is edited, a tap outside it in the same sheet or screen ends its editing.
 * What was tapped still gets the tap; another text field takes the focus over.
 */
export const endEditingOnTapOutside = (): ModifierConfig => createModifier('endEditingOnTapOutside', {});

const NativeRows: ComponentType<{ collection: string; itemKeys: string[]; depths?: number[]; children: ReactNode }> =
  requireNativeView('NativeDrag', 'DragRowsView');
const NativeRow: ComponentType<{ itemKey: string; children: ReactNode }> = requireNativeView('NativeDrag', 'DragRowView');

export interface DragRowsProps<T> {
  collection: string;
  data: readonly T[];
  keyExtractor: (item: T) => string;
  /** How deep a row is nested; 0 is the top level. */
  depth?: (item: T) => number;
  children: (row: { item: T }) => ReactElement;
}

/** The draggable rows of one collection, inside a view with `dragContainer`. */
export function DragRows<T>({ collection, data, keyExtractor, depth, children }: DragRowsProps<T>): ReactElement {
  const keys = data.map(keyExtractor);
  return (
    <NativeRows collection={collection} itemKeys={keys} depths={depth && data.map(depth)}>
      {data.map((item, i) => <NativeRow key={keys[i]} itemKey={keys[i]}>{children({ item })}</NativeRow>)}
    </NativeRows>
  );
}

/** Children side by side on as many lines as they need, leading aligned. A child never shares its text out over two lines. */
export const FlowRow: ComponentType<{ spacing?: number; children: ReactNode }> = requireNativeView('NativeDrag', 'FlowRowView');

export interface EntryFieldRef {
  clear(): Promise<void>;
  blur(): Promise<void>;
}

export interface EntryFieldProps {
  ref?: Ref<EntryFieldRef>;
  testID: string;
  label: string;
  placeholder: string;
  /** How many entries are listed. The submitted text leaves in the update where this grows. */
  entries: number;
  initialText?: string;
  autocorrect?: boolean;
  blurOnEmptyReturn?: boolean;
  onSubmit: (text: string) => void;
  /** The text not submitted yet, on every edit. */
  onChangeText?: (text: string) => void;
  onFocusChange?: (focused: boolean) => void;
  modifiers?: ModifierConfig[];
}

type NativeEvent<T> = (event: { nativeEvent: T }) => void;

const NativeEntryField: ComponentType<
  Omit<EntryFieldProps, 'onSubmit' | 'onChangeText' | 'onFocusChange'> & {
    handled: number;
    onSubmitText: NativeEvent<{ value: string; number: number }>;
    onChangeText?: NativeEvent<{ value: string }>;
    onFocusChange?: NativeEvent<{ value: boolean }>;
  }
> = requireNativeView('NativeDrag', 'EntryFieldView');

/** A field for adding several things in a row: Return submits and keeps the keyboard. */
export function EntryField({ onSubmit, onChangeText, onFocusChange, modifiers, ...props }: EntryFieldProps): ReactElement {
  // Goes to the field in the same update as what `onSubmit` changed, also when that adds no entry.
  const [handled, setHandled] = useState(0);
  return (
    <NativeEntryField
      {...props}
      modifiers={modifiers}
      {...(modifiers && createViewModifierEventListener(modifiers))}
      handled={handled}
      onSubmitText={({ nativeEvent }) => {
        onSubmit(nativeEvent.value);
        setHandled(nativeEvent.number);
      }}
      onChangeText={onChangeText && (({ nativeEvent }) => onChangeText(nativeEvent.value))}
      onFocusChange={onFocusChange && (({ nativeEvent }) => onFocusChange(nativeEvent.value))}
    />
  );
}
