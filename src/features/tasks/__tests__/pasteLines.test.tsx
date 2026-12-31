import { act, Fragment, useLayoutEffect, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';

import type { BoardSession } from '../../../data/store/boardSession';
import { ZWSP } from '../../../ui/returnKey';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { listFixture, workspaceHome } from '../../__tests__/helpers/workspaceSource';
import { launchPlan } from '../../deck/__tests__/helpers/launch';
import { rowKey, useCardEntry, type CardEntry } from '../../deck/CardEntry';
import { SmartScreen } from '../../smart/SmartScreen';
import type { Sort } from '../listLogic';
import { renderList } from './helpers/listScreen';

/**
 * Several lines pasted into a title on iOS, through the real rows and title editors (as in
 * `keyboardHandoff.test.tsx`): one reminder or card per line, by the rules of a row made with Return.
 * Android: `titleTyping.android.test.tsx`.
 */

jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const wrapper = ({ children }: any) => children ?? null;
  return new Proxy({
    List: Object.assign(wrapper, { ForEach: jest.requireActual('@expo/ui/swift-ui').List.ForEach }),
    TextField: function TextField({ ref, ...props }: any) {
      const [handle] = React.useState(() => ({ blur: async () => {}, focus: async () => {}, setSelection: async () => {} }));
      React.useImperativeHandle(ref, () => handle, [handle]);
      return React.createElement('TextField', props);
    },
    useNativeState: (initial: string) => React.useState(() => ({ value: initial }))[0],
    Alert: () => null, SwipeActions: Object.assign(wrapper, { Actions: () => null }), Toolbar: Object.assign(wrapper, { Content: () => null }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy(
  { shapes: { rectangle: () => {}, circle: () => {}, roundedRectangle: () => {} }, Animation: { easeInOut: () => {}, easeOut: () => {}, snappy: () => {} } },
  { get: (obj, key: string) => Reflect.get(obj, key) ?? ((value: unknown) => ({ [key]: value })) },
));
jest.mock('../../../platform/openLinkNatively', () => ({ openLinkNatively: jest.fn() }));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));

const NOW = new Date(2026, 11, 16, 12);
beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] }));
afterEach(() => jest.useRealTimers());

type Root = ReturnType<typeof createRoot>;
const byId = (root: Root, id: string): any => root.container.queryAll(i => i.props.testID === id)[0]?.props;
const fields = (root: Root): any[] => root.container.queryAll(i => i.type === 'TextField' && String(i.props.testID).startsWith('title-input-')).map(i => i.props);
const uidOf = (field: any) => field.testID.slice('title-input-'.length);
/** What the native side does: the user's edit is in the state, then `onTextChange` runs. */
const edit = (field: any, value: string) => act(async () => {
  field.text.value = value;
  field.onTextChange(value);
});
/** UIKit hands the focus on from one field to another. */
const moveFocus = async (from: any, to: any) => {
  await act(async () => to.onFocusChange(true));
  await act(async () => from.onFocusChange(false));
};

async function list(sort: Sort = 'manual') {
  const fx = await listFixture([
    { uid: 'b', title: 'Beta', sortOrder: 1 },
    { uid: 's', title: 'Sub', sortOrder: 1, parentUid: 'b' },
    { uid: 'd', title: 'Delta', sortOrder: 2 },
  ]);
  await fx.meta.setListPrefs(fx.listId, { sort, showCompleted: false });
  const { root } = await renderList(fx);
  const ui = () => fx.source.getSnapshot().ui;
  const shown = () => root.container.queryAll(i => /^(title|title-input)-/.test(i.props.testID ?? '')).map(i => i.type === 'TextField'
    ? i.props.text.value : ui().tasks[i.props.testID.slice('title-'.length)].title);
  const tap = async (uid: string) => {
    await act(async () => byId(root, 'title-' + uid).onPress());
    await act(async () => fields(root)[0].onFocusChange(true));
  };
  const stored = () => fx.workspace.store.getState().index.tasksByList.get(fx.listId)!;
  return { ...fx, root, ui, shown, tap, stored };
}

test('each line is a row below the last, at the same level, and the keyboard goes to the last one', async () => {
  const { root, ui, shown, tap, stored } = await list();
  await tap('b');
  const [first] = fields(root);
  await edit(first, 'Beta one\ntwo\n\n  three \nfour');
  // As after a Return, below the subtasks. The first field keeps the focus until the last one takes it.
  expect(shown()).toEqual(['Beta one', 'Sub', 'two', 'three', 'four', 'Delta']);
  const [from, to] = fields(root);
  expect(uidOf(from)).toBe('b');
  expect(uidOf(to)).toBe(ui().editingUid);
  // The last line isn't stored before its edit ends, as when it is typed.
  expect(Object.values(stored()).map(t => t.title).sort()).toEqual(['Beta one', 'Delta', 'Sub', 'three', 'two']);
  await moveFocus(from, to);
  expect(fields(root).map(uidOf)).toEqual([ui().editingUid]);
  // Typing goes on there, and Return as ever.
  await edit(fields(root)[0], 'fourth');
  await edit(fields(root)[0], 'fourth\n');
  expect(shown()).toEqual(['Beta one', 'Sub', 'two', 'three', 'fourth', ZWSP, 'Delta']);
  await act(async () => root.unmount());
  expect(Object.values(stored()).map(t => t.title).sort()).toEqual(['Beta one', 'Delta', 'Sub', 'fourth', 'three', 'two']);
  expect(Object.values(stored()).filter(t => t.parentUid).map(t => t.title)).toEqual(['Sub']);
});

test('in a subtask, the lines are subtasks', async () => {
  const { root, tap, stored } = await list();
  await tap('s');
  await edit(fields(root)[0], 'Sub\ntwo\nthree');
  await act(async () => root.unmount());
  expect(Object.values(stored()).filter(t => t.parentUid === 'b').map(t => t.title).sort()).toEqual(['Sub', 'three', 'two']);
});

test('in a sorted list the lines stay together until the edit ends', async () => {
  const { root, shown, tap } = await list('title');
  await tap('b');
  const [first] = fields(root);
  await edit(first, 'Beta\nz\na\nm');
  expect(shown()).toEqual(['Beta', 'Sub', 'z', 'a', 'm', 'Delta']);
  const [from, to] = fields(root);
  await moveFocus(from, to);
  expect(shown()).toEqual(['Beta', 'Sub', 'z', 'a', 'm', 'Delta']);
  await act(async () => fields(root)[0].onFocusChange(false));
  expect(shown()).toEqual(['a', 'Beta', 'Sub', 'Delta', 'm', 'z']);
  await act(async () => root.unmount());
});

test('if the last row never takes the focus, its line is stored', async () => {
  const { root, tap, stored } = await list();
  await tap('d');
  await edit(fields(root)[0], 'Delta\ntwo\nthree');
  await act(async () => { jest.advanceTimersByTime(1000); });
  expect(Object.values(stored()).map(t => t.title).sort()).toEqual(['Beta', 'Delta', 'Sub', 'three', 'two']);
  await act(async () => root.unmount());
});

test('a line break at the end leaves a blank row, which goes with the edit', async () => {
  const { root, shown, tap, stored } = await list();
  await tap('d');
  await edit(fields(root)[0], 'Delta x\r\n');
  expect(shown()).toEqual(['Beta', 'Sub', 'Delta x', ZWSP]);
  await act(async () => root.unmount());
  expect(Object.values(stored()).map(t => t.title).sort()).toEqual(['Beta', 'Delta x', 'Sub']);
});

test('200 lines at once', async () => {
  const { root, tap, stored } = await list();
  await tap('d');
  const lines = Array.from({ length: 200 }, (_, i) => 'Line ' + i);
  await edit(fields(root)[0], 'Delta\n' + lines.join('\n'));
  await act(async () => root.unmount());
  const titles = Object.values(stored()).filter(t => !t.parentUid).sort((a, b) => a.sortOrder - b.sortOrder).map(t => t.title);
  expect(titles).toEqual(['Beta', 'Delta', ...lines]);
});

test('a list that has become read-only takes none: the text stays in the field', async () => {
  const { root, tap, stored, workspace, listId } = await list();
  await tap('d');
  const [field] = fields(root);
  await act(async () => {
    workspace.store.transact(tx => tx.put('lists', listId, { ...tx.get('lists', listId)!.data, readOnly: true }));
    field.text.value = 'Delta\ntwo\nthree';
    field.onTextChange('Delta\ntwo\nthree');
  });
  expect(field.text.value).toBe('Delta two three');
  expect(Object.values(stored())).toHaveLength(3);
  await act(async () => root.unmount());
});

test('Today: every line is due today', async () => {
  const fx = await listFixture([{ uid: 'a', title: 'Alpha', due: '2026-12-16' }]);
  const root = createRoot();
  await act(async () => root.render(withWorkspace(fx.workspace, (
    <SmartScreen services={workspaceHome(fx.workspace)} route="smart:Today" active close={jest.fn()} card={jest.fn()}
      deck={{ session: id => fx.workspace.boardSession(id), open: jest.fn() }} />
  ))));
  await act(async () => { fx.source.dispatch({ type: 'startEditing', uid: 'a' }); });
  await act(async () => fields(root)[0].onFocusChange(true));
  await edit(fields(root)[0], 'Alpha\ntwo\nthree\nfour');
  const [from, to] = fields(root);
  expect([from, to].map(f => f.text.value)).toEqual(['Alpha', 'four']);
  await moveFocus(from, to);
  await act(async () => root.unmount());
  const tasks = Object.values(fx.workspace.store.getState().index.tasksByList.get(fx.listId)!);
  expect(tasks.sort((a, b) => a.sortOrder - b.sortOrder).map(t => [t.title, t.due])).toEqual(
    ['Alpha', 'two', 'three', 'four'].map(title => [title, '2026-12-16']));
});

test('on a board, each line is a card below the last', async () => {
  const { session, columns } = await launchPlan();
  const before = session.cardsOf(columns.todo).map(c => c.title);
  const holder: { entry?: CardEntry } = {};
  function Column({ of }: { of: BoardSession }) {
    const { columns: shown, labels } = useSyncExternalStore(of.subscribe, of.getSnapshot);
    const entry = useCardEntry(of, { accent: 'blue', labels });
    useLayoutEffect(() => { holder.entry = entry; });
    const column = shown.find(c => c.id === columns.todo)!;
    return entry.rows(column).map(row => 'id' in row ? null : <Fragment key={rowKey(row)}>{entry.editor(row, column)}</Fragment>);
  }
  const root = createRoot();
  await act(async () => root.render(<Column of={session} />));
  await act(async () => holder.entry!.edit(session.cardsOf(columns.todo)[0]));
  await act(async () => fields(root)[0].onFocusChange(true));
  await edit(fields(root)[0], before[0] + '\ntwo\nthree\nfour');
  const [from, to] = fields(root);
  expect([from, to].map(f => f.text.value)).toEqual([before[0], 'four']);
  await moveFocus(from, to);
  expect(fields(root)).toHaveLength(1);
  await act(async () => root.unmount());
  expect(session.cardsOf(columns.todo).map(c => c.title)).toEqual([before[0], 'two', 'three', 'four', ...before.slice(1)]);
});
