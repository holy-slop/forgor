import { Group, HStack, ScrollView, useNativeState } from '@expo/ui/swift-ui';
import {
  frame, id, onScrollPhaseChange, scrollPosition, scrollTargetBehavior, scrollTargetLayout, type ModifierConfig,
} from '@expo/ui/swift-ui/modifiers';
import { useLayoutEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useWindowDimensions } from 'react-native';

import type { ColumnView } from '../../data/store/boardSession';

/**
 * Remembers the column last reported by the scroll view or written to it, and tells whether another
 * one differs. The position state can't answer that: a further swipe may have changed it before its
 * report arrives, and writing then would turn the page back.
 */
function trackColumn(column: string) {
  return (next: string) => {
    const moved = next !== column;
    column = next;
    return moved;
  };
}

/**
 * The Columns view's pages: each column fills the screen, and a swipe always ends on a whole one.
 * A scroll view rather than a paged `TabView`, so that a dragged card can turn its pages.
 */
export function ColumnPager({ columns, current, onSelect, onSwipeStart, onRest, modifiers = [], page }: {
  columns: readonly ColumnView[];
  current: string;
  /** A swipe reached this column. */
  onSelect: (id: string) => void;
  /** A finger moves the pages. */
  onSwipeStart: () => void;
  /** The pages rest on this column. It is on screen even if `onSelect` didn't name it (`useCardDrop`). */
  onRest: (id: string) => void;
  /** More modifiers for the scroll view. Keep their number the same: a change resets its content. */
  modifiers?: ModifierConfig[];
  page: (column: ColumnView) => ReactNode;
}): ReactElement {
  const { width } = useWindowDimensions();
  const position = useNativeState<string | null>(current);
  const [moveTo] = useState(() => trackColumn(current));

  // Before a further swipe can report: written after it, the position would turn its page back.
  useLayoutEffect(() => {
    if (moveTo(current)) position.set(current);
  }, [current, moveTo, position]);

  // SwiftUI also reports our own writes, and null while no page leads.
  function onChange(column: string | null) {
    if (column !== null && moveTo(column)) onSelect(column);
  }

  return (
    <ScrollView axes="horizontal" showsIndicators={false} modifiers={[
      scrollTargetBehavior('paging'), scrollPosition(position, { onChange }),
      onScrollPhaseChange((phase, { contentOffsetX, containerWidth }) => {
        if (phase === 'interacting') onSwipeStart();
        const column = phase === 'idle' ? columns[Math.round(contentOffsetX / containerWidth)] : undefined;
        if (column) onRest(column.id);
      }),
      frame({ maxHeight: Infinity }), ...modifiers,
    ]}>
      <HStack spacing={0} modifiers={[scrollTargetLayout()]}>
        {columns.map(column => (
          <Group key={column.id} modifiers={[frame({ width }), id(column.id)]}>{page(column)}</Group>
        ))}
      </HStack>
    </ScrollView>
  );
}
