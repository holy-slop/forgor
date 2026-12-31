import { NO_LABEL_COLOR } from '../data/deck/dates';
import { DEFAULT_LIST_COLOR } from './color';

/** A list's colour as views take it, from the one it is stored with. */
export const listColor = (raw: string | null | undefined): string => raw || DEFAULT_LIST_COLOR;

/** The same for a Deck label, which is stored without the `#`; grey if it has none that SwiftUI can read. */
export const labelColor = (raw: string | null | undefined): string => {
  const hex = (raw ?? '').replace(/^#/, '');
  return '#' + (/^([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex) ? hex : NO_LABEL_COLOR);
};
