import { Alert } from 'react-native';
import type { AccountRuntime } from '../../data/accountRuntime';

/** Invoke discard in the button callback so no queued send can slip past confirmation. */
export function confirmDiscard(runtime: AccountRuntime, discard: () => Promise<boolean>) {
  const pending = runtime.pendingCount();
  if (!pending) return discard();
  return new Promise<boolean>(resolve => {
    Alert.alert('Discard unsynced changes?', `Signing out will discard ${pending} pending change${pending === 1 ? '' : 's'}.`, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Sign out', style: 'destructive', onPress: () => resolve(discard()) },
    ]);
  });
}
