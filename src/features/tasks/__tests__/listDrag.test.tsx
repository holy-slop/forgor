import { act } from 'react';
import type { DragMove } from '../../../../modules/native-drag';
import type { Task } from '../../../model';
import { listFixture } from '../../__tests__/helpers/workspaceSource';
import { renderList } from './helpers/listScreen';

/**
 * Dragging in a task list, and how many rows a change renders: `DragRows` mounts every row of the
 * list, so a long one must not render them all. The rows and title editors are the real ones.
 */

jest.mock('../../../../modules/native-drag');
jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  return {
    List: (props: any) => React.createElement('List', props),
    TextField: function TextField({ ref, ...props }: any) {
      const [handle] = React.useState(() => ({ blur: async () => {}, focus: async () => {}, setSelection: async () => {} }));
      React.useImperativeHandle(ref, () => handle, [handle]);
      return React.createElement('TextField', props);
    },
    useNativeState: (initial: string) => React.useState(() => ({ value: initial }))[0],
    SwipeActions: Object.assign((props: any) => React.createElement('SwipeActions', props), { Actions: 'Actions' }),
    Toolbar: 'Toolbar', ZStack: 'ZStack', Button: 'Button', Text: 'Text', Spacer: 'Spacer',
    HStack: 'HStack', Image: 'Image', VStack: 'VStack', Group: 'Group',
  };
});
const mockRendered: string[] = [];
// The real row and its own comparison, with every render noted.
jest.mock('../TaskRow', () => {
  const React = jest.requireActual('react');
  const actual = jest.requireActual('../TaskRow');
  const { type: render, compare } = actual.TaskRow;
  const TaskRow = React.memo(function TaskRow(props: any) {
    mockRendered.push(props.row.uid);
    return render(props);
  }, compare);
  return { ...actual, TaskRow };
});
jest.mock('../../../platform/openLinkNatively', () => ({ openLinkNatively: jest.fn() }));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../ListPanel', () => ({ ListPanel: 'Panel' }));
jest.mock('../../../ui/components/ListHeading', () => ({ ListHeading: 'Heading', useTitleInBar: () => ({}) }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/BottomSearchField', () => ({ BottomSearchField: 'Search' }));
jest.mock('../../../ui/components/AddBubble', () => ({ AddBubble: 'Add', AddBubbleInset: 'Inset' }));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));

// The 800 ms fallbacks and the 1.5 s a completed row stays never run by themselves.
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

jest.setTimeout(30_000); // 500 rows on a busy machine

const TREE = [
  { uid: 'a', title: 'A', sortOrder: 1000 },
  { uid: 'b', title: 'B', parentUid: 'a', sortOrder: 1000 },
  { uid: 'c', title: 'C', sortOrder: 2000 },
  { uid: 'd', title: 'D', sortOrder: 3000 },
];

async function setup(tasks: (Partial<Task> & { title: string })[] = TREE, sync?: () => Promise<void>) {
  const fx = await listFixture(tasks);
  const dispatch = jest.spyOn(fx.source, 'dispatch');
  const { root, get } = await renderList(fx, { sync });
  const drag = (): { onMove(move: DragMove): void; nesting: boolean; enabled: boolean } =>
    get('task-list').modifiers.find((m: any) => m.dragContainer).dragContainer;
  const ui = () => fx.source.getSnapshot().ui;
  /** The visible rows with their level, as the drag sees them. */
  const rows = () => {
    const uids = root.container.queryAll((i) => i.type === 'SwipeActions').map((row) =>
      String(row.queryAll((i) => /^title-(input-)?/.test(i.props.testID as string))[0].props.testID).replace(/^title-(input-)?/, ''));
    return uids.map((uid, i) => uid + get('DragRows').depths[i]).join(' ');
  };
  const drop = (move: Omit<DragMove, 'collection'>, onMove = drag().onMove) =>
    act(async () => onMove({ collection: 'list', ...move }));
  const setReadOnly = (readOnly: boolean) => act(async () => fx.workspace.store.transact((tx) =>
    tx.put('lists', fx.listId, { ...tx.get('lists', fx.listId)!.data, readOnly })));
  /** A sync that deletes the task. */
  const lose = (uid: string) => act(async () => {
    const id = fx.workspace.store.getState().index.taskIdByUid.get(fx.listId)!.get(uid)!;
    fx.workspace.store.transact((tx) => tx.remove('tasks', id));
  });
  dispatch.mockClear();
  return { fx, root, get, drag, dispatch, ui, rows, drop, lose, setReadOnly };
}

describe('a drop', () => {
  test('the rows are one collection, with their levels', async () => {
    const { root, get, drag, rows } = await setup();
    expect(get('DragRows').collection).toBe('list');
    expect(rows()).toBe('a0 b1 c0 d0');
    expect(drag().nesting).toBe(true);
    await act(async () => root.unmount());
  });

  test('makes a task the first subtask of another', async () => {
    const { root, drop, rows, fx } = await setup();
    await drop({ id: 'd', parent: 'a', before: 'b' });
    expect(rows()).toBe('a0 d1 b1 c0');
    expect(fx.workspace.task(fx.listId, 'd')?.parentUid).toBe('a');
    await act(async () => root.unmount());
  });

  test('takes a subtask out where it is', async () => {
    const { root, drop, rows, fx } = await setup();
    await drop({ id: 'b', before: 'c' });
    expect(rows()).toBe('a0 b0 c0 d0');
    expect(fx.workspace.task(fx.listId, 'b')?.parentUid).toBeUndefined();
    await act(async () => root.unmount());
  });

  test('into a collapsed task makes it the last subtask and expands that task', async () => {
    const { root, drop, rows, fx, ui } = await setup();
    await act(async () => { fx.source.dispatch({ type: 'toggleCollapsed', uid: 'a' }); });
    expect(rows()).toBe('a0 c0 d0');
    await drop({ id: 'd', parent: 'a', before: 'c' });
    expect(ui().collapsed.has('a')).toBe(false);
    expect(rows()).toBe('a0 b1 d1 c0');
    await act(async () => root.unmount());
  });

  test('that changes nothing dispatches nothing', async () => {
    const { root, drop, dispatch } = await setup();
    await drop({ id: 'c', before: 'd' });
    await drop({ id: 'd' });
    await drop({ id: 'b', parent: 'a', before: 'c' });
    expect(dispatch).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  test.each([
    ['the new parent', 'a', { id: 'd', parent: 'a' }],
    ['the next row', 'c', { id: 'd', before: 'c' }],
    ['the dragged task', 'd', { id: 'd', parent: 'a', before: 'b' }],
  ])('moves nothing once a sync removed %s', async (_, gone, move) => {
    const { root, drag, drop, dispatch, lose, ui } = await setup();
    const { onMove } = drag();
    await lose(gone);
    const { tasks } = ui();
    await drop(move, onMove); // from before the sync arrived
    await drop(move);
    expect(dispatch).not.toHaveBeenCalled();
    expect(ui().tasks).toBe(tasks);
    await act(async () => root.unmount());
  });

  test('a list that became read-only refuses it and expands nothing', async () => {
    const { root, drag, drop, fx, ui, setReadOnly } = await setup();
    await act(async () => { fx.source.dispatch({ type: 'toggleCollapsed', uid: 'a' }); });
    const { onMove } = drag();
    await setReadOnly(true);
    await drop({ id: 'd', parent: 'a', before: 'c' }, onMove);
    expect(ui().tasks.d.parentUid).toBeUndefined();
    expect(ui().collapsed.has('a')).toBe(true);
    await act(async () => root.unmount());
  });
});

describe('dragging is on only where a drop has a clear place', () => {
  type Screen = Awaited<ReturnType<typeof setup>>;
  const press = (s: Screen, id: string) => act(async () => { s.get(id).onPress(); });

  test.each<[string, (s: Screen) => Promise<unknown>, (s: Screen) => Promise<unknown>]>([
    ['sorted by title',
      s => act(async () => s.get('Bar').preferences('title', false)),
      s => act(async () => s.get('Bar').preferences('manual', false))],
    ['with an empty search open',
      s => act(async () => s.get('Bar').onSearch()),
      s => act(async () => s.get('Search').onCancel())],
    ['with a search typed',
      async s => {
        await act(async () => s.get('Bar').onSearch());
        await act(async () => s.get('Search').onChange('A'));
      },
      s => act(async () => s.get('Search').onCancel())],
    ['in multi-select',
      s => act(async () => s.get('Bar').select(true)),
      s => act(async () => s.get('Bar').select(false))],
    ['in a read-only list', s => s.setReadOnly(true), s => s.setReadOnly(false)],
    ['while a title is edited',
      s => press(s, 'title-c'),
      async s => {
        await act(async () => s.get('title-input-c').onFocusChange(true));
        await act(async () => s.get('title-input-c').onFocusChange(false));
      }],
    ['with details open',
      async s => {
        await press(s, 'title-c');
        await press(s, 'info-c');
        expect(s.get('Details').target).toEqual({ listId: s.fx.listId, uid: 'c' });
        expect(s.ui().editingUid).toBeUndefined();
      },
      s => act(async () => s.get('Details').onClose())],
    ['with a panel open',
      s => act(async () => s.get('Bar').open({ kind: 'info' })),
      s => act(async () => s.get('Panel').onClose(false))],
  ])('off %s', async (_, enter, leave) => {
    const s = await setup();
    expect(s.drag().enabled).toBe(true);
    await enter(s);
    expect(s.drag().enabled).toBe(false);
    await leave(s);
    expect(s.drag().enabled).toBe(true);
    await act(async () => s.root.unmount());
  });
});

describe('a list of 500 tasks', () => {
  // Every kind of row content: subtasks, notes, tags, dates, links.
  const many = Array.from({ length: 500 }, (_, i) => ({
    uid: 't' + i, title: 'Task ' + i, sortOrder: (i + 1) * 1000,
    ...(i % 5 === 1 ? { parentUid: 't' + (i - 1) } : {}),
    ...(i % 5 === 2 ? { notes: 'Note', tags: ['home'] } : {}),
    ...(i % 5 === 3 ? { due: '2030-01-01', url: 'https://example.com' } : {}),
  }));
  async function long(sync?: () => Promise<void>) {
    const s = await setup(many, sync);
    expect(new Set(mockRendered).size).toBe(500);
    /** The rows rendered while `change` runs. */
    const during = async (change: () => unknown) => {
      mockRendered.length = 0;
      await act(async () => { await change(); });
      return [...mockRendered];
    };
    return { ...s, during };
  }
  beforeEach(() => { mockRendered.length = 0; });

  test('typing in a title renders at most its row, Return at most three', async () => {
    const { root, get, during, ui } = await long();
    expect((await during(() => get('title-t250').onPress())).length).toBeLessThanOrEqual(1);
    expect((await during(() => get('title-input-t250').onFocusChange(true))).length).toBeLessThanOrEqual(1);
    for (const text of ['Task 250 t', 'Task 250 tomorrow', 'Task 250!']) {
      const rendered = await during(() => get('title-input-t250').onTextChange(text));
      expect(rendered.filter((uid) => uid !== 't250')).toEqual([]);
      expect(rendered.length).toBeLessThanOrEqual(1);
    }
    const onReturn = await during(() => get('title-input-t250').onTextChange('Task 250!\n'));
    const added = ui().editingUid!;
    expect(added).not.toBe('t250');
    expect(onReturn).toContain(added);
    expect(onReturn.length).toBeLessThanOrEqual(3);
    // The keyboard moves on: the new row takes focus, the old one gives it up.
    const handOff = await during(async () => {
      get('title-input-' + added).onFocusChange(true);
      get('title-input-t250')?.onFocusChange(false);
    });
    expect(handOff.length).toBeLessThanOrEqual(3);
    expect(ui().tasks.t250.title).toBe('Task 250!');
    await act(async () => root.unmount());
  });

  test('+, completing, collapsing and a drop render only the rows they change', async () => {
    const { root, get, during, drag, ui } = await long();
    expect((await during(() => get('check-t100').onPress())).filter((uid) => !['t100', 't101'].includes(uid))).toEqual([]);
    expect(await during(() => get('disclosure-t200').onPress())).toEqual(['t200']);
    expect((await during(() => drag().onMove({ id: 't300', collection: 'list', before: 't205' }))).length).toBeLessThanOrEqual(4);
    expect((await during(() => get('add-task').onPress())).length).toBeLessThanOrEqual(1);
    expect(ui().editingUid).toBeDefined();
    await act(async () => root.unmount());
  });

  test('opening the settings renders no row, refreshing only the one that the sync changed', async () => {
    const s = await long(async () => s.fx.workspace.store.transact((tx) => {
      const id = tx.state().index.taskIdByUid.get(s.fx.listId)!.get('t400')!;
      const row = tx.get('tasks', id)!.data;
      tx.put('tasks', id, { ...row, task: { ...row.task, title: 'Changed' } });
    }));
    expect(await s.during(() => s.get('Bar').onRefresh())).toEqual(['t400']);
    expect(s.ui().tasks.t400.title).toBe('Changed');
    expect(await s.during(() => s.get('Bar').open({ kind: 'info' }))).toEqual([]);
    await act(async () => s.root.unmount());
  });
});

test('a due date that is overdue meanwhile, or no longer today, shows it with the next change in the list', async () => {
  jest.setSystemTime(new Date(2030, 0, 1, 12));
  const due = new Date(2030, 0, 1, 13).toISOString();
  const { root, get } = await setup([{ uid: 'a', title: 'A', due, sortOrder: 1 }, { uid: 'b', title: 'B', sortOrder: 2 }]);
  const shown = () => root.container.queryAll((i) => i.type === 'Text')
    .filter((i) => i.props.modifiers?.some((m: any) => m.$type === 'font' && m.textStyle === 'footnote'))
    .map((i) => [String(i.children[0]).split(' ')[0], JSON.stringify(i.props.modifiers).includes('"red"')]);
  expect(shown()).toEqual([['Today', false]]);
  jest.setSystemTime(new Date(2030, 0, 1, 14));
  await act(async () => get('title-b').onPress());
  expect(shown()).toEqual([['Today', true]]);
  jest.setSystemTime(new Date(2030, 0, 2, 9));
  await act(async () => get('info-b').onPress());
  expect(shown()).toEqual([['Jan', true]]);
  await act(async () => root.unmount());
});
