import { createModifier, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';

/** Keeps content clear of the status bar (`top`) and the navigation bar (`bottom`); it follows their size. */
export const systemBarsPadding = ({ top = false, bottom = false }: { top?: boolean; bottom?: boolean }): ModifierConfig =>
  createModifier('systemBarsPadding', { top, bottom });

/** What TalkBack says about an element beyond its text, which `@expo/ui`'s `semantics` has no words for. */
export const spoken = (params: {
  heading?: boolean;
  button?: boolean;
  /** Not there for TalkBack: decoration, or said elsewhere. */
  hidden?: boolean;
  /** Also makes one element of it and its texts, as `clickable` does while it is on. */
  disabled?: boolean;
  selected?: boolean;
  /** The current state in words, after the name: "Expanded", "3 reminders". */
  state?: string;
}): ModifierConfig => createModifier('spoken', params);

/**
 * For what opens over a screen: takes the focus from the field below, and with it the keyboard, once, when
 * it appears. A `Sheet` does that itself.
 */
export const endFocusBelow = (): ModifierConfig => createModifier('endFocusBelow');

/** Centres a symbol, of any size, on the first line of the title (`TITLE_TEXT`) beside it, in a row aligned at the top. */
export const onFirstLine = (): ModifierConfig => createModifier('onFirstLine');

/**
 * While `active`, scrolls the element into view as a whole when it has grown and when the keyboard has opened;
 * one that is too tall for that goes to the top. A new `key` does it again, after it was pushed down. A focused
 * field alone only shows the line with the cursor, and only when that changes.
 */
export const keepVisible = (active: boolean, key = 0): ModifierConfig => createModifier('keepVisible', { active, key });

/**
 * Around a text field in something that scrolls: after a tap it shows the place that was tapped, above the
 * keyboard. The field alone would scroll to where its cursor was before the tap.
 */
export const followTap = (): ModifierConfig => createModifier('followTap');

/**
 * Around the clock of `DateTimePicker`, set to this time, in something that scrolls: only dragging its hand
 * turns it. Material's dial takes every drag, so scrolling past it would set another time.
 */
export const clockInScroll = (time: { hour: number; minute: number }): ModifierConfig => createModifier('clockInScroll', time);
