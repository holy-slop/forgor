import { Row, Switch } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, padding, semantics, testID as tagged, weight } from '@expo/ui/jetpack-compose/modifiers';
import { useContext } from 'react';

import { DEFAULT_LIST_COLOR, ROW_SIDE_INSET } from '../theme';
import { FormContext, FormRow } from './Form';
import { Glyph } from './Glyph';

interface Props {
  label: string;
  /** The row's icon, an SF Symbol's name. */
  systemImage?: string;
  isOn: boolean;
  onIsOnChange?(isOn: boolean): void;
  /** The switch's testID. */
  testID?: string;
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
}

/**
 * A switch with its label, in a `FormSection`. Without `onPressLabel` the whole row is the switch; with it
 * the label is a button of its own beside the switch, because it does something else.
 */
export function DetailToggle({ label, systemImage, isOn, onIsOnChange, testID, tint, subtitle, onPressLabel, labelTestID }: Props) {
  const form = useContext(FormContext);
  const accent = tint ?? form.tint ?? DEFAULT_LIST_COLOR;
  const toggle = () => onIsOnChange?.(!isOn);
  const row = {
    label, subtitle, subtitleColor: accent, leading: systemImage ? <Glyph name={systemImage} /> : undefined,
  };
  // As faded as `FormRow` makes a disabled row; Material's own would lose the tint.
  const faded = accent.slice(0, 7) + '61';
  const colors = {
    checkedTrackColor: accent, checkedBorderColor: accent, checkedThumbColor: '#FFFFFF',
    disabledCheckedTrackColor: faded, disabledCheckedBorderColor: 'transparent', disabledCheckedThumbColor: '#FFFFFF',
  };
  if (!onPressLabel) {
    return (
      <FormRow {...row} testID={testID} checked={isOn} control="switch" onPress={toggle}
        trailing={<Switch value={isOn} colors={colors} />} />
    );
  }
  return (
    <Row verticalAlignment="center" modifiers={[fillMaxWidth(), padding(0, 0, ROW_SIDE_INSET, 0)]}>
      <Row modifiers={[weight(1)]}>
        <FormRow {...row} testID={labelTestID} onPress={isOn ? onPressLabel : toggle} />
      </Row>
      <Switch value={isOn} enabled={!form.disabled} onCheckedChange={onIsOnChange} colors={colors}
        modifiers={[...(testID ? [tagged(testID)] : []), semantics({ contentDescription: label })]} />
    </Row>
  );
}
