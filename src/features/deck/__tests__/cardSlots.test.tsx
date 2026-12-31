import { act } from 'react';
import { createRoot } from 'test-renderer';

import type { EditableTitleProps } from '../../tasks/EditableTitle';
import type { NativeField } from '../../tasks/useKeyboardHandoff';
import { DeckBoardScreen } from '../DeckBoardScreen';
import { launchPlan } from './helpers/launch';

/**
 * Task 16b fix round 2: a focused title field must never remount. `@expo/ui`'s recycling
 * `List.ForEach` renders rows by slot (`index % capacity`), not by key, so a row whose index
 * changes is remounted; `recycling={false}` renders rows by key. The mock below does the same.
 */

const mockFields = new Map<string, EditableTitleProps>();
const mockHandles = new Map<string, NativeField>();
const mockMounts: string[] = [];
const mockSlot = ({ children }: { children: React.ReactNode }) =>
  jest.requireActual('react').createElement('Slot', null, children);
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));
jest.mock('../../tasks/EditableTitle', () => ({
  // Registers a native handle like the real field, and logs mounts and unmounts.
  EditableTitle: (props: EditableTitleProps) => {
    const React = jest.requireActual('react');
    mockFields.set(props.uid, props);
    const [handle] = React.useState(() => ({ blur: async () => {}, current: () => undefined }));
    React.useLayoutEffect(() => {
      mockMounts.push('mount ' + props.uid);
      mockHandles.set(props.uid, handle);
      props.registerField?.(props.uid, handle);
      return () => {
        mockMounts.push('unmount ' + props.uid);
        props.registerField?.(props.uid, null, handle);
      };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return React.createElement('EditableTitle', props);
  },
}));
jest.mock('../../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle', InfoButton: 'InfoButton' }));
jest.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: 1 }), PlatformColor: (name: string) => 'platform:' + name,
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'shapes'
    ? { rectangle: () => 'rectangle', circle: () => 'circle', roundedRectangle: () => 'roundedRectangle' }
    : key === 'Animation' ? { easeOut: (value: unknown) => ({ easeOut: value }) }
    : key === 'animation' ? (curve: unknown, value: unknown) => ({ animation: value })
    : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({
  Alert: Object.assign(() => null, { Trigger: 'Trigger', Actions: 'Actions', Message: 'Message' }),
  List: Object.assign((props: object) => jest.requireActual('react').createElement('List', props), {
    // Like `@expo/ui`: recycled rows by slot index, static rows (`recycling={false}`) by key.
    ForEach: function ForEach({ data, children, keyExtractor, recycling = true }: any) {
      const React = jest.requireActual('react');
      const { useRecycledRows } = jest.requireActual('../../../../node_modules/@expo/ui/build/recycling/useRecycledRows');
      const recycled = useRecycledRows({
        componentName: 'List.ForEach', Slot: mockSlot, data, keyExtractor, renderItem: children,
      });
      const rows = recycling ? recycled.rows : data.map((item: unknown, index: number) =>
        React.createElement(mockSlot, { key: keyExtractor(item) }, children({ item, index })));
      return React.createElement('ForEach', { recycling }, rows);
    },
  }),
  TabView: Object.assign((props: object) => jest.requireActual('react').createElement('TabView', props), { Tab: 'Tab' }),
  Toolbar: Object.assign(({ children }: React.PropsWithChildren) => children, { Content: 'Content' }),
  SwipeActions: Object.assign((props: object) => jest.requireActual('react').createElement('SwipeActions', props),
    { Actions: 'Actions' }),
  useNativeState: (value: string) => ({ value }),
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));

type Root = ReturnType<typeof createRoot>;
const mounted = new Set<Root>();
afterEach(async () => {
  for (const root of mounted) await act(async () => root.unmount());
  mounted.clear();
  mockFields.clear();
  mockHandles.clear();
  mockMounts.length = 0;
});

async function renderBoard() {
  const { session, meta, cards } = await launchPlan();
  await meta.setBoardPrefs(session.boardId, { view: 'list' });
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(<DeckBoardScreen session={session} meta={meta} onOpen={jest.fn()} active />));
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id && typeof i.type === 'string')[0]?.props;
  const press = (id: string) => act(async () => find(id).onPress());
  const editors = () => root.container.queryAll(i => i.type === 'EditableTitle').map(i => i.props as EditableTitleProps);
  const updates = jest.spyOn(session, 'updateCard');
  return { root, session, cards, find, press, editors, updates };
}

test('A: Return, then a tap on a title below: the tapped field never remounts', async () => {
  const { session, press, editors } = await renderBoard();
  const [todo] = session.getSnapshot().columns;
  const ids = todo.cards.map(c => c.id);
  await press('card-title-' + ids[0]);
  const first = editors()[0];
  await act(async () => first.onFocusTitle(first.uid));
  await act(async () => first.onSubmitTitle(first.uid, session.card(ids[0])!.title));
  const blank = editors().find(e => e.uid !== first.uid)!;
  await act(async () => blank.onFocusTitle(blank.uid));
  await press('card-title-' + ids[2]);
  const target = editors().find(e => e.uid !== blank.uid)!;
  // The blank row leaves once the tapped field has focus, and that card's row moves up by one.
  await act(async () => target.onFocusTitle(target.uid));
  expect(editors().map(e => e.uid)).toEqual([target.uid]);
  expect(mockMounts.filter(m => m.endsWith(' ' + target.uid))).toEqual(['mount ' + target.uid]);
});

test('B: a search, then a tap on a match that is not first: the field never remounts', async () => {
  const { cards, find, press, editors } = await renderBoard();
  await act(async () => find('board-search').onPress());
  await act(async () => find('list-search-field').onTextChange('analytics'));
  await press('card-title-' + cards.analytics);
  const field = editors()[0];
  // The search closes on the focus report and every card comes back above and around the analytics card.
  await act(async () => field.onFocusTitle(field.uid));
  expect(find('list-search-field')).toBeUndefined();
  expect(editors().map(e => e.uid)).toEqual([field.uid]);
  expect(mockMounts.filter(m => m.endsWith(' ' + field.uid))).toEqual(['mount ' + field.uid]);
});

test('a blur from a detached field neither ends the edit nor loses its text', async () => {
  const { session, cards, press, editors, updates } = await renderBoard();
  await press('card-title-' + cards.tshirts);
  const field = editors()[0];
  await act(async () => field.onFocusTitle(field.uid, mockHandles.get(field.uid)));
  // A field instance that is no longer the mounted one (e.g. remounted) reports a late blur.
  const stale: NativeField = { blur: async () => {} };
  await act(async () => field.onBlurTitle(field.uid, 'Typed late', stale));
  expect(editors().map(e => e.uid)).toEqual([field.uid]);
  expect(updates).not.toHaveBeenCalled();
  // A remount (on the next render) would start from the typed text, not the card's title.
  await act(async () => session.setDone(cards.announcement, true));
  expect(editors()[0].initialTitle).toBe('Typed late');
  // The mounted field's own blur still ends the edit and saves.
  await act(async () => field.onBlurTitle(field.uid, 'Typed late', mockHandles.get(field.uid)));
  expect(editors()).toHaveLength(0);
  expect(session.card(cards.tshirts)!.title).toBe('Typed late');
});

test('an editor shows the typed text when it renders again', async () => {
  const { press, editors, session, cards } = await renderBoard();
  await press('card-title-' + cards.tshirts);
  const field = editors()[0];
  field.drafts.set(field.uid, 'Half typed');
  await act(async () => session.setDone(cards.announcement, true));
  expect(editors()[0].initialTitle).toBe('Half typed');
});
