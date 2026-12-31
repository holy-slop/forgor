import { DEFAULT_LIST_COLOR } from './color';

/** A list's colour as views take it, from the one it is stored with. */
export const listColor = (raw: string | null | undefined): string => raw || DEFAULT_LIST_COLOR;

/** The same for a Deck label, which is stored without the `#`. */
export const labelColor = (raw: string | null | undefined): string => '#' + (raw ?? '').replace(/^#/, '');
