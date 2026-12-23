import { offset } from '@expo/ui/swift-ui/modifiers';
import { PlatformColor, useWindowDimensions } from 'react-native';

/**
 * A row's leading symbol: the completion circle, the card's (->), the selection circle. Rows are
 * `HStack`s aligned on `firstTextBaseline`, the title is body text, and the symbol is 22 pt.
 */

/** The symbols' point size (fixed, as Reminders' circle). */
export const LEADING_SIZE = 22;

/** The empty completion circle's outline: `systemGray2` (#AEAEB2 light, #636366 dark), Reminders' grey. */
export const EMPTY_CIRCLE = PlatformColor('systemGray2');

/** React Native's font scale per Dynamic Type category (`RCTFontSizeMultiplier`), with iOS's body size there. */
const BODY_SIZES: readonly (readonly [scale: number, body: number])[] = [
  [0.823, 14], [0.882, 15], [0.941, 16], [1, 17], [1.118, 19], [1.235, 21], [1.353, 23],
  [1.786, 28], [2.143, 33], [2.643, 40], [3.143, 47], [3.571, 53],
];

/** SF Pro: cap height 1443 / 2048 em, ascender 1950, descender 494. */
const CAP_HEIGHT = 1443 / 2048;
const LINE_MIDDLE = (1950 - 494) / 2 / 2048;

/**
 * How far (points, down) to move a leading symbol so its centre sits on the middle of the title's
 * first line. On the baseline, an SF Symbol is centred on the cap height of its own font (22 pt:
 * 7.75 pt up); the middle of a body line is 0.36 em up (17 pt: 6.0 pt). Whole points, so the
 * outline stays crisp: 2 at the default size, less at larger sizes, negative from xxxLarge up.
 */
export function leadingOffset(fontScale: number): number {
  const [, body] = BODY_SIZES.reduce((best, entry) =>
    Math.abs(entry[0] - fontScale) < Math.abs(best[0] - fontScale) ? entry : best);
  return Math.round((CAP_HEIGHT * LEADING_SIZE) / 2 - LINE_MIDDLE * body) + 0; // `+ 0`: no -0
}

/** The shared alignment modifier for every leading symbol; follows the Dynamic Type size. */
export function useLeadingAlignment() {
  const { fontScale } = useWindowDimensions();
  return offset({ y: leadingOffset(fontScale) });
}
