import { Toggle } from '@expo/ui/swift-ui';
import { accessibilityElement, accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

// Expose one named switch. The native Toggle supplies its value and activation action.
export function DetailToggle({ label, modifiers = [], ...props }: ComponentProps<typeof Toggle> & { label: string }) {
  return (
    <Toggle
      {...props}
      label={label}
      modifiers={[...modifiers, accessibilityElement('combine'), accessibilityLabel(label)]}
    />
  );
}
