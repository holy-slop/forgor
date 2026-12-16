import { Alert } from 'react-native';
import type { AccountRuntime } from '../../data/accountRuntime';

/** Invoke discard in the button callback so no queued send can slip past confirmation. */
export function confirmDiscard(
  runtime: AccountRuntime,
  discard: () => Promise<boolean>,
  action: 'signOut' | 'switch' = 'signOut',
) {
  const pending = runtime.pendingCount();
  if (!pending) return discard();
  const changes = `${pending} pending change${pending === 1 ? '' : 's'}`;
  const switching = action === 'switch';
  const title = switching ? 'Switch accounts?' : 'Discard unsynced changes?';
  const message = switching
    ? `Discard ${changes} and open the other account?`
    : `Signing out will discard ${changes}.`;
  return new Promise<boolean>(resolve => {
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: switching ? 'Discard and switch' : 'Sign out', style: 'destructive', onPress: () => resolve(discard()) },
    ]);
  });
}
