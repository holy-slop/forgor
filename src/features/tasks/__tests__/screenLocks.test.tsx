import { act } from 'react';
import { createRoot } from 'test-renderer';
import { disabled, interactiveDismissDisabled } from '@expo/ui/swift-ui/modifiers';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { TaskListController } from '../../../data/taskListController';
import { createTodoIcs } from '../../../model';
import { TaskListScreen } from '../TaskListScreen';

jest.mock('@expo/ui/swift-ui', () => ({
  List: Object.assign((props: any) => jest.requireActual('react').createElement('List', props), {
    ForEach: ({ data, children }: any) =>
      data.map((item: any) =>
        jest.requireActual('react').cloneElement(children({ item }), { key: item.uid }),
      ),
  }),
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
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar', syncStatus: jest.fn() }));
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
jest.mock('../details/TagEditor', () => ({ TagEditor: 'Tag' }));
jest.mock('../details/DueDatePicker', () => ({ DueDatePicker: 'Date' }));

async function setup() {
  const url = 'memory://test/a/';
  const todos = new MemoryTodoStore(url);
  todos.seed(
    'a',
    createTodoIcs({ uid: 'a', title: 'A', completed: false, tags: [], sortOrder: 1 }, new Date()),
  );
  const controller = new TaskListController(todos, url);
  const kv = new MemoryKeyValueStore();
  const meta = new LocalMeta(kv);
  await meta.setSections(
    url,
    ['one', 'two'].map((id, order) => ({ id, name: id, order })),
  );
  await meta.setMembership(url, { a: 'two' });
  // The open list is browseable (FX6: a list missing from the inventory is unavailable).
  const account = { lists: [{ url, displayName: 'Test', readOnly: false }], moving: false };
  const moveTask = jest.fn(async () => ({ placement: 'done', moved: ['a'], remaining: [] }));
  const services: any = {
    meta,
    store: {
      controllerFor: () => controller,
      getSnapshot: () => account,
      subscribe: () => () => {},
      moveTask,
    },
  };
  const root = createRoot();
  await act(async () => {
    root.render(<TaskListScreen title="Test" controller={controller} services={services} />);
  });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = kv.set.bind(kv);
  const pending = jest.spyOn(kv, 'set').mockImplementationOnce(async (k, v) => {
    await wait;
    await write(k, v);
  });
  const get = (id: string): any =>
    root.container.queryAll((i) => i.type === id || i.props.testID === id)[0]?.props;
  return { get, controller, release, pending, moveTask, root };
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

test('deleting another section keeps the editor enabled and its draft intact', async () => {
  const { get, controller, release, pending, root } = await setup();
  await act(async () => {
    controller.dispatch({ type: 'startEditing', uid: 'a' });
  });
  get('Row').actions.drafts.set('a', 'typed');
  await act(async () => get('delete-one').onPress());
  expect(pending).toHaveBeenCalled();
  expect(get('Row').isEditing).toBe(true);
  expect(get('task-list').modifiers).not.toContainEqual(disabled(true));
  expect(get('delete-two')).toBeUndefined();
  get('Row').actions.drafts.set('a', 'typed more');
  await act(async () => release());
  expect(get('Row').isEditing).toBe(true);
  expect(get('Row').actions.drafts.get('a')).toBe('typed more');
  await act(async () => root.unmount());
});

test('native dismissal during deferred cleanup cannot release the screen move lock', async () => {
  const { get, release, pending, moveTask, root } = await setup();
  await act(async () => get('Bar').select(true));
  await act(async () => get('Bar').all());
  await act(async () => get('Bar').open({ kind: 'move' }));
  await act(async () => get('Picker').onChange('target'));
  await act(async () => get('panel-done').onPress());
  expect(pending).toHaveBeenCalled();
  expect(get('BottomSheet').children.props.modifiers).toContainEqual(interactiveDismissDisabled(true));
  await act(async () => {
    get('BottomSheet').onIsPresentedChange(false);
    get('BottomSheet').onDismiss();
  });
  expect(get('Bar').locked).toBe(true);
  expect(get('Bar').pendingMove).toBe(true);
  await act(async () => get('Bar').open({ kind: 'move' }));
  expect(get('Picker')).toBeUndefined();
  await act(async () => release());
  expect(get('Bar').locked).toBe(false);
  expect(get('move-results').label).toBe('Move Results');
  expect(moveTask).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('Return during deletion keeps the new editor in the same ForEach', async () => {
  const { get, controller, release, root } = await setup();
  await act(async () => {
    controller.dispatch({ type: 'startEditing', uid: 'a' });
  });
  await act(async () => get('delete-one').onPress());
  await act(async () => get('Row').actions.submitTitle('a', 'typed'));
  const uid = controller.getSnapshot().ui.editingUid!;
  const editor = () => root.container.queryAll(i => i.type === 'Row' && i.props.row.uid === uid)[0];
  expect(uid).not.toBe('a');
  const before = editor();
  expect(before.props.isEditing).toBe(true);
  await act(async () => before.props.actions.focusTitle(uid));
  await act(async () => release());
  expect(editor() === before).toBe(true);
  await act(async () => root.unmount());
});

test('deleting the active section commits the draft before regrouping', async () => {
  const { get, controller, release, root } = await setup();
  await act(async () => {
    controller.dispatch({ type: 'startEditing', uid: 'a' });
  });
  get('Row').actions.drafts.set('a', 'typed');
  await act(async () => get('delete-two').onPress());
  expect(controller.getSnapshot().ui.tasks.a.title).toBe('typed');
  expect(get('Row').isEditing).toBe(false);
  await act(async () => release());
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
      // The row mounted its field, but focus never arrived.
      await act(async () => get('Row').actions.registerField(uid, { blur: async () => {}, current: () => '' }));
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
  await act(async () => controller.flush());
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
    expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe(title || undefined);
    expect(controller.getSnapshot().ui.draftUid).toBeUndefined();
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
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
    await act(async () => controller.flush());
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

test('empty section hints and header Add Section open a focused new name', async () => {
  const { get, root } = await setup();
  expect(get('empty-one').children).toBe('No Reminders');
  expect(get('empty-two')).toBeUndefined();
  await act(async () => get('add-section-one').onPress());
  expect(get('Field').autoFocus).toBe(true);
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

test('a reservation during Return remounts only the destination editor', async () => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    const actions = get('Row').actions;
    await act(async () => actions.startEditing('a'));
    await act(async () => actions.submitTitle('a', 'Saved'));
    const destination = controller.getSnapshot().ui.editingUid!;
    const editors = () => root.container.queryAll(i => i.type === 'Row' && i.props.isEditing)
      .map(i => i.props.row.uid);
    expect(editors()).toHaveLength(2);
    actions.registerField('a', { blur: async () => {}, current: () => '' });
    actions.drafts.set('a', 'Saved final');
    const lease = await act(async () => controller.reserve());
    actions.registerField('a', null);
    await act(async () => { jest.advanceTimersByTime(801); });
    await act(async () => lease.end());
    expect(editors()).toEqual([destination]);
    await act(async () => { jest.advanceTimersByTime(2000); });
    expect(editors()).toEqual([destination]);
    expect(controller.getSnapshot().ui.tasks.a.title).toBe('Saved final');
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
});

test.each(['blur', 'fallback', 'blank', 'mirror', 'release'])('reserved handoff waits for detached draft via %s', async mode => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.draftUid!;
    const actions = get('Row').actions;
    let native: string | undefined;
    const field = { blur: async () => {}, current: () => native };
    await act(async () => {
      actions.registerField(uid, field);
      actions.focusTitle(uid, field);
      actions.startEditing('a');
    });
    const lease = await act(async () => controller.reserve());
    await act(async () => actions.registerField(uid, null, field));
    await act(async () => { jest.advanceTimersByTime(900); });
    if (mode === 'blur' || mode === 'release') native = 'Final';
    await act(async () => lease.end());
    expect(controller.getSnapshot().ui.draftUid).toBe(uid);
    await act(async () => actions.focusTitle('a'));
    if (mode === 'blur') await act(async () => actions.blurTitle(uid, native, field));
    if (mode === 'release') native = undefined;
    if (mode === 'fallback') native = 'Final';
    if (mode === 'mirror') actions.drafts.set(uid, 'Final');
    if (mode !== 'blur') await act(async () => { jest.advanceTimersByTime(801); });
    expect(controller.getSnapshot().ui.draftUid).toBeUndefined();
    expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe(mode === 'blank' ? undefined : 'Final');
    expect(controller.getSnapshot().ui.editingUid).toBe('a');
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
});

test('a detached draft can recover after a later handoff retires its outgoing editor', async () => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    const { tasks } = controller.getSnapshot().ui;
    await act(async () => {
      controller.dispatch({ type: 'setTasks', tasks: {
        ...tasks, b: { ...tasks.a, uid: 'b', title: 'B', sortOrder: 2 },
      } });
    });
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.draftUid!;
    const actions = get('Row').actions;
    const field = { blur: async () => {}, current: () => undefined };
    const editors = () => root.container.queryAll(i => i.type === 'Row' && i.props.isEditing)
      .map(i => i.props.row.uid);
    await act(async () => {
      actions.registerField(uid, field);
      actions.focusTitle(uid, field);
      actions.startEditing('a');
    });
    const lease = await act(async () => controller.reserve());
    await act(async () => actions.registerField(uid, null, field));
    await act(async () => { jest.advanceTimersByTime(900); });
    await act(async () => lease.end());
    expect(editors()).toEqual(['a']);
    await act(async () => actions.focusTitle('a'));
    await act(async () => actions.startEditing('b'));
    expect(editors()).toHaveLength(2);
    await act(async () => actions.focusTitle('b'));
    expect(editors()).toEqual(['b']);
    expect(controller.getSnapshot().ui.draftUid).toBe(uid);
    await act(async () => actions.blurTitle(uid, 'Final', field));
    expect(controller.getSnapshot().ui.tasks[uid]?.title).toBe('Final');
    expect(editors()).toEqual(['b']);
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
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
