import { useNativeState } from '@expo/ui/swift-ui';

import type { SelectionState } from './lineEdit';

export * from './lineEdit';

/**
 * The state of a text field, and what it held before the last edit (`useReturnKey`). SwiftUI keeps the caret
 * itself, so there is no `selection` to pass on.
 */
export function useFieldState(initial: string) {
  const text = useNativeState(initial);
  const before = useNativeState(initial);
  return { text, before, selection: undefined as SelectionState | undefined };
}
