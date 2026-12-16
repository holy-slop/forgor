import {
  contentShape,
  shapes,
  foregroundStyle,
  listRowInsets,
  listRowSeparator,
  listRowSeparatorTint,
} from '@expo/ui/swift-ui/modifiers';

/** A list's colour when the server has none (iOS system blue). */
export const DEFAULT_LIST_COLOR = '#007AFF';

/** Secondary text (notes, due dates, details), as a foregroundStyle value and as a modifier. */
export const SECONDARY = { type: 'hierarchical', style: 'secondary' } as const;
export const secondaryText = foregroundStyle(SECONDARY);

/** Left/right inset of list rows; the heading row uses the same so they line up. */
const ROW_SIDE_INSET = 16;

/**
 * Row chrome for Reminders-style lists: no lines anywhere (Reminders has none).
 * `listRowSeparator('hidden')` hides the lines between rows; the clear tint also hides the line a
 * plain list draws above its first row, which `@expo/ui` has no `listSectionSeparator` for.
 * `listRowInsets` sets every edge it is not given to 0, so all four are set. The task rows use
 * 10 pt top and bottom, tighter than the iOS 26 default (about 60 pt for a one-line row).
 */
export function rowChrome(vertical: number) {
  return [
    listRowSeparator('hidden'),
    listRowSeparatorTint('clear'),
    listRowInsets({ top: vertical, bottom: vertical, leading: ROW_SIDE_INSET, trailing: ROW_SIDE_INSET }),
  ];
}

/** Apply after sizing the label so spacers and padding participate in hit testing. */
export function rowHitShape() {
  return contentShape(shapes.rectangle());
}
