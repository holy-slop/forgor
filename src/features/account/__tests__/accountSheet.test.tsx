import { act } from 'react';
import { createRoot } from 'test-renderer';

import type { NextcloudAccount } from '../../../data/account';
import { AccountConnection, DEMO_CONNECTED } from '../../../data/account/connection';
import { createDemoServer } from '../../../data/demo/server';
import { updateList } from '../../../data/store/lists';
import type { Timers } from '../../../data/timers';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import type { Workspace } from '../../../data/workspace';
import { editingActivity } from '../../../ui/editingActivity';
import { NEXT_NOTICE_DELAY_MS } from '../../../ui/components/NoticeAlert';
import { AccountSheet } from '../AccountSheet';

/** The Nextcloud… sheet: Sign In, Use Demo Server, the account's name, and Sign Out / Disconnect asking Remove or Keep. */

jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    useNativeState: String,
    Alert: Object.assign((props: any) => React.createElement('Alert', props, props.children),
      { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    List: Object.assign(wrapper, { ForEach: () => null }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});

const ALICE: NextcloudAccount = { server: 'https://cloud.example', loginName: 'alice', appPassword: 'app-1' };
const idle: Timers = { set: () => () => undefined };

let workspace: Workspace;
let connection: AccountConnection;
let login: jest.Mock;
let onClose: jest.Mock;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  ({ workspace } = await makeWorkspace({}, { timers: idle }));
  login = jest.fn(async () => ALICE);
  onClose = jest.fn();
  connection = new AccountConnection({
    workspace,
    storage: { load: async () => null, store: async () => undefined, forget: async () => undefined },
    login,
    revoke: async () => undefined,
    // The account's server is the demo's here: the sheet only needs something to connect.
    makeAdapter: async () => ({ ...(await createDemoServer({ now: () => new Date('2026-12-15T12:00:00Z'), records: workspace.store.records, timers: idle })).adapter, id: 'nextcloud', label: 'Nextcloud' }),
    // A clean demo (its starting conflicts are the connection's tests'): the sheet's counts stay small.
    demo: () => createDemoServer({ now: () => new Date('2026-12-15T12:00:00Z'), records: workspace.store.records, timers: idle, conflicts: false }),
  });
  root = createRoot();
  await act(async () => root.render(<AccountSheet connection={connection} onClose={onClose} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  await workspace.disconnect();
  workspace.dispose();
});

const all = (testID: string) => root.container.queryAll((i) => i.props.testID === testID && typeof i.type === 'string');
const press = (testID: string) => act(async () => all(testID)[0].props.onPress());
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const ownLists = (backend: string) => [...workspace.store.getState().tables.lists].filter(([, row]) => row.sync?.backend === backend);

test('signed out it offers Sign In and Use Demo Server; Sign In uses the typed server', async () => {
  for (const id of ['account-server', 'account-sign-in', 'account-demo']) expect(all(id)).toHaveLength(1);
  expect(all('account-sign-out')).toEqual([]);
  // The sheet counts as editing while open.
  expect(editingActivity.getSnapshot()).toBe(1);

  await press('account-sign-in');
  expect(login).not.toHaveBeenCalled();
  expect(all('account-error')[0].props.children).toBe('Enter your Nextcloud address first.');

  await act(async () => all('account-server')[0].props.onTextChange('cloud.example'));
  login.mockRejectedValueOnce(new Error('Login flow could not start (HTTP 404)'));
  await press('account-sign-in');
  expect(all('account-error')[0].props.children).toBe('Login flow could not start (HTTP 404)');
  expect(onClose).not.toHaveBeenCalled();
  // A sign-in the user cancelled says nothing.
  login.mockRejectedValueOnce(new Error('Login cancelled'));
  await press('account-sign-in');
  expect(all('account-error')).toEqual([]);

  await press('account-sign-in');
  expect(login).toHaveBeenLastCalledWith('cloud.example');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(all('account-name')[0].props.children).toBe('alice');
  expect(all('account-sign-out')[0].props.label).toBe('Sign Out');
  expect(all('account-server')).toEqual([]);
});

test('Use Demo Server connects the demo; Disconnect asks Remove or Keep', async () => {
  await press('account-demo');
  expect(connection.state).toEqual({ kind: 'demo' });
  expect(workspace.backend?.id).toBe('demo');
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => workspace.sync());
  expect(all('account-name')[0].props.children).toBe('Demo Server');
  expect(all('account-sign-out')[0].props.label).toBe('Disconnect');
  const kept = ownLists('demo').map(([id]) => id);

  // Disconnect asks; Cancel changes nothing.
  expect(all('sign-out-remove')).toEqual([]);
  await press('account-sign-out');
  expect(root.container.queryAll((i) => i.type === 'Alert')[0].props.title).toBe('Disconnect the Demo Server?');
  expect(all('sign-out-remove')[0].props.label).toBe('Remove from This iPhone');
  expect(all('sign-out-keep')[0].props.label).toBe('Keep on This iPhone');
  await press('sign-out-cancel');
  expect(all('sign-out-remove')).toEqual([]);
  expect(connection.state).toEqual({ kind: 'demo' });

  // Keep: the demo's lists stay on this iPhone.
  await press('account-sign-out');
  await press('sign-out-keep');
  expect(connection.state).toEqual({ kind: 'none' });
  expect(workspace.backend).toBeUndefined();
  expect(kept.every((id) => workspace.store.getState().tables.lists.get(id)?.formerRemote?.account.startsWith('demo:'))).toBe(true);
  expect(await workspace.store.records.get(DEMO_CONNECTED)).toBeUndefined();
  expect(all('account-demo')).toHaveLength(1);
});

test('disconnecting the demo asks Remove or Keep, and Remove with unsent work asks again', async () => {
  await press('account-demo');
  await act(async () => workspace.sync());
  const [first] = ownLists('demo')[0];
  workspace.store.transact((tx) => void updateList(tx, first, { name: 'Renamed here' }));

  // Remove with an unsent change: a second question, after the first alert has gone.
  await press('account-sign-out');
  await press('sign-out-remove');
  expect(all('sign-out-remove')).toEqual([]);
  expect(all('sign-out-remove-anyway')).toEqual([]);
  await wait(NEXT_NOTICE_DELAY_MS + 50);
  const warning = root.container.queryAll((i) => i.type === 'Alert')[0];
  expect(warning.props.title).toBe('Remove Unsent Changes?');
  expect(warning.queryAll((i) => i.type === 'Message')[0].queryAll((i) => i.type === 'Text')[0].props.children)
    .toBe('1 change hasn’t been sent yet. Removing deletes it from this iPhone.');
  await press('sign-out-remove-cancel');
  expect(connection.state).toEqual({ kind: 'demo' });
  expect(workspace.store.getState().tables.lists.get(first)!.data.name).toBe('Renamed here');

  await press('account-sign-out');
  await press('sign-out-remove');
  await wait(NEXT_NOTICE_DELAY_MS + 50);
  await press('sign-out-remove-anyway');
  expect(connection.state).toEqual({ kind: 'none' });
  expect(workspace.store.getState().tables.lists.size).toBe(0);
  expect(await workspace.store.records.get(DEMO_CONNECTED)).toBeUndefined();
});

test('Sign Out with nothing unsent removes at once', async () => {
  await act(async () => all('account-server')[0].props.onTextChange('cloud.example'));
  await press('account-sign-in');
  await act(async () => workspace.sync());
  expect(ownLists('nextcloud').length).toBeGreaterThan(0);
  await press('account-sign-out');
  expect(root.container.queryAll((i) => i.type === 'Alert')[0].props.title).toBe('Sign Out?');
  await press('sign-out-remove');
  expect(connection.state).toEqual({ kind: 'none' });
  expect(ownLists('nextcloud')).toEqual([]);
});
