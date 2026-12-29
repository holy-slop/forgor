import { useNativeState } from '@expo/ui/jetpack-compose';

export * from './lineEdit';

/** The state of a text field, with the caret at the end from the start: Compose would put it in front. */
export function useFieldState(initial: string) {
  return {
    text: useNativeState(initial),
    selection: useNativeState({ start: initial.length, end: initial.length }),
  };
}
