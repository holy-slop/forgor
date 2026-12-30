import { offset } from '@expo/ui/jetpack-compose/modifiers';
import { useWindowDimensions } from 'react-native';

import { TITLE_TEXT } from './theme';

/**
 * A row's leading symbol: the completion circle, the card's (->), the selection circle. Rows are aligned
 * at the top, because the title can have several lines.
 */

/** The symbols' size in dp, which like iOS's doesn't follow the font size. */
export const LEADING_SIZE = 24;

/** The empty completion circle's outline: a grey that shows on light and dark. */
export const EMPTY_CIRCLE = '#8E8E93';

/** How far (dp, down) to move a leading symbol so that its centre is on the middle of the title's first line. */
export function leadingOffset(fontScale: number): number {
  return Math.round((TITLE_TEXT.lineHeight * fontScale - LEADING_SIZE) / 2) + 0; // `+ 0`: no -0
}

/** The shared alignment modifier for every leading symbol; follows the font size. */
export function useLeadingAlignment() {
  const { fontScale } = useWindowDimensions();
  return offset(0, leadingOffset(fontScale));
}
