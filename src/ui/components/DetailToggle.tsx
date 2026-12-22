import { Button, HStack, Label, Spacer, Text, Toggle, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityHidden,
  accessibilityLabel,
  accessibilityValue,
  buttonStyle,
  font,
  foregroundStyle,
  labelsHidden,
  onTapGesture,
  tint as tintModifier,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import { DEFAULT_LIST_COLOR, rowHitShape } from '../theme';

type Props = Omit<ComponentProps<typeof Toggle>, 'children'> & {
  label: string;
  isOn: boolean;
  tint?: string;
  /** Shown under the label in the tint colour, like Reminders' chosen date. */
  subtitle?: string;
  /**
   * Tapping the label while on calls this (e.g. to collapse or expand a picker) instead of
   * switching off. While off, tapping the label still switches on.
   */
  onPressLabel?: () => void;
  /** The testID of the label button; only used with `onPressLabel`. */
  labelTestID?: string;
};

// Without `onPressLabel`, keep the tappable label out of the switch's accessibility subtree: only
// the native switch handles VoiceOver activation, even when the whole label is a tap target.
// With it, the label is a separate (plain) button, because it does something the switch doesn't.
export function DetailToggle({
  label, systemImage, modifiers = [], tint, subtitle, onPressLabel, labelTestID, ...props
}: Props) {
  const tap = () => (props.isOn && onPressLabel ? onPressLabel() : props.onIsOnChange?.(!props.isOn));
  const face = (extra: ComponentProps<typeof HStack>['modifiers'] = []) => (
    <HStack modifiers={[rowHitShape(), ...extra]}>
      <Label title={label} systemImage={systemImage}>
        {subtitle ? (
          <VStack alignment="leading" spacing={2}>
            <Text>{label}</Text>
            <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(tint ?? DEFAULT_LIST_COLOR)]}>
              {subtitle}
            </Text>
          </VStack>
        ) : undefined}
      </Label>
      <Spacer />
    </HStack>
  );
  return (
    <HStack modifiers={tint ? [...modifiers, tintModifier(tint)] : modifiers}>
      {onPressLabel ? (
        <Button
          testID={labelTestID}
          onPress={tap}
          modifiers={[buttonStyle('plain'), accessibilityLabel(subtitle ? `${label}, ${subtitle}` : label)]}
        >
          {face()}
        </Button>
      ) : (
        face([onTapGesture(tap), accessibilityHidden()])
      )}
      <Toggle
        {...props}
        label={label}
        modifiers={[labelsHidden(), accessibilityLabel(label), accessibilityValue(props.isOn ? 'On' : 'Off')]}
      />
    </HStack>
  );
}
