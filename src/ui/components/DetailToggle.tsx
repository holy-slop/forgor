import { HStack, Label, Spacer, Toggle } from '@expo/ui/swift-ui';
import {
  accessibilityHidden,
  accessibilityLabel,
  accessibilityValue,
  labelsHidden,
  onTapGesture,
  tint as tintModifier,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import { rowHitShape } from '../theme';

type Props = Omit<ComponentProps<typeof Toggle>, 'children'> & {
  label: string;
  isOn: boolean;
  tint?: string;
};

// Keep the tappable label out of the switch's accessibility subtree. Only the native
// switch handles VoiceOver activation, even when the whole label is a tap target.
export function DetailToggle({ label, systemImage, modifiers = [], tint, ...props }: Props) {
  return (
    <HStack modifiers={tint ? [...modifiers, tintModifier(tint)] : modifiers}>
      <HStack modifiers={[
        rowHitShape(),
        onTapGesture(() => props.onIsOnChange?.(!props.isOn)),
        accessibilityHidden(),
      ]}>
        <Label title={label} systemImage={systemImage} />
        <Spacer />
      </HStack>
      <Toggle
        {...props}
        label={label}
        modifiers={[labelsHidden(), accessibilityLabel(label), accessibilityValue(props.isOn ? 'On' : 'Off')]}
      />
    </HStack>
  );
}
