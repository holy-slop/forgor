import { act } from 'react';
import { createRoot } from 'test-renderer';
import { AccountStore } from '../../../../data/accountStore';
import { createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../../data/demo';
import { LocalMeta, MemoryKeyValueStore } from '../../../../data/local';
import { LIST_UNAVAILABLE } from '../../listLogic';
import { TaskDetailsSheet } from '../TaskDetailsSheet';

/** W8g I1 / FX6: details of a task whose list is deleted or unshared close with the reason. */

jest.mock('@expo/ui/swift-ui', () => new Proxy({
  ConfirmationDialog: Object.assign(({ children }: { children: unknown }) => children,
    { Trigger: 'Trigger', Actions: 'Actions', Message: 'Message' }),
}, { get: (obj, key: string) => Reflect.get(obj, key) ?? key }));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, { get: () => (v: unknown) => v }));
jest.mock('../../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../DueDatePicker', () => ({ DueDatePicker: 'Due' }));
jest.mock('../RepeatPicker', () => ({ RepeatPicker: 'Repeat' }));
jest.mock('../../../../ui/details/TagCombobox', () => ({ TagCombobox: 'Tags' }));
jest.mock('../FieldText', () => ({ FieldText: 'Field' }));
jest.mock('../ListPicker', () => ({ ListPicker: 'Lists' }));
jest.mock('../SubtaskList', () => ({ SubtaskList: 'Subtasks' }));

const groceries = DEMO_LISTS[1];

test('the sheet dismisses itself once and reports why when its list leaves the inventory', async () => {
  const lists = new MemoryListCollections(DEMO_LISTS);
  let hidden = false;
  const listing = {
    listTaskLists: async () => (await lists.listTaskLists()).filter((l) => !hidden || l.url !== groceries.url),
  };
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos: createDemoStore(), lists: listing });
  await store.refresh();
  const [uid] = Object.keys(store.controllerFor(groceries.url).getSnapshot().ui.tasks);
  const onUnavailable = jest.fn();
  const onClose = jest.fn();
  const view = createRoot();
  await act(async () => view.render(
    <TaskDetailsSheet env={{ store, meta: new LocalMeta(local) }} target={{ listUrl: groceries.url, uid }}
      onClose={onClose} onUnavailable={onUnavailable} />,
  ));
  const sheet = () => view.container.queryAll((i) => i.type === 'BottomSheet')[0].props;
  const done = () => view.container.queryAll((i) => i.props.testID === 'details-done')[0]?.props;
  expect(sheet().isPresented).toBe(true);
  expect(done().modifiers).toContainEqual(false); // disabled(false)

  await act(async () => {
    hidden = true;
    await store.refresh();
  });
  expect(sheet().isPresented).toBe(false);
  expect(onUnavailable).toHaveBeenCalledWith(LIST_UNAVAILABLE);
  await act(async () => store.refresh());
  expect(onUnavailable).toHaveBeenCalledTimes(1);
  await act(async () => sheet().onDismiss());
  expect(onClose).toHaveBeenCalled();
  await act(async () => view.unmount());
  store.dispose();
});
