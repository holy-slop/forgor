import { act } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../../__tests__/helpers/androidTree';
import type { AccountConnection } from '../../../data/account/connection';
import type { DemoFaults } from '../../../data/demo';
import { makeWorkspace, type WorkspaceSeed } from '../../../data/store/__tests__/fixtures';
import { NEXT_NOTICE_DELAY_MS } from '../../../ui/components/NoticeAlert';
import { editingActivity } from '../../../ui/editingActivity';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { accountSourceOf, boardsSourceOf } from '../../sources';
import { HomeScreen } from '../HomeScreen';
import type { HomeScreenProps } from '../useHomeScreen';

/** Home in Compose: the ⋮ menu, Edit mode, the rows, search and the settings sheets. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');

const mockGroup = { id: 'g', name: 'Home', listIds: ['shared'] };
const mockRows = [
  { kind: 'list', key: 'list:work', count: 2, list: { id: 'work', name: 'Work', color: '#FF3B30' } },
  { kind: 'group', key: 'group:g', count: 3, group: mockGroup },
  { kind: 'list', key: 'list:shared', count: 3, parent: 'g', list: { id: 'shared', name: 'Shared', readOnly: true } },
  { kind: 'list', key: 'list:play', count: 0, list: { id: 'play', name: 'Play', icon: 'star.fill' } },
];
const mockHome = {
  move: jest.fn<string | undefined, [number[], number]>(() => undefined),
  save: jest.fn<Promise<string | undefined>, unknown[]>(async () => undefined),
  remove: jest.fn<Promise<string | undefined>, unknown[]>(async () => undefined),
  editTag: jest.fn(async () => undefined),
  refresh: jest.fn(async () => undefined),
};
jest.mock('../useHome', () => ({
  useHome: () => ({
    ...mockHome, rows: mockRows, lists: mockRows.flatMap(r => r.list ?? []), tasks: [],
    home: {
      rows: mockRows, counts: { today: 1, scheduled: 2, all: 5, completed: 4 }, tags: [{ tag: 'errand', count: 1 }],
      smart: [{ id: 's', name: 'Soon', icon: 'calendar', color: '#34C759', count: 7 }],
    },
  }),
}));

const BOARDS: WorkspaceSeed['boards'] = [{ title: 'Launch', columns: [{ title: 'To do' }] }];

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let ids: Record<string, string>;
const navigate = jest.fn();

async function show(props: Partial<HomeScreenProps> = {}) {
  const seeded = await makeWorkspace({ boards: BOARDS, lists: [{ name: 'Shop', tasks: [{ uid: 'milk', title: 'Oat milk' }, { uid: 'soap', title: 'Soap' }] }] });
  ids = seeded.ids;
  root = createRoot();
  screen = androidTree(root);
  await act(async () => root.render(withWorkspace(seeded.workspace, (
    <HomeScreen services={{ boards: boardsSourceOf(seeded.workspace), account: accountSourceOf(seeded.workspace), meta: seeded.workspace.meta }}
      navigate={navigate} active {...props} />
  ))));
}
afterEach(async () => {
  await act(async () => root.unmount());
  jest.clearAllMocks();
});

const menu = () => screen.all('DropdownMenuItemView').map(i => i.props.modifiers.find((m: any) => m.$type === 'testID').testID);
const texts = () => screen.all('DropdownMenuItemView').map(i => i.queryAll((t: any) => t.type === 'TextView')[0].props.text);

const connection = () => ({
  renew: jest.fn(async () => undefined), subscribe: () => () => {}, state: { kind: 'none' }, useDemo: jest.fn(async () => undefined),
}) as unknown as AccountConnection;

function faults(): DemoFaults {
  return {
    online: true, setOnline: jest.fn(), subscribe: () => () => {}, failNextMove: jest.fn(), addUnseen: jest.fn(), hideList: jest.fn(),
    lists: () => [{ id: 'a', name: 'Reminders' }],
  };
}

describe('the ⋮ menu', () => {
  const NEW = ['new-list', 'new-group', 'new-board', 'new-smart'];

  test('TalkBack reads nothing twice, also in Edit mode', async () => {
    await show();
    expect(screen.saidTwice()).toEqual([]);
    expect(screen.saidNowhere()).toEqual([]);
    await screen.press('home-menu');
    await screen.press('home-edit-start');
    expect(screen.saidTwice()).toEqual([]);
    expect(screen.saidNowhere()).toEqual([]);
  });

  test('plain: New List, Group, Board and Smart List, then Edit', async () => {
    await show();
    expect(menu()).toEqual([...NEW, 'home-edit-start']);
    expect(texts()).toEqual(['New List', 'New Group', 'New Board', 'New Smart List', 'Edit']);
  });

  test('with an account: Nextcloud… at the end', async () => {
    await show({ nextcloud: { connection: connection(), expired: false } });
    expect(menu()).toEqual([...NEW, 'home-edit-start', 'home-account']);
    expect(texts().at(-1)).toBe('Nextcloud…');
  });

  test('with sync issues: Resolve Issues (N) opens them', async () => {
    const issues = { count: 2, open: jest.fn() };
    await show({ issues });
    expect(menu()).toEqual([...NEW, 'home-resolve-conflicts', 'home-edit-start']);
    expect(texts()[4]).toBe('Resolve Issues (2)');
    expect(screen.spoken('home-resolve-conflicts')).toBe('Resolve 2 issues');
    await screen.press('home-menu');
    await screen.press('home-resolve-conflicts');
    expect(issues.open).toHaveBeenCalledTimes(1);
  });

  test('with the sign-in expired: Sign In Again… runs renew in the account sheet, which can cancel it', async () => {
    const account = { ...connection(), state: { kind: 'nextcloud', loginName: 'demo', server: 'https://cloud.example' } } as unknown as AccountConnection;
    jest.mocked(account.renew).mockImplementation(() => new Promise(() => {}));
    await show({ nextcloud: { connection: account, expired: true } });
    expect(menu()).toEqual([...NEW, 'home-sign-in-again', 'home-edit-start', 'home-account']);
    await screen.press('home-menu');
    await screen.press('home-sign-in-again');
    expect(account.renew).toHaveBeenCalledTimes(1);
    expect(screen.has('account-waiting')).toBe(true);
    await screen.press('account-cancel');
    expect(jest.mocked(account.renew).mock.calls[0][0]!.aborted).toBe(true);
    // Opened from Nextcloud… it starts nothing.
    await screen.press('account-done');
    await screen.press('account-stop');
    await screen.press('home-menu');
    await screen.press('home-account');
    expect(screen.has('account-sign-out')).toBe(true);
    expect(account.renew).toHaveBeenCalledTimes(1);
  });

  test('with the demo: its submenu takes the place of the items and goes back', async () => {
    const demo = faults();
    await show({ faults: demo });
    expect(menu()).toEqual([...NEW, 'home-edit-start', 'demo-menu']);
    await screen.press('home-menu');
    await screen.press('demo-menu');
    expect(menu()).toEqual(['demo-menu-back', 'demo-offline', 'demo-fail-move', 'demo-add-unseen', 'demo-hide-list']);
    await screen.press('demo-hide-list');
    expect(menu()).toEqual(['demo-hide-list-back', 'demo-hide-list-0']);
    await screen.press('demo-hide-list-0');
    expect(demo.hideList).toHaveBeenCalledWith('a');
    // Chosen: the menu is closed, and opens at its start again.
    expect(screen.all('DropdownMenuView')[0].props.expanded).toBe(false);
    await screen.press('home-menu');
    expect(menu()).toEqual([...NEW, 'home-edit-start', 'demo-menu']);
  });
});

describe('the rows', () => {
  test('tiles, lists, boards and tags open; a group folds', async () => {
    await show();
    await screen.press('tile-today');
    await screen.press('list-0');
    await screen.press('custom-0');
    await screen.press('deck-' + ids.Launch);
    await screen.press('tag-0');
    expect(navigate.mock.calls).toEqual([['smart:Today'], ['tasks:work'], ['custom:s'], ['deck:' + ids.Launch], ['tag:errand']]);

    expect(screen.modifier('group-1', 'spoken')).toMatchObject({ state: 'Expanded' });
    await screen.press('group-1');
    expect(screen.modifier('group-1', 'spoken')).toMatchObject({ state: 'Collapsed' });
    expect(screen.testIDs().filter(id => id.startsWith('list-'))).toEqual(['list-0', 'list-2']);
    expect(screen.texts('list-2')).toContain('Play');
  });

  test('keys are unique and only the lists and groups have a section to move in, while editing', async () => {
    await show();
    const list = () => screen.all('ReorderableList')[0].props;
    const { data, keyExtractor } = list();
    expect(new Set(data.map(keyExtractor)).size).toBe(data.length);
    expect(list().onMove).toBeUndefined();
    await screen.press('home-menu');
    await screen.press('home-edit-start');
    const movable = list().data.filter((row: any) => list().sectionOf(row) !== undefined);
    expect(movable.map(list().keyExtractor)).toEqual(mockRows.map(r => r.key));
    // The read-only list is among them, so that others can move past it, but stays itself.
    expect(movable.map(list().isDraggable)).toEqual([true, true, false, true]);
  });

  test('a drop counts from the first list; a refused one shows why', async () => {
    await show();
    await screen.press('home-menu');
    await screen.press('home-edit-start');
    const { data, keyExtractor, onMove } = screen.all('ReorderableList')[0].props;
    const first = data.findIndex((row: any) => keyExtractor(row) === 'list:work');
    await act(async () => onMove(first, first + 2));
    expect(mockHome.move).toHaveBeenCalledWith([0], 2);
    expect(screen.has('notice-ok')).toBe(false);
    mockHome.move.mockReturnValueOnce('Shared is read-only');
    await act(async () => onMove(first + 3, first));
    expect(mockHome.move).toHaveBeenLastCalledWith([3], 0);
    expect(screen.texts()).toContain('Shared is read-only');
    await screen.press('notice-ok');
    expect(screen.has('notice-ok')).toBe(false);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, NEXT_NOTICE_DELAY_MS)); });
  });
});

describe('Edit mode', () => {
  test('only lists and groups that are not read-only have a Delete swipe, which asks first', async () => {
    await show();
    expect(screen.all('SwipeAction')).toEqual([]);
    await screen.press('home-menu');
    await screen.press('home-edit-start');
    expect(screen.all('SwipeAction').map(a => a.props.testID)).toEqual(['delete-list-0', 'delete-group-1', 'delete-list-3']);
    expect(screen.all('SwipeAction')[0].props.accessibilityLabel).toBe('Delete Work');
    await screen.press('delete-list-0');
    expect(screen.texts()).toEqual(expect.arrayContaining(['Delete List?', 'All reminders in this list will be deleted.']));
    await screen.press('cancel-delete');
    expect(mockHome.remove).not.toHaveBeenCalled();
    await screen.press('delete-group-1');
    expect(screen.texts('confirm-delete')).toEqual(['Delete Group']);
    await screen.press('confirm-delete');
    expect(mockHome.remove).toHaveBeenCalledWith({ kind: 'Group', item: mockGroup });
  });

  test('rows and gears open the settings; a read-only list does neither; Done and Back end it', async () => {
    await show();
    await screen.press('home-menu');
    await screen.press('home-edit-start');
    expect(screen.has('home-menu')).toBe(false);
    expect(screen.isEnabled('list-2')).toBe(false);
    expect(screen.isEnabled('settings-list-2')).toBe(false);
    await screen.press('settings-list-0');
    expect(screen.texts()).toContain('List Settings');
    expect(await screen.back()).toBe(true); // the sheet
    expect(screen.all('Sheet')).toEqual([]);
    await screen.press('tag-0');
    expect(screen.texts()).toContain('Tag Settings');
    await screen.press('tag-cancel');
    await screen.press('home-edit-done');
    expect(screen.has('home-menu')).toBe(true);
    await screen.press('home-menu');
    await screen.press('home-edit-start');
    expect(await screen.back()).toBe(true); // Edit mode
    expect(screen.has('home-menu')).toBe(true);
    expect(await screen.back()).toBe(false); // leaves the app
  });
});

describe('the settings sheet', () => {
  test('without changes every way out closes it', async () => {
    await show();
    for (const leave of [() => screen.leaveSheet('swipe'), () => screen.leaveSheet('scrim'), () => screen.back(), () => screen.press('settings-cancel')]) {
      await screen.press('home-menu');
      await screen.press('new-list');
      expect(screen.texts()).toContain('New List');
      await leave();
      expect(screen.all('Sheet')).toEqual([]);
    }
  });

  test('with changes swiping, Back and the scrim ask, and Keep Editing keeps them', async () => {
    await show();
    await screen.press('home-menu');
    await screen.press('new-list');
    await screen.type('settings-name', 'Garden');
    for (const leave of [() => screen.leaveSheet('swipe'), () => screen.leaveSheet('scrim'), () => screen.back()]) {
      await leave();
      expect(screen.texts()).toContain('Discard changes?');
      await screen.press('settings-cancel-keep');
      expect(screen.all('Sheet')).toHaveLength(1);
    }
    await screen.press('settings-save');
    expect(mockHome.save).toHaveBeenCalledWith({ kind: 'List' }, expect.objectContaining({ name: 'Garden', icon: 'list.bullet' }));
    expect(screen.all('Sheet')).toEqual([]);

    await screen.press('home-menu');
    await screen.press('new-list');
    await screen.type('settings-name', 'Garden');
    await screen.leaveSheet('swipe');
    await screen.press('settings-cancel-discard');
    expect(screen.all('Sheet')).toEqual([]);
    expect(mockHome.save).toHaveBeenCalledTimes(1);
  });

  test('Cancel closes at once, as on iOS', async () => {
    await show();
    await screen.press('home-menu');
    await screen.press('new-list');
    await screen.type('settings-name', 'Garden');
    await screen.press('settings-cancel');
    expect(screen.all('Sheet')).toEqual([]);
  });

  test('a colour, an icon and a group\'s lists count as changes, and are saved', async () => {
    await show();
    await screen.press('home-menu');
    await screen.press('new-list');
    await screen.type('settings-name', 'Garden');
    await screen.press('color-Green');
    await screen.press('icon-leaf.fill');
    expect(screen.modifier('icon-leaf.fill', 'spoken')).toMatchObject({ selected: true });
    await screen.press('settings-save');
    expect(mockHome.save).toHaveBeenLastCalledWith({ kind: 'List' }, expect.objectContaining({ color: '#34C759', icon: 'leaf.fill' }));

    await screen.press('home-menu');
    await screen.press('new-group');
    await screen.press('include-0');
    await screen.leaveSheet('swipe');
    expect(screen.texts()).toContain('Discard changes?');
    await screen.press('settings-cancel-keep');
    await screen.type('settings-name', 'Both');
    await screen.press('settings-save');
    expect(mockHome.save).toHaveBeenLastCalledWith({ kind: 'Group' }, expect.objectContaining({ name: 'Both', listIds: ['work'] }));
  });

  test('any colour can be typed as a hex code', async () => {
    await show();
    await screen.press('home-menu');
    await screen.press('new-board');
    await screen.type('settings-name', 'Trip');
    await screen.press('settings-color');
    await screen.type('color-hex', '#12');
    expect(screen.isEnabled('color-ok')).toBe(false);
    await screen.type('color-hex', '12ab9f');
    await screen.press('color-ok');
    await screen.press('settings-save');
    expect(mockHome.save).toHaveBeenLastCalledWith({ kind: 'Board' }, expect.objectContaining({ color: '#12AB9F' }));
  });

  test('after a save that failed Done saves again, and only once while it runs', async () => {
    await show();
    await screen.press('home-menu');
    await screen.press('new-list');
    await screen.type('settings-name', 'Garden');
    mockHome.save.mockResolvedValueOnce('No room');
    await screen.press('settings-save');
    expect(screen.texts()).toContain('No room');
    let finish: (failure?: string) => void = () => {};
    mockHome.save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await screen.press('settings-save');
    await screen.press('settings-save');
    expect(mockHome.save).toHaveBeenCalledTimes(2);
    await act(async () => finish());
    expect(screen.has('settings-name')).toBe(false);
  });

  test('a save that fails keeps the sheet and says why', async () => {
    await show();
    mockHome.save.mockResolvedValueOnce('No room');
    await screen.press('home-menu');
    await screen.press('new-list');
    await screen.type('settings-name', 'Garden');
    await screen.press('settings-save');
    expect(screen.texts()).toContain('No room');
  });

  test('Delete List asks first', async () => {
    await show();
    await screen.press('home-menu');
    await screen.press('home-edit-start');
    await screen.press('list-0');
    await screen.press('settings-delete');
    expect(await screen.back()).toBe(true); // the question
    expect(mockHome.remove).not.toHaveBeenCalled();
    await screen.press('settings-delete');
    await screen.press('confirm-delete');
    expect(mockHome.remove).toHaveBeenCalledTimes(1);
    expect(screen.all('Sheet')).toEqual([]);
  });

  describe('while the server is asked what else a list holds', () => {
    let answer: (failure?: string) => void;
    const begin = async (row = 'list-0') => {
      mockHome.remove.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
      await show();
      await screen.press('home-menu');
      await screen.press('home-edit-start');
      if (row !== 'list-0') return;
      await screen.press(row);
      await screen.press('settings-delete');
      await screen.press('confirm-delete');
    };

    test('its settings say so, and nothing in them works or closes them', async () => {
      await begin();
      expect(screen.texts('settings-delete')).toEqual(['Checking…']);
      for (const id of ['settings-delete', 'settings-save', 'settings-cancel']) expect(screen.isEnabled(id)).toBe(false);
      await screen.leaveSheet('swipe');
      await screen.back();
      expect(screen.has('settings-name')).toBe(true);
      expect(screen.has('settings-cancel-discard')).toBe(false);
      await act(async () => answer());
      expect(screen.all('Sheet')).toEqual([]);
      expect(mockHome.remove).toHaveBeenCalledTimes(1);
    });

    test('a refusal shows there, and everything works again', async () => {
      await begin();
      await act(async () => answer('It holds events.'));
      expect(screen.texts()).toContain('It holds events.');
      expect(screen.texts('settings-delete')).toEqual(['Delete List']);
      for (const id of ['settings-delete', 'settings-save', 'settings-cancel']) expect(screen.isEnabled(id)).toBe(true);
      await screen.press('settings-cancel');
      expect(screen.all('Sheet')).toEqual([]);
    });

    test('a failure nobody expected unlocks them, too', async () => {
      await show();
      mockHome.remove.mockRejectedValueOnce(new Error('disk'));
      await screen.press('home-menu');
      await screen.press('home-edit-start');
      await screen.press('list-0');
      await screen.press('settings-delete');
      await screen.press('confirm-delete');
      expect(screen.texts()).toContain('Something went wrong.');
      expect(screen.texts('settings-delete')).toEqual(['Delete List']);
      for (const id of ['settings-delete', 'settings-save', 'settings-cancel']) expect(screen.isEnabled(id)).toBe(true);
    });

    test('deleted with a swipe, its row says so and does nothing meanwhile', async () => {
      await begin('swipe');
      await screen.press('delete-list-0');
      await screen.press('confirm-delete');
      expect(screen.texts('list-0')).toContain('Checking…');
      // The row's texts are silent in Edit mode, so its state says it.
      expect(screen.modifier('list-0', 'spoken')).toMatchObject({ state: 'Checking…' });
      expect(screen.isEnabled('list-0')).toBe(false);
      expect(screen.has('delete-list-0')).toBe(false);
      await act(async () => answer('It holds events.'));
      expect(screen.texts()).toContain('It holds events.');
      expect(screen.texts('list-0')).not.toContain('Checking…');
      expect(screen.isEnabled('list-0')).toBe(true);
    });
  });

  test('a save that ends once another page is open leaves that page alone, and its failure is told by itself', async () => {
    let finish: (failure?: string) => void = () => undefined;
    for (const failure of [undefined, 'No room']) {
      mockHome.save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      await show();
      await screen.press('home-menu');
      await screen.press('new-group');
      await screen.type('settings-name', 'Garden');
      await screen.press('settings-save');
      await screen.press('settings-cancel');
      await screen.press('home-menu');
      await screen.press('new-list');
      await act(async () => finish(failure));
      expect(screen.texts()).toContain('New List');
      expect(screen.texts('settings-name').join()).not.toContain('No room');
      if (failure) expect(screen.texts()).toEqual(expect.arrayContaining(['Reminders', 'No room']));
      if (!failure) await act(async () => root.unmount());
    }
  });

  test('renaming a tag asks first, naming what changes', async () => {
    await show();
    await screen.press('home-menu');
    await screen.press('home-edit-start');
    await screen.press('settings-tag-0');
    await screen.type('tag-name', 'shopping');
    await screen.press('tag-rename');
    await screen.press('tag-confirm');
    expect(mockHome.editTag).toHaveBeenCalledWith('errand', 'shopping');
  });
});

test('search opens from its pill, shows results while there is text, and Back leaves it', async () => {
  await show();
  await screen.press('home-search');
  // Sync Issues may still open by itself, until something is typed.
  expect(editingActivity.getSnapshot()).toBe(0);
  await screen.type('home-search-field', 'milk');
  expect(editingActivity.getSnapshot()).toBe(1);
  expect(screen.texts()).toEqual(expect.arrayContaining(['Shop', 'Oat milk']));
  expect(screen.texts()).not.toContain('Soap');
  expect(screen.has('tile-today')).toBe(false);
  const results = screen.get('results');
  await screen.type('home-search-field', 'zebra');
  expect(screen.get('results')).toBe(results);
  expect(screen.texts('empty-state')).toContain('No Results');
  await screen.press('home-search-clear');
  expect(screen.has('tile-today')).toBe(true);
  expect(await screen.back()).toBe(true);
  expect(screen.has('home-search-field')).toBe(false);
  expect(screen.has('home-menu')).toBe(true);
});

test('pulling down refreshes and shows it until that is done', async () => {
  await show();
  let done = () => {};
  mockHome.refresh.mockReturnValueOnce(new Promise(resolve => { done = () => resolve(undefined); }));
  const box = () => screen.all('RefreshBox')[0].props;
  await act(async () => box().onRefresh());
  expect(box().isRefreshing).toBe(true);
  await act(async () => done());
  // Material's indicator hangs if it goes before it has settled.
  expect(box().isRefreshing).toBe(true);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
  expect(box().isRefreshing).toBe(false);
});

test('Nextcloud… opens the account sheet, and Back closes it', async () => {
  await show({ nextcloud: { connection: connection(), expired: false } });
  await screen.press('home-menu');
  await screen.press('home-account');
  expect(screen.has('account-sign-in')).toBe(true);
  expect(await screen.back()).toBe(true);
  expect(screen.all('Sheet')).toEqual([]);
});

test('Edit mode opens Board Settings, whose Done renames the board and whose Delete Board takes it from Home', async () => {
  await show();
  await screen.press('home-menu');
  await screen.press('home-edit-start');
  await screen.press('deck-' + ids.Launch);
  await screen.type('settings-name', 'Lift-off');
  await screen.press('settings-save');
  expect(screen.texts('deck-' + ids.Launch)).toContain('Lift-off');
  await screen.press('deck-' + ids.Launch);
  await screen.press('delete-board');
  await screen.press('deck-confirm');
  expect(screen.all('Sheet')).toEqual([]);
  expect(screen.has('deck-' + ids.Launch)).toBe(false);
});
