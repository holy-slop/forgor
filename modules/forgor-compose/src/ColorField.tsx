import { requireNativeView } from 'expo';
import { useState, type ComponentType } from 'react';

const NativeColorField: ComponentType<{
  color: string;
  heard: number;
  onPick(event: { nativeEvent: { color: string; count: number } }): void;
}> = requireNativeView('ForgorCompose', 'ColorFieldView');

/** Picks any colour (`#RRGGBB`) by touch: a field of saturation and brightness over a bar of hues. */
export function ColorField({ color, onChange }: { color: string; onChange(color: string): void }) {
  // With it the field knows its own colours, which come back late during a drag, from new ones.
  const [heard, setHeard] = useState(0);
  return (
    <NativeColorField color={color} heard={heard} onPick={({ nativeEvent }) => {
      setHeard(nativeEvent.count);
      onChange(nativeEvent.color);
    }} />
  );
}
