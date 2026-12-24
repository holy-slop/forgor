import { act } from 'react';
import { copyText } from '../../../platform/clipboard';
import { createRoot } from 'test-renderer';
import { AccountStore } from '../../../data/accountStore';
import { createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../data/demo';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { LIST_UNAVAILABLE } from '../listLogic';
import { TaskListScreen } from '../TaskListScreen';
import { instrument } from '../../../data/__tests__/helpers/caldav';
import { conflictId } from '../../../data/sync/conflicts';

jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));

/** W8g I1 / FX6: an open list that leaves the browseable inventory becomes unavailable. */

jest.mock('@expo/ui/swift-ui', () => ({
  List: Object.assign((props: any) => jest.requireActual('react').createElement('List', props), {
    ForEach: ({ data, children }: any) =>
      data.map((item: any) => jest.requireActual('react').cloneElement(children({ item }), { key: item.uid })),
  }),
  Toolbar: 'Toolbar', ZStack: 'ZStack', Button: 'Button', Menu: 'Menu', Text: 'Text', Spacer: 'Spacer',
  HStack: 'HStack', Image: 'Image', VStack: 'VStack', BottomSheet: 'BottomSheet', Form: 'Form', Group: 'Group',
}));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../TaskRow', () => ({ TaskRow: 'Row' }));
jest.mock('../../../ui/components/ListHeading', () => ({ ListHeading: 'Heading', useTitleInBar: () => ({}) }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/States', () => ({ ErrorBanner: 'Banner', EmptyState: 'Empty', StatusLine: 'Status' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));
jest.mock('../../home/Editor', () => ({ HomeEditor: 'Editor' }));

const groceries = DEMO_LISTS[1];

/** Discard in the gone list's conflict (its unsent changes are no longer shown here). */
async function discardGone(store: AccountStore) {
  await store.collections.settled();
  await store.conflicts.resolve(conflictId({ kind: 'collections' }, groceries.url, 'containerGone'), { kind: 'option', option: 'discard' });
}

async function setup({ pending, deleteList, onDeleted }: {
  pending: boolean; deleteList?: () => Promise<string | undefined>; onDeleted?: () => void;
}) {
  const todos = instrument(createDemoStore());
  const lists = new MemoryListCollections(DEMO_LISTS);
  // Discovery stops (or starts again) returning Groceries: deleted or unshared elsewhere.
  let hidden = false;
  const listing = {
    listTaskLists: async () => (await lists.listTaskLists()).filter((l) => !hidden || l.url !== groceries.url),
  };
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos, lists: listing });
  await store.refresh();
  const controller = store.controllerFor(groceries.url);
  const services: any = { store, lists, meta: new LocalMeta(local) };
  const root = createRoot();
  await act(async () => {
    root.render(<TaskListScreen title={groceries.displayName} controller={controller} services={services}
      deleteList={deleteList} onDeleted={onDeleted} />);
  });
  const [uid] = Object.keys(controller.getSnapshot().ui.tasks);
  if (pending) {
    todos.failWhen = (call) => call.startsWith('PUT') && new TypeError('Network request failed');
    await act(async () => {
      controller.dispatch({ type: 'rename', uid, title: 'Unsaved' });
      await controller.flush();
    });
  }
  const all = (id: string): any[] =>
    root.container.queryAll((i) => i.type === id || i.props.testID === id).map((i) => i.props);
  const get = (id: string): any => all(id)[0];
  const discover = (present: boolean) => act(async () => {
    hidden = !present;
    await store.refresh();
  });
  // Inside another act (a delete in progress): no act of its own.
  const drop = async () => {
    hidden = true;
    await store.refresh();
  };
  return { todos, store, controller, root, get, all, remove: () => discover(false), restore: () => discover(true), drop, uid };
}

test('with unsaved work: the unavailable state keeps the F3 notice until its conflict is discarded, and offers no edits', async () => {
  const { store, controller, root, get, all, remove, uid } = await setup({ pending: true });
  expect(get('Bar')).toBeDefined();
  expect(all('Row').length).toBeGreaterThan(0);
  await act(async () => get('Row').onInfo?.(uid)); // details open on a task of this list
  await remove();
  expect(get('Empty')).toMatchObject({ title: 'List Unavailable', message: LIST_UNAVAILABLE });
  expect(get('Heading').title).toBe(groceries.displayName);
  expect(get('unavailable-pending').children).toBe("1 change to this list can't be saved.");
  expect(get('Bar')).toBeUndefined();
  expect(get('Add')).toBeUndefined();
  expect(all('Row')).toEqual([]);
  expect(get('Details')).toBeDefined(); // the sheet closes itself (see TaskDetailsSheet)
  expect(controller.dispatch({ type: 'addAtEnd' })).toBe(false);

  await act(async () => discardGone(store));
  expect(store.getSnapshot().pending).toBe(0);
  expect(get('unavailable-pending')).toBeUndefined();
  expect(get('Empty').message).toBe(LIST_UNAVAILABLE);
  await act(async () => root.unmount());
  store.dispose();
});

test('without unsaved work: unavailable, and nothing can be written through the held controller', async () => {
  const { todos, store, controller, root, get, remove, uid } = await setup({ pending: false });
  await remove();
  expect(get('Empty').message).toBe(LIST_UNAVAILABLE);
  expect(get('unavailable-pending')).toBeUndefined();
  todos.calls.length = 0;
  expect(controller.dispatch({ type: 'rename', uid, title: 'Late' })).toBe(false);
  await controller.flush();
  expect(todos.calls).toEqual([]);
  await act(async () => root.unmount());
  store.dispose();
});

test('stays unavailable until the user goes back, even if the list returns', async () => {
  const { store, root, get, remove, restore } = await setup({ pending: false });
  await remove();
  expect(get('Empty')).toBeDefined();
  await restore();
  expect(store.isBrowseable(groceries.url)).toBe(true);
  expect(get('Empty')).toBeDefined();
  expect(get('Bar')).toBeUndefined();
  await act(async () => root.unmount());
  store.dispose();
});

test.each([false, true])('C1: a title typed but not committed survives removal as unsaved work (queued work %s)', async (queued) => {
  const { todos, store, controller, root, get, all, remove } = await setup({ pending: queued });
  const rows = all('Row');
  const uid = rows.at(-1).row.uid;
  await act(async () => {
    get('Row').actions.startEditing(uid);
    get('Row').actions.registerField(uid, { blur: async () => {}, current: () => 'Typed in the editor' });
  });
  todos.calls.length = 0;
  await remove();
  expect(get('Empty').message).toBe(LIST_UNAVAILABLE);
  const count = queued ? 2 : 1;
  expect(get('unavailable-pending').children).toBe(
    `${count} change${count === 1 ? '' : 's'} to this list can't be saved.`,
  );
  // Its own record, shown with Copy and Discard; the task keeps its server title.
  const [{ id }] = controller.getSnapshot().kept;
  expect(get('kept-' + id).children).toBe('Unsaved title: Typed in the editor');
  const copy = copyText as jest.Mock;
  await act(async () => get('kept-copy-' + id).onPress());
  expect(copy).toHaveBeenCalledWith('Typed in the editor');
  expect(todos.calls.filter((c) => c !== 'REPORT')).toEqual([]);
  await act(async () => discardGone(store));
  expect(store.getSnapshot().pending).toBe(0);
  await act(async () => root.unmount());
  store.dispose();
});

test.each(['blank', 'typed'])('I2: a never-mounted %s draft at removal is discarded (typed text kept), never sent', async (kind) => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] });
  try {
    const { todos, store, controller, root, get, remove } = await setup({ pending: true }); // older work
    await act(async () => get('Add').onPress());
    const draft = controller.getSnapshot().ui.draftUid!;
    expect(draft).toBeDefined();
    if (kind === 'typed') {
      // Its row mounted and was typed into, then scrolled away (JS mirror only).
      const field = { blur: async () => {}, current: () => 'Typed draft' };
      await act(async () => {
        get('Row').actions.registerField(draft, field);
        get('Row').actions.focusTitle(draft);
      });
    }
    await act(async () => { jest.advanceTimersByTime(5000); });
    todos.calls.length = 0;
    await remove();
    // The draft row goes either way (P10); typed text is kept for Copy/Discard, never created.
    expect(controller.getSnapshot().ui.tasks[draft]).toBeUndefined();
    if (kind === 'blank') {
      expect(controller.getSnapshot().kept).toEqual([]);
      expect(get('unavailable-pending').children).toBe("1 change to this list can't be saved.");
    } else {
      expect(controller.getSnapshot().kept).toMatchObject([{ uid: draft, title: 'Typed draft' }]);
      expect(get('unavailable-pending').children).toBe("2 changes to this list can't be saved.");
    }
    await act(async () => root.unmount()); // leaving the unavailable screen
    expect(controller.getSnapshot().ui.draftUid).toBeUndefined();
    expect(todos.calls.filter((c) => c !== 'REPORT')).toEqual([]);
    store.dispose();
  } finally {
    jest.useRealTimers();
  }
});

test('round 4: titles kept by two removals are both shown, each with its own Copy and Discard; none is sent', async () => {
  const { todos, store, controller, root, get, all, remove, restore } = await setup({ pending: false });
  const uid = all('Row').at(-1).row.uid;
  const type = (text: string) => act(async () => {
    get('Row').actions.startEditing(uid);
    get('Row').actions.registerField(uid, { blur: async () => {}, current: () => text });
  });
  await type('First');
  await remove();
  await restore();
  // The user goes back and opens the list again: a new screen on the same controller.
  await act(async () => root.unmount());
  const again = createRoot();
  const services: any = { store, lists: new MemoryListCollections(DEMO_LISTS), meta: new LocalMeta(new MemoryKeyValueStore()) };
  await act(async () => {
    again.render(<TaskListScreen title={groceries.displayName} controller={controller} services={services} />);
  });
  const find = (id: string): any => again.container.queryAll((i) => i.type === id || i.props.testID === id)[0]?.props;
  await act(async () => {
    find('Row').actions.startEditing(uid);
    find('Row').actions.registerField(uid, { blur: async () => {}, current: () => 'Second' });
  });
  todos.calls.length = 0;
  await remove();
  const [first, second] = controller.getSnapshot().kept;
  expect(find('kept-' + first.id).children).toBe('Unsaved title: First');
  expect(find('kept-' + second.id).children).toBe('Unsaved title: Second');
  expect(find('unavailable-pending').children).toBe("2 changes to this list can't be saved.");
  await act(async () => find('kept-discard-' + first.id).onPress());
  expect(find('kept-' + first.id)).toBeUndefined();
  expect(find('kept-' + second.id).children).toBe('Unsaved title: Second');
  await restore();
  await act(async () => { await store.flush(); });
  expect(todos.calls.filter((c) => c !== 'REPORT')).toEqual([]);
  await act(async () => again.unmount());
  store.dispose();
});

describe('round 5: a captured editor is retired for good', () => {
  async function probe(pending: boolean) {
    const env = await setup({ pending });
    const { todos, store, controller, get, all } = env;
    if (pending) todos.failWhen = undefined; // the queued edit is ordinary work, sent on return
    const uid: string = all('Row').at(-1).row.uid;
    const url = (await todos.listTodos(groceries.url)).find((o) => o.ics.includes('UID:' + uid))!.url;
    const field = { blur: async () => {}, current: () => 'Typed' };
    await act(async () => {
      get('Row').actions.startEditing(uid);
      get('Row').actions.registerField(uid, field);
    });
    // The web renames it; a refresh of the still-present list installs the new title.
    todos.tamper(url, (ics) => ics.replace(/SUMMARY:[^\r\n]*/, 'SUMMARY:Web title'));
    await act(async () => { await store.refresh({ full: true }); });
    expect(controller.getSnapshot().ui.tasks[uid].title).toBe('Web title');
    await env.remove();
    expect(controller.getSnapshot().kept).toMatchObject([{ uid, title: 'Typed' }]);
    return { ...env, uid, url, field };
  }
  const summary = (ics: string | undefined) => /SUMMARY:([^\r\n]*)/.exec(ics ?? '')?.[1];

  test.each([false, true])('Back after rediscovery commits nothing (individual Discard first: %s)', async (discard) => {
    const { todos, store, controller, root, get, restore, uid, url } = await probe(discard);
    if (discard) await act(async () => get('kept-discard-' + controller.getSnapshot().kept[0].id).onPress());
    await restore(); // writable again while the unavailable route is still open
    await act(async () => get('Row')?.actions.blurTitle(uid, 'Typed')); // a late native blur
    await act(async () => root.unmount()); // Back
    await act(async () => { await store.flush(); });
    expect(summary((await todos.getTodo(url))?.ics)).toBe('Web title');
    expect(controller.getSnapshot().ui.tasks[uid].title).toBe('Web title');
    expect(controller.getSnapshot().ui.editingUid).toBeUndefined();
    expect(controller.getSnapshot().kept).toHaveLength(discard ? 0 : 1);
    store.dispose();
  });

  test('a second disappearance with the route still open neither repeats nor revives the captured text', async () => {
    const { store, controller, root, get, remove, restore } = await probe(false);
    await act(async () => get('kept-discard-' + controller.getSnapshot().kept[0].id).onPress());
    await restore();
    await remove();
    expect(controller.getSnapshot().kept).toEqual([]);
    await act(async () => root.unmount());
    store.dispose();
  });
});

// Spec 26: Delete List in this list's settings. The list leaves discovery during the delete; the
// screen keeps its sheet until it has closed and Root pops the route, with no unavailable state.
test('deleting the list from its own settings closes the sheet, then leaves without the unavailable state', async () => {
  let hide: () => Promise<void> = async () => {};
  const onDeleted = jest.fn();
  const deleteList = jest.fn(async () => { await hide(); return undefined; });
  const { get, drop, root } = await setup({ pending: false, deleteList, onDeleted });
  hide = drop;
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  await act(async () => get('Bar').open({ kind: 'info' }));
  expect(get('Editor').remove).toEqual(expect.any(Function));
  await act(async () => { get('Editor').remove(); });
  expect(deleteList).toHaveBeenCalledTimes(1);
  expect(get('Empty')).toBeUndefined();
  expect(get('BottomSheet').isPresented).toBe(false);
  await act(async () => get('BottomSheet').onDismiss());
  expect(onDeleted).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('a failed delete from the list\'s settings keeps the list and shows the error in the sheet', async () => {
  const onDeleted = jest.fn();
  const deleteList = jest.fn(async () => 'Could not reach the server.');
  const { get, root } = await setup({ pending: false, deleteList, onDeleted });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  await act(async () => get('Bar').open({ kind: 'info' }));
  await act(async () => { get('Editor').remove(); });
  expect(get('Editor').error).toBe('Could not reach the server.');
  expect(get('BottomSheet').isPresented).toBe(true);
  expect(get('Bar')).toBeDefined();
  expect(onDeleted).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
