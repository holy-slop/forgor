import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { is24HourFormat } from '../../modules/forgor-compose';

/** Android's `hourCycle.ts`. Read each time, because the setting can change while the app runs. */
export const hourCycle = (): 'h12' | 'h23' | undefined => is24HourFormat() ? 'h23' : 'h12';

const onReturn = (changed: () => void) => {
  const subscription = AppState.addEventListener('change', changed);
  return () => subscription.remove();
};

/** For what shows a time while it stays open: it is drawn again when the user returns with another setting. */
export const useHourCycle = () => useSyncExternalStore(onReturn, hourCycle);
