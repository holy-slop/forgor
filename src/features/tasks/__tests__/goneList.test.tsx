import { act } from 'react';
import { createRoot } from 'test-renderer';

import { copyText } from '../../../platform/clipboard';
import { deleteElsewhere } from '../../__tests__/helpers/elsewhere';
import { listFixture } from '../../__tests__/helpers/workspaceSource';
import { launchPlan } from '../../deck/__tests__/helpers/launch';
import { DeckBoardScreen } from '../../deck/DeckBoardScreen';
import { renderList } from './helpers/listScreen';

/** A list or a board that a sync deletes while its screen is open (iOS), and that comes back. */

jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const wrapper = ({ children }: any) => children ?? null;
  return new Proxy({
    List: Object.assign(({ children, modifiers }: any) => React.createElement('ListHost', { modifiers }, children), { ForEach: jest.requireActual('@expo/ui/swift-ui').List.ForEach }),
    TabView: Object.assign(wrapper, { Tab: wrapper }),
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
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));
jest.mock('../../deck/BoardSettings', () => ({ BoardSettings: 'BoardSettings' }));

type Root = ReturnType<typeof createRoot>;
const byId = (root: Root, id: string): any => root.container.queryAll(i => i.props.testID === id)[0]?.props;
const ofType = (root: Root, type: string) => root.container.queryAll(i => i.type === type).map(i => i.props as any);
const fields = (root: Root) => ofType(root, 'TextField');
const shows = (root: Root, title: string) => ofType(root, 'ContentUnavailableView').some(view => view.title === title);
const typedText = (root: Root) => byId(root, 'gone-typed')?.children;
const isOff = ({ modifiers }: any) => modifiers.some((m: any) => m.disabled === true);
const type = (root: Root, value: string) => act(async () => {
  const field = fields(root)[0];
  field.text.value = value;
  field.onTextChange(value);
});

describe('a list', () => {
  async function open() {
    const fx = await listFixture([{ uid: 'a', title: 'Alpha', sortOrder: 1 }, { uid: 'b', title: 'Beta', sortOrder: 2 }]);
    const { root } = await renderList(fx);
    return { ...fx, root, bar: () => ofType(root, 'Bar')[0], tap: async (uid: string) => {
      await act(async () => byId(root, 'title-' + uid).onPress());
      await act(async () => fields(root)[0].onFocusChange(true));
    } };
  }
  const MESSAGE = 'This list was deleted.';

  test('says so, takes no edit, and works again when it is back', async () => {
    const { workspace, listId, root, bar, tap, source } = await open();
    let back = () => {};
    await act(async () => { back = deleteElsewhere(workspace, listId); });
    expect(shows(root, MESSAGE)).toBe(true);
    expect(byId(root, 'add-task')).toBeUndefined();
    expect(byId(root, 'gone-copy')).toBeUndefined();
    expect(bar()).toMatchObject({ locked: true, readOnly: true, selected: undefined });
    for (const kind of ['info', 'clear'] as const) await act(async () => bar().open({ kind }));
    await act(async () => bar().select(true));
    await act(async () => bar().onSearch());
    expect(ofType(root, 'BottomSheet')).toEqual([]);
    expect(bar().selected).toBeUndefined();
    expect(fields(root)).toEqual([]);
    await act(async () => back());
    expect(shows(root, MESSAGE)).toBe(false);
    expect(bar().locked).toBe(false);
    await tap('b');
    await type(root, 'Better');
    await act(async () => fields(root)[0].onFocusChange(false));
    expect(source.getSnapshot().ui.tasks.b.title).toBe('Better');
    await act(async () => byId(root, 'add-task').onPress());
    expect(fields(root)).toHaveLength(1);
    await act(async () => root.unmount());
  });

  test.each(['a new reminder', 'a stored one'])('keeps the title that was typed for %s, to copy it', async which => {
    const { workspace, listId, root, tap } = await open();
    if (which === 'a stored one') await tap('a');
    else await act(async () => byId(root, 'add-task').onPress());
    await type(root, 'Alphabet');
    let back = () => {};
    await act(async () => { back = deleteElsewhere(workspace, listId); });
    expect(shows(root, MESSAGE)).toBe(true);
    expect(fields(root)).toEqual([]);
    expect(typedText(root)).toBe('Alphabet');
    expect(isOff(ofType(root, 'ListHost')[0])).toBe(false);
    await act(async () => byId(root, 'gone-copy').onPress());
    expect(copyText).toHaveBeenLastCalledWith('Alphabet');
    // Still there when the list is back, where no row is edited.
    await act(async () => back());
    expect(shows(root, MESSAGE)).toBe(false);
    expect(typedText(root)).toBe('Alphabet');
    expect(fields(root)).toEqual([]);
    expect(byId(root, 'title-a')).toBeDefined();
    await act(async () => root.unmount());
  });

  test('says nothing of a title that was only looked at', async () => {
    const { workspace, listId, root, tap } = await open();
    await tap('a');
    await act(async () => { deleteElsewhere(workspace, listId); });
    expect(typedText(root)).toBeUndefined();
    await act(async () => root.unmount());
  });

  test('closes its open sheet, ends selecting and searching', async () => {
    const { workspace, listId, root, bar } = await open();
    await act(async () => bar().select(true));
    await act(async () => bar().all());
    await act(async () => bar().open({ kind: 'date' }));
    expect(ofType(root, 'BottomSheet')).toHaveLength(1);
    let back = () => {};
    await act(async () => { back = deleteElsewhere(workspace, listId); });
    expect(ofType(root, 'BottomSheet')).toEqual([]);
    await act(async () => back());
    expect(bar()).toMatchObject({ locked: false, selected: undefined });
    await act(async () => root.unmount());
  });

  test('deleted by the user on this device says nothing', async () => {
    const { workspace, listId, root } = await open();
    await act(async () => { await workspace.deleteList(listId); });
    expect(shows(root, MESSAGE)).toBe(false);
    await act(async () => root.unmount());
  });
});

describe('a board', () => {
  const MESSAGE = 'This board was deleted.';
  async function open(view: 'list' | 'columns') {
    const fx = await launchPlan();
    await fx.meta.setBoardPrefs(fx.board, { view });
    const root = createRoot();
    await act(async () => root.render(<DeckBoardScreen session={fx.session} meta={fx.meta} onOpen={jest.fn()} active />));
    return { ...fx, root };
  }

  test.each(['list', 'columns'] as const)('in %s view says so, takes no edit, and works again when it is back', async view => {
    const { workspace, board, root, session, columns } = await open(view);
    await act(async () => byId(root, 'add-card').onPress());
    await type(root, 'A new card');
    let back = () => {};
    await act(async () => { back = deleteElsewhere(workspace, board); });
    expect(shows(root, MESSAGE)).toBe(true);
    expect(fields(root)).toEqual([]);
    for (const id of ['add-card', 'add-column']) expect(byId(root, id)).toBeUndefined();
    expect(typedText(root)).toBe('A new card');
    expect(isOff(ofType(root, 'ZStack')[0])).toBe(false);
    await act(async () => byId(root, 'gone-copy').onPress());
    expect(copyText).toHaveBeenLastCalledWith('A new card');
    await act(async () => back());
    expect(shows(root, MESSAGE)).toBe(false);
    // Offered for a new card, as after a card was deleted.
    expect(session.getSnapshot().notice).toContain('Tap Add to resume');
    await act(async () => byId(root, 'add-card').onPress());
    expect(fields(root)[0].text.value).toBe('A new card');
    await act(async () => fields(root)[0].onFocusChange(true));
    await act(async () => fields(root)[0].onFocusChange(false));
    expect(session.cardsOf(columns.todo).at(-1)?.title).toBe('A new card');
    await act(async () => root.unmount());
  });
});

test('a new card whose column is deleted elsewhere keeps its title for another one', async () => {
  const { workspace, session, columns, meta } = await launchPlan();
  const root = createRoot();
  await act(async () => root.render(<DeckBoardScreen session={session} meta={meta} onOpen={jest.fn()} active />));
  await act(async () => byId(root, 'add-card').onPress());
  await type(root, 'A new card');
  await act(async () => workspace.store.transact(tx => tx.remove('columns', columns.todo)));
  expect(session.getSnapshot().recoveredTitle).toBe('A new card');
  await act(async () => root.unmount());
});
