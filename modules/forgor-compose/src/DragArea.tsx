import { createViewModifierEventListener, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import { requireNativeView } from 'expo';
import { useState, type ComponentType, type ReactNode } from 'react';

import type { DragMove } from '../../../src/ui/dragMove';

export interface DragAreaProps {
  /**
   * A drop, or TalkBack's Move Up or Move Down. It has ids, never positions: the data can have changed since the row
   * was lifted. Update the data before returning.
   */
  onMove(move: DragMove): void;
  /**
   * The finger holds a row at the left (-1) or right (1) side: show the page there. They come one after another for
   * as long as it stays. Absent: there are no pages.
   */
  onTurn?(by: number): void;
  /** The row goes back to where it was lifted, and so should the pages. */
  onCancel?(): void;
  enabled?: boolean;
  /** How far a level is indented, in dp. Without it dragging sideways changes no level. */
  indent?: number;
  /** From the sides of a row to what is in it, in dp: the line that shows the place ends there. */
  inset?: number;
  modifiers?: ModifierConfig[];
  children: ReactNode;
}

type NativeEvent<T> = (event: { nativeEvent: T }) => void;

interface NativeProps {
  enabled: boolean;
  indent: number;
  inset: number;
  turnsPages: boolean;
  /** The number of the last drop that was answered: until then the row waits at its new place. */
  handled: number;
  modifiers?: ModifierConfig[];
  onDropRow: NativeEvent<{ number: number; id: string; collection: string; before: string | null; parent: string | null }>;
  onTurnPage: NativeEvent<{ by: number }>;
  onCancelDrag: NativeEvent<object>;
  children: ReactNode;
}

const NativeArea: ComponentType<NativeProps> = requireNativeView('ForgorCompose', 'DragAreaView');

/**
 * Around one or more `ReorderableList`s with a `dropPlaceOf`: their rows can be dragged within and between the
 * collections, to another level, and to another page. Must be inside a Compose `Host`.
 */
export function DragArea({ onMove, onTurn, onCancel, enabled = true, indent = 0, inset = 0, modifiers, children }: DragAreaProps) {
  const [handled, setHandled] = useState(0);
  return (
    <NativeArea
      enabled={enabled}
      indent={indent}
      inset={inset}
      turnsPages={onTurn !== undefined}
      handled={handled}
      modifiers={modifiers}
      {...(modifiers && createViewModifierEventListener(modifiers))}
      onDropRow={({ nativeEvent: { number, id, collection, before, parent } }) => {
        try {
          onMove({ id, collection, ...(before !== null && { before }), ...(parent !== null && { parent }) });
        } finally {
          // Together with the new order.
          setHandled(number);
        }
      }}
      onTurnPage={({ nativeEvent: { by } }) => onTurn?.(by)}
      onCancelDrag={() => onCancel?.()}>
      {children}
    </NativeArea>
  );
}
