import { act } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from './helpers/androidTree';
import { LocalMeta, MemoryKeyValueStore } from '../data/local';
import { makeWorkspace } from '../data/store/__tests__/fixtures';
import { MemorySyncStore } from '../data/sync/store';
import { Workspace } from '../data/workspace';
import { Root, type AccountPlatform } from '../Root';

/** The whole app: Sync Issues waits for every editor, then opens by itself (docs/behaviour-rules.md, "The editor gate"). */

jest.mock('expo', () => jest.requireActual('./helpers/androidTree').mockExpo());
jest.mock('../../modules/forgor-compose');
jest.mock('@expo/ui/jetpack-compose', () => jest.requireActual('./helpers/androidTree').mockNativeTexts());
jest.mock('../platform/legacyData', () => ({ removeLegacyData: jest.fn() }));
jest.mock('../platform/syncStore', () => ({ openSyncStore: jest.fn() }));
jest.mock('../platform/localMeta', () => ({ createDeviceMeta: jest.fn() }));
jest.mock('../platform/connectivity', () => ({
  networkConnectivity: () => ({ online: undefined, subscribe: () => () => {}, dispose: () => {} }),
}));
jest.mock('../platform/appState', () => ({ onForeground: () => () => {}, onBackground: () => () => {} }));
jest.mock('../platform/accountStorage', () => ({ loadStoredAccount: jest.fn(), storeAccount: jest.fn(), forgetAccount: jest.fn() }));
jest.mock('../features/auth/browserLogin', () => ({ browserLogin: jest.fn() }));

/** The browser never comes back. */
const account: AccountPlatform = {
  storage: { load: async () => null, store: async () => {}, forget: async () => {} },
  login: (_server, lifetime) => new Promise((_, reject) => lifetime?.addEventListener('abort', () => reject(new Error('cancelled')))),
  revoke: async () => {}, makeAdapter: async () => { throw new Error('no server in tests'); },
};

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let workspace: Workspace;
const wait = (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

beforeEach(async () => {
  const records = new MemorySyncStore();
  const seeded = await makeWorkspace({
    lists: [{ name: 'Garden', tasks: [{ title: 'Weed', tags: ['errand'], due: '2026-01-01' }] }],
    boards: [{ title: 'Plans', labels: [{ title: 'errand', color: '#007AFF' }], columns: [{ title: 'To do', cards: [{ title: 'Draft' }] }] }],
  }, { records });
  await seeded.workspace.persisted();
  seeded.workspace.dispose();
  const start = jest.spyOn(Workspace.prototype, 'start');
  root = createRoot();
  screen = androidTree(root);
  const device = () => ({ records, meta: new LocalMeta(new MemoryKeyValueStore()) });
  await act(async () => root.render(<Root device={device} clearLegacy={async () => {}} account={account} />));
  await wait();
  workspace = start.mock.contexts.at(-1) as Workspace;
  start.mockRestore();
});
afterEach(async () => {
  await act(async () => root.unmount());
  await wait();
});

const pressFirst = async (prefix: string) => {
  const id = screen.testIDs().find(testID => testID.startsWith(prefix));
  if (!id) throw new Error(`no ${prefix}… among ${screen.testIDs().join(', ')}`);
  await screen.press(id);
  await wait();
};
const press = async (...taps: string[]) => { for (const id of taps) await pressFirst(id); };
const editTitle = async (title: string) => {
  await pressFirst(title);
  const [field] = screen.all('TitleField');
  if (!field) throw new Error(`no title field among ${screen.testIDs().join(', ')}`);
  const { move, line, uid, onTitle } = field.props;
  await act(async () => onTitle({ n: 1, move, line, kind: 'focus', row: uid, text: '', to: null }));
};
const clash = (key: string) => act(() => workspace.conflicts.record({
  id: key, owner: { kind: 'collections' }, kind: 'containerGone', object: { type: 'list', key, title: key, where: 'Lists' },
  options: [{ id: 'discard', label: 'Discard' }],
}));
const isShown = () => screen.has('conflict-later');

const EDITORS: [string, () => Promise<unknown>][] = [
  ['a reminder\'s title', async () => { await press('list-0'); await editTitle('title-'); }],
  ['a search in a list', () => press('list-0', 'list-search')],
  ['a reminder\'s details', () => press('list-0', 'title-', 'info-')],
  ['List Settings', () => press('list-0', 'more-menu', 'list-settings')],
  ['a title in Today', async () => { await press('tile-today', 'more-menu', 'smart-edit-titles'); await editTitle('title-'); }],
  ['a card\'s title', async () => { await press('deck-'); await editTitle('card-title-'); }],
  ['a search on a board', () => press('deck-', 'board-search')],
  ['a card\'s details', () => press('deck-', 'card-title-', 'card-info-')],
  ['Board Settings', () => press('deck-', 'board-menu', 'board-settings')],
  ['text in Home\'s search', async () => { await press('home-search'); await screen.type('home-search-field', 'We'); }],
  ['New List', () => press('home-menu', 'new-list')],
  ['New Smart List', () => press('home-menu', 'new-smart')],
  ['the Nextcloud sheet', () => press('home-menu', 'home-account')],
  ['a sign-in that waits for the browser', async () => {
    await press('home-menu', 'home-account');
    screen.nativeText('account-server').value = 'cloud.example.com';
    await press('account-sign-in');
    expect(screen.has('account-waiting')).toBe(true);
  }],
];

test.each(EDITORS)('Sync Issues waits for %s, then opens; after Later it stays closed', async (_name, edit) => {
  await edit();
  await clash('First');
  await wait();
  expect(isShown()).toBe(false);
  for (let i = 0; i < 4 && !isShown(); i++) {
    if (screen.has('account-stop')) await screen.press('account-stop');
    else if (!await screen.back()) break;
    await wait(20);
  }
  expect(isShown()).toBe(true);
  await screen.press('conflict-later');
  await wait(20);
  expect(isShown()).toBe(false);
});

test('it opens at once over a screen where nothing is edited, also with Home\'s search open but empty', async () => {
  await screen.press('home-search');
  await clash('First');
  await wait();
  expect(isShown()).toBe(true);
});

test('Resolve Issues opens it again, and Back closes it before anything else', async () => {
  await screen.press('list-0');
  await wait();
  await clash('First');
  await wait();
  expect(await screen.back()).toBe(true);
  expect([isShown(), screen.has('more-menu')]).toEqual([false, true]);
  await screen.back();
  await wait(400);
  expect(isShown()).toBe(false);
  await press('home-menu', 'home-resolve-conflicts');
  expect(isShown()).toBe(true);
});
