import { useMaterialColors, type TextFieldTextStyle } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, padding, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';

export { badgeBackground, badgeInk, DEFAULT_LIST_COLOR } from './color';

/** The app's blue, which Material makes the palette from (`Host seedColor`); not the wallpaper's colours. */
export const SEED_COLOR = '#007AFF';

/**
 * The palette of the `Host`, light or dark: `surface` behind screens, `surfaceContainer` for the tiles and
 * sheets, `surfaceBright` for the cards in a sheet, `onSurface` for text, `onSurfaceVariant` for secondary
 * text (notes, counts, details), `error` for what deletes.
 */
export const useColors = useMaterialColors;

/** Behind Delete in a swiped row, in light and dark: the dark palette's `error` is a pale pink. */
export const DELETE_COLOR = '#BA1A1A';

/** Start and end inset of rows; headings use the same so they line up. */
export const ROW_SIDE_INSET = 16;

/** Material's smallest touch target. Rows have at least the height of a one-line list item. */
export const TOUCH = 48;
export const ROW_HEIGHT = 56;

/** The room a full-width row keeps around its content. A row that scrolls sideways passes `sides = 0`. */
export function rowChrome(vertical: number, sides = ROW_SIDE_INSET): ModifierConfig[] {
  return [fillMaxWidth(), padding(sides, vertical, sides, vertical)];
}

/**
 * A row's title while it is edited: Material's `bodyLarge` spelled out, because a Compose text field takes
 * no typography. A shown title takes `typography: 'bodyLarge'` itself: without it `Text` leaves out how
 * Material places a line in its height, and the title would jump when editing starts.
 */
export const TITLE_TEXT = { fontSize: 16, lineHeight: 24, letterSpacing: 0.5 } satisfies TextFieldTextStyle;
