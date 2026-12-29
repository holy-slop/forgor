import { requireNativeView } from 'expo';
import type { ComponentType, ReactNode } from 'react';
import { Image, type ImageResolvedAssetSource, type ImageSourcePropType } from 'react-native';

export interface SwipeAction {
  id: string;
  label: string;
  icon: ImageSourcePropType;
  color: string;
  testID?: string;
  /** What TalkBack says instead of `label`. */
  accessibilityLabel?: string;
  onPress(): void;
}

/** The first action of a side is the outermost and the one a full swipe runs, as in SwiftUI. */
export interface SwipeRowProps {
  /** Revealed by swiping towards the end: to the right, or to the left in right-to-left layouts. */
  start?: SwipeAction[];
  end?: SwipeAction[];
  startFullSwipe?: boolean;
  endFullSwipe?: boolean;
  /** false: no swiping and no TalkBack actions. */
  enabled?: boolean;
  children: ReactNode;
}

type Side = 'start' | 'end';
type NativeAction = Omit<SwipeAction, 'icon' | 'onPress'> & { icon?: ImageResolvedAssetSource };

const NativeSwipeRow: ComponentType<{
  start: NativeAction[];
  end: NativeAction[];
  startFullSwipe: boolean;
  endFullSwipe: boolean;
  enabled: boolean;
  onAction(event: { nativeEvent: { side: Side; id: string } }): void;
  children: ReactNode;
}> = requireNativeView('ForgorCompose', 'SwipeRowView');

const toNative = (actions: SwipeAction[]) => actions.map(({ onPress, icon, ...action }): NativeAction =>
  ({ ...action, icon: Image.resolveAssetSource(icon) }));

/**
 * A row that reveals actions when swiped sideways. It works only as a row of a `ReorderableList`, which
 * keeps one open at a time: scrolling, a tap anywhere else on the screen or Back closes it. Every action
 * is also a TalkBack action.
 */
export function SwipeRow({
  start = [], end = [], startFullSwipe = false, endFullSwipe = false, enabled = true, children,
}: SwipeRowProps) {
  const sides = { start, end };
  return (
    <NativeSwipeRow
      start={toNative(start)}
      end={toNative(end)}
      startFullSwipe={startFullSwipe}
      endFullSwipe={endFullSwipe}
      enabled={enabled}
      onAction={({ nativeEvent: { side, id } }) => sides[side].find(action => action.id === id)?.onPress()}>
      {children}
    </NativeSwipeRow>
  );
}
