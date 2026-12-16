import { act, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';
import { AccountStore } from '../../../data/accountStore';
import { createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../data/demo';
import { MemoryKeyValueStore } from '../../../data/local';
import { sectionsFor } from '../sections';
import { useSmartRows } from '../useSmartRows';

jest.mock('../../../ui/theme', () => ({ DEFAULT_LIST_COLOR: '#007AFF' }));

test('Scheduled commits to the target calendar on Return and when leaving, retaining the chosen date', async () => {
  const now = new Date(2026, 11, 16, 12);
  const store = new AccountStore({
    local: new MemoryKeyValueStore(),
    lists: new MemoryListCollections(DEMO_LISTS),
    todos: createDemoStore(now),
    now: () => now,
  });
  await store.refresh();
  const root = createRoot();
  let rows!: ReturnType<typeof useSmartRows>;
  function Screen() {
    const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
    rows = useSmartRows(store, sectionsFor('smart:Scheduled', snap, now, false));
    return <>{rows.bindings}</>;
  }
  await act(async () => root.render(<Screen />));
  const url = DEMO_LISTS[1].url;
  const day = '2026-12-19';
  await act(async () => rows.add(url, { id: day, day, items: [] }));
  function editor() {
    const group = rows.groups.find((g) => g.id === day)!;
    const item = group.items.find(
      (i) => i.kind === 'task' && i.listUrl === url && rows.props(i, group)?.isEditing && i.task.title === '',
    );
    if (item?.kind !== 'task') throw Error('Missing active editor');
    return { uid: item.task.uid, actions: rows.props(item, group)!.actions };
  }
  const first = editor();
  await act(async () => first.actions.submitTitle(first.uid, 'first'));
  const second = editor();
  await act(async () => second.actions.focusTitle(second.uid));
  second.actions.drafts.set(second.uid, 'second');
  await act(async () => root.unmount());
  await store.flush();
  await store.refresh({ full: true });
  expect(store.task(url, first.uid)).toMatchObject({ title: 'first', due: day });
  expect(store.task(url, second.uid)).toMatchObject({ title: 'second', due: day });
  store.dispose();
});
