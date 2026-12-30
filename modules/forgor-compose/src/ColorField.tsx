import { requireNativeView } from 'expo';
import type { ComponentType } from 'react';

const NativeColorField: ComponentType<{
  color: string;
  onPick(event: { nativeEvent: { color: string } }): void;
}> = requireNativeView('ForgorCompose', 'ColorFieldView');

/** Picks any colour (`#RRGGBB`) by touch: a field of saturation and brightness over a bar of hues. */
export function ColorField({ color, onChange }: { color: string; onChange(color: string): void }) {
  return <NativeColorField color={color} onPick={({ nativeEvent }) => onChange(nativeEvent.color)} />;
}
