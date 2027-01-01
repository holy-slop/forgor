import { act } from 'react';
import { AppState, DeviceEventEmitter } from 'react-native';
import { createRoot } from 'test-renderer';

import type { TitleEvent } from '../../../../modules/forgor-compose';
import { androidTree } from '../../../__tests__/helpers/androidTree';
import type { SyncMeta } from '../../../data/store/types';
import type { Task } from '../../../model';
import type { DragMove } from '../../../ui/dragMove';
import { copyText } from '../../../platform/clipboard';
import { editingActivity } from '../../../ui/editingActivity';
import { NavigationContext } from '../../../ui/navigation';
import { deleteElsewhere } from '../../__tests__/helpers/elsewhere';
import { listFixture } from '../../__tests__/helpers/workspaceSource';
import { TaskListScreen } from '../TaskListScreen';
import type { TaskListScreenProps } from '../useTaskListScreen';

/** The list screen in Compose, over the real store: dragging, swiping, typing, the ⋮ menu and Back. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));

type Seed = Partial<Task> & { title: string };
/** trip > (hotel, train), rent, milk */
const TASKS: Seed[] = [
  { uid: 'trip', title: 'Plan trip', sortOrder: 1 },
  { uid: 'hotel', title: 'Book hotel', sortOrder: 1, parentUid: 'trip' },
  { uid: 'train', title: 'Book train', sortOrder: 2, parentUid: 'trip' },
  { uid: 'rent', title: 'Pay rent', sortOrder: 2 },
  { uid: 'milk', title: 'Buy milk', sortOrder: 3 },
];

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let fx: Awaited<ReturnType<typeof listFixture>>;
const goBack = jest.fn();

async function show(tasks: Seed[] = TASKS, { readOnly = false, prepare, ...props }: Partial<TaskListScreenProps> & {
  readOnly?: boolean; prepare?: () => Promise<unknown>;
} = {}) {
  fx = await listFixture(tasks);
  if (readOnly) fx.workspace.store.transact(tx => tx.put('lists', fx.listId, { ...tx.get('lists', fx.listId)!.data, readOnly: true }));
  await prepare?.();
  root = createRoot();
  screen = androidTree(root);
  await act(async () => root.render(
    <NavigationContext.Provider value={goBack}>
      <TaskListScreen title="Test" source={fx.source} account={fx.account} meta={fx.meta} saveList={jest.fn()} {...props} />
    </NavigationContext.Provider>,
  ));
}
afterEach(async () => {
  await act(async () => root.unmount());
  jest.restoreAllMocks();
  jest.useRealTimers();
  goBack.mockClear();
});

const list = () => screen.all('ReorderableList')[0].props;
const ui = () => fx.source.getSnapshot().ui;
const tasks = () => ui().tasks;
/** The reminders from top to bottom, subtasks indented, as `uid`. */
const rows = () => list().data.flatMap((item: any) => item.uid ? ['>'.repeat(item.depth) + item.uid] : []);
const area = () => screen.all('DragArea')[0].props;
const drop = (move: Omit<DragMove, 'collection'>, onMove = area().onMove) => act(async () => onMove({ collection: 'list', ...move }));
const swipes = (uid: string) => screen.all('SwipeAction').filter(a => a.props.testID.endsWith('-' + uid))
  .map(({ props: { side, label } }) => `${side} ${label}`);

/** The title field, and what it reports. */
const fields = () => screen.all('TitleField');
const field = () => fields()[0].props;
const textSize = (fontScale: number) => jest.spyOn(jest.requireActual('react-native/Libraries/Utilities/useWindowDimensions'), 'default')
  .mockReturnValue({ width: 360, height: 800, scale: 2, fontScale });
let count = 0;
beforeEach(() => {
  count = 0;
  textSize(1);
});
const send = (kind: TitleEvent['kind'], text = '', more: Partial<TitleEvent> = {}) => act(async () => {
  const { move, line, uid, onTitle } = field();
  onTitle({ n: ++count, move, line, kind, row: uid, text, to: null, ...more });
});
const edit = async (uid: string) => {
  await screen.press('title-' + uid);
  await send('focus', tasks()[uid].title);
};

/** Follows what the app hears of its window and of being in the background. Before `show`. */
function watchApp() {
  const listeners: [string, (state?: string) => void][] = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, listener: () => void) => {
    const entry: [string, () => void] = [type, listener];
    listeners.push(entry);
    return { remove: () => { listeners.splice(listeners.indexOf(entry), 1); } };
  }) as any);
  const tell = (type: string, state?: string) => act(async () => [...listeners].forEach(([t, listener]) => t === type && listener(state)));
  return {
    /** A menu, a notice, the notifications or Recents. */
    loseFocus: () => tell('blur'),
    change: (state: string) => tell('change', state),
  };
}
const setReadOnly = () => act(async () => fx.workspace.store.transact(tx =>
  tx.put('lists', fx.listId, { ...tx.get('lists', fx.listId)!.data, readOnly: true })));
const sortBy = async (sort: string) => {
  await screen.press('more-menu');
  await screen.press('sort-by');
  await screen.press('sort-' + sort);
};

test('TalkBack reads no title twice', async () => {
  await show();
  expect(screen.spoken('title-trip')).toBe('Edit Plan trip');
  expect(screen.saidTwice()).toEqual([]);
  expect(screen.saidNowhere()).toEqual([]);
});

describe('dragging', () => {
  test('the area knows every reminder and its level, and nothing about what is around them', async () => {
    await show();
    const { data, dropPlaceOf, onMove } = list();
    expect(data.map(dropPlaceOf)).toEqual([undefined, ...[0, 1, 1, 0, 0].map(depth => ({ collection: 'list', depth })), undefined]);
    expect(onMove).toBeUndefined();
    expect(area()).toMatchObject({ enabled: true, indent: 30, inset: 16 });
  });

  test('a task becomes the first subtask of another, before the drop returns', async () => {
    await show();
    await act(async () => {
      area().onMove({ id: 'rent', collection: 'list', parent: 'trip', before: 'hotel' });
      expect(tasks().rent.parentUid).toBe('trip');
    });
    expect(rows()).toEqual(['trip', '>rent', '>hotel', '>train', 'milk']);
  });

  test('a subtask comes out where it is', async () => {
    await show();
    await drop({ id: 'train', before: 'rent' });
    expect(rows()).toEqual(['trip', '>hotel', 'train', 'rent', 'milk']);
  });

  test('a parent takes its subtasks along, also a level down', async () => {
    await show();
    await drop({ id: 'trip' });
    expect(rows()).toEqual(['rent', 'milk', 'trip', '>hotel', '>train']);
    await drop({ id: 'trip', parent: 'rent', before: 'milk' });
    expect(rows()).toEqual(['rent', '>trip', '>>hotel', '>>train', 'milk']);
  });

  test('a collapsed new parent expands', async () => {
    await show();
    await act(async () => { fx.source.dispatch({ type: 'toggleCollapsed', uid: 'trip' }); });
    expect(rows()).toEqual(['trip', 'rent', 'milk']);
    await drop({ id: 'milk', parent: 'trip', before: 'rent' });
    expect(rows()).toEqual(['trip', '>hotel', '>train', '>milk', 'rent']);
  });

  test('a drop in place, or whose target a sync removed, writes nothing', async () => {
    await show();
    const { onMove } = area();
    const dispatch = jest.spyOn(fx.source, 'dispatch');
    await drop({ id: 'rent', before: 'milk' });
    await act(async () => fx.workspace.store.transact(tx =>
      tx.remove('tasks', fx.workspace.store.getState().index.taskIdByUid.get(fx.listId)!.get('milk')!)));
    await drop({ id: 'trip', before: 'milk' }, onMove);
    await drop({ id: 'trip', before: 'milk' });
    await drop({ id: 'rent', parent: 'milk' });
    await drop({ id: 'milk' });
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setTasks' }));
    expect(rows()).toEqual(['trip', '>hotel', '>train', 'rent']);
  });

  test('is off while searching, also before anything is typed', async () => {
    await show();
    await screen.press('list-search');
    expect(area().enabled).toBe(false);
    await screen.type('list-search-field', 'rent');
    expect(rows()).toEqual(['rent']);
    expect(area().enabled).toBe(false);
  });

  test('is off while a title is edited', async () => {
    await show();
    await edit('rent');
    expect(area().enabled).toBe(false);
  });

  test.each(['due', 'created', 'title'])('is off when sorted by %s', async sort => {
    await show();
    await sortBy(sort);
    expect(area().enabled).toBe(false);
  });

  test('is off in a read-only list, while selecting and under a sheet', async () => {
    await show(TASKS, { readOnly: true });
    expect(area().enabled).toBe(false);
    await act(async () => root.unmount());
    await show();
    await screen.press('more-menu');
    await screen.press('select-reminders');
    expect(area().enabled).toBe(false);
    await act(async () => root.unmount());
    await show();
    await screen.press('more-menu');
    await screen.press('list-settings');
    expect(area().enabled).toBe(false);
  });
});

describe('swiping', () => {
  test('a first row, a second one and nested ones', async () => {
    await show();
    expect(swipes('trip')).toEqual(['end Delete']);
    expect(swipes('hotel')).toEqual(['start Outdent', 'end Delete']);
    expect(swipes('train')).toEqual(['start Indent', 'start Outdent', 'end Delete']);
    expect(swipes('rent')).toEqual(['start Indent', 'end Delete']);
    expect(new Set(screen.all('SwipeAction').map(a => a.props.id))).toEqual(new Set(['indent', 'outdent', 'delete']));
  });

  test('indents, outdents and deletes', async () => {
    await show();
    await screen.press('indent-rent');
    expect(rows()).toEqual(['trip', '>hotel', '>train', '>rent', 'milk']);
    await screen.press('outdent-hotel');
    expect(rows()).toEqual(['trip', '>train', '>rent', 'hotel', 'milk']);
    await screen.press('delete-trip');
    expect(rows()).toEqual(['hotel', 'milk']);
  });

  test('a read-only list has no actions, and its titles are text', async () => {
    await show(TASKS, { readOnly: true });
    expect(screen.all('SwipeAction')).toEqual([]);
    expect(screen.isEnabled('title-trip')).toBe(false);
    expect(screen.has('info-trip')).toBe(true);
    expect(screen.has('add-task')).toBe(false);
  });
});

describe('typing', () => {
  test('Return on a title opens a row below it and scrolls there, with the same field', async () => {
    await show();
    await edit('rent');
    const before = fields();
    expect(before).toHaveLength(1);
    const { handle } = field();
    list().scrollToKey.mockClear();
    await send('return', 'Pay the rent');
    const uid = ui().editingUid!;
    expect(rows()).toEqual(['trip', '>hotel', '>train', 'rent', uid, 'milk']);
    expect(tasks().rent.title).toBe('Pay the rent');
    expect(list().editing).toBe(uid);
    expect(list().scrollToKey).toHaveBeenCalledWith(uid);
    // One field, which has moved on: the very same, and nobody took the focus from it.
    expect(fields()).toEqual(before);
    expect(field()).toMatchObject({ uid, title: '', line: 1, handle });
    expect(handle.blur).not.toHaveBeenCalled();
    expect(editingActivity.getSnapshot()).toBe(1);
  });

  test('Return on an empty row ends editing', async () => {
    await show();
    await screen.press('add-task');
    await send('focus');
    expect(rows()).toHaveLength(6);
    await send('return', '');
    expect(ui().editingUid).toBeUndefined();
    expect(fields()).toEqual([]);
    expect(rows()).toHaveLength(5);
  });

  test('Backspace on an empty row edits the one above, at its end', async () => {
    await show();
    await edit('rent');
    await send('return', 'Pay rent');
    const blank = ui().editingUid!;
    await send('up', '', { to: 'rent' });
    expect(ui().editingUid).toBe('rent');
    expect(tasks()[blank]).toBeUndefined();
    expect(fields()).toHaveLength(1);
    expect(field()).toMatchObject({ uid: 'rent', title: 'Pay rent' });
  });

  test('Backspace in an emptied reminder deletes it, and the field knows which stay', async () => {
    await show();
    await edit('train');
    expect(field()).toMatchObject({ isKept: false, asks: false });
    await send('text', '');
    await send('up', '', { to: 'hotel' });
    expect(rows()).toEqual(['trip', '>hotel', 'rent', 'milk']);
    expect(ui().editingUid).toBe('hotel');
    expect(field().above).toEqual([expect.objectContaining({ uid: 'trip', isKept: true })]);
    await screen.press('title-trip');
    await send('focus', 'Plan trip');
    expect(field().isKept).toBe(true);
    // Folded as well.
    await screen.back();
    await screen.press('disclosure-trip');
    await screen.press('title-trip');
    expect(field().isKept).toBe(true);
    // A subtask that the field hasn't heard of: nothing goes.
    await send('text', '');
    await send('up');
    expect(rows()).toEqual(['trip', 'rent', 'milk']);
    expect(field().uid).toBe('trip');
    expect(tasks().trip.title).toBe('Plan trip');
  });

  test('the field knows the rows that Backspace can reach', async () => {
    await show();
    await edit('train');
    expect(field().above.map((row: any) => row.uid)).toEqual(['trip', 'hotel']);
  });

  test('+ adds a row at the end and scrolls there', async () => {
    await show();
    await screen.press('add-task');
    const uid = ui().editingUid!;
    expect(rows().at(-1)).toBe(uid);
    expect(field().uid).toBe(uid);
    expect(list().scrollToKey).toHaveBeenCalledWith(uid);
  });

  test('typing brings the row back into view, with a date suggestion that has come below it', async () => {
    await show();
    await edit('rent');
    jest.useFakeTimers();
    list().scrollToKey.mockClear();
    await send('text', 'Pay rent t');
    await send('text', 'Pay rent today');
    expect(list().scrollToKey).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(100));
    expect(list().scrollToKey.mock.calls).toEqual([['rent']]);
  });

  test('a tap on another title keeps what was typed in the first', async () => {
    await show();
    await edit('rent');
    await send('text', 'Pay the rent');
    await screen.press('title-milk');
    await send('focus', 'Buy milk');
    expect(tasks().rent.title).toBe('Pay the rent');
    expect(fields()).toHaveLength(1);
    expect(field()).toMatchObject({ uid: 'milk', title: 'Buy milk', move: 1 });
  });

  test('going to the background saves the title', async () => {
    const listeners: ((state: string) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, listener: (state: string) => void) => {
      listeners.push(listener);
      return { remove() {} };
    }) as any);
    await show();
    await edit('rent');
    await send('text', 'Pay the rent');
    // Not reported yet: the field has it.
    const { uid, move, line, typed } = field();
    typed.value = [{ n: 99, move, line, kind: 'text', row: uid, text: 'Pay the rent now', to: null }];
    expect(tasks().rent.title).toBe('Pay rent');
    await act(async () => listeners.forEach(listener => listener('background')));
    expect(tasks().rent.title).toBe('Pay the rent now');
  });

  test('opening Recents saves the title and goes on editing, because the app can end there without a word', async () => {
    const { loseFocus } = watchApp();
    await show();
    await edit('rent');
    await send('text', 'Pay the rent');
    await loseFocus();
    expect(tasks().rent.title).toBe('Pay the rent');
    expect(ui().editingUid).toBe('rent');

    // A new row is stored once it has a title, not before.
    await send('return', 'Pay the rent');
    const uid = ui().editingUid!;
    await loseFocus();
    expect(ui()).toMatchObject({ editingUid: uid, draftUid: uid });
    await send('text', 'Call');
    await loseFocus();
    expect(ui().draftUid).toBeUndefined();
    expect(tasks()[uid].title).toBe('Call');
    expect(field().uid).toBe(uid);
    expect(fields()).toHaveLength(1);
  });

  test('an existing reminder that is emptied keeps its title until Backspace leaves it, also after the window has lost the focus', async () => {
    const { loseFocus } = watchApp();
    await show();
    await edit('rent');
    await send('text', 'Pay the rent');
    await loseFocus();
    await send('text', '');
    await loseFocus();
    expect(tasks().rent.title).toBe('Pay the rent');
    await send('up', '', { to: 'train' });
    expect(ui().editingUid).toBe('train');
    expect(tasks().rent).toBeUndefined();
  });

  describe('a new row that the window losing the focus has stored', () => {
    /** Below "Pay rent": typed, stored and emptied again. */
    const start = async () => {
      const { loseFocus, change } = watchApp();
      await show();
      await edit('rent');
      await send('return', 'Pay rent');
      const uid = ui().editingUid!;
      await send('text', 'Ca');
      await loseFocus();
      expect(tasks()[uid].title).toBe('Ca');
      return { uid, loseFocus, change };
    };

    test('goes with Backspace once it is empty', async () => {
      const { uid } = await start();
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid]).toBeUndefined();
      expect(rows()).toEqual(['trip', '>hotel', '>train', 'rent', 'milk']);
      expect(ui().editingUid).toBe('rent');
      expect(field()).toMatchObject({ uid: 'rent', title: 'Pay rent' });
    });

    test.each<[string, (background: () => Promise<void>) => Promise<unknown>]>([
      ['Return', () => send('return', '')],
      ['a tap on another title', async () => { await screen.press('title-milk'); await send('focus', 'Buy milk'); }],
      ['the end of editing', () => screen.back()],
      ['the background', background => background()],
      ['leaving the screen', () => act(async () => root.render(<></>))],
    ])('goes with %s once it is empty', async (_, leave) => {
      const { uid, loseFocus, change } = await start();
      await send('text', '');
      await loseFocus();
      await leave(() => change('background'));
      expect(tasks()[uid]).toBeUndefined();
      expect(Object.keys(tasks())).toHaveLength(5);
    });

    test('stays with a title, and is a reminder like any other from then on', async () => {
      const { uid } = await start();
      await send('text', 'Call');
      await screen.press('title-milk');
      await send('focus', 'Buy milk');
      expect(tasks()[uid].title).toBe('Call');
      await screen.press('title-' + uid);
      await send('focus', 'Call');
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid]).toBeUndefined();
    });

    /** As a sync does it. */
    const synced = (uid: string, patch: Partial<Task>, ics?: string) => act(async () => {
      const { store } = fx.workspace;
      const [id, row] = [...store.getState().tables.tasks].find(([, r]) => r.data.task.uid === uid)!;
      store.transact(tx => tx.putRow('tasks', id, {
        ...row, data: { ...row.data, task: { ...row.data.task, ...patch } }, ...(ics ? { origin: { ics } } : {}),
      }), { source: 'sync' });
    });

    test.each<[string, Partial<Task>]>([
      ['a title, notes and a date', { title: 'Call Ann', notes: 'Her new number', due: '2026-06-01' }],
      ['only another title', { title: 'Call Ann' }],
      ['only notes', { notes: 'Her new number' }],
      ['only a date', { due: '2026-06-01' }],
      ['only a start', { start: '2026-06-01' }],
      ['only a tag', { tags: ['home'] }],
      ['only a link', { url: 'https://example.invalid/a' }],
      ['only a repeat', { recurrence: { kind: 'custom', raw: 'FREQ=DAILY' } }],
      ['only another place', { sortOrder: 1 }],
      ['only a parent', { parentUid: 'trip' }],
    ])('stays when a sync has brought %s', async (_, patch) => {
      for (const leave of ['Backspace', 'Back', 'background']) {
        const { uid, change } = await start();
        await synced(uid, patch);
        await send('text', '');
        if (leave === 'Backspace') await send('up', '', { to: 'rent' });
        else if (leave === 'Back') await screen.back();
        else await change('background');
        expect(tasks()[uid]).toMatchObject({ title: 'Ca', ...patch });
        await act(async () => root.unmount());
        jest.restoreAllMocks();
        textSize(1);
      }
      await show();
    });

    test('stays when a sync has completed it', async () => {
      const { uid } = await start();
      await screen.press('more-menu');
      await screen.press('show-completed');
      await synced(uid, { completed: true, completedAt: '2026-06-01T10:00:00Z' });
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid]).toMatchObject({ title: 'Ca', completed: true });
    });

    test('stays when a sync has brought only a subtask', async () => {
      const { uid } = await start();
      await act(async () => fx.workspace.store.transact(tx => {
        const id = tx.newId();
        tx.put('tasks', id, { id, listId: fx.listId, task: { uid: 'sub', title: 'Ask', completed: false, tags: [], sortOrder: 1, parentUid: uid } });
      }, { source: 'sync' }));
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid].title).toBe('Ca');
      expect(tasks().sub.parentUid).toBe(uid);
    });

    test('stays when a sync has brought a location, which the app doesn\'t show', async () => {
      const { uid } = await start();
      await synced(uid, {}, `BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:${uid}\r\nSUMMARY:Ca\r\nLOCATION:Office\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`);
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid].title).toBe('Ca');
    });

    test('stays when a sync changed the title and the window lost the focus again', async () => {
      const { uid, loseFocus } = await start();
      await synced(uid, { title: 'Call Ann' });
      await send('text', 'Cal');
      await loseFocus();
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid]).toBeDefined();
    });

    test('stays with a date suggestion that was accepted', async () => {
      const { uid } = await start();
      await send('text', 'Call tomorrow');
      await screen.press('suggest-due-' + uid);
      expect(tasks()[uid].due).toBeDefined();
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid]).toMatchObject({ title: 'Call', due: expect.any(String) });
    });

    test('stays with a subtask it got here', async () => {
      const { uid } = await start();
      await screen.press('indent-milk');
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid].title).toBe('Ca');
      expect(tasks().milk.parentUid).toBe(uid);
    });

    test('goes if it was typed on and stored once more', async () => {
      const { uid, loseFocus } = await start();
      await send('text', 'Call');
      await loseFocus();
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid]).toBeUndefined();
    });

    test.each<[string, (uid: string) => Promise<unknown>]>([
      ['swiped away', uid => screen.press('delete-' + uid)],
      ['removed by a sync', uid => act(async () => fx.workspace.store.transact(tx => {
        tx.purge('tasks', tx.state().index.taskIdByUid.get(fx.listId)!.get(uid)!);
      }, { source: 'sync' }))],
    ])('causes no notices after it was %s', async (_, remove) => {
      const { uid } = await start();
      await remove(uid);
      expect(tasks()[uid]).toBeUndefined();
      await edit('milk');
      await send('return', 'Buy milk');
      await send('text', 'Bread');
      await send('return', 'Bread');
      await edit('rent');
      await screen.back();
      expect(fx.source.getSnapshot().notice).toBeUndefined();
      expect(Object.values(tasks()).map(t => t.title)).toContain('Bread');
    });

    test('is deleted on the server, too, if a sync has sent it', async () => {
      const { uid } = await start();
      const { store } = fx.workspace;
      const [id] = [...store.getState().tables.tasks].find(([, row]) => row.data.task.uid === uid)!;
      const sync = { backend: 'b', remote: { list: 'l', href: 'h', etag: 'e' } } as unknown as SyncMeta;
      await act(async () => store.transact(tx => tx.setSync('tasks', id, sync), { source: 'sync' }));
      await send('text', '');
      await send('up', '', { to: 'rent' });
      expect(tasks()[uid]).toBeUndefined();
      expect(store.getState().tables.tasks.get(id)?.sync).toEqual({ ...sync, deleted: { reason: 'user' } });
    });
  });

  test('a list that turns read-only while typing says so at most once, however often the window loses the focus', async () => {
    const { loseFocus } = watchApp();
    await show();
    await edit('rent');
    await send('text', 'Pay the rent');
    await setReadOnly();
    // Each notice takes the focus from the window.
    await loseFocus();
    await loseFocus();
    expect(fx.source.getSnapshot().notice).toBeUndefined();
    expect(tasks().rent.title).toBe('Pay rent');
  });

  test('a reminder that a sync deletes while it is typed causes no notice then', async () => {
    const { loseFocus } = watchApp();
    await show();
    await edit('rent');
    await send('text', 'Pay the rent');
    await act(async () => fx.workspace.listSession(fx.listId).deleteTasks(['rent'], 'user'));
    await loseFocus();
    await loseFocus();
    expect(fx.source.getSnapshot().notice).toBeUndefined();
  });

  test('in a sorted list the edited row stays where it is, until it is left', async () => {
    const { loseFocus } = watchApp();
    await show();
    await sortBy('title');
    expect(rows()).toEqual(['milk', 'rent', 'trip', '>hotel', '>train']);
    await edit('rent');
    await send('text', 'Zip');
    await loseFocus();
    expect(tasks().rent.title).toBe('Zip');
    expect(rows()).toEqual(['milk', 'rent', 'trip', '>hotel', '>train']);
    await send('text', 'A');
    await loseFocus();
    expect(rows()).toEqual(['milk', 'rent', 'trip', '>hotel', '>train']);
    // So does the row that Return makes below it.
    await send('return', 'A');
    const uid = ui().editingUid!;
    await send('text', 'Zoo');
    await loseFocus();
    expect(rows()).toEqual(['milk', 'rent', uid, 'trip', '>hotel', '>train']);
    await screen.back();
    expect(rows()).toEqual(['rent', 'milk', 'trip', '>hotel', '>train', uid]);
  });

  test('another sort counts at once, although its menu took the focus from the window', async () => {
    const { loseFocus } = watchApp();
    await show();
    await sortBy('title');
    await edit('rent');
    await loseFocus();
    await sortBy('created');
    expect(ui().editingUid).toBe('rent');
    expect(rows()).toEqual(['trip', '>hotel', '>train', 'rent', 'milk']);
  });

  test('Show Completed leaves the edited row where it is', async () => {
    const { loseFocus } = watchApp();
    await show([...TASKS, { uid: 'done', title: 'Done', completed: true, sortOrder: 4 }]);
    await sortBy('title');
    await edit('rent');
    await send('text', 'Zip');
    await loseFocus();
    await screen.press('more-menu');
    await screen.press('show-completed');
    expect(rows().filter((uid: string) => uid !== 'done')).toEqual(['milk', 'rent', 'trip', '>hotel', '>train']);
    expect(rows()).toContain('done');
  });

  describe('scrolling to the edited row', () => {
    const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
    const start = async () => {
      await show();
      jest.useFakeTimers();
      await edit('rent');
      list().scrollToKey.mockClear();
    };

    test('happens once more when the keyboard is up', async () => {
      await start();
      await wait(350);
      expect(list().scrollToKey.mock.calls).toEqual([['rent']]);
    });

    test('doesn\'t pull the list back once the user has scrolled it, until they type again', async () => {
      await start();
      await act(async () => list().onUserScroll());
      await wait(100);
      await act(async () => { DeviceEventEmitter.emit('keyboardDidShow', {}); });
      await wait(1000);
      expect(list().scrollToKey).not.toHaveBeenCalled();
      await send('text', 'Pay rent t');
      await wait(100);
      expect(list().scrollToKey).toHaveBeenCalledTimes(1);
      await send('text', 'Pay rent to');
      await act(async () => list().onUserScroll());
      await wait(1000);
      expect(list().scrollToKey).toHaveBeenCalledTimes(1);
      // Another row is another matter.
      await screen.press('title-milk');
      expect(list().scrollToKey).toHaveBeenLastCalledWith('milk');
      await wait(350);
      expect(list().scrollToKey).toHaveBeenCalledTimes(3);
    });
  });

  test('leaving the screen saves the title, and drops a blank row', async () => {
    await show();
    await edit('rent');
    await send('text', 'Pay the rent');
    await act(async () => root.render(<></>));
    expect(tasks().rent.title).toBe('Pay the rent');
    expect(ui().editingUid).toBeUndefined();
  });
});

describe('rows', () => {
  test('a completed reminder goes after a moment, unless completed ones show', async () => {
    await show();
    jest.useFakeTimers();
    await screen.press('check-rent');
    expect(tasks().rent.completed).toBe(true);
    expect(rows()).toContain('rent');
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(rows()).not.toContain('rent');
    await screen.press('more-menu');
    await screen.press('show-completed');
    expect(rows()).toContain('rent');
    await screen.press('check-rent');
    expect(tasks().rent.completed).toBe(false);
  });

  test('a parent hides its subtasks, and says how many', async () => {
    await show();
    await screen.press('disclosure-trip');
    expect(rows()).toEqual(['trip', 'rent', 'milk']);
    expect(screen.texts('title-trip')).toEqual(['Plan trip', '2 subtasks']);
  });

  test('notes, date, tags and a link', async () => {
    await show([{ uid: 'a', title: 'Call', notes: 'Ask for Ann', due: '2020-01-02', recurrence: { kind: 'custom', raw: 'FREQ=DAILY' }, tags: ['home'], url: 'https://example.invalid/a' }]);
    expect(screen.texts('title-a')).toEqual(expect.arrayContaining(['Call', 'Ask for Ann', 'home']));
    expect(screen.spoken('title-a')).toBe('Edit Call');
    expect(screen.modifier('title-a', 'spoken')?.state).toMatch(/^Ask for Ann, .*, Repeats, #home$/);
    expect(screen.isEnabled('url-a')).toBe(true);
  });

  describe('as days go by', () => {
    const DAY = 86_400_000;
    const start = async () => {
      jest.useFakeTimers({ now: new Date(2026, 4, 30, 12), doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'setTimeout', 'setInterval'] });
      await show([{ uid: 'a', title: 'Call', due: '2026-05-31' }, { uid: 'b', title: 'Write' }, { uid: 'c', title: 'Read', due: '2026-06-20' }]);
      expect(screen.texts('title-a')).toContain('Tomorrow');
    };
    const colorOf = (text: string) => screen.all('TextView').find(t => t.props.text === text)!.props.color;
    const isRed = async () => {
      expect(screen.texts('title-a')).toEqual(['Call', 'May 31']);
      expect(screen.modifier('title-a', 'spoken')?.state).toBe('May 31');
      return colorOf('May 31') !== colorOf('Jun 20');
    };

    test('a change of another reminder brings the dates up to date', async () => {
      await start();
      jest.setSystemTime(Date.now() + 3 * DAY);
      await screen.press('check-b');
      expect(await isRed()).toBe(true);
    });

    test('so does coming back to the app', async () => {
      const { change } = watchApp();
      await start();
      await change('background');
      jest.setSystemTime(Date.now() + 3 * DAY);
      await change('active');
      expect(await isRed()).toBe(true);
    });

    test('and no row is drawn again for a key or a change elsewhere on the same day', async () => {
      await start();
      await edit('b');
      const before = ['a', 'c'].map(uid => screen.modifiersOf('title-' + uid));
      await send('text', 'Write it');
      await act(async () => fx.source.dispatch({ type: 'rename', uid: 'b', title: 'Write it' }));
      ['a', 'c'].forEach((uid, i) => expect(screen.modifiersOf('title-' + uid)).toBe(before[i]));
    });
  });

  test('two stored copies of one reminder are one row', async () => {
    await show(TASKS, {
      prepare: async () => fx.workspace.store.transact(tx => {
        const id = tx.newId();
        tx.put('tasks', id, { id, listId: fx.listId, task: { uid: 'rent', title: 'Again', completed: false, tags: [], sortOrder: 9 } });
      }),
    });
    expect(rows().filter((uid: string) => uid === 'rent')).toHaveLength(1);
  });

  test('the title goes to the bar once the heading has scrolled away', async () => {
    await show();
    const isInBar = () => screen.all('AnimatedVisibilityView')[0].props.visible;
    expect(isInBar()).toBe(false);
    await act(async () => list().onFirstRowVisibleChange(false));
    expect(isInBar()).toBe(true);
  });
});

describe('the ⋮ menu', () => {
  const entries = () => screen.all('DropdownMenuItemView').map(item => [
    item.props.modifiers.find((m: any) => m.$type === 'testID').testID, item.queryAll((t: any) => t.type === 'TextView')[0].props.text,
  ]);

  test('has every entry of iOS\'s', async () => {
    await show();
    await screen.press('more-menu');
    expect(entries()).toEqual([
      ['list-settings', 'List Settings'], ['select-reminders', 'Select Reminders'], ['sort-by', 'Sort By'],
      ['show-completed', 'Show Completed'], ['clear-completed', 'Clear…'], ['refresh-list', 'Refresh'],
    ]);
    await screen.press('sort-by');
    expect(entries().slice(1)).toEqual([
      ['sort-manual', 'Manual'], ['sort-due', 'Due Date'], ['sort-created', 'Creation Date'], ['sort-title', 'Title'],
    ]);
    await screen.back();
    await screen.press('more-menu');
    await screen.press('clear-completed');
    expect(entries().slice(1)).toEqual([
      ['clear-0', 'All'], ['clear-1', 'Older than a Month'], ['clear-2', 'Older than 6 Months'], ['clear-3', 'Older than a Year'],
    ]);
  });

  test('of a read-only list only sorts, shows and refreshes', async () => {
    await show(TASKS, { readOnly: true });
    await screen.press('more-menu');
    expect(entries().map(([id]) => id)).toEqual(['sort-by', 'show-completed', 'refresh-list']);
  });

  test('says what iOS says', async () => {
    await show();
    await screen.press('more-menu');
    expect(screen.spoken('clear-completed')).toBe('Clear completed reminders');
    await screen.press('select-reminders');
    expect(screen.spoken('selection-done')).toBe('Finish selection');
  });

  test('sorts, and refreshes', async () => {
    const sync = jest.fn(async () => {});
    await show(TASKS, { sync });
    await screen.press('more-menu');
    await screen.press('sort-by');
    await screen.press('sort-title');
    expect(rows()).toEqual(['milk', 'rent', 'trip', '>hotel', '>train']);
    await screen.press('more-menu');
    await screen.press('refresh-list');
    expect(sync).toHaveBeenCalledTimes(1);
  });

  test.each([['settings-cancel', 'list-settings'], ['panel-cancel', 'clear-completed', 'clear-0']])('what closes with %s gives the list back', async (cancel, ...path) => {
    await show();
    await edit('rent');
    await screen.press('more-menu');
    for (const id of path) await screen.press(id);
    expect(ui().editingUid).toBeUndefined();
    expect(screen.has('add-task')).toBe(false);
    await screen.press(cancel);
    expect(screen.has(cancel)).toBe(false);
    await screen.press('title-rent');
    expect(ui().editingUid).toBe('rent');
  });
});

test('the info button of the edited row opens the details', async () => {
  await show();
  expect(screen.has('info-rent')).toBe(false);
  await edit('rent');
  await send('text', 'Pay the rent');
  await screen.press('info-rent');
  expect(tasks().rent.title).toBe('Pay the rent');
  expect(screen.all('Sheet')).toHaveLength(1);
});

describe('selecting', () => {
  const start = async () => {
    await show();
    await screen.press('more-menu');
    await screen.press('select-reminders');
  };

  test('large text leaves room for the number only', async () => {
    textSize(2);
    await show();
    await expect(screen.press('select-reminders')).rejects.toThrow('closed');
    await screen.press('more-menu');
    await screen.press('select-reminders');
    await screen.press('select-rent');
    expect(screen.texts()).toContain('1');
    expect(screen.texts()).not.toContain('1 Selected');
    const title = screen.all('TextView').find(t => t.props.text === '1')!;
    expect(title.props.modifiers).toContainEqual(expect.objectContaining({ $type: 'semantics', contentDescription: '1 Selected' }));
  });

  test('counts, selects all and completes', async () => {
    await start();
    expect(screen.texts()).toContain('0 Selected');
    expect(screen.isEnabled('bulk-complete')).toBe(false);
    await screen.press('select-rent');
    expect(screen.texts()).toContain('1 Selected');
    expect(screen.modifier('select-rent', 'spoken')?.selected).toBe(true);
    await screen.press('select-all');
    expect(screen.texts()).toContain('5 Selected');
    await screen.press('select-trip');
    await screen.press('bulk-complete');
    expect(tasks().rent.completed).toBe(true);
    expect(tasks().trip.completed).toBe(false);
    expect(screen.has('add-task')).toBe(true);
  });

  test.each(['move', 'date', 'tag', 'delete'])('%s opens, and Cancel keeps the selection', async kind => {
    await start();
    await screen.press('select-rent');
    await screen.press('bulk-' + kind);
    await screen.press('panel-cancel');
    expect(screen.has('panel-cancel')).toBe(false);
    expect(screen.texts()).toContain('1 Selected');
  });

  test.each(['selection-done', 'back', 'screen-back'])('ends with %s', async way => {
    await start();
    if (way === 'back') await screen.back();
    else await screen.press(way);
    expect(screen.has('add-task')).toBe(true);
    expect(goBack).not.toHaveBeenCalled();
  });
});

describe('Back', () => {
  test('closes the search, then ends editing with the title saved, then leaves', async () => {
    await show();
    await screen.press('list-search');
    expect(editingActivity.getSnapshot()).toBe(1);
    await screen.type('list-search-field', 'rent');
    await edit('rent');
    await send('text', 'Pay the rent');
    expect(await screen.back()).toBe(true);
    expect(screen.has('list-search-field')).toBe(false);
    expect(ui().editingUid).toBe('rent');
    expect(await screen.back()).toBe(true);
    expect(ui().editingUid).toBeUndefined();
    expect(tasks().rent.title).toBe('Pay the rent');
    expect(await screen.back()).toBe(false);
  });

  test('leaves the screen after a sync deleted the edited row', async () => {
    await show();
    await edit('rent');
    await send('text', 'typed');
    await act(async () => fx.workspace.store.transact(tx => {
      const [key] = [...fx.workspace.store.getState().tables.tasks].find(([, row]) => row.data.task.uid === 'rent')!;
      tx.remove('tasks', key);
    }));
    expect(fields()).toHaveLength(0);
    expect(list().editing).toBeUndefined();
    expect(editingActivity.getSnapshot()).toBe(0);
    expect(await screen.back()).toBe(false);
    // Search and + work as before.
    await screen.press('list-search');
    expect(await screen.back()).toBe(true);
    expect(await screen.back()).toBe(false);
    await screen.press('add-task');
    expect(fields()).toHaveLength(1);
  });

  test('leaves at once when the parent of the edited row was folded, with the title saved', async () => {
    await show();
    await edit('hotel');
    await send('text', 'Book the hotel');
    await screen.press('disclosure-trip');
    expect(fields()).toHaveLength(0);
    expect(await screen.back()).toBe(false);
    await act(async () => root.render(<></>));
    expect(tasks().hotel.title).toBe('Book the hotel');
  });

  test('the arrow saves the title and leaves', async () => {
    await show();
    await edit('rent');
    await send('text', 'Pay the rent');
    await screen.press('screen-back');
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(tasks().rent.title).toBe('Pay the rent');
  });
});

test('notices of the list show one after another', async () => {
  await show();
  await act(async () => fx.source.note('Something happened.'));
  expect(screen.texts()).toContain('Something happened.');
  await screen.press('notice-ok');
  expect(fx.source.getSnapshot().notice).toBeUndefined();
});

test('settings that could not be read can be tried again, and the screen can be left', async () => {
  let isBroken = true;
  await show(TASKS, {
    prepare: async () => {
      jest.spyOn(fx.meta, 'listPrefs').mockReturnValue(undefined);
      const read = fx.meta.getListPrefs.bind(fx.meta);
      jest.spyOn(fx.meta, 'getListPrefs').mockImplementation(async id => { if (isBroken) throw new Error('disk'); return read(id); });
    },
  });
  expect(screen.all('ReorderableList')).toEqual([]);
  await screen.press('screen-back');
  expect(goBack).toHaveBeenCalledTimes(1);
  isBroken = false;
  await screen.press('retry-list-settings');
  expect(rows()).toHaveLength(5);
});

describe('a list that is deleted elsewhere while it is open', () => {
  const MESSAGE = 'This list was deleted.';
  const goAway = async () => {
    let back = () => {};
    await act(async () => { back = deleteElsewhere(fx.workspace, fx.listId); });
    return () => act(async () => back());
  };

  test('says so and offers only Back, until it is there again', async () => {
    await show();
    const back = await goAway();
    expect(screen.texts()).toContain(MESSAGE);
    expect(screen.get('list-heading').props.text).toBe('Test');
    expect(rows()).toEqual([]);
    expect(screen.has('add-task')).toBe(false);
    for (const id of ['list-search', 'more-menu']) expect(screen.isEnabled(id)).toBe(false);
    expect(screen.has('gone-typed')).toBe(false);
    await screen.press('screen-back');
    expect(goBack).toHaveBeenCalledTimes(1);
    await back();
    expect(screen.texts()).not.toContain(MESSAGE);
    expect(rows()).toEqual(['trip', '>hotel', '>train', 'rent', 'milk']);
    await edit('rent');
    await send('text', 'Pay the rent');
    await screen.back();
    expect(tasks().rent.title).toBe('Pay the rent');
    await screen.press('add-task');
    expect(fields()).toHaveLength(1);
  });

  test.each(['a stored title', 'a new one'])('keeps what was typed into %s, to copy it', async which => {
    await show();
    if (which === 'a stored title') await edit('rent');
    else {
      await screen.press('add-task');
      await send('focus');
    }
    await send('text', 'Pay the landlord');
    const back = await goAway();
    expect(fields()).toEqual([]);
    expect(rows()).toEqual([]);
    expect(screen.get('gone-typed').props.text).toBe('Pay the landlord');
    await screen.press('gone-copy');
    expect(copyText).toHaveBeenLastCalledWith('Pay the landlord');
    expect(screen.has('notice-ok')).toBe(false);
    await back();
    expect(screen.get('gone-typed').props.text).toBe('Pay the landlord');
    expect(fields()).toEqual([]);
    // Back leaves the screen, and doesn't end an edit.
    expect(await screen.back()).toBe(false);
  });

  test('keeps the letters that JavaScript has not heard of yet', async () => {
    await show();
    await screen.press('add-task');
    await send('focus');
    await send('text', 'mil');
    const { move, line, uid, typed } = field();
    typed.value = [{ n: ++count, move, line, kind: 'text', row: uid, text: 'milk', to: null }];
    await goAway();
    expect(screen.get('gone-typed').props.text).toBe('milk');
  });

  test('takes its open sheet and the selection with it', async () => {
    await show();
    await screen.press('more-menu');
    await screen.press('list-settings');
    expect(screen.all('Sheet')).toHaveLength(1);
    const back = await goAway();
    expect(screen.all('Sheet')).toEqual([]);
    await back();
    await screen.press('more-menu');
    await screen.press('select-reminders');
    expect(screen.has('select-all')).toBe(true);
    await (await goAway())();
    expect(screen.has('select-all')).toBe(false);
    expect(screen.isEnabled('more-menu')).toBe(true);
  });

  test('deleted by the user on this device it says nothing', async () => {
    await show();
    await act(async () => { await fx.workspace.deleteList(fx.listId); });
    expect(screen.texts()).not.toContain(MESSAGE);
  });
});
