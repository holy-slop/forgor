import { useNativeState } from '@expo/ui/swift-ui';

import type { SelectionState } from './lineEdit';

export * from './lineEdit';

/** The state of a text field. SwiftUI keeps the caret itself, so there is no `selection` to pass on. */
export function useFieldState(initial: string) {
  return { text: useNativeState(initial), selection: undefined as SelectionState | undefined };
}
