import { hexColor } from './color';

/**
 * As on iOS, but always `#RRGGBB`: the app ends when a native view gets a colour Expo can't read.
 * `oddColors.android.test.tsx` opens Home, a list, a board and their sheets with such colours.
 */
export const listColor = hexColor;
export const labelColor = hexColor;
