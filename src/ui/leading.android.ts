import { onFirstLine } from '../../modules/forgor-compose';

/**
 * A row's leading symbol: the completion circle, the card's (->), the selection circle. Rows are aligned
 * at the top, because the title can have several lines.
 */

/** The symbols' size in dp, which like iOS's doesn't follow the font size. */
export const LEADING_SIZE = 24;

/** The empty completion circle's outline: a grey that shows on light and dark. */
export const EMPTY_CIRCLE = '#8E8E93';

/** The shared alignment modifier for every leading symbol; follows the font size. */
export const useLeadingAlignment = onFirstLine;
