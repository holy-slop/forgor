import { PlatformColor } from 'react-native';
import {
  background,
  contentShape,
  shapes,
  foregroundStyle,
  listRowInsets,
  listRowSeparator,
  listRowSeparatorTint,
} from '@expo/ui/swift-ui/modifiers';
import { normalizeColor } from '../data/deck/dates';

/** A list's colour when the server has none (iOS system blue). */
export const DEFAULT_LIST_COLOR = '#007AFF';

/** Secondary text (notes, due dates, details), as a foregroundStyle value and as a modifier. */
export const SECONDARY = { type: 'hierarchical', style: 'secondary' } as const;
export const secondaryText = foregroundStyle(SECONDARY);

/** Left/right inset of list rows; the heading row uses the same so they line up. */
export const ROW_SIDE_INSET = 16;

/**
 * Row chrome for Reminders-style lists: no lines anywhere (Reminders has none).
 * `listRowSeparator('hidden')` hides the lines between rows; the clear tint also hides the line a
 * plain list draws above its first row, which `@expo/ui` has no `listSectionSeparator` for.
 * `listRowInsets` sets every edge it is not given to 0, so all four are set. The task rows use
 * 10 pt top and bottom, tighter than the iOS 26 default (about 60 pt for a one-line row).
 * A horizontal scroll row passes `sides = 0` so it scrolls to the screen edges, and pads its
 * content by `ROW_SIDE_INSET` instead.
 */
export function rowChrome(vertical: number, sides = ROW_SIDE_INSET) {
  return [
    listRowSeparator('hidden'),
    listRowSeparatorTint('clear'),
    listRowInsets({ top: vertical, bottom: vertical, leading: sides, trailing: sides }),
  ];
}

/**
 * The grey of iOS text fields and search bars (`tertiarySystemFill`, light and dark) as a rounded
 * background: the look of a borderless field in a Form row. Give the field some padding first.
 */
export function fieldFill(cornerRadius: number) {
  return background(PlatformColor('tertiarySystemFill'), shapes.roundedRectangle({ cornerRadius }));
}

/** The same colour: letter case, a leading '#' and a trailing opaque alpha (FF) don't count. */
export function sameColor(a: string | undefined, b: string | undefined) {
  const key = (c = '') => c.replace(/^#/, '').toUpperCase().replace(/^([0-9A-F]{6})FF$/, '$1');
  return key(a) === key(b);
}

/** Apply after sizing the label so spacers and padding participate in hit testing. */
export function rowHitShape() {
  return contentShape(shapes.rectangle());
}

function badgeHex(raw: string) {
  try {
    return '#' + normalizeColor(raw);
  } catch {
    return DEFAULT_LIST_COLOR;
  }
}

function relativeLuminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Prefer white on deep colours until black reaches 5:1 contrast.
const BLACK_INK_THRESHOLD = 0.2;
export function badgeInk(raw: string) {
  return relativeLuminance(badgeHex(raw)) >= BLACK_INK_THRESHOLD ? 'black' : 'white';
}

// Shade only the displayed fill, just enough for 4.5:1 with white lettering.
export function badgeBackground(raw: string) {
  let hex = badgeHex(raw);
  let luminance = relativeLuminance(hex);
  while (luminance < BLACK_INK_THRESHOLD && 1.05 / (luminance + 0.05) < 4.5) {
    hex = hex.replace(/[0-9a-f]{2}/gi, pair => Math.max(0, parseInt(pair, 16) - 1).toString(16).padStart(2, '0'));
    luminance = relativeLuminance(hex);
  }
  return hex;
}

