import {
  Button,
  Form,
  NavigationStack,
  ProgressView,
  Section,
  Text,
  TextField,
  Toolbar,
  useNativeState,
} from '@expo/ui/swift-ui';
import {
  autocorrectionDisabled,
  disabled,
  font,
  foregroundStyle,
  keyboardType,
  navigationTitle,
  textContentType,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import * as WebBrowser from 'expo-web-browser';
import { useRef, useState } from 'react';

import type { NextcloudAccount } from '../../data/account';
import { APP_USER_AGENT } from '../../data/config';
import { pollLoginFlow, startLoginFlow } from '../../data/loginFlow';

/**
 * Login Flow v2: the user signs in on their Nextcloud's own page (in an in-app Safari view) and
 * grants access; the app only ever receives an app password. No password field in the app.
 */
export function LoginScreen({
  initialServer = '',
  onSignedIn,
  onDemo,
}: {
  initialServer?: string;
  onSignedIn: (account: NextcloudAccount) => void;
  /** Opens the in-memory demo lists (no server). */
  onDemo: () => void;
}) {
  const server = useNativeState(initialServer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  async function signIn() {
    const input = server.value.trim();
    if (!input) {
      setError('Enter your Nextcloud address first.');
      return;
    }
    setBusy(true);
    setError(null);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const start = await startLoginFlow(input, APP_USER_AGENT);
      // Poll while the browser is open; close it as soon as access is granted.
      const granted = pollLoginFlow(start, { signal: controller.signal });
      void WebBrowser.openBrowserAsync(start.loginUrl, { dismissButtonStyle: 'cancel' }).then((r) => {
        if (r.type === 'cancel') controller.abort();
      });
      const account = await granted;
      await WebBrowser.dismissBrowser().catch(() => {});
      await onSignedIn(account);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <NavigationStack>
      <Toolbar modifiers={[navigationTitle('Nextcloud')]}>
        <Form>
          <Section
            title="Server"
            footer={
              <Text>
                You sign in on your Nextcloud&apos;s own page. This app receives an app password that you
                can revoke under Settings → Security. It never sees your password.
              </Text>
            }>
            <TextField
              text={server}
              placeholder="cloud.example.com"
              modifiers={[
                keyboardType('url'),
                textContentType('URL'),
                textInputAutocapitalization('never'),
                autocorrectionDisabled(),
                disabled(busy),
              ]}
            />
          </Section>
          <Section>
            <Button
              label={busy ? 'Waiting for you to grant access…' : 'Sign in with Nextcloud'}
              onPress={signIn}
              modifiers={[disabled(busy)]}
              testID="sign-in"
            />
            {busy ? <ProgressView /> : null}
          </Section>
          <Section
            footer={
              <Text>Sample tasks that stay on this phone. Closing the app or leaving the demo discards them.</Text>
            }>
            <Button label="Try with sample data" onPress={onDemo} modifiers={[disabled(busy)]} testID="try-demo" />
          </Section>
          {error ? (
            <Section>
              <Text modifiers={[font({ size: 15 }), foregroundStyle('red')]}>{error}</Text>
            </Section>
          ) : null}
        </Form>
      </Toolbar>
    </NavigationStack>
  );
}
