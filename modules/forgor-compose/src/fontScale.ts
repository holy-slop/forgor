import { requireNativeModule } from 'expo';
import { useSyncExternalStore } from 'react';

const native = () => requireNativeModule<{
  fontScale(): number;
  addListener(event: 'onFontScale', listener: () => void): { remove(): void };
}>('ForgorCompose');

const subscribe = (onChange: () => void) => {
  const listening = native().addListener('onFontScale', onChange);
  return () => listening.remove();
};
const read = () => native().fontScale();

/**
 * How large the user wants text, also when it changes over the open app (Quick Settings). React Native's
 * `useWindowDimensions` hears of that only when the app next comes to the foreground.
 */
export const useFontScale = (): number => useSyncExternalStore(subscribe, read);
