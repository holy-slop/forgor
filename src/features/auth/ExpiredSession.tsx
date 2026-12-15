import { Alert, Button, ProgressView, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { useEffect, useState } from 'react';

import type { NextcloudAccount } from '../../data/account';
import { forgetAccount } from '../../platform/accountStorage';
import { LoginScreen } from './LoginScreen';

export function ExpiredSession({ server, onSignedIn, onDemo }: {
  server: string;
  onSignedIn: (account: NextcloudAccount) => Promise<void>;
  onDemo: () => void;
}) {
  const [state, setState] = useState<'clearing' | 'failed' | 'alert' | 'ready'>('clearing');

  useEffect(() => {
    if (state !== 'clearing') return;
    let active = true;
    forgetAccount().then(
      () => { if (active) setState('alert'); },
      () => { if (active) setState('failed'); }
    );
    return () => { active = false; };
  }, [state]);

  if (state === 'ready') return <LoginScreen initialServer={server} onSignedIn={onSignedIn} onDemo={onDemo} />;
  const failed = state === 'failed';
  const label = failed ? 'Retry' : 'Sign in again';
  const proceed = () => setState(failed ? 'clearing' : 'ready');
  return (
    <Alert title="Your Nextcloud session has ended" isPresented={state !== 'clearing'}
      onIsPresentedChange={shown => { if (!shown && state !== 'clearing') proceed(); }}>
      <Alert.Trigger><ProgressView /></Alert.Trigger>
      <Alert.Message>
        <Text>{failed ? 'Could not remove the saved account. Try again.' : 'Sign in again to continue syncing.'}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button label={label} testID={failed ? 'retry-forget-account' : 'sign-in-again'}
          modifiers={[accessibilityLabel(label)]} onPress={proceed} />
      </Alert.Actions>
    </Alert>
  );
}
