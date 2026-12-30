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
  disabled?: boolean;
  selected?: boolean;
  /** The current state in words, after the name: "Expanded", "3 reminders". */
  state?: string;
}): ModifierConfig => createModifier('spoken', params);
