import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { act } from 'react';
import { createRoot } from 'test-renderer';

import { checkColors, isColorName, isNativeColor } from './helpers/nativeColors';
import { androidTree } from './helpers/androidTree';
import { LocalMeta, MemoryKeyValueStore } from '../data/local';
import { mapLabel } from '../data/deck/raw';
import { MemorySyncStore } from '../data/sync/store';
import { makeWorkspace } from '../data/store/__tests__/fixtures';
import { listColor } from '../ui/shownColor';
import { Root, type AccountPlatform } from '../Root';

/**
 * Colours come from the server as they are, and on Android one that Expo can't read ends the app, at
 * every launch if Home shows it. Every screen that shows a list's, board's or tag's colour, from the stored
 * rows down to the native views, whose mocks throw as the real ones do (`nativeColors.ts`).
 */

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

const ODD = ['', null, 'abc', '#abc', '12345', 'red', 'FF0000FF', undefined, '#', '0082c9'];

const signedOut: AccountPlatform = {
  storage: { load: async () => null, store: async () => {}, forget: async () => {} },
  login: async () => { throw new Error('no login in tests'); }, revoke: async () => {},
  makeAdapter: async () => { throw new Error('no server in tests'); },
};

let root: ReturnType<typeof createRoot> | undefined;
let screen: ReturnType<typeof androidTree>;
const wait = (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  await wait();
});

/** The app with one list, board and tag, all of this colour, as a device has them stored. */
async function launch(color: unknown) {
  const records = new MemorySyncStore();
  const { workspace, ids } = await makeWorkspace({
    lists: [{ name: 'Garden', tasks: [{ title: 'Weed', tags: ['errand'], due: '2026-01-01' }] }],
    boards: [{
      title: 'Plans', labels: [{ title: 'errand', color: '#007AFF' }],
      columns: [{ title: 'To do', cards: [{ title: 'Draft', due: '2026-01-01T09:00:00+00:00' }] }],
    }],
  }, { records });
  workspace.store.transact(tx => {
    for (const [table, name] of [['lists', 'Garden'], ['boards', 'Plans'], ['labels', 'errand']] as const) {
      tx.put(table, ids[name], { ...tx.get(table, ids[name])!.data, color } as never);
    }
    tx.put('cards', ids.Draft, { ...tx.get('cards', ids.Draft)!.data, labelIds: [ids.errand] });
  });
  await workspace.persisted();
  workspace.dispose();
  root = createRoot();
  screen = androidTree(root);
  const device = () => ({ records, meta: new LocalMeta(new MemoryKeyValueStore()) });
  await act(async () => root!.render(<Root device={device} clearLegacy={async () => {}} account={signedOut} />));
  await wait();
  return ids;
}
const pressFirst = (prefix: string) => {
  const id = screen.testIDs().find(testID => testID.startsWith(prefix));
  if (!id) throw new Error(`no ${prefix}… among ${screen.testIDs().join(', ')}`);
  return screen.press(id);
};

describe.each(ODD.map(color => [JSON.stringify(color) ?? 'undefined', color]))('a list, board and tag with the colour %s', (_, color) => {
  test('Home, also in Edit, with the settings of each', async () => {
    const ids = await launch(color);
    expect(screen.texts()).toEqual(expect.arrayContaining(['Garden', 'Plans', 'errand']));
    await screen.press('home-menu');
    await screen.press('home-edit-start');
    for (const [row, cancel] of [['list-0', 'settings-cancel'], ['deck-' + ids.Plans, 'settings-cancel'], ['tag-0', 'tag-cancel']]) {
      await screen.press('settings-' + row);
      await screen.press(cancel);
      await wait();
    }
  });

  test('a list, its reminder’s details and a smart screen', async () => {
    await launch(color);
    await screen.press('list-0');
    await wait();
    expect(screen.texts()).toContain('Weed');
    await pressFirst('title-');
    await pressFirst('info-');
    await wait();
    expect(screen.has('details-title')).toBe(true);
  });

  test.each(['tile-today', 'tile-all', 'tag-0'])('the results of %s', async tile => {
    await launch(color);
    await screen.press(tile);
    await wait();
    expect(screen.texts()).toContain('Weed');
  });

  test('a board as list and columns, its settings with a tag’s, and a card’s details', async () => {
    const ids = await launch(color);
    await screen.press('deck-' + ids.Plans);
    await wait();
    expect(screen.texts()).toContain('Draft');
    await screen.press('view-switch');
    await screen.press('board-menu');
    await screen.press('board-settings');
    await screen.press('edit-label-' + ids.errand);
    expect(screen.testIDs().filter(id => id.endsWith('-swatch-Red'))).toHaveLength(1);
    await screen.back();
    await screen.back();
    await wait();
    await pressFirst('card-title-');
    await pressFirst('card-info-');
    await wait();
    expect(screen.has('card-title')).toBe(true);
    expect(screen.texts()).toContain('errand');
  });
});

test('a colour that can be read is shown, whatever its spelling', () => {
  expect(['0082c9', '#0082C9', '0082c9ff', '#abc', 'red', null].map(listColor)).toEqual(['#0082C9', '#0082C9', '#0082C9', '#AABBCC', '#007AFF', '#007AFF']);
});

test('a label the server gives without a colour has an empty one', () => {
  expect(mapLabel({ id: 1, title: 'errand', color: null } as never).color).toBe('');
  expect(mapLabel({ id: 1, title: 'errand' } as never).color).toBe('');
});

describe('the check itself', () => {
  test.each(['#abc', '#0082C9', '#0082C980', 'red', 'transparent', 'rgba(1, 2, 3, 0.5)', 'rgb(10% 20% 30% / 40%)', 'hsl(120, 50%, 50%)', 'hwb(120 10% 20%)', 0, null, undefined])('%s is a colour', value => {
    expect(isNativeColor(value)).toBe(true);
  });
  test.each(['', '#', 'abc', '12345', '#12345', '0082C9', 'reddish', 'rgb(1, 2)', 'rgb(1 2, 3)', 'rgb(1, 2, 3, )', 'hsl(120, 50, 50)', 'hsl(120deg 50% 50%)', 'hwb(1, 2%, 3%)', true])('%j is none', value => {
    expect(isNativeColor(value)).toBe(false);
  });

  test('it looks into modifiers and records', () => {
    expect(() => checkColors('Box', { modifiers: [{ $type: 'background', color: '#' }] })).toThrow('Box.modifiers.0.color');
    expect(() => checkColors('Field', { colors: { cursorColor: '12345' } })).toThrow('Field.colors.cursorColor');
    expect(() => checkColors('Box', { modifiers: [{ $type: 'background', color: 'red' }], children: { color: '#' } })).not.toThrow();
  });

  test('it knows every colour the native views and modifiers declare', () => {
    const sources = [join(dirname(require.resolve('@expo/ui/package.json')), 'android/src/main'), join(__dirname, '../../modules/forgor-compose/android/src/main')];
    const names = sources.flatMap(folder => (readdirSync(folder, { recursive: true }) as string[]).filter(file => file.endsWith('.kt'))
      .flatMap(file => [...readFileSync(join(folder, file), 'utf8').matchAll(/va[lr] (\w+): *(?:MutableState<)?(?:android\.graphics\.|Graphics|Android)?Color\b/g)].map(m => m[1])));
    expect(new Set(names).size).toBeGreaterThan(50);
    expect(names.filter(name => !isColorName(name))).toEqual([]);
  });
});
