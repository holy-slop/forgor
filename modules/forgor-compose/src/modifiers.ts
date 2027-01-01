import { createModifier, createModifierWithEventListener, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';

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
 * For the texts of an element whose `contentDescription` says it all: TalkBack would read them after it. On the
 * element itself it goes last, as it silences what comes after it, a `clickable` too.
 */
export const unspoken = (): ModifierConfig => createModifier('unspoken');

/** What TalkBack offers in its actions menu for an element, in place of a gesture. */
export const spokenActions = (actions: readonly { label: string; onPress(): void }[]): ModifierConfig =>
  createModifierWithEventListener('spokenActions', ({ label }) => actions.find(action => action.label === label)?.onPress(),
    { labels: actions.map(action => action.label) });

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

/** For what has no `enabled` of its own: while `off` it is faded, silent for TalkBack and takes no taps. It can be scrolled past. */
export const turnedOff = (off: boolean): ModifierConfig => createModifier('turnedOff', { off });

/** Around a text field: ends its focus when the user closes the keyboard, for a field that looks different while it is typed in. */
export const endFocusWithKeyboard = (): ModifierConfig => createModifier('endFocusWithKeyboard');

/**
 * On a text field in a `Sheet`: while it is edited, a tap outside it in the sheet ends its editing. What was tapped
 * still gets the tap; another text field takes the focus over. A scroll ends nothing.
 */
export const endEditingOnTapOutside = (): ModifierConfig => createModifier('endEditingOnTapOutside');

/** For a column: scrolls it, and keeps the field that is typed in where it is on the screen when something above it changes its height. */
export const steadyScroll = (): ModifierConfig => createModifier('steadyScroll');
