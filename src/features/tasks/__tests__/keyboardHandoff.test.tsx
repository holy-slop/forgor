import { act } from 'react';
import { AppState } from 'react-native';
import { listFixture } from '../../__tests__/helpers/workspaceSource';
import { renderList } from './helpers/listScreen';

/**
 * The keyboard hand-off through the real rows and title editors. The native TextField is a stub whose
 * appearance, focus and text events the test sends, as SwiftUI and UIKit would. Fake timers run only
 * where a test says so, so the 800 ms fallbacks cannot do the work.
 */

jest.mock('../../../../modules/native-drag');
jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const host = (name: string) => function Host(props: any) {
    return React.createElement(name, props);
  };
  return {
    List: 'List',
    // A stable handle, like the native view's: the ref attaches once per mount.
    TextField: function TextField({ ref, ...props }: any) {
      const [handle] = React.useState(() => ({
        blur: async () => {},
        focus: async () => {},
        setSelection: async () => {},
      }));
      React.useImperativeHandle(ref, () => handle, [handle]);
      return React.createElement('TextField', props);
    },
    useNativeState: (initial: string) => React.useState(() => ({ value: initial }))[0],
    Toolbar: 'Toolbar', ZStack: 'ZStack', Button: 'Button', Menu: 'Menu', Text: 'Text', Spacer: 'Spacer',
    HStack: 'HStack', Image: 'Image', VStack: 'VStack', BottomSheet: 'BottomSheet', Form: 'Form',
    Group: 'Group', SwipeActions: Object.assign(host('SwipeActions'), { Actions: 'Actions' }),
  };
});
jest.mock('../../../platform/openLinkNatively', () => ({ openLinkNatively: jest.fn() }));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../../../ui/components/ListHeading', () => ({ ListHeading: 'Heading', useTitleInBar: () => ({}) }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/BottomSearchField', () => ({ BottomSearchField: 'Search' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

async function setup(sort: 'manual' | 'title') {
  const fx = await listFixture([
    { uid: 'a', title: 'Alpha', sortOrder: 1 },
    { uid: 'b', title: 'Beta', sortOrder: 2, tags: ['home'] },
  ]);
  await fx.meta.setListPrefs(fx.listId, { sort, showCompleted: false });
  const { root } = await renderList(fx);
  const controller = fx.source;
  const field = (uid: string): any =>
    root.container.queryAll((i) => i.type === 'TextField' && i.props.testID === 'title-input-' + uid)[0]?.props;
  const button = (id: string): any =>
    root.container.queryAll((i) => i.type === id || i.props.testID === id)[0]?.props;
  const uids = () => Object.keys(controller.getSnapshot().ui.tasks);
  return { root, controller, field, button, uids };
}

// UIKit reports the two focus changes of a hand-off in either order.
test.each([
  ['manual', 'focus first'],
  ['manual', 'blur first'],
  ['title', 'focus first'],
  ['title', 'blur first'],
] as const)('Backspace on an empty new row (%s sort, %s) goes as soon as the row above takes focus', async (sort, order) => {
  const { root, controller, field, button, uids } = await setup(sort);
  const handOff = async (from: string, to: string) => {
    if (order === 'blur first') await act(async () => field(from)?.onFocusChange(false));
    await act(async () => field(to).onFocusChange(true));
    if (order === 'focus first') await act(async () => field(from)?.onFocusChange(false));
  };
  // Tap the last row's title: its editor mounts and takes focus.
  await act(async () => button('title-b').onPress());
  await act(async () => field('b').onFocusChange(true));
  // Return: a blank row opens below and takes focus.
  await act(async () => field('b').onTextChange('Beta\n'));
  const blank = controller.getSnapshot().ui.editingUid!;
  expect(blank).not.toBe('b');
  await handOff('b', blank);
  expect(field('b')).toBeUndefined();
  // Type, delete it again, then Backspace on the empty row.
  for (const value of ['\u200ba', '\u200baa', '\u200ba', '\u200b']) {
    await act(async () => field(blank).onTextChange(value));
  }
  await act(async () => field(blank).onTextChange(''));
  expect(controller.getSnapshot().ui.editingUid).toBe('b');
  expect(field(blank)).toBeDefined(); // still first responder until the row above takes over
  await handOff(blank, 'b');
  // No timer has run: the hand-off itself removed the blank row.
  expect(uids().sort()).toEqual(['a', 'b']);
  expect(field(blank)).toBeUndefined();
  expect(controller.getSnapshot().ui.editingUid).toBe('b');
  await act(async () => root.unmount());
});

test('on iOS typed titles are saved in the background only, not when the app loses the focus', async () => {
  // A mock of Jest's preset already. Restoring it would leave the tests below without subscriptions.
  const listen = jest.mocked(AppState.addEventListener);
  listen.mockClear();
  const { root } = await setup('manual');
  const events = listen.mock.calls.map(([event]) => event);
  expect(events).toContain('change');
  expect(events).not.toContain('blur');
  await act(async () => root.unmount());
});

// Every row is mounted, but the native List builds its view only near the screen: + in a long list.
test('a new row below the screen stays until its field appears and takes focus', async () => {
  const { root, controller, field, button } = await setup('manual');
  const wait = () => act(async () => { jest.advanceTimersByTime(5000); });
  await act(async () => button('Add').onPress());
  const uid = controller.getSnapshot().ui.editingUid!;
  expect(field(uid)).toBeDefined();
  await wait();
  expect(controller.getSnapshot().ui.editingUid).toBe(uid);
  // Scrolled into view.
  await act(async () => field(uid).modifiers.find((m: any) => m.$type === 'onAppear').eventListener({}));
  await act(async () => field(uid).onFocusChange(true));
  await wait();
  expect(controller.getSnapshot().ui.editingUid).toBe(uid);
  await act(async () => root.unmount());
  expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
});

test('a new row whose field appears without getting focus goes after the deadline', async () => {
  const { root, field, button, uids } = await setup('manual');
  await act(async () => button('Add').onPress());
  const uid = uids().find((id) => !['a', 'b'].includes(id))!;
  await act(async () => field(uid).modifiers.find((m: any) => m.$type === 'onAppear').eventListener({}));
  await act(async () => { jest.advanceTimersByTime(801); });
  expect(uids().sort()).toEqual(['a', 'b']);
  await act(async () => root.unmount());
});
