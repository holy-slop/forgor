import { act } from 'react';
import { createRoot } from 'test-renderer';

import { makeWorkspace } from '../../../../data/store/__tests__/fixtures';
import { withWorkspace } from '../../../__tests__/helpers/withWorkspace';
import { listFixture } from '../../../__tests__/helpers/workspaceSource';
import { CardDetailsSheet } from '../../../deck/CardDetailsSheet';
import { ListPanel } from '../../ListPanel';
import { TaskDetailsSheet } from '../TaskDetailsSheet';

/**
 * Add Tag and Add Subtask in the iOS sheets, with the real fields. Android: `TaskDetailsSheet.android.test.tsx`,
 * `CardDetailsSheet.android.test.tsx` and `ListPanel.android.test.tsx`.
 */

/** While set, an add field is emptied only when the test says so. */
let mockWrites: (() => void)[] | undefined;
jest.mock('../../../../../modules/native-drag', () => {
  const React = jest.requireActual('react');
  return {
    ...jest.requireActual('../../../../../modules/native-drag/__mocks__'),
    // Holds a text of its own, as the native field does, and tells of edits only.
    EntryField: function EntryField({ ref, ...props }: any) {
      const [text] = React.useState(() => ({ value: props.initialText ?? '' }));
      React.useImperativeHandle(ref, () => ({
        blur: async () => {},
        clear: () => new Promise<void>(resolve => {
          const empty = () => { text.value = ''; resolve(); };
          if (mockWrites) mockWrites.push(empty); else empty();
        }),
      }), [text]);
      return React.createElement('EntryField', { ...props, text });
    },
  };
});
jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const wrapper = ({ children }: any) => children ?? null;
  return new Proxy({
    TextField: function TextField({ ref, ...props }: any) {
      const [handle] = React.useState(() => ({
        blur: async () => {}, focus: async () => {},
        // Settles once the field is empty.
        clear: () => new Promise<void>(resolve => {
          props.text.value = '';
          if (mockWrites) mockWrites.push(resolve); else resolve();
        }),
      }));
      React.useImperativeHandle(ref, () => handle, [handle]);
      return React.createElement('TextField', props);
    },
    // What JavaScript writes is there only a moment later. The state is released with its field, and throws from then on.
    useNativeState: (initial: unknown) => {
      const [[state, release]] = React.useState(() => {
        let value = initial;
        let isReleased = false;
        const check = () => { if (isReleased) throw new Error('SharedObject.NotFoundException'); };
        return [{
          get value() { check(); return value; },
          set value(next: unknown) { check(); if (mockWrites) mockWrites.push(() => { value = next; }); else value = next; },
        }, () => { isReleased = true; }];
      });
      React.useEffect(() => release, [release]);
      return state;
    },
    ConfirmationDialog: Object.assign((props: any) => React.createElement('Dialog', props), { Trigger: wrapper, Actions: wrapper, Message: wrapper }),
    Menu: ({ children }: any) => children ?? null,
    Alert: Object.assign(() => null, { Trigger: () => null, Actions: wrapper, Message: wrapper }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, name: string) => name === 'shapes' ? { rectangle: () => {}, circle: () => {}, roundedRectangle: () => {} } : (...args: unknown[]) => ({ name, args }),
}));
jest.mock('../../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../DueDatePicker', () => ({ DueDatePicker: 'Due' }));
jest.mock('react-native', () => ({ useWindowDimensions: () => ({ fontScale: 1 }), PlatformColor: String }));
jest.mock('../../../../platform/clipboard', () => ({ copyText: jest.fn() }));
jest.mock('../../TaskRowControls', () => ({ CompletionCircle: 'Circle' }));
jest.mock('../../../home/Editor', () => ({ HomeEditor: 'HomeEditor' }));
jest.mock('../../../deck/CardDescriptionField', () => ({ CardDescriptionField: 'Description' }));
jest.mock('../../../deck/CardComments', () => ({
  Comments: 'Comments',
  useDiscussion: () => ({ comments: [], send: () => true, draft: { read: () => '', write() {}, subscribe: () => () => {} } }),
}));

/** What the tests do with a rendered sheet. */
function handles(root: ReturnType<typeof createRoot>) {
  const get = (id: string): any => root.container.queryAll(i => i.props.testID === id)[0]?.props;
  return {
    root, get,
    type: (id: string, value: string) => act(async () => {
      get(id).text.value = value;
      (get(id).onChangeText ?? get(id).onTextChange)(value);
    }),
    /** Return in an add field, which has emptied itself by the time it tells. */
    enter: (id: string) => act(async () => {
      const text = get(id).text.value.trim();
      get(id).text.value = '';
      if (text) get(id).onSubmit(text);
    }),
    press: (id: string) => act(async () => get(id).onPress()),
    /** The sheets, the last opened last. */
    sheets: () => root.container.queryAll(i => i.type === 'BottomSheet' && i.props.isPresented).map(i => i.props),
    isAsking: () => root.container.queryAll(i => i.type === 'Dialog').some(i => i.props.isPresented),
    canSwipe: () => !root.container.queryAll(i => (i.props.modifiers ?? []).some((m: any) => m?.name === 'interactiveDismissDisabled' && m.args[0])).length,
    isOff: (id: string) => get(id).modifiers.some((m: any) => m?.name === 'disabled' && m.args[0]),
  };
}

async function open() {
  const fx = await listFixture([
    { uid: 'a', title: 'Alpha', tags: ['home'] }, { uid: 's', title: 'Sub', parentUid: 'a' }, { uid: 'b', title: 'Beta', tags: ['Work'] },
  ]);
  const root = createRoot();
  await act(async () => root.render(
    <TaskDetailsSheet env={{ account: fx.account, meta: fx.meta }} target={{ listId: fx.listId, uid: 'a' }} onClose={() => {}} />,
  ));
  const tasks = () => Object.values(fx.source.getSnapshot().ui.tasks);
  return { ...fx, ...handles(root), tasks, subtasks: () => tasks().filter(t => t.parentUid === 'a').map(t => t.title).sort() };
}

test('pasted lines are added one by one, and the field is empty again', async () => {
  const { root, get, type, press, source, subtasks } = await open();
  await type('subtask-input', 'one\n two\r\n\nthree\n');
  expect(get('subtask-input').text.value).toBe('');
  await type('tag-field', 'WORK\nshop\nHome\nShop');
  expect(get('tag-field').text.value).toBe('');
  await press('details-done');
  expect(subtasks()).toEqual(['Sub', 'one', 'three', 'two']);
  expect(source.getSnapshot().ui.tasks.a.tags).toEqual(['home', 'Work', 'shop']);
  await act(async () => root.unmount());
});

test.each(['subtask-input', 'tag-field'])('lines pasted in %s are there once, also when Return is quicker than the field is emptied', async id => {
  const { root, get, type, enter, press, source, subtasks } = await open();
  mockWrites = [];
  try {
    await type(id, 'one\ntwo');
    await type(id, 'one\ntwo more');
    await enter(id);
  } finally {
    await act(async () => mockWrites!.splice(0).forEach(write => write()));
    mockWrites = undefined;
  }
  expect(get(id).text.value).toBe('');
  await type(id, 'one');
  await press('details-done');
  if (id === 'tag-field') expect(source.getSnapshot().ui.tasks.a.tags).toEqual(['home', 'one', 'two', 'more']);
  else expect(subtasks()).toEqual(['Sub', 'more', 'one', 'one', 'two']);
  await act(async () => root.unmount());
});

/** A letter typed between the use of a text and the field's clear is emptied with it. */
test.each([['a suggestion was tapped for', 'wo', ['home', 'Work']], ['was pasted', 'one\ntwo', ['home', 'one', 'two']]])(
  'a letter behind a text that %s goes with it, and is no tag nobody sees', async (_, first, tags) => {
    const { root, get, type, press, source } = await open();
    await act(async () => get('tag-field').onFocusChange(true));
    mockWrites = [];
    try {
      await type('tag-field', first);
      if (first === 'wo') await press('tag-option-0');
      await type('tag-field', first + 'x');
    } finally {
      await act(async () => mockWrites!.splice(0).forEach(write => write()));
      mockWrites = undefined;
    }
    expect(get('tag-field').text.value).toBe('');
    await press('details-done');
    expect(source.getSnapshot().ui.tasks.a.tags).toEqual(tags);
    await act(async () => root.unmount());
  });

test.each([[['x']], [['w', 'wo']], [['w', 'wo', 'wox']]])(
  'what is typed into the emptied field stays, also if it is heard before the clear is: %j', async edits => {
    const { root, get, type, press, source } = await open();
    await act(async () => get('tag-field').onFocusChange(true));
    await type('tag-field', 'wo');
    mockWrites = [];
    try {
      await press('tag-option-0');
      for (const text of edits) await act(async () => get('tag-field').onChangeText(text));
    } finally {
      await act(async () => mockWrites!.splice(0).forEach(write => write()));
      mockWrites = undefined;
    }
    await press('details-done');
    expect(source.getSnapshot().ui.tasks.a.tags).toEqual(['home', 'Work', edits[edits.length - 1]]);
    await act(async () => root.unmount());
  });

describe('text that is left when Done is tapped', () => {
  test('is added as if Return had been pressed', async () => {
    const { root, get, type, press, source, subtasks, sheets } = await open();
    await type('subtask-input', ' Call back ');
    await type('tag-field', '#shop ');
    await press('details-done');
    expect(subtasks()).toEqual(['Call back', 'Sub']);
    expect(source.getSnapshot().ui.tasks.a.tags).toEqual(['home', 'shop']);
    expect([get('subtask-input')?.text.value ?? '', get('tag-field')?.text.value ?? '']).toEqual(['', '']);
    expect(sheets()).toEqual([]);
    await act(async () => root.unmount());
  });

  test('is added once by two taps, and is not what a suggestion was tapped for', async () => {
    const { root, get, type, source, subtasks } = await open();
    await act(async () => get('tag-field').onFocusChange(true));
    await type('subtask-input', 'left');
    await type('tag-field', 'wo');
    mockWrites = [];
    try {
      const [option, done] = [get('tag-option-0').onPress, get('details-done').onPress];
      await act(async () => { option(); done(); done(); });
    } finally {
      mockWrites.splice(0).forEach(write => write());
      mockWrites = undefined;
    }
    expect(source.getSnapshot().ui.tasks.a.tags).toEqual(['home', 'Work']);
    expect(subtasks()).toEqual(['Sub', 'left']);
    await act(async () => root.unmount());
  });

  test('is added though it is what a suggestion was tapped for just before', async () => {
    const { root, get, type, press, source } = await open();
    await act(async () => get('tag-field').onFocusChange(true));
    await type('tag-field', 'wo');
    await press('tag-option-0');
    await type('tag-field', 'wo');
    await press('details-done');
    expect(source.getSnapshot().ui.tasks.a.tags).toEqual(['home', 'Work', 'wo']);
    await act(async () => root.unmount());
  });

  test('is not what a suggestion was tapped for, if that is heard again before the field is empty', async () => {
    const { root, get, type, press, source } = await open();
    await act(async () => get('tag-field').onFocusChange(true));
    await type('tag-field', 'wo');
    mockWrites = [];
    try {
      await press('tag-option-0');
      await act(async () => get('tag-field').onChangeText('wo'));
    } finally {
      await act(async () => mockWrites!.splice(0).forEach(write => write()));
      mockWrites = undefined;
    }
    await press('details-done');
    expect(source.getSnapshot().ui.tasks.a.tags).toEqual(['home', 'Work']);
    await act(async () => root.unmount());
  });

  test.each(['tag-field', 'subtask-input'])('a letter or Return in %s heard after a subtask was opened changes nothing', async id => {
    const { root, get, type, press, source, subtasks } = await open();
    await type(id, 'Sec');
    const { onChangeText: late, onSubmit: lateReturn } = get(id);
    await press('subtask-s');
    await act(async () => late('Seco'));
    await act(async () => lateReturn('Seco'));
    await press('details-cancel');
    await press('details-done');
    if (id === 'tag-field') expect(source.getSnapshot().ui.tasks.a.tags).toEqual(['home', 'Sec']);
    else expect(subtasks()).toEqual(['Sec', 'Sub']);
    await act(async () => root.unmount());
  });

  test('a suggestion whose tap is heard after a subtask was opened throws nothing', async () => {
    const { root, get, type, press } = await open();
    await act(async () => get('tag-field').onFocusChange(true));
    await type('tag-field', 'wo');
    const tap = get('tag-option-0').onPress;
    await press('subtask-s');
    await act(async () => tap());
    await act(async () => root.unmount());
  });

  test('does nothing if it is only spaces, and is no change', async () => {
    const { root, type, press, source, subtasks, canSwipe } = await open();
    const dispatch = jest.spyOn(source, 'dispatch');
    await type('subtask-input', '  ');
    await type('tag-field', ' ');
    expect(canSwipe()).toBe(true);
    await press('details-done');
    expect(subtasks()).toEqual(['Sub']);
    expect(dispatch).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  test.each([['Home', ['home']], ['work', ['home', 'Work']]])('takes "%s" as the tag there is', async (typed, tags) => {
    const { root, type, press, source } = await open();
    await type('tag-field', typed);
    await press('details-done');
    expect(source.getSnapshot().ui.tasks.a.tags).toEqual(tags);
    await act(async () => root.unmount());
  });

  test.each(['subtask-input', 'tag-field'])('Cancel asks about it in %s, and drops it', async id => {
    const { root, type, press, tasks, isAsking, canSwipe, sheets } = await open();
    const before = tasks();
    expect(canSwipe()).toBe(true);
    await type(id, 'Left');
    expect(canSwipe()).toBe(false);
    await press('details-cancel');
    expect(isAsking()).toBe(true);
    await press('details-keep');
    expect(sheets()).toHaveLength(1);
    await press('details-cancel');
    await press('details-discard');
    expect(sheets()).toEqual([]);
    expect(tasks()).toEqual(before);
    await act(async () => root.unmount());
  });

  test('text that is taken out again, or added, is asked about no longer', async () => {
    const { root, type, enter, canSwipe } = await open();
    await type('tag-field', 'Left');
    await type('tag-field', '');
    expect(canSwipe()).toBe(true);
    // Applied already: Return empties the field and changes nothing.
    await type('tag-field', 'home');
    await enter('tag-field');
    expect(canSwipe()).toBe(true);
    await act(async () => root.unmount());
  });

  test('opening a subtask adds it, too', async () => {
    const { root, get, type, press, subtasks } = await open();
    await type('subtask-input', 'Second');
    await press('subtask-s');
    expect(get('details-title').text.value).toBe('Sub');
    // The one below starts with empty fields.
    expect(get('tag-field').text.value).toBe('');
    await press('details-cancel');
    await press('details-done');
    expect(subtasks()).toEqual(['Second', 'Sub']);
    await act(async () => root.unmount());
  });
});

describe('a tag that is left in the card sheet', () => {
  async function openCard() {
    const { workspace, ids } = await makeWorkspace({
      boards: [{ title: 'Board', labels: [{ title: 'Bug', color: 'FF0000' }], columns: [{ title: 'Todo', cards: [{ title: 'Card' }] }] }],
    });
    const session = workspace.boardSession(ids.Board);
    const root = createRoot();
    await act(async () => root.render(withWorkspace(workspace, <CardDetailsSheet session={session} cardId={ids.Card} onClose={() => {}} />)));
    const labels = () => session.card(ids.Card)!.labelIds.map(id => session.getSnapshot().labels.find(l => l.id === id)!.title);
    return { ...handles(root), session, labels, title: () => session.card(ids.Card)!.title };
  }

  test('that the board has is applied', async () => {
    const { root, type, press, labels, sheets } = await openCard();
    await type('card-labels-field', 'bug');
    await press('card-done');
    expect(labels()).toEqual(['Bug']);
    expect(sheets()).toEqual([]);
    await act(async () => root.unmount());
  });

  test('that is new gets its New Tag page, and Done then saves everything', async () => {
    const { root, get, type, press, labels, sheets, title } = await openCard();
    await type('card-title', 'Changed');
    await type('card-labels-field', 'Fresh');
    await press('card-done');
    expect(sheets()).toHaveLength(2);
    expect(get('new-label-title').text.value).toBe('Fresh');
    expect(title()).toBe('Card');
    await press('create-card-label');
    await press('card-done');
    expect(sheets()).toEqual([]);
    expect([title(), labels()]).toEqual(['Changed', ['Fresh']]);
    await act(async () => root.unmount());
  });

  test('that is new and whose page is cancelled is dropped, and Done closes', async () => {
    const { root, type, press, labels, sheets } = await openCard();
    await type('card-labels-field', 'Fresh');
    await press('card-done');
    await press('cancel-new-label');
    await press('card-done');
    expect(sheets()).toEqual([]);
    expect(labels()).toEqual([]);
    await act(async () => root.unmount());
  });

  test('that is pasted again after its page was cancelled is asked for again', async () => {
    const { root, type, press, sheets, canSwipe } = await openCard();
    await type('card-labels-field', 'Fresh');
    await press('card-done');
    await press('cancel-new-label');
    expect(canSwipe()).toBe(true);
    await type('card-labels-field', 'Fresh');
    expect(canSwipe()).toBe(false);
    await press('card-done');
    expect(sheets()).toHaveLength(2);
    await act(async () => root.unmount());
  });

  test('that is new is asked for once by two taps on Done', async () => {
    const { root, get, type, press, labels, sheets } = await openCard();
    await type('card-labels-field', 'Fresh');
    mockWrites = [];
    const done = get('card-done').onPress;
    await act(async () => { done(); done(); });
    mockWrites.splice(0).forEach(write => write());
    mockWrites = undefined;
    expect(sheets()).toHaveLength(2);
    await press('create-card-label');
    await press('card-done');
    expect(sheets()).toEqual([]);
    expect(labels()).toEqual(['Fresh']);
    await act(async () => root.unmount());
  });

  test('is dropped by Discard, without a page', async () => {
    const { root, type, press, labels, sheets, isAsking } = await openCard();
    await type('card-labels-field', 'Fresh');
    await press('card-cancel');
    expect(isAsking()).toBe(true);
    await press('card-discard');
    expect(sheets()).toEqual([]);
    expect(labels()).toEqual([]);
    await act(async () => root.unmount());
  });
});

test('Add Tags for selected reminders: Done adds what is left, and is on for it', async () => {
  const fx = await listFixture([{ uid: 'a', title: 'Alpha' }]);
  const apply = jest.fn(() => true);
  const root = createRoot();
  await act(async () => root.render(
    <ListPanel panel={{ kind: 'tag' }} source={fx.source} account={fx.account} meta={fx.meta} accent="#007AFF" ids={['a']} moving={false}
      saveList={async () => {}} runMove={jest.fn()} apply={apply} onClose={() => {}} />,
  ));
  const { type, enter, press, isOff } = handles(root);
  expect(isOff('panel-done')).toBe(true);
  await type('tag-field', '  ');
  expect(isOff('panel-done')).toBe(true);
  await type('tag-field', 'soon');
  await enter('tag-field');
  await type('tag-field', 'later');
  expect(isOff('panel-done')).toBe(false);
  await press('panel-done');
  expect(apply).toHaveBeenCalledWith(['a'], { tags: ['soon', 'later'] });
  await act(async () => root.unmount());
});
