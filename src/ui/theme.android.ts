import type { TextFieldTextStyle } from '@expo/ui/jetpack-compose';

export { badgeBackground, badgeInk, DEFAULT_LIST_COLOR } from './color';

/**
 * A row's title, as shown and as edited: Material's `bodyLarge` spelled out, because a Compose text field
 * takes no typography. With any other size the row would jump when editing starts.
 */
export const TITLE_TEXT = { fontSize: 16, lineHeight: 24, letterSpacing: 0.5 } satisfies TextFieldTextStyle;
