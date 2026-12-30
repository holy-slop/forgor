import { requireNativeView } from 'expo';
import { useState, type ComponentType } from 'react';

interface Time { hour: number; minute: number }

interface Look {
  is24Hour: boolean;
  /** Off, it can only be scrolled past. Its looks are `turnedOff`'s. */
  enabled?: boolean;
  color: string;
  /** On `color`. */
  contentColor: string;
}

const NativeClockField: ComponentType<Time & Look & {
  heard: number;
  onPick(event: { nativeEvent: Time & { count: number } }): void;
}> = requireNativeView('ForgorCompose', 'ClockFieldView');

/**
 * Material's clock with a dial, in something that scrolls: only dragging its hand turns it, every other swipe
 * scrolls. It shows `hour` and `minute` also when they are not what was just picked in it.
 */
export function ClockField({ onChange, ...props }: Time & Look & { onChange(time: Time): void }) {
  // With it the clock knows its own times, which come back late during a drag, from other ones.
  const [heard, setHeard] = useState(0);
  return (
    <NativeClockField {...props} heard={heard} onPick={({ nativeEvent: { hour, minute, count } }) => {
      setHeard(count);
      onChange({ hour, minute });
    }} />
  );
}
