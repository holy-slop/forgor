import { act } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../../__tests__/helpers/androidTree';
import { createDemoAdapter } from '../../../data/backends/demo';
import { MemoryDeckServer } from '../../../data/deck/memoryServer';
import { MemoryListCollections } from '../../../data/demo/collections';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { makeWorkspace, type WorkspaceSeed } from '../../../data/store/__tests__/fixtures';
import type { Workspace } from '../../../data/workspace';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { accountSourceOf, boardsSourceOf } from '../../sources';
import { HomeScreen } from '../HomeScreen';

/** Home in Compose over a real workspace: what `HomeScreen.android.test.tsx` can't see with its mocked data. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let workspace: Workspace;

async function show(seed: WorkspaceSeed) {
  ({ workspace } = await makeWorkspace(seed));
  root = createRoot();
  screen = androidTree(root);
  const services = { account: accountSourceOf(workspace), boards: boardsSourceOf(workspace), meta: workspace.meta };
  await act(async () => root.render(withWorkspace(workspace, <HomeScreen services={services} navigate={() => {}} active />)));
  await act(async () => {});
}
afterEach(() => act(async () => root.unmount()));

const list = () => screen.all('ReorderableList')[0].props;
/** My Lists from top to bottom; a list in a group is indented. */
const names = () => list().data.flatMap((item: any) => item.kind !== 'list' ? []
  : item.row.kind === 'group' ? [item.row.group.name] : [(item.row.parent ? '  ' : '') + item.row.list.name]);

test('a list is dragged past a group with its lists, and back', async () => {
  await show({ lists: [{ name: 'Work' }, { name: 'Garden' }, { name: 'Play' }] });
  await screen.press('home-menu');
  await screen.press('new-group');
  await screen.type('settings-name', 'Home');
  await screen.press('include-1');
  await screen.press('settings-save');
  await screen.press('home-menu');
  await screen.press('home-edit-start');
  /** Puts it before the row at `to`, both counted within My Lists. */
  const drag = (name: string, to: number) => act(async () => {
    const first = list().data.findIndex((item: any) => item.kind === 'list');
    list().onMove(first + names().indexOf(name), first + to);
  });
  expect(names()).toEqual(['Work', 'Play', 'Home', '  Garden']);
  await drag('Work', 4);
  expect(names()).toEqual(['Play', 'Home', '  Garden', 'Work']);
  await drag('Work', 1);
  expect(names()).toEqual(['Play', 'Work', 'Home', '  Garden']);
  await drag('Home', 0);
  expect(names()).toEqual(['Home', '  Garden', 'Play', 'Work']);
});

test('without lists and boards it says how to make them, until there are some', async () => {
  await show({});
  expect(screen.texts()).toEqual(expect.arrayContaining(['No lists', 'No boards']));
  expect(screen.texts()).not.toContain('My Tags');
  await screen.press('home-menu');
  await screen.press('new-group');
  // The screen's title, and the group's heading, which says what a group is for.
  expect(screen.texts().filter(text => text === 'Lists')).toHaveLength(2);
  await screen.press('settings-cancel');
  await screen.press('home-menu');
  await screen.press('new-list');
  await screen.type('settings-name', 'Garden');
  await screen.press('settings-save');
  expect(screen.texts()).not.toContain('No lists');
  expect(screen.texts()).toEqual(expect.arrayContaining(['Garden', 'No boards']));
});

test.each(['list', 'board', 'group'] as const)('two taps on Done make one %s', async (kind) => {
  await show({});
  await screen.press('home-menu');
  await screen.press('new-' + kind);
  await screen.type('settings-name', 'Garden');
  const done = screen.get('settings-save').props.onButtonPressed;
  // Both before anything is drawn again, and one while the sheet closes.
  await act(async () => { done({ nativeEvent: {} }); done({ nativeEvent: {} }); });
  await act(async () => done({ nativeEvent: {} }));
  const { lists, boards } = workspace.store.getState().tables;
  const made = { list: lists.size, board: boards.size, group: (await workspace.meta.getGroups()).length };
  expect(made).toEqual({ list: 0, board: 0, group: 0, [kind]: 1 });
  expect(screen.has('settings-name')).toBe(false);
});

describe('the Location of a new list or board', () => {
  function adapter(parts: { deck?: boolean } = {}) {
    const todos = new MemoryTodoStore('memory://demo/work/');
    const lists = new MemoryListCollections([], (url) => todos.addList(url), (url) => todos.removeList(url));
    return createDemoAdapter({ lists, todos, deck: parts.deck === false ? undefined : new MemoryDeckServer() });
  }
  async function open(kind: 'list' | 'board' | 'group' | 'smart') {
    await screen.press('home-menu');
    await screen.press('new-' + kind);
  }
  async function choose(id: 'device' | 'demo') {
    await screen.press('location-row');
    await screen.press('location-option-' + id);
  }
  const rowsOf = (kind: 'list' | 'board') => [...workspace.store.getState().tables[kind === 'list' ? 'lists' : 'boards'].values()];
  afterEach(() => act(async () => workspace.disconnect()));

  test.each(['list', 'board'] as const)('the account is preselected, and the device needs no question (%s)', async (kind) => {
    await show({});
    await act(async () => workspace.connect(adapter()));
    await open(kind);
    expect(screen.texts('location-row')).toEqual(expect.arrayContaining(['Location', 'Demo Server']));
    await screen.type('settings-name', 'Synced');
    await screen.press('settings-save');
    expect(rowsOf(kind).map(row => row.sync?.backend)).toEqual(['demo']);

    await open(kind);
    await screen.type('settings-name', 'Here');
    await choose('device');
    expect(screen.texts('location-row')).toContain('On This Device');
    expect(screen.has('location-confirm')).toBe(false);
    expect(rowsOf(kind)).toHaveLength(1);
    await screen.press('settings-save');
    expect(screen.has('settings-name')).toBe(false);
    expect(rowsOf(kind).map(row => row.sync?.backend)).toEqual(['demo', undefined]);

    // Not remembered.
    await open(kind);
    expect(screen.texts('location-row')).toContain('Demo Server');
  });

  test('another Location is a change: closing the sheet asks, Cancel doesn’t, and nothing is made', async () => {
    await show({});
    await act(async () => workspace.connect(adapter()));
    await open('list');
    await choose('device');
    await screen.leaveSheet('swipe');
    expect(screen.has('settings-cancel-discard')).toBe(true);
    await screen.press('settings-cancel-keep');
    expect(screen.texts('location-row')).toContain('On This Device');
    // Back at what it opened with, there is nothing to ask about.
    await choose('demo');
    await screen.leaveSheet('swipe');
    expect(screen.has('settings-name')).toBe(false);
    await open('list');
    await choose('device');
    await screen.press('settings-cancel');
    expect(screen.has('settings-name')).toBe(false);
    expect(rowsOf('list')).toEqual([]);
  });

  test('tapping the preselected place chooses it, without being a change', async () => {
    await show({});
    await act(async () => workspace.connect(adapter()));
    await open('list');
    await choose('demo');
    await screen.leaveSheet('swipe');
    expect(screen.has('settings-name')).toBe(false);

    await open('list');
    await screen.type('settings-name', 'Trip');
    await choose('demo');
    await act(async () => workspace.disconnect());
    await act(async () => workspace.connect({ ...adapter(), id: 'other', label: 'Other' }));
    expect(screen.texts('location-row')).toContain('On This Device');
    await screen.press('settings-save');
    expect(rowsOf('list').map(row => row.sync)).toEqual([undefined]);
  });

  test.each(['preselected', 'chosen'])('the server loses Deck while New Board is open: the name stays, and Done makes it on the device (%s)', async (how) => {
    await show({});
    await act(async () => workspace.connect(adapter()));
    await open('board');
    await screen.type('settings-name', 'Trip');
    if (how === 'chosen') await choose('demo');
    await act(async () => workspace.disconnect());
    await act(async () => workspace.connect(adapter({ deck: false })));
    expect(screen.has('location-row')).toBe(false);
    await screen.press('settings-save');
    expect(rowsOf('board')).toEqual([{ data: expect.objectContaining({ title: 'Trip' }) }]);
  });

  test('no row without an account, without Deck for boards, for groups and for smart lists', async () => {
    await show({});
    await open('list');
    expect(screen.has('location-row')).toBe(false);
    await screen.press('settings-cancel');
    await act(async () => workspace.connect(adapter({ deck: false })));
    for (const kind of ['board', 'group', 'smart'] as const) {
      await open(kind);
      expect(screen.has('settings-name')).toBe(true);
      expect(screen.has('location-row')).toBe(false);
      await screen.press('settings-cancel');
    }
    await open('list');
    expect(screen.has('location-row')).toBe(true);
  });

  test.each(['list', 'board'] as const)('the account goes while the sheet is open: the name stays, and Done makes it on the device (%s)', async (kind) => {
    await show({});
    await act(async () => workspace.connect(adapter()));
    await open(kind);
    await screen.type('settings-name', 'Trip');
    await act(async () => workspace.disconnect());
    expect(screen.has('location-row')).toBe(false);
    await screen.press('settings-save');
    expect(rowsOf(kind)).toEqual([{ data: expect.objectContaining({ [kind === 'list' ? 'name' : 'title']: 'Trip' }) }]);
  });
});
