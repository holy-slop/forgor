import { act } from 'react';
import { interactiveDismissDisabled } from '@expo/ui/swift-ui/modifiers';
import { listFixture } from '../../__tests__/helpers/workspaceSource';
import { renderList } from './helpers/listScreen';

jest.mock('../../../../modules/native-drag');
jest.mock('@expo/ui/swift-ui', () => ({
  List: 'List',
  Toolbar: 'Toolbar',
  ZStack: 'ZStack',
  Button: 'Button',
  Menu: 'Menu',
  Text: 'Text',
  Spacer: 'Spacer',
  HStack: 'HStack',
  Image: 'Image',
  VStack: 'VStack',
  BottomSheet: 'BottomSheet',
  Form: 'Form',
  Group: 'Group',
}));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../TaskRow', () => ({ TaskRow: 'Row' }));
jest.mock('../../../ui/components/ListHeading', () => ({
  ListHeading: 'Heading',
  useTitleInBar: () => ({}),
}));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));
jest.mock('../../home/Editor', () => ({ HomeEditor: 'Editor' }));
jest.mock('../details/ListPicker', () => ({ ListPicker: 'Picker' }));
jest.mock('../details/FieldText', () => ({ FieldText: 'Field' }));
jest.mock('../../../ui/details/TagCombobox', () => ({ TagCombobox: 'Tag' }));
jest.mock('../details/DueDatePicker', () => ({ DueDatePicker: 'Date' }));

async function setup() {
  const fx = await listFixture([{ uid: 'a', title: 'A', sortOrder: 1 }], { others: [{ name: 'Target' }] });
  // The first move waits for release().
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const moveTask = jest.fn(async (from: string, uid: string, to: string) => {
    await wait;
    return fx.workspace.moveTask(from, uid, to);
  });
  const { root, get } = await renderList({ ...fx, account: { ...fx.account, moveTask } });
  return { get, controller: fx.source, release, moveTask, root, fx };
}

test('the last list row reserves scrolling space below the info button', async () => {
  const { root } = await setup();
  const footer = root.container.queryAll(i => i.type === 'Text').at(-1);
  expect(footer?.props.modifiers).toMatchInlineSnapshot(`
[
  {
    "$type": "listRowSeparator",
    "edges": undefined,
    "visibility": "hidden",
  },
  {
    "$type": "listRowSeparatorTint",
    "color": "clear",
    "edges": undefined,
  },
  {
    "$type": "listRowInsets",
    "bottom": 0,
    "leading": 16,
    "top": 0,
    "trailing": 16,
  },
  {
    "$type": "frame",
    "height": 84,
  },
  {
    "$type": "accessibilityHidden",
    "hidden": true,
  },
]
`);
  await act(async () => root.unmount());
});

test('native dismissal during a move cannot release the screen move lock', async () => {
  const { get, release, moveTask, root, fx } = await setup();
  await act(async () => get('Bar').select(true));
  await act(async () => get('Bar').all());
  await act(async () => get('Bar').open({ kind: 'move' }));
  await act(async () => get('Picker').onChange(fx.ids.Target));
  await act(async () => get('panel-done').onPress());
  expect(moveTask).toHaveBeenCalled();
  expect(get('BottomSheet').children.props.modifiers).toContainEqual(interactiveDismissDisabled(true));
  await act(async () => {
    get('BottomSheet').onIsPresentedChange(false);
    get('BottomSheet').onDismiss();
  });
  expect(get('Bar').locked).toBe(true);
  await act(async () => get('Bar').open({ kind: 'move' }));
  expect(get('Picker')).toBeUndefined();
  await act(async () => release());
  expect(get('Bar').locked).toBe(false);
  expect(fx.workspace.task(fx.ids.Target, 'a')?.title).toBe('A');
  expect(fx.source.getSnapshot().ui.tasks.a).toBeUndefined();
  expect(moveTask).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test.each(['timeout', 'unmount'])('list drops an unfocused draft on %s', async reason => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.editingUid!;
    expect(uid).toBeDefined();
    await act(async () => get('Add').onPress());
    expect(controller.getSnapshot().ui.editingUid).toBe(uid);
    if (reason === 'timeout') {
      // The row mounted its field, but focus never arrived. It is blurred first, and goes after the same time again.
      await act(async () => get('Row').actions.registerField(uid, { blur: async () => {}, current: () => '' }));
      await act(async () => { jest.advanceTimersByTime(801); });
      await act(async () => { jest.advanceTimersByTime(801); });
      expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
    }
    await act(async () => root.unmount());
    expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
  } finally {
    jest.useRealTimers();
  }
});

test('leaving during handoff removes even a draft without a field or current edit', async () => {
  const { get, controller, root, release } = await setup();
  release();
  await act(async () => get('Add').onPress());
  const uid = controller.getSnapshot().ui.editingUid!;
  await act(async () => get('Row').actions.startEditing('a'));
  expect(controller.getSnapshot().ui.editingUid).toBe('a');
  await act(async () => root.unmount());
  expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
  expect(controller.getSnapshot().ui.tasks.a.title).toBe('A');
});

test.each(['blur', 'native read'])('destination focus preserves the final draft title via %s', async mode => {
  const { get, controller, root, release } = await setup();
  release();
  await act(async () => get('Add').onPress());
  const uid = controller.getSnapshot().ui.editingUid!;
  const actions = get('Row').actions;
  const field = { blur: async () => {}, current: () => 'Last native title' };
  await act(async () => {
    if (mode === 'native read') actions.registerField(uid, field);
    actions.focusTitle(uid);
    actions.startEditing('a');
  });
  await act(async () => actions.focusTitle('a'));
  if (mode === 'blur') {
    expect(controller.getSnapshot().ui.tasks[uid]).toBeDefined();
    await act(async () => actions.blurTitle(uid, 'Last native title'));
  }
  expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe('Last native title');
  expect(controller.getSnapshot().ui.editingUid).toBe('a');
  await act(async () => root.unmount());
});

test('+ finishes Backspace before delayed predecessor focus', async () => {
  const { get, controller, root, release } = await setup();
  release();
  const actions = get('Row').actions;
  await act(async () => actions.submitTitle('a', 'A'));
  const removed = controller.getSnapshot().ui.editingUid!;
  const outgoing = () => root.container.queryAll(i => i.type === 'Row' && i.props.row.uid === removed)[0];
  const original = outgoing();
  await act(async () => {
    actions.focusTitle(removed);
    actions.backspaceEmpty(removed);
  });
  expect(controller.getSnapshot().ui.editingUid).toBe('a');
  await act(async () => get('Add').onPress());
  const next = controller.getSnapshot().ui.editingUid!;
  await act(async () => actions.focusTitle('a'));
  expect(controller.getSnapshot().ui.editingUid).toBe(next);
  expect(next).not.toBe(removed);
  expect(controller.getSnapshot().ui.tasks[removed]).toBeUndefined();
  expect(outgoing() === original).toBe(true);
  expect(outgoing().props.isEditing).toBe(true);
  await act(async () => actions.focusTitle(next));
  expect(outgoing()).toBeUndefined();
  await act(async () => actions.blurTitle(next, 'New input'));
  expect(controller.getSnapshot().ui.tasks[next].title).toBe('New input');
  await act(async () => root.unmount());
});

test('collapsing a parent resets the focused child draft deadline without blur', async () => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    const actions = get('Row').actions;
    await act(async () => actions.submitTitle('a', 'A'));
    const child = controller.getSnapshot().ui.editingUid!;
    await act(async () => { controller.dispatch({ type: 'indent', uid: child }); });
    await act(async () => actions.submitTitle(child, 'Child'));
    const uid = controller.getSnapshot().ui.editingUid!;
    expect(controller.getSnapshot().ui.tasks[uid].parentUid).toBe('a');
    await act(async () => {
      actions.registerField(uid, { blur: async () => {} });
      actions.focusTitle(uid);
      jest.advanceTimersByTime(801);
    });
    expect(controller.getSnapshot().ui.tasks[uid]).toBeDefined();
    await act(async () => {
      actions.toggleCollapsed('a');
      actions.registerField(uid, null);
    });
    await act(async () => { jest.advanceTimersByTime(801); });
    expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
});

test('a missing outgoing blur gets the full deadline after switching rows', async () => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.editingUid!;
    const actions = get('Row').actions;
    await act(async () => actions.focusTitle(uid));
    await act(async () => { jest.advanceTimersByTime(801); });
    await act(async () => actions.startEditing('a'));
    await act(async () => actions.focusTitle('a'));
    await act(async () => { jest.advanceTimersByTime(799); });
    expect(controller.getSnapshot().ui.tasks[uid]).toBeDefined();
    await act(async () => { jest.advanceTimersByTime(2); });
    expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
    expect(controller.getSnapshot().ui.editingUid).toBe('a');
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
});

test.each(['unreadable', 'detached'])('Return preserves the %s outgoing draft', async mode => {
  const { get, controller, root, release } = await setup();
  release();
  const actions = get('Row').actions;
  await act(async () => actions.submitTitle('a', 'A'));
  const other = controller.getSnapshot().ui.editingUid!;
  await act(async () => actions.submitTitle(other, 'Other'));
  const uid = controller.getSnapshot().ui.editingUid!;
  const field = { blur: async () => {}, current: () => mode === 'detached' ? 'Typed' : undefined };
  await act(async () => {
    actions.registerField(uid, field);
    actions.focusTitle(uid);
    actions.drafts.set(uid, 'Typed');
    actions.startEditing(other);
  });
  const destination = mode === 'detached' ? 'a' : other;
  if (mode === 'detached') {
    await act(async () => actions.startEditing(destination));
    await act(async () => actions.registerField(uid, null, field));
  }
  await act(async () => actions.focusTitle(destination));
  await act(async () => actions.submitTitle(destination, 'Destination'));
  expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe('Typed');
  expect(controller.getSnapshot().ui.draftUid).toBeDefined();
  expect(controller.getSnapshot().ui.draftUid).not.toBe(uid);
  await act(async () => root.unmount());
});

test.each(['', 'Typed'])('deadline uses mirror "%s" when read and blur are missing', async title => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.editingUid!;
    const actions = get('Row').actions;
    await act(async () => actions.registerField(uid, { blur: async () => {} }));
    actions.drafts.set(uid, title);
    await act(async () => { jest.advanceTimersByTime(801); });
    // A blank one is blurred first.
    if (!title) await act(async () => { jest.advanceTimersByTime(801); });
    expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe(title || undefined);
    expect(controller.getSnapshot().ui.draftUid).toBeUndefined();
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
});

/**
 * UIKit crashes the app when a row goes whose field has the focus, and JS can hear of the focus late. So the blank
 * field is blurred first and the row waits another 800 ms: `blur` resolves before UIKit has taken the focus away.
 */
describe('a blank new row whose focus is not reported in time', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const late = async () => {
    const { get, controller, root, release } = await setup();
    release();
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.editingUid!;
    let blurred!: () => void;
    const field = { blur: jest.fn(() => new Promise<void>(resolve => { blurred = resolve; })), current: () => '' };
    const actions = get('Row').actions;
    await act(async () => actions.registerField(uid, field));
    await act(async () => { jest.advanceTimersByTime(799); });
    expect(field.blur).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(2); });
    expect(field.blur).toHaveBeenCalledTimes(1);
    const isThere = () => !!controller.getSnapshot().ui.tasks[uid];
    expect(isThere()).toBe(true);
    const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
    return { uid, field, actions, controller, root, isThere, wait, blurred: () => act(async () => blurred()) };
  };

  test('goes 800 ms after its field was blurred, however long that takes', async () => {
    const { isThere, blurred, wait, root } = await late();
    await wait(5000);
    expect(isThere()).toBe(true);
    await blurred();
    await wait(799);
    expect(isThere()).toBe(true);
    await wait(2);
    expect(isThere()).toBe(false);
    await act(async () => root.unmount());
  });

  test('goes with its blur if the focus is reported meanwhile', async () => {
    const { uid, field, actions, isThere, blurred, wait, root } = await late();
    await blurred();
    await act(async () => actions.focusTitle(uid, field));
    await wait(801);
    expect(isThere()).toBe(true);
    await act(async () => actions.blurTitle(uid, '', field));
    expect(isThere()).toBe(false);
    await act(async () => root.unmount());
  });

  test('is stored if something was typed meanwhile', async () => {
    const { uid, actions, controller, blurred, wait, root } = await late();
    await blurred();
    actions.drafts.set(uid, 'Typed');
    await wait(801);
    expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe('Typed');
    await act(async () => root.unmount());
  });

  test('is left alone once the screen has gone', async () => {
    const { controller, blurred, wait, root } = await late();
    await act(async () => root.unmount());
    const dispatch = jest.spyOn(controller, 'dispatch');
    await blurred();
    await wait(801);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

test('+ preserves the JS title when the native field reports blank', async () => {
  const { get, controller, root, release } = await setup();
  release();
  await act(async () => get('Add').onPress());
  const uid = controller.getSnapshot().ui.editingUid!;
  const actions = get('Row').actions;
  await act(async () => actions.registerField(uid, { blur: async () => {}, current: () => ' ' }));
  actions.drafts.set(uid, 'Typed');
  await act(async () => get('Add').onPress());
  expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe('Typed');
  expect(controller.getSnapshot().ui.draftUid).not.toBe(uid);
  await act(async () => root.unmount());
});

test('Return captures a late draft change before destination focus', async () => {
  const { get, controller, root, release } = await setup();
  release();
  await act(async () => get('Add').onPress());
  const uid = controller.getSnapshot().ui.draftUid!;
  const actions = get('Row').actions;
  await act(async () => actions.startEditing('a'));
  actions.drafts.set(uid, 'Last change');
  await act(async () => actions.submitTitle('a', 'Destination'));
  expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe('Last change');
  await act(async () => root.unmount());
});

test.each(['destination focus', 'detach', 'late blur'])(
  'a promoted draft keeps the full title from %s',
  async source => {
    const { get, controller, root, release } = await setup();
    release();
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.editingUid!;
    const actions = get('Row').actions;
    let native: string | undefined;
    const field = { blur: async () => {}, current: () => native };
    await act(async () => {
      actions.registerField(uid, field);
      actions.focusTitle(uid, field);
      if (source !== 'late blur') actions.drafts.set(uid, 'Buy');
      actions.startEditing('a');
    });
    if (source === 'late blur') actions.drafts.set(uid, 'Buy');
    if (source === 'destination focus') native = 'Buy milk';
    await act(async () => actions.focusTitle('a'));
    if (source !== 'destination focus') {
      if (source === 'detach') native = 'Buy milk';
      await act(async () => actions.registerField(uid, null, field));
      if (source === 'late blur') await act(async () => actions.blurTitle(uid, 'Buy milk', field));
    }
      expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe('Buy milk');
    expect(controller.getSnapshot().ui.editingUid).toBe('a');
    await act(async () => root.unmount());
  },
);

test('deleting a saved reminder during Return handoff immediately removes its editor', async () => {
  const { get, controller, root, release } = await setup();
  release();
  const actions = get('Row').actions;
  await act(async () => actions.startEditing('a'));
  await act(async () => actions.submitTitle('a', 'Saved'));
  await act(async () => { controller.dispatch({ type: 'delete', uid: 'a' }); });
  expect(root.container.queryAll(i => i.type === 'Row' && i.props.row.uid === 'a')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('the editor suggestion action applies the proposed all-day due exactly', async () => {
  const { get, controller, root } = await setup();
  await act(async () => {
    const a = controller.getSnapshot().ui.tasks.a;
    const due = new Date(2026, 0, 11, 17, 15).toISOString();
    controller.dispatch({ type: 'setTasks', tasks: { a: { ...a, due } } });
    controller.dispatch({ type: 'startEditing', uid: 'a' });
  });
  await act(async () => {
    expect(get('Row').actions.acceptDue('a', 'Pay bill', '2026-01-12')).toBe(true);
  });
  expect(controller.getSnapshot().ui.tasks.a).toMatchObject({ title: 'Pay bill', due: '2026-01-12' });
  await act(async () => root.unmount());
});

test('FX6 I2: a draft whose row has not mounted outlives the deadline until the row mounts or the user leaves', async () => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.editingUid!;
    await act(async () => { jest.advanceTimersByTime(5000); }); // the lazy List never built the row
    expect(controller.getSnapshot().ui.tasks[uid]).toBeDefined();
    expect(controller.getSnapshot().ui.editingUid).toBe(uid);
    // Scrolled into view: the row mounts and focuses; the draft is the live editor.
    const field = { blur: async () => {}, current: () => '' };
    await act(async () => {
      get('Row').actions.registerField(uid, field);
      get('Row').actions.focusTitle(uid);
    });
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(controller.getSnapshot().ui.tasks[uid]).toBeDefined();
    // Leaving with every text source blank discards it (P10).
    await act(async () => root.unmount());
    expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
  } finally {
    jest.useRealTimers();
  }
});

test('FX6 I2: editing another row cancels an unmounted draft', async () => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.editingUid!;
    await act(async () => get('Row').actions.startEditing('a'));
    await act(async () => { jest.advanceTimersByTime(801); });
    expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
});
