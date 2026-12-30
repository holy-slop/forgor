import { requireNativeView } from 'expo';
import type { ComponentType, ReactNode } from 'react';
import type { ColorValue } from 'react-native';

export interface RefreshBoxProps {
  /** Turn it on in `onRefresh`, and off when that is done: until then the indicator stays. */
  isRefreshing: boolean;
  onRefresh(): void;
  /** The indicator's. */
  color?: ColorValue;
  containerColor?: ColorValue;
  children: ReactNode;
}

const NativeRefreshBox: ComponentType<RefreshBoxProps> = requireNativeView('ForgorCompose', 'RefreshBoxView');

/** Pull to refresh around something that scrolls; it fills its parent. */
export function RefreshBox({ onRefresh, ...props }: RefreshBoxProps) {
  return <NativeRefreshBox {...props} onRefresh={() => onRefresh()} />;
}
