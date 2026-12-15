import { Text } from '@expo/ui/swift-ui';
import { accessibilityAddTraits, font, foregroundStyle, onGeometryChange } from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import { rowChrome } from '../theme';

/**
 * Geometry handler for the heading row: reports whether it has scrolled up past where it rests
 * (its first reported position, just below the bar). Module-level factory, created once per
 * screen in a `useState` initializer: it keeps its own state without touching refs during render.
 */
function headingTracker(onChange: (scrolledAway: boolean) => void) {
  let restY: number | undefined;
  return (frame: { y: number; height: number }) => {
    if (restY === undefined) restY = frame.y;
    onChange(frame.y + frame.height < restY);
  };
}

/**
 * Reminders' list title: the bar shows it only once the heading row has scrolled up under it.
 * Pass `onHeadingGeometry` to `ListHeading` and `titleInBar` to the screen's navigationTitle.
 */
export function useTitleInBar() {
  const [titleInBar, setTitleInBar] = useState(false);
  const [onHeadingGeometry] = useState(() => headingTracker(setTitleInBar));
  return { titleInBar, onHeadingGeometry };
}

/**
 * The list's title as its first row: large, bold, left-aligned, in the list colour, in view when
 * the list opens, scrolling with the content. Same chrome as the rows (no lines, same side inset).
 */
export function ListHeading({
  title,
  color,
  onGeometry,
}: {
  title: string;
  color: string;
  /** From `useTitleInBar`. */
  onGeometry: (frame: { y: number; height: number }) => void;
}) {
  return (
    <Text
      testID="list-heading"
      modifiers={[
        font({ textStyle: 'largeTitle', weight: 'bold' }),
        foregroundStyle(color),
        ...rowChrome(8),
        accessibilityAddTraits(['isHeader']),
        onGeometryChange(onGeometry),
      ]}>
      {title}
    </Text>
  );
}
