import { requireNativeModule } from 'expo';

/** Whether the device shows times as 21:30 and not as 9:30 PM. Hermes' `Intl` only knows the locale's habit. */
export const is24HourFormat = (): boolean =>
  requireNativeModule<{ is24HourFormat(): boolean }>('ForgorCompose').is24HourFormat();
