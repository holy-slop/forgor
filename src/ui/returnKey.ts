import { useNativeState } from '@expo/ui/swift-ui';

export * from './lineEdit';

/**
 * The state of a text field: its text and caret, what it held before the last edit (`useReturnKey`), and how
 * fast Backspace comes.
 */
export function useFieldState(initial: string) {
  const text = useNativeState(initial);
  const selection = useNativeState({ start: 0, end: 0 });
  const before = useNativeState(initial);
  const pace = useNativeState('');
  return { text, selection, before, pace };
}
