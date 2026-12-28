import { createModifier, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';

/** Keeps content clear of the status bar (`top`) and the navigation bar (`bottom`); it follows their size. */
export const systemBarsPadding = ({ top = false, bottom = false }: { top?: boolean; bottom?: boolean }): ModifierConfig =>
  createModifier('systemBarsPadding', { top, bottom });
