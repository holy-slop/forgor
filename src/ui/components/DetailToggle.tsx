import { HStack, Label, Spacer, Toggle } from '@expo/ui/swift-ui';
import { accessibilityElement, accessibilityLabel, onTapGesture } from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import { rowHitShape } from '../theme';

// Expose one named switch. The native Toggle supplies its value and activation action.
export function DetailToggle({ label, systemImage, modifiers = [], ...props }: ComponentProps<typeof Toggle> & { label: string }) {
  return (
    <Toggle
      {...props}
      modifiers={[...modifiers, rowHitShape(), accessibilityElement('combine'), accessibilityLabel(label)]}
    >
      <HStack modifiers={[rowHitShape(), onTapGesture(() => props.onIsOnChange?.(!props.isOn))]}>
        <Label title={label} systemImage={systemImage} />
        <Spacer />
      </HStack>
    </Toggle>
  );
}
