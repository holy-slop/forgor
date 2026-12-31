import { normalizeColor } from '../data/deck/dates';

/** A list's colour when the server has none (iOS system blue). */
export const DEFAULT_LIST_COLOR = '#007AFF';

/** Any colour as `#RRGGBB`, without its alpha; the default if it is none. */
export function hexColor(raw: string | null | undefined) {
  try {
    return '#' + normalizeColor(raw ?? '');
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
  return relativeLuminance(hexColor(raw)) >= BLACK_INK_THRESHOLD ? 'black' : 'white';
}

// Shade only the displayed fill, just enough for 4.5:1 with white lettering.
export function badgeBackground(raw: string) {
  let hex = hexColor(raw);
  let luminance = relativeLuminance(hex);
  while (luminance < BLACK_INK_THRESHOLD && 1.05 / (luminance + 0.05) < 4.5) {
    hex = hex.replace(/[0-9a-f]{2}/gi, pair => Math.max(0, parseInt(pair, 16) - 1).toString(16).padStart(2, '0'));
    luminance = relativeLuminance(hex);
  }
  return hex;
}
