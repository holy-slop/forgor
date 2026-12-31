import { act, StrictMode } from 'react';
import { createRoot } from 'test-renderer';

import type { NextcloudAccount } from '../data/account';
import { AccountConnection, DEMO_CONNECTED } from '../data/account/connection';
import { LocalMeta, MemoryKeyValueStore } from '../data/local';
import { MemorySyncStore } from '../data/sync/store';
import { Workspace } from '../data/workspace';
import { editingActivity } from '../ui/editingActivity';
import type { HomeServices } from '../features/home/useHome';
import { deleteElsewhere } from '../features/__tests__/helpers/elsewhere';
import { Root, type AccountPlatform, type DeviceStorage } from '../Root';

/** Root launches into Home on the device store (no account) and routes Home's lists, boards and smart results. */

// The phone's files: each test gives Root its own storage (the `device` seam).
jest.mock('../platform/legacyData', () => ({ removeLegacyData: jest.fn() }));
jest.mock('../platform/syncStore', () => ({ openSyncStore: jest.fn() }));
jest.mock('../platform/localMeta', () => ({ createDeviceMeta: jest.fn() }));
// The device's network (never answers here) and the app's returns to the foreground.
const mockDevice = {
  foreground: [] as (() => void)[], offForeground: jest.fn(), disposeNetwork: jest.fn(),
  background: [] as (() => void)[], offBackground: jest.fn(),
};
jest.mock('../platform/connectivity', () => ({
  networkConnectivity: () => ({ online: undefined, subscribe: () => () => {}, dispose: mockDevice.disposeNetwork }),
}));
jest.mock('../platform/appState', () => ({
  onForeground: (listener: () => void) => {
    mockDevice.foreground.push(listener);
    return mockDevice.offForeground;
  },
  onBackground: (listener: () => void) => {
    mockDevice.background.push(listener);
    return mockDevice.offBackground;
  },
}));
// The phone's account platform (Keychain, browser login) never runs here: each test passes its own (the `account` seam).
jest.mock('../platform/accountStorage', () => ({ loadStoredAccount: jest.fn(), storeAccount: jest.fn(), forgetAccount: jest.fn() }));
jest.mock('../features/auth/browserLogin', () => ({ browserLogin: jest.fn() }));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ default: () => ({ fontScale: 1 }) }));
jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    useNativeState: String,
    BottomSheet: ({ anchor, children }: any) => React.createElement(React.Fragment, null, anchor, children),
    Toolbar: Object.assign(wrapper, { Content: 'Content' }),
    Alert: Object.assign(wrapper, { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    ConfirmationDialog: Object.assign(wrapper, { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    SwipeActions: Object.assign(wrapper, { Actions: 'Actions' }),
    List: Object.assign(({ children, ...props }: any) => React.createElement('ListHost', props, children), { ForEach: ({ data, children }: any) =>
      data.map((item: unknown, index: number) => React.createElement(React.Fragment, { key: index }, children({ item, index }))) }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
// The real Home, with its props kept so a test can navigate as a row press would.
const mockHome: { props?: {
  services: HomeServices; navigate(value: string): void; active: boolean;
  nextcloud?: { connection: AccountConnection; expired: boolean }; faults?: unknown;
} } = {};
jest.mock('../features/home/HomeScreen', () => {
  const { HomeScreen } = jest.requireActual('../features/home/HomeScreen');
  return { HomeScreen: (props: NonNullable<typeof mockHome.props>) => {
    mockHome.props = props;
    return jest.requireActual('react').createElement(HomeScreen, props);
  } };
});
jest.mock('../features/smart/Results', () => ({ useResultDelete: () => ({}), SearchResults: 'SearchResults' }));
jest.mock('../features/tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'TaskSheet' }));
jest.mock('../features/smart/SmartScreen', () => ({ SmartScreen: 'Smart' }));
jest.mock('../features/tasks/TaskListScreen', () => ({ TaskListScreen: 'TaskList' }));
jest.mock('../features/deck/DeckBoardScreen', () => ({ DeckBoardScreen: 'Board' }));
jest.mock('../features/deck/CardDetailsSheet', () => ({ CardDetailsSheet: 'CardSheet' }));
// The Sync Issues sheet, with its props kept (its own tests render it).
const mockIssues: { props?: { isPresented: boolean; onClose(): void; center: unknown; storage?: unknown } } = {};
jest.mock('../features/conflicts/SyncIssuesSheet', () => ({
  SyncIssuesSheet: (props: NonNullable<typeof mockIssues.props>) => {
    mockIssues.props = props;
    return null;
  },
}));

let view: ReturnType<typeof createRoot> | undefined;
const all = (id: string) => view!.container.queryAll((i) => i.props.testID === id && typeof i.type === 'string');
const one = (type: string) => view!.container.queryAll((i) => i.type === type)[0];
const press = (id: string) => act(async () => all(id)[0].props.onPress());
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const home = () => mockHome.props!;

/** The device's storage, kept across launches like the files on the phone. */
function phone() {
  const records = new MemorySyncStore();
  const kv = new MemoryKeyValueStore();
  return { records, kv, device: (): DeviceStorage => ({ records, meta: new LocalMeta(kv) }) };
}

/** The workspace the latest launch opened (what Root holds while it runs). */
let opened: Workspace | undefined;
const running = () => opened!;

/** No account stored, and nothing that could reach a server. */
function signedOut(stored: NextcloudAccount | null = null): AccountPlatform {
  return {
    storage: { load: jest.fn(async () => stored), store: jest.fn(async () => {}), forget: jest.fn(async () => {}) },
    login: jest.fn(async () => { throw new Error('no login in tests'); }),
    revoke: jest.fn(async () => {}),
    makeAdapter: jest.fn(async () => { throw new Error('no server in tests'); }),
  };
}

async function launch(device = phone().device, clearLegacy = jest.fn(async () => {}), account = signedOut()) {
  const start = jest.spyOn(Workspace.prototype, 'start');
  try {
    view = createRoot();
    await act(async () => view!.render(<Root device={device} clearLegacy={clearLegacy} account={account} />));
    await settle();
    opened = start.mock.contexts.at(-1) as Workspace | undefined;
  } finally {
    start.mockRestore();
  }
  return clearLegacy;
}

/**
 * The app killed right after an edit (call it once `running().persisted()` resolved): a second Root
 * launches over the same files while the first is still mounted, so the first never flushed on
 * unmount. `checks` run against the second; the first is unmounted afterwards, also when they fail.
 */
async function killAndRelaunch(device: () => DeviceStorage, checks: () => void | Promise<void>) {
  const first = view!;
  try {
    await launch(device);
    await checks();
  } finally {
    await act(async () => first.unmount());
  }
}

/** Quits the app: Root stores what changed, then lets the store go. */
async function quit() {
  await act(async () => view!.unmount());
  view = undefined;
  await settle();
}

afterEach(async () => {
  if (view) await quit();
  mockHome.props = undefined;
  mockIssues.props = undefined;
  mockDevice.foreground.length = 0;
  mockDevice.background.length = 0;
  jest.clearAllMocks();
});

/** A board with a column and a card, made as Home and the board screen would. */
function board() {
  const { boards } = home().services;
  const id = boards.create({ title: 'Launch', color: '#0082C9' });
  const session = boards.session(id);
  const card = session.createCard(session.createColumn('To do'), 'Draft', { due: '2026-01-01' });
  return { id, card, session };
}

test('launches into Home with no account and shows a list created before a relaunch', async () => {
  const { device } = phone();
  const clearLegacy = await launch(device);
  expect(clearLegacy).toHaveBeenCalledTimes(1);
  // Home at once: no sign-in screen and no demo button.
  expect(all('sign-in')).toHaveLength(0);
  expect(all('try-demo')).toHaveLength(0);
  expect(all('new-list')).toHaveLength(1);
  expect(all('list-0')).toHaveLength(0);
  await press('new-list');
  await act(async () => all('settings-name')[0].props.onTextChange('Groceries'));
  await press('settings-save');
  expect(all('list-0')).toHaveLength(1);
  await act(async () => running().persisted());

  await killAndRelaunch(device, () => {
    expect(all('sign-in')).toHaveLength(0);
    expect(all('try-demo')).toHaveLength(0);
    expect(all('list-0')).toHaveLength(1);
    expect(home().services.account.lists().map((l) => l.name)).toEqual(['Groceries']);
  });
});

test('killAndRelaunch unmounts the first tree when an assertion fails', async () => {
  const { device } = phone();
  await launch(device);
  const first = view!;
  const unmount = jest.spyOn(first, 'unmount');
  await expect(killAndRelaunch(device, () => { throw new Error('failed check'); })).rejects.toThrow('failed check');
  expect(unmount).toHaveBeenCalledTimes(1);
});

test('a relaunch clears the old data again (a no-op once cleared) before Home', async () => {
  const { device } = phone();
  await launch(device);
  await quit();
  const again = await launch(device);
  expect(again).toHaveBeenCalledTimes(1);
  expect(all('new-list')).toHaveLength(1);
});

test('a board and its cards are still there after a relaunch', async () => {
  const { device } = phone();
  await launch(device);
  const { id, card } = board();
  await settle();
  expect(all('deck-' + id)).toHaveLength(1);
  await act(async () => running().persisted());
  await killAndRelaunch(device, () => {
    expect(all('deck-' + id)).toHaveLength(1);
    expect(home().services.boards.session(id).card(card)?.title).toBe('Draft');
  });
});

test('a failure to remove the old data never blocks the launch', async () => {
  await launch(phone().device, jest.fn(async () => { throw new Error('locked'); }));
  expect(all('new-list')).toHaveLength(1);
});

test('a saved reminder of the wrong shape never stops the launch', async () => {
  const { records, device } = phone();
  await records.batch([{ key: 'tasks/bad', value: { data: { id: 'bad', listId: 'L' } } }]);
  await launch(device);
  expect(all('new-list')).toHaveLength(1);
  expect(running().storageIssues()).toEqual([expect.objectContaining({ kind: 'unreadable', count: 1 })]);
});

test('a device store that cannot be read offers Try Again', async () => {
  const { records, device } = phone();
  jest.spyOn(records, 'scan').mockRejectedValueOnce(new Error('disk'));
  await launch(device);
  // The empty state's button is its `actions` prop.
  const retry = () => view!.container.queryAll((i) => i.props.actions?.props.testID === 'retry-launch')[0]?.props.actions.props;
  expect(all('new-list')).toHaveLength(0);
  expect(retry().label).toBe('Try Again');
  await act(async () => retry().onPress());
  await settle();
  expect(retry()).toBeUndefined();
  expect(all('new-list')).toHaveLength(1);
});

test('a board opens a card in one details sheet over it; the board waits while the sheet shows', async () => {
  await launch();
  const { id, card, session } = board();
  await act(async () => home().navigate('deck:' + id));
  const screen = one('Board').props;
  expect(screen.session).toBe(session);
  expect(screen.active).toBe(true);
  expect(one('CardSheet')).toBeUndefined();
  await act(async () => screen.onOpen(id, card));
  expect(one('CardSheet').props).toMatchObject({ session, cardId: card });
  expect(one('Board').props.active).toBe(false);
  await act(async () => one('CardSheet').props.onClose());
  expect(one('CardSheet')).toBeUndefined();
  expect(one('Board').props.active).toBe(true);
});

test('a board that goes away takes its route and its card sheet with it, and gets no new session', async () => {
  await launch();
  const { id, card } = board();
  await act(async () => home().navigate('deck:' + id));
  await act(async () => one('Board').props.onOpen(id, card));
  const made = jest.spyOn(Workspace.prototype, 'boardSession');
  try {
    await act(async () => one('Board').props.deleteBoard());
    await settle();
    expect(one('Board')).toBeUndefined();
    expect(one('CardSheet')).toBeUndefined();
    expect(home().active).toBe(true);
    expect(home().services.boards.boards()).toEqual([]);
    // Neither the route nor the sheet made the deleted board a fresh session while closing.
    expect(made).not.toHaveBeenCalledWith(id);
  } finally {
    made.mockRestore();
  }
});

test('a board deleted elsewhere keeps its route, whose session works again when it is back; only the card sheet closes', async () => {
  await launch();
  const { id, card, session } = board();
  await act(async () => home().navigate('deck:' + id));
  // What a mounted board screen does.
  const off = session.subscribe(() => {});
  await act(async () => one('Board').props.onOpen(id, card));
  let back = () => {};
  await act(async () => { back = deleteElsewhere(running(), id); });
  expect(one('CardSheet')).toBeUndefined();
  expect(one('Board').props).toMatchObject({ session, active: true });
  expect(session.getSnapshot().gone).toBe(true);
  await act(async () => back());
  expect(one('Board').props.session).toBe(session);
  expect(session.getSnapshot().gone).toBeUndefined();
  // Deleted here it leaves, as ever.
  await act(async () => one('Board').props.deleteBoard());
  expect(one('Board')).toBeUndefined();
  off();
});

test('a board archived elsewhere takes its route with it', async () => {
  await launch();
  const { id, session } = board();
  await act(async () => home().navigate('deck:' + id));
  const off = session.subscribe(() => {});
  await act(async () => running().store.transact(tx => tx.put('boards', id, { ...tx.get('boards', id)!.data, archived: true })));
  expect(one('Board')).toBeUndefined();
  off();
});

test('a board whose preferences cannot be forgotten is still deleted, with no unhandled rejection', async () => {
  await launch();
  const { id } = board();
  await act(async () => home().navigate('deck:' + id));
  const forget = jest.spyOn(LocalMeta.prototype, 'forgetBoard').mockRejectedValueOnce(new Error('disk'));
  const unhandled = jest.fn();
  process.on('unhandledRejection', unhandled);
  try {
    await act(async () => one('Board').props.deleteBoard());
    await settle();
    await settle();
    expect(forget).toHaveBeenCalledWith(id);
    expect(unhandled).not.toHaveBeenCalled();
    expect(one('Board')).toBeUndefined();
    expect(home().services.boards.boards()).toEqual([]);
  } finally {
    process.off('unhandledRejection', unhandled);
    forget.mockRestore();
  }
});

test('a board-delete metadata failure is logged, with the category only', async () => {
  await launch();
  const { id } = board();
  await act(async () => home().navigate('deck:' + id));
  const forget = jest.spyOn(LocalMeta.prototype, 'forgetBoard').mockRejectedValueOnce(new Error('disk: Secret board'));
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  try {
    await act(async () => one('Board').props.deleteBoard());
    await settle();
    expect(info).toHaveBeenCalledWith('deck: forgetting a board failed: error');
    expect(JSON.stringify(info.mock.calls)).not.toContain('Secret');
  } finally {
    info.mockRestore();
    forget.mockRestore();
  }
});

test('deleting a board from Home\'s Board Settings when its preferences cannot be forgotten leaves no unhandled rejection, and logs it', async () => {
  await launch();
  const { id } = board();
  await settle();
  const forget = jest.spyOn(LocalMeta.prototype, 'forgetBoard').mockRejectedValueOnce(new Error('disk'));
  const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  const unhandled = jest.fn();
  process.on('unhandledRejection', unhandled);
  try {
    await press('home-edit-start');
    await press('deck-' + id);
    await press('delete-board');
    await press('deck-confirm');
    await settle();
    await settle();
    expect(forget).toHaveBeenCalledWith(id);
    expect(unhandled).not.toHaveBeenCalled();
    expect(home().services.boards.boards()).toEqual([]);
    expect(info).toHaveBeenCalledWith('deck: deleting a board failed: error');
  } finally {
    process.off('unhandledRejection', unhandled);
    forget.mockRestore();
    info.mockRestore();
  }
});

test('Today opens a dated card in the card sheet and its circle marks it done', async () => {
  await launch();
  const { id, card, session } = board();
  await act(async () => home().navigate('smart:Today'));
  const smart = one('Smart').props;
  expect(smart.route).toBe('smart:Today');
  await act(async () => smart.card({ boardId: id, cardId: card }, false));
  expect(one('CardSheet').props).toMatchObject({ session, cardId: card });
  await act(async () => one('CardSheet').props.onClose());
  await act(async () => one('Smart').props.card({ boardId: id, cardId: card }, true));
  expect(session.card(card)?.done).toBeTruthy();
  expect(one('CardSheet')).toBeUndefined();
});

test('a tag view opens a card of any board in the card sheet', async () => {
  await launch();
  const { id, card, session } = board();
  await act(async () => home().navigate('tag:Later'));
  const smart = one('Smart').props;
  expect(smart.deck.session(id)).toBe(session);
  await act(async () => smart.deck.open(id, card));
  expect(one('CardSheet').props).toMatchObject({ session, cardId: card });
});

test('a list opens with its name; deleting it from its own settings pops back to Home', async () => {
  await launch();
  const { account } = home().services;
  const id = account.createList({ name: 'Trip', color: '#34C759' });
  await act(async () => home().navigate('tasks:' + id));
  const screen = one('TaskList').props;
  expect(screen.title).toBe('Trip');
  expect(screen.source).toBe(account.listSource(id));
  let result: string | undefined = 'pending';
  await act(async () => { result = await screen.deleteList(); });
  expect(result).toBeUndefined();
  await act(async () => one('TaskList').props.onDeleted());
  expect(one('TaskList')).toBeUndefined();
  expect(account.lists()).toEqual([]);
});

test('a deleted list keeps its route\'s session while it closes and gets no new one', async () => {
  await launch();
  const { account } = home().services;
  const id = account.createList({ name: 'Trip', color: '#34C759' });
  await act(async () => home().navigate('tasks:' + id));
  const opened = one('TaskList').props.source;
  const made = jest.spyOn(Workspace.prototype, 'listSession');
  try {
    await act(async () => { await one('TaskList').props.deleteList(); });
    await settle();
    // Anything that renders the stack again before the route pops (here a board made meanwhile).
    await act(async () => { home().services.boards.create({ title: 'Later', color: '#0082C9' }); });
    // The route still shows (until it pops) over the session it opened with.
    expect(one('TaskList').props.source).toBe(opened);
    expect(made).not.toHaveBeenCalledWith(id);
    await act(async () => one('TaskList').props.onDeleted());
    expect(one('TaskList')).toBeUndefined();
    expect(made).not.toHaveBeenCalledWith(id);
  } finally {
    made.mockRestore();
  }
});

test('launch shows Home before the stored account connects', async () => {
  // A stored account whose server never answers (and a network that never says whether it is there).
  const account = signedOut({ server: 'https://cloud.example', loginName: 'alice', appPassword: 'placeholder' });
  account.makeAdapter = jest.fn(() => new Promise<never>(() => {}));
  const original = AccountConnection.prototype.restore;
  const seen: number[] = [];
  const restore = jest.spyOn(AccountConnection.prototype, 'restore').mockImplementation(function (this: AccountConnection) {
    seen.push(all('new-list').length);
    return original.call(this);
  });
  const connect = jest.spyOn(Workspace.prototype, 'connect');
  try {
    await launch(undefined, undefined, account);
    // Home had rendered when the account started to connect, and still shows while it hangs.
    expect(seen).toEqual([1]);
    expect(all('new-list')).toHaveLength(1);
    expect(account.makeAdapter).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
    expect(running().status).toEqual({ offline: false, auth: false });
    expect(home().nextcloud!.connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: 'https://cloud.example' });
  } finally {
    restore.mockRestore();
    connect.mockRestore();
  }
});

test('AccountConnection survives an effect re-run (Strict Mode runs every effect twice)', async () => {
  const account = signedOut({ server: 'https://cloud.example', loginName: 'alice', appPassword: 'placeholder' });
  account.makeAdapter = jest.fn(() => new Promise<never>(() => {}));
  const { device } = phone();
  const start = jest.spyOn(Workspace.prototype, 'start');
  try {
    view = createRoot();
    await act(async () => view!.render(
      <StrictMode><Root device={device} clearLegacy={jest.fn(async () => {})} account={account} /></StrictMode>));
    await settle();
    opened = start.mock.contexts.at(-1) as Workspace | undefined;
  } finally {
    start.mockRestore();
  }
  // The stored account still connects after the effect's cleanup and second run.
  expect(account.makeAdapter).toHaveBeenCalledTimes(1);
  expect(home().nextcloud!.connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: 'https://cloud.example' });
});

test('one account connection per workspace: kept across renders, a new one for a new workspace', async () => {
  const { records, kv } = phone();
  const account = signedOut();
  const device = (): DeviceStorage => ({ records, meta: new LocalMeta(kv) });
  const clearLegacy = jest.fn(async () => {});
  await launch(device, clearLegacy, account);
  const first = home().nextcloud!.connection;
  await act(async () => first.useDemo());
  await settle();
  const workspace = running();
  await act(async () => view!.render(<Root device={device} clearLegacy={clearLegacy} account={account} />));
  expect(home().nextcloud!.connection).toBe(first);
  expect(workspace.backend?.id).toBe('demo');

  // The device storage opens again (a new workspace over the same records): its own connection restores the demo.
  const start = jest.spyOn(Workspace.prototype, 'start');
  const again = (): DeviceStorage => ({ records, meta: new LocalMeta(kv) });
  try {
    await act(async () => view!.render(<Root device={again} clearLegacy={clearLegacy} account={account} />));
    await settle();
    await settle();
  } finally {
    opened = start.mock.contexts.at(-1) as Workspace | undefined;
    start.mockRestore();
  }
  const second = home().nextcloud!.connection;
  expect(second).not.toBe(first);
  expect(running()).not.toBe(workspace);
  expect(second.state).toEqual({ kind: 'demo' });
  expect(running().backend?.id).toBe('demo');
  expect(workspace.backend).toBeUndefined();
});

test('a demo server connected before reconnects at launch, saves when the app goes to the background, and hands Home its faults', async () => {
  const { device, records } = phone();
  await launch(device);
  expect(home().faults).toBeUndefined();
  expect(mockDevice.background).toHaveLength(1);
  await act(async () => home().nextcloud!.connection.useDemo());
  await settle();
  expect(home().faults).toBeDefined();
  await quit();

  await launch(device);
  expect(home().nextcloud!.connection.state).toEqual({ kind: 'demo' });
  expect(home().faults).toBeDefined();
  const flush = jest.spyOn(AccountConnection.prototype, 'flush');
  try {
    await act(async () => mockDevice.background[0]());
    expect(flush).toHaveBeenCalledTimes(1);
  } finally {
    flush.mockRestore();
  }
  expect(await records.get(DEMO_CONNECTED)).toBe(true);
  await quit();
  expect(mockDevice.offBackground).toHaveBeenCalled();
});

test('Home shows the stored groups on its first render, without waiting for a read', async () => {
  const { device } = phone();
  await launch(device);
  const id = home().services.account.createList({ name: 'Trip', color: '#34C759' });
  await home().services.meta.setGroups([{ id: 'g', name: 'Travel', listIds: [id] }]);
  await act(async () => running().persisted());
  await quit();
  // Home's own reads never answer: what it shows came from the launch.
  const reads = jest.spyOn(LocalMeta.prototype, 'getGroups').mockReturnValue(new Promise(() => {}));
  try {
    await launch(device);
    expect(all('group-0')).toHaveLength(1);
  } finally {
    reads.mockRestore();
  }
});

test('pull to refresh runs a sync pass: on Home, in a list and on a board', async () => {
  await launch();
  const sync = jest.spyOn(Workspace.prototype, 'sync');
  try {
    const pull = (id: string) => all(id)[0].props.modifiers.find((m: { $type: string }) => m.$type === 'refreshable')
      .eventListener({ id: 1 }).catch(() => {});
    await act(async () => pull('home-list'));
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenLastCalledWith({ full: true });
    // Device-only data: the pass resolves at once.
    await expect(sync.mock.results[0].value).resolves.toBeUndefined();

    const list = home().services.account.createList({ name: 'Trip', color: '#34C759' });
    await act(async () => home().navigate('tasks:' + list));
    await act(async () => one('TaskList').props.sync());
    expect(sync).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenLastCalledWith({ full: true });

    const { id } = board();
    await act(async () => home().navigate('deck:' + id));
    await act(async () => one('Board').props.sync());
    expect(sync).toHaveBeenCalledTimes(3);
    expect(sync).toHaveBeenLastCalledWith({ full: true });
  } finally {
    sync.mockRestore();
  }
});

test('the app returning to the foreground asks the workspace for a pass; quitting lets go of the device hooks', async () => {
  await launch();
  const foreground = jest.spyOn(Workspace.prototype, 'foreground');
  try {
    expect(mockDevice.foreground).toHaveLength(1);
    await act(async () => mockDevice.foreground[0]());
    expect(foreground).toHaveBeenCalledTimes(1);
    await quit();
    expect(mockDevice.offForeground).toHaveBeenCalled();
    expect(mockDevice.disposeNetwork).toHaveBeenCalled();
  } finally {
    foreground.mockRestore();
  }
});

test('a failed board delete reaches the alert', async () => {
  await launch();
  const { id, session } = board();
  await act(async () => home().navigate('deck:' + id));
  const failing = jest.spyOn(Workspace.prototype, 'deleteBoard').mockRejectedValueOnce(new Error('disk'));
  try {
    await act(async () => one('Board').props.deleteBoard());
    await settle();
    expect(session.getSnapshot().notice).toBe('Something went wrong.');
    expect(one('Board').props.session).toBe(session);
  } finally {
    failing.mockRestore();
  }
});

test('Root renders its stack inside one Host, with Home first', async () => {
  await launch();
  expect(view!.container.queryAll((i) => i.type === 'Host')).toHaveLength(1);
  const stack = one('NavigationStack');
  expect(stack.props.path).toEqual([]);
});

/** A list gone in the cloud with unsent work, as the engine records it. */
const goneList = (key: string) => ({
  id: 'collections|' + key + '|containerGone', owner: { kind: 'collections' } as const, kind: 'containerGone' as const,
  object: { type: 'list' as const, key, title: key, where: 'Lists' },
  options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'discard', label: 'Discard' }],
});

test('the Sync Issues sheet opens on a new conflict while nothing is being edited', async () => {
  await launch();
  expect(mockIssues.props!.isPresented).toBe(false);
  expect(mockIssues.props!.center).toBe(running().conflicts);
  expect(mockIssues.props!.storage).toBe(running());
  await act(async () => running().conflicts.record(goneList('l1')));
  expect(mockIssues.props!.isPresented).toBe(true);
  // Later closes it; the same conflict doesn't bring it back.
  await act(async () => mockIssues.props!.onClose());
  expect(mockIssues.props!.isPresented).toBe(false);
  await act(async () => running().conflicts.record({ ...goneList('l1'), options: [{ id: 'discard', label: 'Discard' }] }));
  expect(mockIssues.props!.isPresented).toBe(false);
});

test('it waits while a row is being edited', async () => {
  await launch();
  let leave!: () => void;
  act(() => { leave = editingActivity.enter(); });
  await act(async () => running().conflicts.record(goneList('l1')));
  expect(mockIssues.props!.isPresented).toBe(false);
  act(() => leave());
  expect(mockIssues.props!.isPresented).toBe(true);
});

test('Resolve Issues (N) opens it, counting conflicts and storage issues', async () => {
  const { records, device } = phone();
  await records.batch([{ key: 'tasks/bad', value: { data: { id: 'bad', listId: 'L' } } }]);
  await launch(device);
  // An unreadable record from before opens nothing by itself.
  expect(mockIssues.props!.isPresented).toBe(false);
  expect(all('home-resolve-conflicts')[0].props.label).toBe('Resolve Issues (1)');
  await act(async () => running().conflicts.record(goneList('l1')));
  await act(async () => mockIssues.props!.onClose());
  expect(all('home-resolve-conflicts')[0].props.label).toBe('Resolve Issues (2)');
  await press('home-resolve-conflicts');
  expect(mockIssues.props!.isPresented).toBe(true);
});
