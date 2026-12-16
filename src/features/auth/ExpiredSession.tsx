import { useEffect } from 'react';
import { Alert } from 'react-native';

import type { NextcloudAccount } from '../../data/account';
import { expiryMessage, type AccountRuntime } from '../../data/accountRuntime';
import { forgetAccount } from '../../platform/accountStorage';
import { browserLogin } from './LoginScreen';

/** RN's iOS alert uses its own window, even above an open SwiftUI details sheet.
 * Keep the navigation tree and its unsubmitted drafts mounted throughout login. */
export function ExpiredSession({ server, runtime, onSignedIn, onSignOut }: {
  server: string;
  runtime: AccountRuntime;
  onSignedIn: (account: NextcloudAccount) => Promise<boolean>;
  onSignOut: () => Promise<boolean>;
}) {
  useEffect(() => {
    let active = true;
    const lifetime = new AbortController();
    function prompt(title: string) {
      if (!active) return;
      Alert.prompt(title, expiryMessage(runtime.pendingCount(), runtime.keptCount()), [
        { text: 'Sign out', style: 'destructive', onPress: async () => {
          if (!await onSignOut()) prompt(title);
        } },
        { text: 'Sign in again', onPress: async input => {
          if (!input?.trim()) return prompt('Enter your Nextcloud address');
          try {
            const account = await browserLogin(input.trim(), lifetime.signal);
            if (active && !await onSignedIn(account)) prompt(title);
          } catch {
            prompt('Could not sign in. Try again.');
          }
        } },
      ], 'plain-text', server, 'url');
    }
    async function clear() {
      try {
        await forgetAccount();
        prompt('Your Nextcloud session has ended');
      } catch {
        if (active) Alert.alert('Could not remove the saved account. Try again.', undefined,
          [{ text: 'Retry', onPress: clear }]);
      }
    }
    void clear();
    return () => { active = false; lifetime.abort(); };
  }, [server, runtime, onSignedIn, onSignOut]);
  return null;
}
