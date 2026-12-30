import { is24HourFormat } from '../../modules/forgor-compose';

/** Android's `hourCycle.ts`. Read each time, because the setting can change while the app runs. */
export const hourCycle = (): 'h12' | 'h23' | undefined => is24HourFormat() ? 'h23' : 'h12';
