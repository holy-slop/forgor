import { BasicTextField, Box, CircularProgressIndicator, Column, Row, Text, TextButton, useNativeState } from '@expo/ui/jetpack-compose';
import { alpha, defaultMinSize, fillMaxSize, fillMaxWidth, padding, semantics, size, testID, weight } from '@expo/ui/jetpack-compose/modifiers';
import { useEffect, useRef, useState } from 'react';

import { followTap, spoken, useSheetGuard } from '../../../modules/forgor-compose';
import type { AccountConnection } from '../../data/account/connection';
import { DEVICE_NAME, DEVICE_NOUN } from '../../data/deviceName';
import { Dialog } from '../../ui/components/Dialog';
import { FieldPlaceholder } from '../../ui/components/FieldPlaceholder';
import { FormRow, FormSection } from '../../ui/components/Form';
import { SheetBody } from '../../ui/details/DetailsSheetFrame';
import { ROW_HEIGHT, ROW_SIDE_INSET, TITLE_TEXT, useColors } from '../../ui/theme';
import { failureText } from './failureText';
import { choiceText, unsentText, useAccountSheet } from './useAccountSheet';

export { failureText };

/**
 * The Nextcloud… sheet (see iOS's). The browser can't tell the app that it was closed, so while the user
 * signs in there the sheet says it is waiting and offers Cancel; other ways to leave it ask first. With
 * `renew` it is Sign In Again: it opens the browser at once. Put it in a `Sheet`.
 */
export function AccountSheet({ connection, onClose, renew = false }: { connection: AccountConnection; onClose(): void; renew?: boolean }) {
  const { onSurface, primary } = useColors();
  const field = useNativeState('');
  const {
    state, busy, isBusy, error, asking, setAsking, unsent, signIn, signInAgain, useDemo: connectDemo, remove, removeAnyway, keep, cancel, leaving,
  } = useAccountSheet({ connection, onClose });

  // The login that waits for the browser. It ends with the sheet.
  const login = useRef<AbortController>(undefined);
  const [isLogin, setIsLogin] = useState(false);
  const [granted, setGranted] = useState(false);
  const [stopping, setStopping] = useState(false);
  useEffect(() => () => login.current?.abort(), []);
  const logIn = async (start: (lifetime: AbortSignal) => Promise<void>) => {
    if (isBusy()) return;
    login.current = new AbortController();
    setIsLogin(true);
    setGranted(false);
    await start(login.current.signal);
    setIsLogin(false);
    setStopping(false);
  };
  const connect = (typed: string) => void logIn(lifetime => signIn(typed, lifetime));
  const connectAgain = () => void logIn(lifetime => signInAgain(lifetime, () => {
    // From here on it goes through, also when the sheet is closed.
    login.current = undefined;
    setGranted(true);
  }));
  const finishing = busy && isLogin && granted;
  const waiting = busy && isLogin && !granted && (renew || state.kind === 'none');

  const started = useRef(false);
  useEffect(() => {
    if (!renew || started.current) return;
    started.current = true;
    connectAgain();
  });

  useSheetGuard(waiting, () => setStopping(true));
  const failure = error ? <FormRow label={error} role="destructive" testID="account-error" /> : null;
  return (
    <Column modifiers={[fillMaxSize()]}>
      <Row verticalAlignment="center" modifiers={[fillMaxWidth(), padding(ROW_SIDE_INSET, 0, 8, 8)]}>
        <Text color={onSurface} style={{ typography: 'titleLarge' }} modifiers={[weight(1), spoken({ heading: true })]}>Nextcloud</Text>
        <TextButton onClick={() => waiting ? setStopping(true) : onClose()} modifiers={[testID('account-done')]}>
          <Text style={{ typography: 'labelLarge', fontWeight: 'bold' }}>Done</Text>
        </TextButton>
      </Row>
      <SheetBody>
        {state.kind === 'none' ? (
          <FormSection title="Server"
            footer="You sign in on your Nextcloud’s own page. Forgor receives an app password that you can revoke under Settings → Security. It never sees your password.">
            <Box contentAlignment="centerStart" modifiers={[
              followTap(), fillMaxWidth(), defaultMinSize({ minHeight: ROW_HEIGHT }), ...(busy ? [alpha(0.38)] : []),
              padding(ROW_SIDE_INSET, 12, ROW_SIDE_INSET, 12),
            ]}>
              <BasicTextField value={field} singleLine enabled={!busy} cursorColor={primary} textStyle={{ ...TITLE_TEXT, color: onSurface }}
                keyboardOptions={{ keyboardType: 'uri', capitalization: 'none', autoCorrectEnabled: false, imeAction: 'go' }}
                keyboardActions={{ onGo: connect }}
                modifiers={[testID('account-server'), semantics({ contentDescription: 'Nextcloud address, such as cloud.example.com' }), fillMaxWidth()]}>
                <FieldPlaceholder>cloud.example.com</FieldPlaceholder>
              </BasicTextField>
            </Box>
            {failure}
          </FormSection>
        ) : (
          <FormSection footer={state.kind === 'demo' ? `Sample lists and boards on a server kept on this ${DEVICE_NOUN}.` : undefined}>
            {state.kind === 'nextcloud'
              ? <FormRow label="Account" value={state.loginName} testID="account-name" />
              : <FormRow label="Demo Server" testID="account-name" />}
            {renew && !waiting && !finishing ? (
              <FormRow label="Sign In Again" labelColor={primary} testID="account-sign-in-again" disabled={busy} onPress={connectAgain} />
            ) : null}
            <FormRow label={leaving} role="destructive" testID="account-sign-out" disabled={busy} onPress={() => setAsking('choice')} />
            {failure}
          </FormSection>
        )}
        {waiting ? (
          <FormSection footer="Sign in there and grant access, then come back to Forgor.">
            <FormRow label="Waiting for your browser" testID="account-waiting"
              leading={<CircularProgressIndicator strokeWidth={3} modifiers={[size(24, 24)]} />} />
            <FormRow label="Cancel" labelColor={primary} testID="account-cancel" onPress={() => login.current?.abort()} />
          </FormSection>
        ) : finishing ? (
          <FormSection>
            <FormRow label="Finishing sign-in" testID="account-finishing"
              leading={<CircularProgressIndicator strokeWidth={3} modifiers={[size(24, 24)]} />} />
          </FormSection>
        ) : state.kind === 'none' ? (
          <>
            {/* The field as it is now: its last letters may not have been reported yet. */}
            <FormSection>
              <FormRow label="Sign In" labelColor={primary} testID="account-sign-in" disabled={busy} onPress={() => connect(field.value)} />
            </FormSection>
            <FormSection footer={`Sample lists and boards on a server kept on this ${DEVICE_NOUN}, to try Forgor without an account.`}>
              <FormRow label="Use Demo Server" labelColor={primary} testID="account-demo" disabled={busy}
                onPress={() => { if (!isBusy()) connectDemo(); }} />
            </FormSection>
          </>
        ) : null}
      </SheetBody>
      <Dialog isPresented={stopping && waiting} title="Stop Signing In?" message="Forgor is still waiting for access from your browser."
        onDismiss={() => setStopping(false)}
        confirm={{ label: 'Stop', role: 'destructive', testID: 'account-stop', onPress: () => { login.current?.abort(); onClose(); } }}
        cancel={{ label: 'Keep Waiting', testID: 'account-keep-waiting', onPress: () => setStopping(false) }} />
      <Dialog isPresented={asking === 'choice' && state.kind !== 'none'} onDismiss={cancel}
        title={state.kind === 'demo' ? 'Disconnect the Demo Server?' : 'Sign Out?'}
        message={asking === 'choice' ? choiceText(state, connection.pending()) : undefined}
        confirm={[
          { label: `Remove from This ${DEVICE_NAME}`, role: 'destructive', testID: 'sign-out-remove', onPress: remove },
          { label: `Keep on This ${DEVICE_NAME}`, testID: 'sign-out-keep', onPress: keep },
          { label: 'Cancel', testID: 'sign-out-cancel', onPress: cancel },
        ]} />
      <Dialog isPresented={asking === 'unsent' && unsent !== undefined} onDismiss={cancel}
        title="Remove Unsent Changes?" message={unsentText(unsent ?? 0)}
        confirm={{ label: 'Remove Anyway', role: 'destructive', testID: 'sign-out-remove-anyway', onPress: removeAnyway }}
        cancel={{ label: 'Cancel', testID: 'sign-out-remove-cancel', onPress: cancel }} />
    </Column>
  );
}
