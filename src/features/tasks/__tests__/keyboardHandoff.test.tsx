import { act } from 'react';
import { AppState } from 'react-native';
import type { Task } from '../../../model';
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

async function setup(sort: 'manual' | 'title', more: Partial<Task>[] = []) {
  const fx = await listFixture([
    { uid: 'a', title: 'Alpha', sortOrder: 1 },
    { uid: 'b', title: 'Beta', sortOrder: 2, tags: ['home'] },
    ...more as { title: string }[],
  ]);
  await fx.meta.setListPrefs(fx.listId, { sort, showCompleted: false });
  const { root } = await renderList(fx);
  const controller = fx.source;
  const field = (uid: string): any =>
    root.container.queryAll((i) => i.type === 'TextField' && i.props.testID === 'title-input-' + uid)[0]?.props;
  const button = (id: string): any =>
    root.container.queryAll((i) => i.type === id || i.props.testID === id)[0]?.props;
  const uids = () => Object.keys(controller.getSnapshot().ui.tasks);
  return { fx, root, controller, field, button, uids };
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

describe('Backspace in an emptied reminder', () => {
  type Shown = Awaited<ReturnType<typeof setup>>;
  const ZWSP = '\u200b';
  /** A press of the key, this long after the one before. */
  const backspace = ({ field }: Shown, uid: string, after = 300) => act(async () => {
    jest.advanceTimersByTime(after);
    field(uid).onTextChange('');
  });
  /** Its title is tapped and deleted. */
  const empty = async (shown: Shown, uid: string) => {
    await act(async () => shown.button('title-' + uid).onPress());
    await act(async () => shown.field(uid).onFocusChange(true));
    await act(async () => shown.field(uid).onTextChange('x'));
    await backspace(shown, uid);
  };
  const ui = ({ controller }: Shown) => controller.getSnapshot().ui;

  test.each([['manual', true], ['manual', false], ['title', true], ['title', false]] as const)(
    'deletes it and goes to the row above (%s sort, blur first: %s)', async (sort, isBlurFirst) => {
      const shown = await setup(sort);
      await empty(shown, 'b');
      expect(shown.uids()).toEqual(['a', 'b']);
      await backspace(shown, 'b');
      expect(ui(shown).editingUid).toBe('a');
      // The keyboard goes straight to the row above.
      const old = shown.field('b');
      expect(old).toBeDefined();
      if (isBlurFirst) await act(async () => old.onFocusChange(false));
      await act(async () => shown.field('a').onFocusChange(true));
      if (!isBlurFirst) await act(async () => old.onFocusChange(false));
      expect(shown.uids()).toEqual(['a']);
      expect(shown.field('b')).toBeUndefined();
      expect(ui(shown).editingUid).toBe('a');
      await act(async () => shown.root.unmount());
      expect(ui(shown).tasks.a.title).toBe('Alpha');
    });

  test('deletes the first one, too, and ends editing', async () => {
    const shown = await setup('manual');
    await empty(shown, 'a');
    await backspace(shown, 'a');
    expect(shown.uids()).toEqual(['b']);
    expect(ui(shown).editingUid).toBeUndefined();
    await act(async () => shown.root.unmount());
  });

  test.each([
    ['leaving the list', ({ root }: Shown) => act(async () => root.unmount())],
    ['the + button', ({ button }: Shown) => act(async () => button('Add').onPress())],
    ['no focus in time', () => act(async () => { jest.advanceTimersByTime(801); })],
  ])('also with %s right after it', async (_, then) => {
    const shown = await setup('manual');
    await empty(shown, 'b');
    await backspace(shown, 'b');
    await then(shown);
    expect(shown.uids()).not.toContain('b');
    expect(shown.uids()).toContain('a');
    await act(async () => shown.root.unmount());
  });

  test('does nothing where there are subtasks, also hidden ones, and the title comes back', async () => {
    const shown = await setup('manual', [{ uid: 'c', title: 'Done', parentUid: 'b', completed: true }]);
    await empty(shown, 'b');
    await backspace(shown, 'b');
    await backspace(shown, 'b');
    expect(ui(shown).editingUid).toBe('b');
    expect(shown.uids()).toEqual(['a', 'b', 'c']);
    // It is still typed in.
    await act(async () => shown.field('b').onTextChange(ZWSP + 'N'));
    await act(async () => shown.field('b').onTextChange(ZWSP));
    await act(async () => shown.field('b').onFocusChange(false));
    expect(ui(shown).tasks.b.title).toBe('Beta');
    expect(ui(shown).editingUid).toBeUndefined();
    await act(async () => shown.root.unmount());
  });

  test('does nothing while the key is held, and the next press deletes it', async () => {
    const shown = await setup('manual');
    await act(async () => shown.button('title-b').onPress());
    await act(async () => shown.field('b').onFocusChange(true));
    for (const text of ['Bet', 'Be', 'B', '', '', '', '']) {
      await act(async () => {
        jest.advanceTimersByTime(100);
        shown.field('b').onTextChange(text);
      });
    }
    expect(ui(shown).editingUid).toBe('b');
    await backspace(shown, 'b');
    expect(ui(shown).editingUid).toBe('a');
    await act(async () => shown.field('a').onFocusChange(true));
    expect(shown.uids()).toEqual(['a']);
    await act(async () => shown.root.unmount());
  });

  test('any other way out keeps the title', async () => {
    for (const leave of [
      ({ field }: Shown) => field('b').onFocusChange(false),
      ({ field }: Shown) => field('b').onTextChange(ZWSP + '\n'),
      ({ button }: Shown) => button('title-a').onPress(),
      ({ root }: Shown) => root.unmount(),
    ]) {
      const shown = await setup('manual');
      await empty(shown, 'b');
      await act(async () => leave(shown));
      await act(async () => { jest.advanceTimersByTime(900); });
      expect(ui(shown).tasks.b.title).toBe('Beta');
      await act(async () => shown.root.unmount());
    }
  });

  const synced = ({ fx }: Shown, change: (title: string) => string | undefined) => act(async () => {
    const { store } = fx.workspace;
    const [id, row] = [...store.getState().tables.tasks].find(([, r]) => r.data.task.uid === 'b')!;
    const title = change(row.data.task.title);
    store.transact(tx => {
      if (title === undefined) tx.remove('tasks', id);
      else tx.putRow('tasks', id, { ...row, data: { ...row.data, task: { ...row.data.task, title } } });
    }, { source: 'sync' });
  });

  test('keeps one that a sync has renamed meanwhile, before or after the key', async () => {
    for (const isAfter of [false, true]) {
      const shown = await setup('manual');
      await empty(shown, 'b');
      if (isAfter) await backspace(shown, 'b');
      await synced(shown, () => 'Beta two');
      if (!isAfter) await backspace(shown, 'b');
      expect(ui(shown).editingUid).toBe('a');
      await act(async () => shown.field('a').onFocusChange(true));
      expect(ui(shown).tasks.b.title).toBe('Beta two');
      await act(async () => shown.root.unmount());
    }
  });

  test('deletes no other if a sync has deleted it', async () => {
    const shown = await setup('manual');
    await empty(shown, 'b');
    await backspace(shown, 'b');
    await synced(shown, () => undefined);
    await act(async () => shown.field('a').onFocusChange(true));
    expect(shown.uids()).toEqual(['a']);
    expect(shown.controller.getSnapshot().notice).toBeUndefined();
    await act(async () => shown.root.unmount());
  });

  test('a list that becomes read-only keeps it, before or after the key', async () => {
    for (const isAfter of [false, true]) {
      const shown = await setup('manual');
      await empty(shown, 'b');
      // The key can come from a field that is about to go.
      const { onTextChange } = shown.field('b');
      if (isAfter) await backspace(shown, 'b');
      await act(async () => shown.fx.workspace.store.transact(tx =>
        tx.put('lists', shown.fx.listId, { ...tx.get('lists', shown.fx.listId)!.data, readOnly: true })));
      if (!isAfter) await act(async () => { jest.advanceTimersByTime(300); onTextChange(''); });
      await act(async () => { jest.advanceTimersByTime(900); });
      expect(ui(shown).tasks.b?.title).toBe('Beta');
      await act(async () => shown.root.unmount());
      expect(ui(shown).tasks.b?.title).toBe('Beta');
    }
  });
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
  // Blurred by now, and gone after the same time again.
  await act(async () => { jest.advanceTimersByTime(801); });
  expect(uids().sort()).toEqual(['a', 'b']);
  await act(async () => root.unmount());
});
