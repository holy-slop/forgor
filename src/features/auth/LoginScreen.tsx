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
import { useEffect, useRef, useState } from 'react';

import type { NextcloudAccount } from '../../data/account';
import { APP_USER_AGENT } from '../../data/config';
import { pollLoginFlow, startLoginFlow } from '../../data/loginFlow';

export async function browserLogin(input: string, lifetime?: AbortSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  lifetime?.addEventListener('abort', cancel);
  let open = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (lifetime?.aborted) throw new Error('Login cancelled');
    const start = await startLoginFlow(input, APP_USER_AGENT, controller.signal);
    if (controller.signal.aborted) throw new Error('Login cancelled');
    open = true;
    void WebBrowser.openBrowserAsync(start.loginUrl, { dismissButtonStyle: 'cancel' }).then(
      result => {
        if (result.type === 'cancel' || result.type === 'dismiss') {
          open = false;
          cancel();
        }
      },
      () => { open = false; cancel(); },
    );
    const cancelled = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Login flow timed out (20 minutes)')), 20 * 60 * 1000);
      controller.signal.addEventListener('abort', () => reject(new Error('Login cancelled')), { once: true });
    });
    const account = await Promise.race([pollLoginFlow(start, { signal: controller.signal }), cancelled]);
    if (controller.signal.aborted) throw new Error('Login cancelled');
    return account;
  } finally {
    clearTimeout(timeout);
    lifetime?.removeEventListener('abort', cancel);
    cancel();
    if (open) await WebBrowser.dismissBrowser().catch(() => {});
  }
}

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
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);
  async function signIn() {
    if (attempt.current) return;
    const input = server.value.trim();
    if (!input) {
      setError('Enter your Nextcloud address first.');
      return;
    }
    attempt.current = new AbortController();
    setBusy(true);
    setError(null);
    try {
      const account = await browserLogin(input, attempt.current.signal);
      await onSignedIn(account);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      attempt.current = null;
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
