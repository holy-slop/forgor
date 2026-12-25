import { act } from 'react';
import { createRoot } from 'test-renderer';
import { listFixture } from '../../../__tests__/helpers/workspaceSource';
import { LIST_UNAVAILABLE } from '../../listLogic';
import { TaskDetailsSheet } from '../TaskDetailsSheet';

/** W8g I1 / FX6: details of a task whose list is deleted close with the reason. */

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

test('the sheet dismisses itself once and reports why when its list leaves the device', async () => {
  const fx = await listFixture([{ uid: 'milk', title: 'Milk' }], { name: 'Groceries', others: [{ name: 'Work' }] });
  const onUnavailable = jest.fn();
  const onClose = jest.fn();
  const view = createRoot();
  await act(async () => view.render(
    <TaskDetailsSheet env={{ account: fx.account, meta: fx.meta }} target={{ listUrl: fx.listId, uid: 'milk' }}
      onClose={onClose} onUnavailable={onUnavailable} />,
  ));
  const sheet = () => view.container.queryAll((i) => i.type === 'BottomSheet')[0].props;
  const done = () => view.container.queryAll((i) => i.props.testID === 'details-done')[0]?.props;
  expect(sheet().isPresented).toBe(true);
  expect(done().modifiers).toContainEqual(false); // disabled(false)

  await act(async () => fx.workspace.deleteList(fx.listId));
  expect(sheet().isPresented).toBe(false);
  expect(onUnavailable).toHaveBeenCalledWith(LIST_UNAVAILABLE);
  await act(async () => fx.workspace.updateList(fx.ids.Work, { name: 'Office' }));
  expect(onUnavailable).toHaveBeenCalledTimes(1);
  await act(async () => sheet().onDismiss());
  expect(onClose).toHaveBeenCalled();
  await act(async () => view.unmount());
  fx.workspace.dispose();
});
