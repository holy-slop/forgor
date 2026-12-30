import { Column } from '@expo/ui/jetpack-compose';
import { padding } from '@expo/ui/jetpack-compose/modifiers';
import { useState, useSyncExternalStore } from 'react';

import type { AccountConnection } from '../../data/account/connection';
import { FormRow, FormSection } from '../../ui/components/Form';
import { NotYetPage } from '../../ui/components/NotYet';
import { useEditingActivity } from '../../ui/editingActivity';
import { ROW_SIDE_INSET } from '../../ui/theme';
import { failureText } from './failureText';

/** Stands in until the account's sheet has its Android view; the props are iOS's. It connects the demo server only. */
export function AccountSheet({ connection, onClose }: { connection: AccountConnection; onClose(): void }) {
  useEditingActivity(true);
  const state = useSyncExternalStore(connection.subscribe, () => connection.state);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = (task: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    task().then(onClose, failure => setError(failureText(failure))).finally(() => setBusy(false));
  };
  return (
    <NotYetPage title="Nextcloud" onClose={onClose}>
      <Column modifiers={[padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 0)]}>
        <FormSection footer={error}>
          {state.kind === 'none' ? (
            <FormRow label="Use Demo Server" testID="account-demo" disabled={busy} onPress={() => run(() => connection.useDemo())} />
          ) : (
            <FormRow label="Disconnect" role="destructive" testID="account-sign-out" disabled={busy}
              onPress={() => run(() => connection.signOut('remove'))} />
          )}
        </FormSection>
      </Column>
    </NotYetPage>
  );
}
