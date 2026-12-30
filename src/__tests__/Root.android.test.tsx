import { act, useState, type ComponentType } from 'react';
import { createRoot } from 'test-renderer';

import { LocalMeta, MemoryKeyValueStore } from '../data/local';
import { MemorySyncStore } from '../data/sync/store';
import { Workspace } from '../data/workspace';
import { Root, type AccountPlatform, type DeviceStorage } from '../Root';
import { androidTree } from './helpers/androidTree';

/** Root in Compose: the launch, Home under the open screen, and the order in which Back closes things. */

jest.mock('expo', () => jest.requireActual('./helpers/androidTree').mockExpo());
jest.mock('../../modules/forgor-compose');
jest.mock('../platform/legacyData', () => ({ removeLegacyData: jest.fn() }));
jest.mock('../platform/syncStore', () => ({ openSyncStore: jest.fn() }));
jest.mock('../platform/localMeta', () => ({ createDeviceMeta: jest.fn() }));
jest.mock('../platform/connectivity', () => ({
  networkConnectivity: () => ({ online: undefined, subscribe: () => () => {}, dispose: () => {} }),
}));
jest.mock('../platform/appState', () => ({ onForeground: () => () => {}, onBackground: () => () => {} }));
jest.mock('../platform/accountStorage', () => ({ loadStoredAccount: jest.fn(), storeAccount: jest.fn(), forgetAccount: jest.fn() }));
jest.mock('../features/auth/browserLogin', () => ({ browserLogin: jest.fn() }));
// A list screen as Task 7 will make it, with the parts that take Back: search, and a sheet with a draft.
jest.mock('../features/tasks/TaskListScreen', () => ({ TaskListScreen: (props: { title: string }) => mockListScreen(props) }));

const Control = 'Control' as unknown as ComponentType<{ testID: string; onPress(): void }>;
function MockList({ title }: { title: string }) {
  const { Screen } = jest.requireActual<typeof import('../ui/Screen.android')>('../ui/Screen');
  const { useGoBack } = jest.requireActual<typeof import('../ui/navigation.android')>('../ui/navigation');
  const { BottomSearchField } = jest.requireActual<typeof import('../ui/components/BottomSearchField.android')>('../ui/components/BottomSearchField');
  const { DetailsSheetFrame } = jest.requireActual<typeof import('../ui/details/DetailsSheetFrame.android')>('../ui/details/DetailsSheetFrame');
  const [searching, setSearching] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [dirty, setDirty] = useState(false);
  const goBack = useGoBack();
  const field = searching ? <BottomSearchField query="" onChange={() => {}} onCancel={() => setSearching(false)} /> : undefined;
  return (
    <Screen title={title} onBack={goBack} search={field}>
      <Control testID="open-search" onPress={() => setSearching(true)} />
      <Control testID="open-sheet" onPress={() => { setSheet(true); setDirty(false); }} />
      <DetailsSheetFrame isPresented={sheet} dirty={dirty} testIDPrefix="details" onCancel={() => setSheet(false)} onDone={() => {}}>
        <Control testID="edit" onPress={() => setDirty(true)} />
      </DetailsSheetFrame>
    </Screen>
  );
}
const mockListScreen = (props: { title: string }) => <MockList {...props} />;

let root: ReturnType<typeof createRoot> | undefined;
let screen: ReturnType<typeof androidTree>;
let workspace: Workspace;
const wait = (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

function signedOut(): AccountPlatform {
  return {
    storage: { load: async () => null, store: async () => {}, forget: async () => {} },
    login: async () => { throw new Error('no login in tests'); }, revoke: async () => {},
    makeAdapter: async () => { throw new Error('no server in tests'); },
  };
}

async function launch(device: () => DeviceStorage = () => ({ records: new MemorySyncStore(), meta: new LocalMeta(new MemoryKeyValueStore()) })) {
  const start = jest.spyOn(Workspace.prototype, 'start');
  root = createRoot();
  screen = androidTree(root);
  await act(async () => root!.render(<Root device={device} clearLegacy={async () => {}} account={signedOut()} />));
  await wait();
  workspace = start.mock.contexts.at(-1) as Workspace;
  start.mockRestore();
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  await wait();
});

/** Home with one list, "Garden", and that list opened. */
async function openList() {
  await launch();
  await screen.press('home-menu');
  await screen.press('new-list');
  await screen.type('settings-name', 'Garden');
  await screen.press('settings-save');
  await wait();
  await screen.press('list-0');
}
/** False once the route is on its way out or gone. The fades in top bars are their titles. */
const isOpen = () => {
  const titles = screen.all('TopAppBarView').flatMap(bar => bar.queryAll((item: any) => item.type === 'AnimatedVisibilityView'));
  return screen.all('AnimatedVisibilityView').filter(view => !titles.includes(view)).at(-1)?.props.visible === true;
};
/** The time a closed screen takes to slide out. */
const SLIDE = 400;

test('one Host, seeded with the app\'s blue', async () => {
  await launch();
  const hosts = screen.all('HostView');
  expect(hosts).toHaveLength(1);
  expect(hosts[0].props.seedColor).toBe('#007AFF');
});

test('a device store that cannot be read offers Try Again', async () => {
  let broken = true;
  await launch(() => {
    const records = new MemorySyncStore();
    if (broken) records.scan = async () => { throw new Error('disk'); };
    return { records, meta: new LocalMeta(new MemoryKeyValueStore()) };
  });
  expect(screen.texts()).toEqual(expect.arrayContaining(['Couldn’t Open Your Lists', 'Forgor couldn’t read what it keeps on this device.']));
  broken = false;
  await screen.press('retry-launch');
  await wait();
  expect(screen.has('tile-today')).toBe(true);
});

test('an open list keeps Home mounted under it, and Back returns to it', async () => {
  await openList();
  expect(isOpen()).toBe(true);
  expect(screen.texts()).toEqual(expect.arrayContaining(['Lists', 'Garden']));
  const home = screen.get('list-0');
  expect(await screen.back()).toBe(true);
  expect(isOpen()).toBe(false);
  // Still drawn while it slides out, then gone.
  expect(screen.has('open-search')).toBe(true);
  await wait(SLIDE);
  expect(screen.has('open-search')).toBe(false);
  expect(screen.get('list-0')).toBe(home);
  expect(await screen.back()).toBe(false); // leaves the app
});

test('an opened screen ends the focus below it, so that Home\'s search doesn\'t keep the keyboard', async () => {
  await launch();
  await screen.press('home-search');
  await screen.press('tile-today');
  const ending = root!.container.queryAll(i => Array.isArray(i.props.modifiers) && i.props.modifiers.some((m: any) => m.$type === 'endFocusBelow'));
  expect(ending).toHaveLength(1);
  expect(ending[0].queryAll(i => i.type === 'TextView').length).toBeGreaterThan(0);
  // The search is still open, and Back closes the screen over it first.
  expect(await screen.back()).toBe(true);
  expect([isOpen(), screen.has('home-search-field')]).toEqual([false, true]);
});

test('the arrow in the bar goes back too', async () => {
  await openList();
  await screen.press('screen-back');
  expect(isOpen()).toBe(false);
});

test('Back closes a sheet, then search, then the list', async () => {
  await openList();
  await screen.press('open-search');
  await screen.press('open-sheet');
  const state = () => [screen.all('Sheet').length > 0, screen.has('list-search-field'), isOpen()];
  expect(state()).toEqual([true, true, true]);
  await screen.back();
  expect(state()).toEqual([false, true, true]);
  await screen.back();
  expect(state()).toEqual([false, false, true]);
  await screen.back();
  expect(state()).toEqual([false, false, false]);
});

test('a sheet with changes asks first: Back closes the question, Discard the sheet', async () => {
  await openList();
  await screen.press('open-sheet');
  await screen.press('edit');
  await screen.back();
  expect(screen.texts()).toContain('Discard changes?');
  await screen.back();
  expect(screen.texts()).not.toContain('Discard changes?');
  expect(screen.all('Sheet')).toHaveLength(1);
  await screen.leaveSheet('swipe');
  await screen.press('details-discard');
  expect(screen.all('Sheet')).toEqual([]);
  expect(isOpen()).toBe(true);
});

test('a list that no longer exists shows Home', async () => {
  await openList();
  await screen.back();
  await wait(SLIDE);
  // The row's tap is on its way while the list goes, as when a sync deletes it.
  const open = screen.modifier('list-0', 'clickable') as { eventListener(): void };
  await act(async () => {
    const [id] = [...workspace.store.getState().tables.lists.keys()];
    workspace.store.transact(tx => { tx.remove('lists', id); });
    open.eventListener();
  });
  await wait();
  expect(isOpen()).toBe(false);
  expect(screen.has('open-search')).toBe(false);
  expect(screen.has('tile-today')).toBe(true);
  expect(await screen.back()).toBe(false);
});

test('a smart list opens over Home, and Back returns from it', async () => {
  await launch();
  await screen.press('tile-today');
  expect(screen.get('list-heading').props.text).toBe('Today');
  expect(screen.texts()).toContain('No Reminders');
  expect(await screen.back()).toBe(true);
  expect(isOpen()).toBe(false);
});
