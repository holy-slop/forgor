import {
  Alert, Button, LabeledContent, List, ProgressView, Section, Text, TextField, VStack, ZStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, autocorrectionDisabled, bold, buttonStyle, disabled, font, foregroundStyle, frame, keyboardType,
  listStyle, padding, presentationDetents, textContentType, textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { useEffect, useState, useSyncExternalStore } from 'react';

import type { AccountConnection, AccountState } from '../../data/account/connection';
import { DEVICE_NAME, DEVICE_NOUN } from '../../data/deviceName';
import { NEXT_NOTICE_DELAY_MS } from '../../ui/components/NoticeAlert';
import { useEditingActivity } from '../../ui/editingActivity';
import { secondaryText } from '../../ui/theme';

/** What a failed sign-in or sign-out says (nothing for a sign-in the user cancelled). */
export function failureText(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  return message === 'Login cancelled' ? undefined : message;
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** The sign-out question's message: what of the account is on this iPhone. */
function choiceText(state: AccountState, pending: { lists: number; boards: number }): string {
  const whose = state.kind === 'demo' ? 'the demo server' : 'this account';
  const what = [pending.lists ? plural(pending.lists, 'list') : '', pending.boards ? plural(pending.boards, 'board') : ''].filter(Boolean);
  if (!what.length) return `Nothing of ${whose} is on this ${DEVICE_NOUN}.`;
  return `Keep the ${what.join(' and ')} of ${whose} on this ${DEVICE_NOUN}, or remove ${pending.lists + pending.boards > 1 ? 'them' : 'it'}?`;
}

/**
 * The Nextcloud… sheet (Home's •••): signed out, a server field with Sign In (Login Flow v2: the
 * user signs in on their Nextcloud's own page; the app never sees the password) and Use Demo
 * Server; signed in, the login name and Sign Out; with the demo connected, Demo Server and
 * Disconnect. Sign Out and Disconnect ask Remove from This iPhone or Keep on This iPhone for the
 * account's lists and boards; Remove with unsent changes asks again (Remove Anyway). A sign-in,
 * Use Demo Server or sign-out that worked closes the sheet; one that failed says why under it.
 * Put it in a `BottomSheet`.
 */
export function AccountSheet({ connection, onClose }: { connection: AccountConnection; onClose(): void }) {
  // Mounted only while its sheet shows: the conflict editor waits for it to close.
  useEditingActivity(true);
  const state = useSyncExternalStore(connection.subscribe, () => connection.state);
  const field = useNativeState('');
  const [server, setServer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The sign-out question, then (after Remove with unsent changes, once the first alert has gone) the warning.
  const [asking, setAsking] = useState<'choice' | 'unsent'>();
  const [unsent, setUnsent] = useState<number>();
  useEffect(() => {
    if (unsent === undefined) return;
    const timer = setTimeout(() => setAsking('unsent'), NEXT_NOTICE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [unsent]);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await task();
      onClose();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  function signIn() {
    const input = server.trim();
    if (!input) {
      setError('Enter your Nextcloud address first.');
      return;
    }
    void run(() => connection.signIn(input));
  }
  function remove() {
    setAsking(undefined);
    const count = connection.pending().unsent;
    if (count > 0) setUnsent(count);
    else void run(() => connection.signOut('remove'));
  }
  function removeAnyway() {
    setAsking(undefined);
    setUnsent(undefined);
    void run(() => connection.signOut('remove'));
  }
  function keep() {
    setAsking(undefined);
    void run(() => connection.signOut('keep'));
  }
  function cancel() {
    setAsking(undefined);
    setUnsent(undefined);
  }

  const leaving = state.kind === 'demo' ? 'Disconnect' : 'Sign Out';
  return (
    <VStack spacing={0} modifiers={[presentationDetents(['medium', 'large'])]}>
      <ZStack alignment="trailing" modifiers={[padding({ horizontal: 20, top: 18, bottom: 8 })]}>
        <Text modifiers={[font({ textStyle: 'headline' }), frame({ maxWidth: Infinity })]}>Nextcloud</Text>
        <Button label="Done" testID="account-done" onPress={onClose}
          modifiers={[buttonStyle('borderless'), bold(), accessibilityLabel('Done')]} />
      </ZStack>
      <List modifiers={[listStyle('insetGrouped'), disabled(busy)]}>
        {state.kind === 'none' ? (
          <>
            <Section title="Server" footer={
              <Text>
                You sign in on your Nextcloud’s own page. Forgor receives an app password that you can revoke under
                Settings → Security. It never sees your password.
              </Text>
            }>
              <TextField testID="account-server" text={field} placeholder="cloud.example.com" onTextChange={setServer}
                modifiers={[
                  keyboardType('url'), textContentType('URL'), textInputAutocapitalization('never'), autocorrectionDisabled(),
                  accessibilityLabel('Nextcloud address'),
                ]} />
            </Section>
            <Section>
              <Button label={busy ? 'Waiting for you to grant access…' : 'Sign In'} testID="account-sign-in" onPress={signIn}
                modifiers={[accessibilityLabel('Sign In')]} />
              {busy ? <ProgressView /> : null}
            </Section>
            <Section footer={<Text>{`Sample lists and boards on a server kept on this ${DEVICE_NOUN}, to try Forgor without an account.`}</Text>}>
              <Button label="Use Demo Server" testID="account-demo" onPress={() => void run(() => connection.useDemo())}
                modifiers={[accessibilityLabel('Use Demo Server')]} />
            </Section>
          </>
        ) : (
          <Section footer={state.kind === 'demo' ? <Text>{`Sample lists and boards on a server kept on this ${DEVICE_NOUN}.`}</Text> : undefined}>
            {state.kind === 'nextcloud' ? (
              <LabeledContent label="Account">
                <Text testID="account-name" modifiers={[secondaryText]}>{state.loginName}</Text>
              </LabeledContent>
            ) : (
              <Text testID="account-name">Demo Server</Text>
            )}
            <Button label={leaving} role="destructive" testID="account-sign-out" onPress={() => setAsking('choice')}
              modifiers={[accessibilityLabel(leaving)]} />
          </Section>
        )}
        {error ? (
          <Section>
            <Text testID="account-error" modifiers={[foregroundStyle('red')]}>{error}</Text>
          </Section>
        ) : null}
      </List>
      {asking === 'choice' && state.kind !== 'none' ? (
        <Alert isPresented onIsPresentedChange={shown => { if (!shown) setAsking(undefined); }}
          title={state.kind === 'demo' ? 'Disconnect the Demo Server?' : 'Sign Out?'}>
          <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
          <Alert.Message><Text>{choiceText(state, connection.pending())}</Text></Alert.Message>
          <Alert.Actions>
            <Button label={`Remove from This ${DEVICE_NAME}`} role="destructive" testID="sign-out-remove" onPress={remove}
              modifiers={[accessibilityLabel(`Remove from This ${DEVICE_NAME}`)]} />
            <Button label={`Keep on This ${DEVICE_NAME}`} testID="sign-out-keep" onPress={keep}
              modifiers={[accessibilityLabel(`Keep on This ${DEVICE_NAME}`)]} />
            <Button label="Cancel" role="cancel" testID="sign-out-cancel" onPress={cancel}
              modifiers={[accessibilityLabel('Cancel')]} />
          </Alert.Actions>
        </Alert>
      ) : null}
      {asking === 'unsent' && unsent !== undefined ? (
        <Alert isPresented onIsPresentedChange={shown => { if (!shown) cancel(); }} title="Remove Unsent Changes?">
          <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
          <Alert.Message>
            <Text>{`${plural(unsent, 'change')} ${unsent === 1 ? 'hasn’t' : 'haven’t'} been sent yet. Removing deletes ${unsent === 1 ? 'it' : 'them'} from this ${DEVICE_NOUN}.`}</Text>
          </Alert.Message>
          <Alert.Actions>
            <Button label="Remove Anyway" role="destructive" testID="sign-out-remove-anyway" onPress={removeAnyway}
              modifiers={[accessibilityLabel('Remove Anyway')]} />
            <Button label="Cancel" role="cancel" testID="sign-out-remove-cancel" onPress={cancel}
              modifiers={[accessibilityLabel('Cancel')]} />
          </Alert.Actions>
        </Alert>
      ) : null}
    </VStack>
  );
}
