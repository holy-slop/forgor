import { act } from 'react';
import { Alert } from 'react-native';
import { createRoot } from 'test-renderer';
import { Root } from '../../../Root';
import { loadStoredAccount, storeAccount } from '../../../platform/accountStorage';
import { browserLogin } from '../LoginScreen';

jest.mock('@expo/ui/swift-ui', () => ({ Host: 'Host', ZStack: 'Stack', NavigationStack: 'Navigation' }));
jest.mock('../../../platform/accountStorage', () => ({
  loadStoredAccount: jest.fn(), storeAccount: jest.fn(), forgetAccount: jest.fn(),
}));
jest.mock('../../../platform/localMeta', () => ({ createAccountStorage: jest.fn() }));
jest.mock('../../../platform/syncStore', () => ({ openAccountRecords: jest.fn() }));
jest.mock('../../../platform/connectivity', () => ({ networkConnectivity: jest.fn() }));
jest.mock('../../../platform/appState', () => ({ onForeground: jest.fn() }));
jest.mock('../LoginScreen', () => ({ browserLogin: jest.fn() }));
jest.mock('../../home/HomeScreen', () => ({ HomeScreen: 'Home' }));
jest.mock('../../smart/SmartScreen', () => ({}));
jest.mock('../../tasks/TaskListScreen', () => ({}));
jest.mock('../../deck/CardDetailsSheet', () => ({}));
jest.mock('../../conflicts/ConflictSheet', () => ({ ConflictSheet: 'ConflictSheet' }));
jest.mock('../../deck/DeckBoardScreen', () => ({}));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../../../ui/components/States', () => ({ LoadingState: 'Loading' }));
let mockKept = 0;
/** The runtimes Root created, latest last (Home gets only their screen services). */
const mockRuntimes: { account: unknown; expire: () => void; dispose: jest.Mock; discard: jest.Mock }[] = [];
const mockBoards = { boards: [] };
jest.mock('../../../data/accountRuntime', () => ({
  expiryMessage: (pending: number, kept: number) => (kept ? `${pending} (${kept} kept)` : String(pending)),
  AccountRuntime: class {
    account: unknown;
    expire: () => void;
    constructor(account: unknown, storage: unknown, expire: () => void) {
      this.account = account;
      this.expire = expire;
      mockRuntimes.push(this as never);
    }
    resume = jest.fn(() => false);
    hydrate = jest.fn(async () => {});
    start = jest.fn();
    sync = { run: jest.fn(async () => {}) };
    discard = jest.fn(async () => this.dispose());
    clearRecords = jest.fn(async () => {});
    pendingCount = () => 2;
    keptCount = () => mockKept;
    presentBoards = () => () => {};
    // The account's conflicts (none here), for the conflict editor.
    store = { conflicts: { subscribe: () => () => {}, getSnapshot: () => ({ conflicts: [], loaded: true }) } };
    // The board list Root shows (none here).
    boards = { subscribe: () => () => {}, getSnapshot: () => mockBoards, current: (id: number) => id, controllerId: (id: number) => id };
    dispose = jest.fn();
  },
}));

afterEach(() => {
  mockKept = 0;
  mockRuntimes.length = 0;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test.each([false, true])('switching at expiry waits for discard approval (confirm %s)', async confirm => {
  const account = { server: 'https://example.test', loginName: 'one', appPassword: 'a' };
  const replacement = { ...account, loginName: 'two' };
  jest.mocked(loadStoredAccount).mockResolvedValue(account);
  jest.mocked(browserLogin).mockResolvedValue(replacement);
  const prompt = jest.spyOn(Alert, 'prompt').mockImplementation(() => {});
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = createRoot();
  const runtime = () => mockRuntimes.at(-1)!;
  await act(async () => view.render(<Root />));
  const previous = runtime();
  await act(async () => previous.expire());
  const buttons = prompt.mock.calls[0][2];
  if (!Array.isArray(buttons)) throw new Error('Expected expiry actions');
  await act(async () => {
    const attempt = buttons[1].onPress?.(account.server);
    await new Promise(resolve => setImmediate(resolve));
    expect(alert.mock.calls[0][0]).toBe('Switch accounts?');
    expect(alert.mock.calls[0][1]).toBe('Discard 2 pending changes and open the other account?');
    expect(alert.mock.calls[0][2]![1].text).toBe('Discard and switch');
    expect(storeAccount).not.toHaveBeenCalled();
    expect(previous.dispose).not.toHaveBeenCalled();
    alert.mock.calls[0][2]![confirm ? 1 : 0].onPress?.();
    await attempt;
  });
  if (confirm) {
    expect(previous.discard).toHaveBeenCalledTimes(1); // its records go before the switch
    expect(previous.dispose).toHaveBeenCalled();
    expect(storeAccount).toHaveBeenCalledWith(replacement);
    expect(runtime().account).toEqual(replacement);
    expect(prompt).toHaveBeenCalledTimes(1);
  } else {
    expect(runtime()).toBe(previous);
    expect(previous.dispose).not.toHaveBeenCalled();
    expect(previous.discard).not.toHaveBeenCalled();
    expect(storeAccount).not.toHaveBeenCalled();
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt.mock.calls[1][1]).toBe('2');
  }
  await act(async () => view.unmount());
});

test('the expiry prompt names kept titles apart from changes that will sync (FX6)', async () => {
  mockKept = 1;
  jest.mocked(loadStoredAccount).mockResolvedValue({ server: 'https://example.test', loginName: 'one', appPassword: 'a' });
  const prompt = jest.spyOn(Alert, 'prompt').mockImplementation(() => {});
  const view = createRoot();
  await act(async () => view.render(<Root />));
  await act(async () => mockRuntimes.at(-1)!.expire());
  expect(prompt.mock.calls[0][1]).toBe('2 (1 kept)');
  await act(async () => view.unmount());
});
