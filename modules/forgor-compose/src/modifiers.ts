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
