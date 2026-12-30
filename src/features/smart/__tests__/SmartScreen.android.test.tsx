import { act } from 'react';
import { AppState } from 'react-native';
import { createRoot } from 'test-renderer';

import type { TitleEvent } from '../../../../modules/forgor-compose';
import { androidTree } from '../../../__tests__/helpers/androidTree';
import type { DueCard } from '../../../data/store/selectors';
import { taskKey, type Task } from '../../../model';
import { NavigationContext } from '../../../ui/navigation';
import { editingActivity } from '../../../ui/editingActivity';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { workspaceHome } from '../../__tests__/helpers/workspaceSource';
import type { HomeServices } from '../../home/useHome';
import { DueCardUnavailable } from '../card';
import { SearchResults, useResultDelete } from '../Results';
import { SmartScreen } from '../SmartScreen';
import { NOW, rowId, SHOWN, smartWorkspace } from './helpers/smartFixture';

/** The smart lists, a tag's screen and search in Compose, over the real store. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let fx: Awaited<ReturnType<typeof smartWorkspace>>;
let services: HomeServices;
let count = 0;
const goBack = jest.fn();
const close = jest.fn();
const card = jest.fn<void, [DueCard, boolean]>();
const openCard = jest.fn();
const details = jest.fn();

beforeEach(async () => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] });
  count = 0;
  fx = await smartWorkspace();
  services = workspaceHome(fx.workspace);
  root = createRoot();
  screen = androidTree(root);
});
afterEach(async () => {
  await act(async () => root.unmount());
  fx.workspace.dispose();
  jest.restoreAllMocks();
  jest.useRealTimers();
  [goBack, close, card, openCard, details].forEach(mock => mock.mockReset());
});

const render = (route: string, active = true) => act(async () => root.render(withWorkspace(fx.workspace, (
  <NavigationContext.Provider value={goBack}>
    <SmartScreen services={services} route={route} active={active} close={close} card={card}
      deck={{ session: id => fx.workspace.boardSession(id), open: openCard }} />
  </NavigationContext.Provider>
))));
function Search({ query }: { query: string }) {
  const { alert, remove } = useResultDelete(services.account);
  return <><SearchResults remove={remove} services={services} query={query} details={details} />{alert}</>;
}
const search = (query: string) => act(async () => root.render(withWorkspace(fx.workspace, <Search query={query} />)));

const list = () => screen.all('ReorderableList')[0].props;
/** The rows from top to bottom, as in `SHOWN`. */
const shown = () => screen.testIDs().flatMap(id => id.startsWith('section-title-') ? '# ' + screen.get(id).props.text : rowId(id) ? fx.nameOf(rowId(id)!) : []);
const ui = (name: string) => services.account.listSource(fx.ids[name]).getSnapshot().ui;
const task = (name: string, uid: string) => services.account.task(fx.ids[name], uid);
const change = (name: string, patch: Partial<Task>, uid: string) => act(async () => {
  const { tasks } = ui(name);
  services.account.dispatch(fx.ids[name], { type: 'setTasks', tasks: { ...tasks, [uid]: { ...tasks[uid], ...patch } } });
});
/** As a sync does it. */
const syncDeletes = (name: string, uid: string) => act(async () => fx.workspace.store.transact(tx => {
  const [key] = [...fx.workspace.store.getState().tables.tasks].find(([, row]) => row.data.task.uid === uid && row.data.listId === fx.ids[name])!;
  tx.remove('tasks', key);
}));
const menu = async (...ids: string[]) => {
  await screen.press('more-menu');
  for (const id of ids) await screen.press(id);
};
const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });

/** The title fields, and what the one there is reports. */
const fields = () => screen.all('TitleField');
const field = () => fields()[0].props;
const send = (kind: TitleEvent['kind'], text = '', more: Partial<TitleEvent> = {}) => act(async () => {
  const { move, line, uid, onTitle } = field();
  onTitle({ n: ++count, move, line, kind, row: uid, text, to: null, ...more });
});
const edit = async (uid: string) => {
  await screen.press('title-' + uid);
  await send('focus');
};
/** Titles can be edited in place, and this one is. */
const editIn = async (route: string, uid: string) => {
  await render(route);
  await menu('smart-edit-titles');
  await edit(uid);
};
function watchApp() {
  const listeners: [string, () => void][] = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, listener: () => void) => {
    const entry: [string, () => void] = [type, listener];
    listeners.push(entry);
    return { remove: () => { listeners.splice(listeners.indexOf(entry), 1); } };
  }) as never);
  /** A menu, the notifications or Recents take the focus. */
  return () => act(async () => [...listeners].forEach(([type, listener]) => type === 'blur' && listener()));
}
/** The keys of the rows, whether shown as text or edited. */
const order = () => list().data.map((item: { key: string }) => item.key);

describe('rows', () => {
  test.each(Object.entries(SHOWN))('%s shows what iOS shows', async (route, rows) => {
    await render(route);
    expect(shown()).toEqual(rows);
    expect(new Set(order()).size).toBe(order().length);
    expect(screen.has('empty-state')).toBe(false);
  });

  test('the overdue section is red, a list\'s has its colour and a + unless it is read-only', async () => {
    await render('smart:Scheduled');
    const color = (index: number) => screen.get('section-title-' + index).props.color;
    expect(color(0)).toBe('#B3261E');
    expect(color(1)).toBe('#808080');
    // Overdue has no day to add in.
    expect(screen.testIDs().filter(id => id.startsWith('section-add-'))).toEqual(['section-add-1', 'section-add-2', 'section-add-3']);
    await render('smart:All');
    expect(color(0)).toBe('#007AFF');
    expect(screen.testIDs().filter(id => id.startsWith('section-add-'))).toEqual(['section-add-0', 'section-add-1', 'section-add-3']);
    expect(screen.spoken('section-add-3')).toBe('Add reminder to Empty');
  });

  test('without rows it says so, and a tag view does not if there are cards', async () => {
    await render('tag:nothing');
    expect(screen.texts('empty-state')).toEqual(['No Reminders', 'There are no reminders here.']);
    await act(async () => fx.workspace.store.transact(tx => tx.put('cards', fx.ids['late card'], {
      ...tx.get('cards', fx.ids['late card'])!.data, labelIds: [fx.ids.errand] })));
    for (const [name, uid] of [['Home', 'hotel'], ['Home', 'shelf'], ['Work', 'call'], ['Shared', 'party']]) {
      await act(async () => fx.workspace.store.transact(tx => {
        const [key, row] = [...fx.workspace.store.getState().tables.tasks].find(([, r]) => r.data.task.uid === uid && r.data.listId === fx.ids[name])!;
        tx.put('tasks', key, { ...row.data, task: { ...row.data.task, tags: [] } });
      }));
    }
    await render('tag:errand');
    expect(shown()).toEqual(['# Launch', 'late card', 'tagged card']);
    expect(screen.has('empty-state')).toBe(false);
  });

  test('a deleted list and a deleted board leave with their rows', async () => {
    await render('smart:Today');
    await act(async () => { await fx.workspace.deleteList(fx.ids.Work); await fx.workspace.deleteBoard(fx.ids.Launch); });
    expect(shown()).toEqual(['# Overdue', 'rent', '# All-Day', 'hotel', '# Morning', 'train']);
  });

  test('a list deleted while one of its titles is edited takes the field along', async () => {
    await editIn('smart:Today', 'call');
    await act(async () => { await fx.workspace.deleteList(fx.ids.Work); });
    expect(fields()).toHaveLength(0);
    expect(list().editing).toBeUndefined();
    await edit('hotel');
    expect(field().uid).toBe('hotel');
  });

  test('subtasks fold in All', async () => {
    await render('smart:All');
    await screen.press('disclosure-trip');
    expect(shown().slice(0, 4)).toEqual(['# Home', 'rent', 'trip', '# Work']);
  });

  test('a warning mark on what waits on a conflict', async () => {
    const hold = (owner: { kind: 'list' | 'board'; id: string }, type: 'task' | 'card', key: string) => act(async () => fx.workspace.conflicts.record({
      id: key, owner, kind: 'fields', object: { type, key, title: key, where: 'There' }, fields: [],
    }));
    await hold({ kind: 'list', id: fx.ids.Home }, 'task', 'hotel');
    await hold({ kind: 'board', id: fx.ids.Launch }, 'card', fx.ids['late card']);
    await hold({ kind: 'board', id: fx.ids.Launch }, 'card', fx.ids['tagged card']);
    const marks = () => screen.testIDs().filter(id => id.startsWith('held-'));
    await render('smart:Today');
    expect(marks()).toEqual(['held-card-' + fx.ids['late card'], 'held-task-hotel']);
    await render('tag:errand');
    expect(marks()).toEqual(['held-task-hotel', 'held-card-' + fx.ids['tagged card']]);
  });

  test('a row is drawn again only when something in it changes', async () => {
    await editIn('smart:Today', 'hotel');
    const before = ['title-call', 'check-call', 'title-rent'].map(screen.modifiersOf);
    await send('text', 'hotels');
    await change('Home', { notes: 'x' }, 'hotel');
    expect(['title-call', 'check-call', 'title-rent'].map(screen.modifiersOf).map((m, i) => m === before[i])).toEqual([true, true, true]);
  });
});

describe('cards', () => {
  test.each(['smart:Today', 'smart:Scheduled'])('%s: the circle completes a card, a tap on it opens it', async route => {
    const id = fx.ids['card today'];
    await render(route);
    expect(screen.spoken('due-card-' + id)).toMatch(/^card today, Board · Launch · /);
    await screen.press('check-card-' + id);
    expect(card).toHaveBeenLastCalledWith(expect.objectContaining({ cardId: id }), true);
    await screen.press('due-card-' + id);
    expect(card).toHaveBeenLastCalledWith(expect.objectContaining({ cardId: id }), false);
    expect(card).toHaveBeenCalledTimes(2);
  });

  test('one that is gone when tapped says so', async () => {
    card.mockImplementation(() => { throw new DueCardUnavailable(); });
    await render('smart:Today');
    await screen.press('due-card-' + fx.ids['card today']);
    await wait(1000);
    expect(screen.texts()).toContain('This card was deleted or moved to another board.');
    await screen.press('notice-ok');
    expect(screen.has('notice-ok')).toBe(false);
  });

  test('a tagged one is completed in place, or in the board\'s done column, and opens', async () => {
    const id = fx.ids['tagged card'];
    await render('tag:errand');
    await screen.press('tag-card-' + id);
    expect(openCard).toHaveBeenCalledWith(fx.ids.Launch, id);
    await screen.press('check-card-' + id);
    expect(fx.workspace.boardSession(fx.ids.Launch).card(id)?.done).toBeTruthy();
    expect(screen.modifier('check-card-' + id, 'toggleable')).toMatchObject({ value: true });
    await screen.press('check-card-' + id);
    expect(fx.workspace.boardSession(fx.ids.Launch).card(id)?.done).toBeNull();
  });
});

describe('adding', () => {
  test('in Today it is due today, in the first list, and first below All-Day', async () => {
    await render('smart:Today');
    await screen.press('smart-add');
    const { uid } = field();
    expect(shown().slice(0, 5)).toEqual(['# Overdue', 'late card', 'rent', '# All-Day', 'hotel']);
    expect(order().indexOf(list().editing)).toBe(order().indexOf('section:allDay') + 1);
    await send('focus');
    await send('text', 'new');
    await render('smart:Today', false);
    await act(async () => root.render(<></>));
    expect(task('Home', uid)).toMatchObject({ title: 'new', due: '2026-12-16' });
  });

  test('in a section of Scheduled it has its day, and Return goes on there', async () => {
    await render('smart:Scheduled');
    await screen.press('section-add-3');
    await send('focus');
    const first = field().uid;
    await send('return', 'one');
    const second = field().uid;
    expect(second).not.toBe(first);
    const keys = order();
    expect(keys.indexOf(list().editing)).toBe(keys.findIndex((key: string) => key.endsWith(first)) + 1);
    expect(list().scrollToKey).toHaveBeenLastCalledWith(list().editing);
    expect([task('Home', first)?.due, ui('Home').tasks[second].due]).toEqual(['2026-12-18', '2026-12-18']);
  });

  test('in a section of All it is in that list', async () => {
    await render('smart:All');
    await screen.press('section-add-3');
    expect(ui('Empty').draftUid).toBe(field().uid);
  });

  test('a tag, Completed and a custom list have no + button', async () => {
    for (const route of ['tag:errand', 'smart:Completed', 'custom:soon']) {
      await render(route);
      expect(screen.testIDs().filter(id => id.includes('-add'))).toEqual([]);
    }
  });
});

describe('titles', () => {
  test('a tap opens the details, and with Edit Titles it edits', async () => {
    await render('smart:Today');
    expect(screen.spoken('title-call')).toBe('Open call');
    await screen.press('title-call');
    expect(screen.has('details-title')).toBe(true);
    await screen.press('details-cancel');
    await menu('smart-edit-titles');
    expect(screen.spoken('title-call')).toBe('Edit call');
    await edit('call');
    expect(field().uid).toBe('call');
    expect(screen.has('info-call')).toBe(true);
  });

  test('a read-only list\'s titles still open the details then', async () => {
    await render('smart:All');
    await menu('smart-edit-titles');
    expect(screen.spoken('title-party')).toBe('Open party');
  });

  test('a tap in another list moves the one field there, and what was typed is stored', async () => {
    await editIn('smart:Today', 'hotel');
    const { handle } = field();
    await send('text', 'hotel for two');
    await screen.press('title-call');
    expect(fields()).toHaveLength(1);
    expect(field()).toMatchObject({ uid: 'call', handle });
    expect(list().editing).toBe(taskKey(fx.ids.Work, 'call'));
    expect(task('Home', 'hotel')?.title).toBe('hotel for two');
    // A Return there makes a row in that list.
    await send('return', 'call mum');
    expect(ui('Work').draftUid).toBe(field().uid);
    expect(task('Work', 'call')?.title).toBe('call mum');
  });

  test('while the list that a tap has left still holds a blank row, the field is in the other one', async () => {
    await render('smart:Today');
    await menu('smart-edit-titles');
    await screen.press('smart-add');
    await send('focus');
    const { uid: blank, handle } = field();
    await screen.press('title-call');
    expect([ui('Home').editingUid, ui('Work').editingUid]).toEqual([blank, 'call']);
    expect(fields()).toHaveLength(1);
    expect(field()).toMatchObject({ uid: 'call', handle });
    const { move, line, onTitle } = field();
    await act(async () => onTitle({ n: ++count, move: move - 1, line, kind: 'moved', row: blank, text: '', to: null }));
    expect([ui('Home').editingUid, ui('Work').editingUid]).toEqual([undefined, 'call']);
    expect(ui('Home').tasks[blank]).toBeUndefined();
    expect(field().uid).toBe('call');
  });

  test.each([
    ['smart:Today', 'hotel'], ['smart:Scheduled', 'hotel'], ['smart:All', 'trip'], ['custom:soon', 'hotel'], ['tag:errand', 'hotel'],
  ])('%s: storing them when the window loses the focus moves no row', async (route, uid) => {
    const loseFocus = watchApp();
    await editIn(route, uid);
    await send('text', 'aaa');
    let before = order();
    await loseFocus();
    expect(task('Home', uid)?.title).toBe('aaa');
    expect(order()).toEqual(before);
    await send('return', 'aaa');
    await send('text', 'zzz');
    const { uid: added } = field();
    before = order();
    await loseFocus();
    expect(task('Home', added)?.title).toBe('zzz');
    expect(order()).toEqual(before);
    expect(field().uid).toBe(added);
  });

  test('a reminder that no longer belongs here stays until it is left', async () => {
    await editIn('smart:Today', 'hotel');
    const before = order();
    await change('Home', { due: '2026-12-24' }, 'hotel');
    expect(order()).toEqual(before);
    await change('Home', { due: undefined }, 'hotel');
    expect(order()).toEqual(before);
    expect(field().uid).toBe('hotel');
    await screen.back();
    expect(fields()).toHaveLength(0);
    expect(shown()).not.toContain('hotel');
  });

  test('a new row stays where it is when the row it was made in leaves', async () => {
    await render('smart:Scheduled');
    await change('Work', { due: '2026-12-16' }, 'report');
    await menu('smart-edit-titles');
    await edit('hotel');
    await change('Home', { due: '2026-12-24' }, 'hotel');
    await send('return', 'hotel');
    // Not at the end of the section, below everything due today.
    expect(order().indexOf(list().editing)).toBe(order().indexOf('section:2026-12-16') + 1);
    expect(shown().indexOf('hotel')).toBeGreaterThan(shown().indexOf('# Tomorrow'));
  });

  test('Back ends editing first, then the screen; the arrow does both', async () => {
    await editIn('smart:Today', 'hotel');
    await send('text', 'suite');
    expect(await screen.back()).toBe(true);
    expect(fields()).toHaveLength(0);
    expect(task('Home', 'hotel')?.title).toBe('suite');
    expect(await screen.back()).toBe(false);
    await edit('call');
    await send('text', 'ring');
    await screen.press('screen-back');
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(task('Work', 'call')?.title).toBe('ring');
  });

  test.each([
    ['smart:Today', 'Work', 'call'], ['smart:All', 'Work', 'idea'], ['tag:errand', 'Work', 'call'],
  ])('%s: Back leaves the screen after a sync deleted the edited row', async (route, name, uid) => {
    await editIn(route, uid);
    await send('text', 'typed');
    await syncDeletes(name, uid);
    expect(fields()).toHaveLength(0);
    // Nothing holds Sync Issues back.
    expect(editingActivity.getSnapshot()).toBe(0);
    expect(await screen.back()).toBe(false);
    if (route !== 'smart:Today') return;
    // The list is edited as before then, and with + too.
    await edit('slides');
    expect(await screen.back()).toBe(true);
    expect(await screen.back()).toBe(false);
    await screen.press('smart-add');
    expect(fields()).toHaveLength(1);
  });

  test('All: folding the parent of the edited row saves what was typed, and Back leaves at once', async () => {
    await editIn('smart:All', 'hotel');
    await send('text', 'hotel for two');
    await screen.press('disclosure-trip');
    expect(fields()).toHaveLength(0);
    expect(await screen.back()).toBe(false);
    await act(async () => root.render(<></>));
    expect(task('Home', 'hotel')?.title).toBe('hotel for two');
  });

  test('two taps handled in one go: the field is where the last one was', async () => {
    await editIn('smart:Today', 'hotel');
    await send('text', 'suite');
    const tap = (uid: string) => (screen.modifier('title-' + uid, 'clickable') as { eventListener(): void }).eventListener;
    // The edited row takes no taps itself. This is the one from just before it was edited.
    await screen.back();
    const [there, again] = [tap('call'), tap('hotel')];
    await edit('hotel');
    await act(async () => { there(); again(); });
    expect(field().uid).toBe('hotel');
    expect([ui('Home').editingUid, ui('Work').editingUid]).toEqual(['hotel', undefined]);
    expect(await screen.back()).toBe(true);
    expect(await screen.back()).toBe(false);
    expect([task('Home', 'hotel')?.title, task('Work', 'call')?.title]).toEqual(['suite', 'call']);
  });
});

describe('completing and deleting', () => {
  test('a completed one stays for a moment', async () => {
    await render('smart:Today');
    await screen.press('check-hotel');
    expect(shown()).toEqual(SHOWN['smart:Today']);
    expect(screen.modifier('check-hotel', 'toggleable')).toMatchObject({ value: true });
    await wait(1600);
    expect(shown()).not.toContain('hotel');
  });

  test('Delete asks when there are subtasks', async () => {
    await render('smart:All');
    await screen.press('delete-trip');
    expect(screen.texts()).toContain('This will also delete 2 subtasks.');
    await screen.press('subtree-cancel');
    expect(task('Home', 'trip')).toBeDefined();
    await screen.press('delete-trip');
    await screen.press('subtree-confirm');
    expect(['trip', 'hotel', 'train'].map(uid => task('Home', uid))).toEqual([undefined, undefined, undefined]);
    await screen.press('delete-idea');
    expect(task('Work', 'idea')).toBeUndefined();
  });

  test('Delete is cancelled when the subtasks change under the question', async () => {
    await render('smart:All');
    await screen.press('delete-trip');
    await change('Home', { parentUid: undefined }, 'train');
    await screen.press('subtree-confirm');
    expect(screen.texts()).toContain('Deletion Cancelled');
    expect(task('Home', 'trip')).toBeDefined();
  });
});

describe('the ⋮ menu', () => {
  const items = () => screen.all('DropdownMenuItemView').map(i => i.props.modifiers.find((m: { $type: string }) => m.$type === 'testID').testID);

  test('has what each smart list needs', async () => {
    await render('smart:Today');
    expect(items()).toEqual(['smart-refresh', 'smart-edit-titles']);
    await render('smart:All');
    expect(items()).toEqual(['smart-refresh', 'smart-edit-titles', 'smart-show']);
    await render('smart:Completed');
    expect(items()).toEqual(['smart-refresh', 'smart-edit-titles', 'clear-completed']);
  });

  test('Show Completed', async () => {
    await render('smart:All');
    await menu('smart-show');
    expect(shown()).toEqual(expect.arrayContaining(['shelf', 'plan']));
    expect(screen.modifier('smart-show', 'spoken')).toMatchObject({ selected: true });
  });

  test('a tag view can match more tags', async () => {
    await render('tag:errand');
    expect(items().slice(2)).toEqual(['also-tag-0', 'also-tag-1']);
    expect(screen.spoken('also-tag-1')).toBe('Also match tag phone');
    await menu('also-tag-1');
    expect(shown()).toEqual(['# Work', 'call']);
    expect(screen.get('list-heading').props.text).toBe('#errand #phone');
    expect(screen.spoken('also-tag-0')).toBe('Remove tag phone');
  });

  test('Clear asks, and leaves read-only lists alone', async () => {
    await render('smart:Completed');
    await menu('clear-completed', 'clear-0');
    expect(screen.texts()).toContain('Permanently delete completed reminders in writable lists · All');
    await screen.press('smart-cancel');
    expect(shown()).toEqual(SHOWN['smart:Completed']);
    await menu('clear-completed', 'clear-0');
    await screen.press('smart-confirm');
    expect(screen.has('empty-state')).toBe(true);
  });

  test('Refresh runs the sync', async () => {
    const run = jest.fn(async () => {});
    services = workspaceHome(fx.workspace, { sync: { run } });
    await render('smart:Today');
    await menu('smart-refresh');
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('a custom list is edited and deleted', async () => {
    await render('custom:soon');
    await menu('smart-edit');
    await screen.press('filter-Date');
    await screen.press('Date-noDate');
    await screen.press('settings-save');
    expect(screen.all('Sheet')).toHaveLength(0);
    expect(shown()).toEqual(['# Home', 'trip', '# Work', 'idea']);
    await menu('smart-delete');
    expect(screen.texts()).toContain('Your reminders will stay in their lists.');
    await screen.press('smart-confirm');
    expect(close).toHaveBeenCalledTimes(1);
    expect(fx.workspace.meta.smartLists()).toEqual([]);
  });
});

describe('search', () => {
  test('shows open and completed ones by list and opens the details', async () => {
    await search('t');
    expect(shown()).toEqual(['# Home', 'rent', 'trip', 'hotel', 'train', '# Work', 'report', 'idea', '# Shared', 'party']);
    await screen.press('title-party');
    expect(details).toHaveBeenCalledWith({ listId: fx.ids.Shared, uid: 'party' });
    await search('shelf');
    expect(shown()).toEqual(['# Home', 'shelf']);
  });

  test('another query keeps the list, so that it does not flicker, and shows its top', async () => {
    await search('t');
    const { scrollToKey } = list();
    await search('t');
    expect(scrollToKey).not.toHaveBeenCalled();
    await search('party');
    expect(list().scrollToKey).toBe(scrollToKey);
    expect(scrollToKey.mock.calls).toEqual([[list().data[0].key]]);
  });

  test('one just completed does not stay under another query', async () => {
    await search('hotel');
    await screen.press('check-hotel');
    expect(shown()).toEqual(['# Home', 'hotel']);
    const { scrollToKey } = list();
    await search('zebra');
    expect(shown()).toEqual([]);
    expect(screen.texts('empty-state')).toContain('No Results');
    // The same list, so nothing flickers.
    expect(list().scrollToKey).toBe(scrollToKey);
    await search('hot');
    expect(shown()).toEqual(['# Home', 'hotel']);
  });

  test('finds nothing', async () => {
    await search('zebra');
    expect(screen.texts('empty-state')).toEqual(['No Results', 'Try another title, note or tag.']);
  });

  test('Delete asks there, too, and a refusal shows', async () => {
    await search('trip');
    await screen.press('delete-trip');
    await act(async () => fx.workspace.store.transact(tx => tx.put('lists', fx.ids.Home, { ...tx.get('lists', fx.ids.Home)!.data, readOnly: true })));
    await screen.press('subtree-confirm');
    expect(screen.get('search-notice').props.text).toBe('This list is read-only.');
    await screen.press('search-notice');
    expect(screen.has('search-notice')).toBe(false);
    expect(task('Home', 'trip')).toBeDefined();
  });
});
