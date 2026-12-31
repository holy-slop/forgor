import { act } from 'react';
import * as browser from 'expo-web-browser';
import { createRoot } from 'test-renderer';

import { Sheet } from '../../../../modules/forgor-compose';
import { androidTree } from '../../../__tests__/helpers/androidTree';
import type { NextcloudAccount } from '../../../data/account';
import { AccountConnection, DEMO_CONNECTED, type AccountStorage } from '../../../data/account/connection';
import { createDemoServer } from '../../../data/demo/server';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import { updateList } from '../../../data/store/lists';
import type { Timers } from '../../../data/timers';
import type { Workspace } from '../../../data/workspace';
import { NEXT_NOTICE_DELAY_MS } from '../../../ui/components/NoticeAlert';
import { editingActivity } from '../../../ui/editingActivity';
import { browserLogin } from '../../auth/browserLogin';
import { AccountSheet } from '../AccountSheet';

/** The Nextcloud… sheet in Compose, over the real connection and the real browser login; the server is `fetch`. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');
jest.mock('@expo/ui/jetpack-compose', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockNativeTexts());
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => ({ type: 'opened' })) }));
jest.mock('../../../platform/appState', () => ({
  onForeground: (listener: () => void) => { mockWatching.add(listener); return () => mockWatching.delete(listener); },
}));
const mockWatching = new Set<() => void>();

const SERVER = 'https://cloud.example.com';
const DEMO: NextcloudAccount = { server: SERVER, loginName: 'demo', appPassword: 'app-1' };
const idle: Timers = { set: () => () => undefined };
const NOW = () => new Date('2026-12-15T12:00:00Z');

let granted: string | undefined;
let starts: string[];
let polled: number;
let workspace: Workspace;
let connection: AccountConnection;
let stored: NextcloudAccount | null;
let revoke: jest.Mock;
let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
const onClose = jest.fn();

/** What connecting waits for. */
let probe: Promise<void>;
const connect = (storage: Partial<AccountStorage> = {}) => new AccountConnection({
  workspace,
  storage: { load: async () => stored, store: async account => { stored = account; }, forget: async () => { stored = null; }, ...storage },
  login: (server, lifetime) => browserLogin(server, lifetime),
  revoke,
  // The account's server is the demo's here: the sheet only needs something to connect.
  makeAdapter: async () => (await probe, { ...(await createDemoServer({ now: NOW, records: workspace.store.records, timers: idle })).adapter, id: 'nextcloud', label: 'Nextcloud' }),
  demo: () => createDemoServer({ now: NOW, records: workspace.store.records, timers: idle, conflicts: false }),
});

beforeEach(async () => {
  ({ workspace } = await makeWorkspace({}, { timers: idle }));
  granted = undefined;
  starts = [];
  polled = 0;
  stored = null;
  probe = Promise.resolve();
  revoke = jest.fn(async () => undefined);
  jest.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    const path = String(url);
    if (path.endsWith('/index.php/login/v2')) {
      starts.push(path);
      return new Response(JSON.stringify({ login: `${SERVER}/flow`, poll: { token: 't', endpoint: `${SERVER}/poll` } }));
    }
    polled++;
    return granted ? new Response(JSON.stringify({ loginName: granted, appPassword: 'app-1' })) : new Response('[]', { status: 404 });
  });
  connection = connect();
});
afterEach(async () => {
  await act(async () => root.unmount());
  await workspace.disconnect();
  workspace.dispose();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

async function show(props: { renew?: boolean } = {}) {
  root = createRoot();
  screen = androidTree(root);
  const render = (isPresented: boolean) => root.render(
    <Sheet isPresented={isPresented} onClose={onClose}><AccountSheet connection={connection} onClose={onClose} {...props} /></Sheet>);
  onClose.mockImplementation(() => render(false));
  await act(async () => render(true));
}
const wait = (ms = 0) => act(() => new Promise(resolve => setTimeout(resolve, ms)));
/** The sheet reads the field when it needs the address; nothing tells it about letters. */
const address = async (text: string) => { screen.nativeText('account-server').value = text; };
const isOpen = () => screen.all('Sheet').length > 0;
const isWaiting = () => screen.has('account-waiting');
/** Access is granted, and the user comes back to the app. */
const grant = async (as = 'demo') => {
  granted = as;
  await act(async () => mockWatching.forEach(listener => listener()));
  await wait();
};
async function waitForBrowser() {
  await show();
  await address('cloud.example.com');
  await screen.press('account-sign-in');
  await wait();
  expect(isWaiting()).toBe(true);
}
const error = () => screen.has('account-error') ? screen.texts('account-error')[0] : undefined;
const ownLists = () => [...workspace.store.getState().tables.lists].filter(([, row]) => row.sync);

describe('signed out', () => {
  test('a launch without a stored account shows an address field, Sign In and Use Demo Server', async () => {
    await connection.restore();
    await show();
    for (const id of ['account-server', 'account-sign-in', 'account-demo']) expect(screen.has(id)).toBe(true);
    expect(isWaiting()).toBe(false);
    expect(screen.has('account-sign-out')).toBe(false);
    expect(screen.saidNowhere()).toEqual([]);
    expect(screen.texts()).toContain('Sample lists and boards on a server kept on this device, to try Forgor without an account.');
    expect(editingActivity.getSnapshot()).toBe(1);
  });

  test('the address field has the keyboard for one', async () => {
    await show();
    const { props } = screen.get('account-server');
    expect(props.singleLine).toBe(true);
    expect(props.keyboardOptions).toEqual({ keyboardType: 'uri', capitalization: 'none', autoCorrectEnabled: false, imeAction: 'go' });
  });

  test('Sign In without an address says what is missing, below the field in its section', async () => {
    await show();
    const field = screen.get('account-server');
    await screen.press('account-sign-in');
    expect(error()).toBe('Enter your Nextcloud address first.');
    expect(starts).toEqual([]);
    expect(screen.get('account-server')).toBe(field);
  });

  test('Go on the keyboard signs in', async () => {
    await show();
    await act(async () => screen.get('account-server').props.onKeyboardAction({ nativeEvent: { action: 'go', value: 'cloud.example.com' } }));
    await wait();
    expect(starts).toEqual([`${SERVER}/index.php/login/v2`]);
  });

  test('letters typed right before Sign In count', async () => {
    await show();
    await address('cloud.example.com');
    await screen.press('account-sign-in');
    expect(starts).toEqual([`${SERVER}/index.php/login/v2`]);
  });

  test('http:// is refused without a request', async () => {
    await show();
    await address('http://cloud.example.com');
    await screen.press('account-sign-in');
    await wait();
    expect(error()).toBe('Forgor needs a secure address (https://).');
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.isEnabled('account-sign-in')).toBe(true);
  });
});

describe('waiting for the browser', () => {
  test('it says so and offers Cancel instead of Sign In; access granted closes the sheet', async () => {
    await waitForBrowser();
    expect(screen.texts()).toContain('Waiting for your browser');
    expect(screen.has('account-sign-in')).toBe(false);
    expect(screen.get('account-server').props.enabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    await grant();
    expect(isOpen()).toBe(false);
    expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'demo', server: SERVER });
    expect(stored).toEqual(DEMO);
  });

  test('Cancel ends it at once, and the same address can be tried again', async () => {
    await waitForBrowser();
    await screen.press('account-cancel');
    expect(isWaiting()).toBe(false);
    expect(error()).toBeUndefined();
    expect(screen.nativeText('account-server').value).toBe('cloud.example.com');
    await address('cloud.example.com/');
    await screen.press('account-sign-in');
    await wait();
    expect(starts).toHaveLength(2);
    await grant();
    expect(connection.state.kind).toBe('nextcloud');
  });

  test('two taps on Sign In before anything is drawn start one login', async () => {
    await show();
    await address('cloud.example.com');
    const onGo = () => screen.get('account-server').props.onKeyboardAction({ nativeEvent: { action: 'go', value: 'cloud.example.com' } });
    await act(async () => { onGo(); onGo(); });
    await wait();
    expect(starts).toHaveLength(1);
    await grant();
    expect(browser.openBrowserAsync).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('Cancel at the moment access is granted leaves nothing behind', async () => {
    let cancel!: () => Promise<void>;
    connection = connect({ store: async account => { stored = account; void cancel(); } });
    await waitForBrowser();
    const { eventListener } = screen.modifier('account-cancel', 'clickable') as { eventListener(e: unknown): void };
    cancel = async () => eventListener({});
    await grant();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(stored).toBeNull();
    expect(revoke.mock.calls).toEqual([[DEMO]]);
    expect(isOpen()).toBe(true);
    expect(isWaiting()).toBe(false);
    expect(error()).toBeUndefined();
  });

  test.each(['back', 'swipe', 'scrim', 'done'])('leaving by %s asks, and only Stop ends the login', async how => {
    const leave = () => how === 'back' ? screen.back() : how === 'done' ? screen.press('account-done') : screen.leaveSheet(how as 'swipe');
    await waitForBrowser();
    await leave();
    expect(isOpen()).toBe(true);
    await screen.press('account-keep-waiting');
    expect(isWaiting()).toBe(true);
    await leave();
    await screen.press('account-stop');
    expect(isOpen()).toBe(false);
    const asked = polled;
    await grant();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(polled).toBe(asked);
  });

  test('the sheet going away, as when the app’s screen is made anew, ends the login', async () => {
    await waitForBrowser();
    await act(async () => root.unmount());
    await grant();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(stored).toBeNull();
    await show();
  });

  test('without a browser it says why and offers Sign In again', async () => {
    jest.mocked(browser.openBrowserAsync).mockRejectedValueOnce(new Error('none'));
    await show();
    await address('cloud.example.com');
    await screen.press('account-sign-in');
    await wait();
    expect(error()).toBe('Forgor couldn’t open a browser. Install or turn on one, then try again.');
    expect(screen.isEnabled('account-sign-in')).toBe(true);
  });
});

describe('Sign In Again', () => {
  const signedIn = async () => {
    stored = DEMO;
    await connection.restore();
    await show({ renew: true });
    await wait();
  };

  test('waits for the browser at once, and closes when access was granted', async () => {
    await signedIn();
    expect(isWaiting()).toBe(true);
    expect(starts).toHaveLength(1);
    await grant();
    expect(isOpen()).toBe(false);
    expect(connection.state.kind).toBe('nextcloud');
  });

  test('once access was granted it says it is finishing, without a Cancel; Done lets it finish', async () => {
    await signedIn();
    let connected!: () => void;
    probe = new Promise(resolve => { connected = resolve; });
    await grant();
    expect(isWaiting()).toBe(false);
    expect(screen.texts('account-finishing')).toEqual(['Finishing sign-in']);
    for (const id of ['account-cancel', 'account-sign-in-again']) expect(screen.has(id)).toBe(false);
    expect(screen.isEnabled('account-sign-out')).toBe(false);
    await screen.press('account-done');
    expect(isOpen()).toBe(false);
    connected();
    await wait();
    expect(revoke).not.toHaveBeenCalled();
    expect(connection.state.kind).toBe('nextcloud');
  });

  test('access granted while it asks whether to stop: the question goes', async () => {
    await signedIn();
    await screen.back();
    expect(screen.has('account-stop')).toBe(true);
    probe = new Promise(() => {});
    await grant();
    expect(screen.has('account-stop')).toBe(false);
    expect(screen.has('account-finishing')).toBe(true);
  });

  test('Cancel leaves the account, with a row to try again', async () => {
    await signedIn();
    await screen.press('account-cancel');
    expect(isWaiting()).toBe(false);
    expect(connection.state.kind).toBe('nextcloud');
    await screen.press('account-sign-in-again');
    await wait();
    expect(starts).toHaveLength(2);
    await grant('someone');
    expect(error()).toBe('Sign in as demo to keep syncing, or sign out first.');
    expect(connection.state).toMatchObject({ loginName: 'demo' });
  });
});

describe('the demo server and signing out', () => {
  test('Use Demo Server connects it; Disconnect asks, and Keep leaves its lists on this device', async () => {
    await show();
    await screen.press('account-demo');
    await wait();
    expect(connection.state).toEqual({ kind: 'demo' });
    expect(isOpen()).toBe(false);
    await act(async () => workspace.sync());
    await act(async () => root.unmount());
    await show();
    expect(screen.texts('account-name')).toEqual(['Demo Server']);
    expect(screen.texts('account-sign-out')).toEqual(['Disconnect']);
    await screen.press('account-sign-out');
    expect(screen.texts()).toEqual(expect.arrayContaining([
      'Disconnect the Demo Server?', 'Remove from This Device', 'Keep on This Device',
      expect.stringMatching(/^Keep the \d+ lists and \d+ boards? of the demo server on this device, or remove them\?$/),
    ]));
    await screen.press('sign-out-cancel');
    expect(connection.state).toEqual({ kind: 'demo' });
    await screen.press('account-sign-out');
    await screen.press('sign-out-keep');
    await wait();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(workspace.store.getState().tables.lists.size).toBeGreaterThan(0);
    expect(await workspace.store.records.get(DEMO_CONNECTED)).toBeUndefined();
  });

  test('Remove with unsent changes asks once more; Back answers no', async () => {
    await connection.useDemo();
    await workspace.sync();
    const [first] = ownLists()[0];
    workspace.store.transact(tx => void updateList(tx, first, { name: 'Renamed here' }));
    await show();
    const ask = async () => {
      await screen.press('account-sign-out');
      await screen.press('sign-out-remove');
      expect(screen.has('sign-out-remove-anyway')).toBe(false);
      await wait(NEXT_NOTICE_DELAY_MS + 50);
      expect(screen.texts()).toContain('1 change hasn’t been sent yet. Removing deletes it from this device.');
    };
    await ask();
    await screen.back();
    expect(screen.has('sign-out-remove-anyway')).toBe(false);
    expect(connection.state).toEqual({ kind: 'demo' });
    await ask();
    await screen.press('sign-out-remove-anyway');
    await wait();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(workspace.store.getState().tables.lists.size).toBe(0);
  });

  test('an account shows its login name; Sign Out with Remove forgets it and revokes the app password', async () => {
    stored = DEMO;
    await connection.restore();
    await show();
    expect(screen.texts('account-name')).toEqual(['Account', 'demo']);
    expect(screen.has('account-sign-in-again')).toBe(false);
    await screen.press('account-sign-out');
    expect(screen.texts()).toContain('Sign Out?');
    await screen.press('sign-out-remove');
    await wait();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(stored).toBeNull();
    expect(revoke).toHaveBeenCalledWith(DEMO);
    expect(isOpen()).toBe(false);
  });

  test('Done and Back close it while nothing goes on', async () => {
    await show();
    await screen.press('account-done');
    expect(isOpen()).toBe(false);
  });
});
