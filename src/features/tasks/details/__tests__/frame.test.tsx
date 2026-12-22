import { act } from 'react';
import { createRoot } from 'test-renderer';
import { AccountStore } from '../../../../data/accountStore';
import { createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../../data/demo';
import { LocalMeta, MemoryKeyValueStore } from '../../../../data/local';
import { DetailsSheetFrame } from '../../../../ui/details/DetailsSheetFrame';
import { PickerRow } from '../../../../ui/details/PickerRow';
import { TaskDetailsSheet } from '../TaskDetailsSheet';

/** Spec 14, 15, 20: the shared details frame, and the task sheet's List row at the bottom. */

jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: any) => children;
  const Dialog = 'Dialog' as any;
  const Sheet = 'Sheet' as any;
  return new Proxy({
    BottomSheet: (props: any) => <Sheet {...props} />,
    // Menu's label is a prop: render it so its testID can be found.
    Menu: ({ label, children }: any) => <>{label}{children}</>,
    ConfirmationDialog: Object.assign((props: any) => <Dialog {...props} />,
      { Trigger: wrapper, Actions: wrapper, Message: wrapper }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, name: string) => name === 'shapes' ? { rectangle: () => 'rectangle', circle: () => 'circle' }
    : (...args: unknown[]) => ({ name, args }),
}));
jest.mock('../../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../DueDatePicker', () => ({ DueDatePicker: 'Due' }));
jest.mock('../RepeatPicker', () => ({ RepeatPicker: 'Repeat' }));
jest.mock('../../../../ui/details/TagCombobox', () => ({ TagCombobox: 'Tags' }));
jest.mock('../FieldText', () => ({ FieldText: 'Field' }));

type Node = { type: unknown; props: Record<string, any> };
const Probe = 'Probe' as any;
const Option = 'Option' as any;
const sheetOf = (view: ReturnType<typeof createRoot>) => view.container.queryAll((i: Node) => i.type === 'Sheet')[0].props;
const ids = (view: ReturnType<typeof createRoot>) =>
  view.container.queryAll((i: Node) => typeof i.props.testID === 'string').map((i: Node) => i.props.testID as string);
const byId = (view: ReturnType<typeof createRoot>, id: string) =>
  view.container.queryAll((i: Node) => i.props.testID === id)[0]?.props;
const dismissDisabled = (view: ReturnType<typeof createRoot>) => {
  const [stack] = view.container.queryAll((i: Node) =>
    (i.props.modifiers ?? []).some((m: { name: string }) => m.name === 'interactiveDismissDisabled'));
  return stack.props.modifiers.find((m: { name: string }) => m.name === 'interactiveDismissDisabled').args[0];
};

function frame(over: Partial<Parameters<typeof DetailsSheetFrame>[0]> = {}) {
  const props = { isPresented: true, onCancel: jest.fn(), onDone: jest.fn(), dirty: false, testIDPrefix: 'details', ...over };
  const view = createRoot();
  act(() => view.render(<DetailsSheetFrame {...props}><Probe /></DetailsSheetFrame>));
  const dialog = () => view.container.queryAll((i: Node) => i.type === 'Dialog')[0].props;
  return { view, props, dialog, get: (id: string) => byId(view, id) };
}

test('frame shows Cancel, Details and Done', () => {
  const { view, get } = frame({ doneDisabled: true });
  expect(get('details-cancel').label).toBe('Cancel');
  expect(get('details-done').label).toBe('Done');
  expect(get('details-done').modifiers).toContainEqual({ name: 'disabled', args: [true] });
  expect(get('details-done').modifiers).toContainEqual({ name: 'bold', args: [] });
  expect(view.container.queryAll((i: Node) => i.type === 'Text' && i.props.children === 'Details')).toHaveLength(1);
  // The content sits in the frame's Form.
  const [form] = view.container.queryAll((i: Node) => i.type === 'Form');
  expect(form.queryAll((i: Node) => i.type === 'Probe')).toHaveLength(1);
});

test('Cancel calls onCancel', () => {
  const { get, props, dialog, view } = frame();
  expect(dismissDisabled(view)).toBe(false);
  act(() => get('details-cancel').onPress());
  expect(props.onCancel).toHaveBeenCalledTimes(1);
  expect(dialog().isPresented).toBe(false);
  act(() => get('details-done').onPress());
  expect(props.onDone).toHaveBeenCalledTimes(1);
});

test('Cancel with unsaved changes asks before discarding, and swipe-down is blocked', () => {
  const { get, props, dialog, view } = frame({ dirty: true });
  expect(dismissDisabled(view)).toBe(true);
  act(() => get('details-cancel').onPress());
  expect(props.onCancel).not.toHaveBeenCalled();
  expect(dialog().isPresented).toBe(true);
  act(() => get('details-keep').onPress());
  expect(dialog().isPresented).toBe(false);
  expect(props.onCancel).not.toHaveBeenCalled();
  act(() => get('details-cancel').onPress());
  act(() => get('details-discard').onPress());
  expect(props.onCancel).toHaveBeenCalledTimes(1);
  expect(dialog().isPresented).toBe(false);
});

test('a dismissal reported by the sheet cancels, and a dismissed sheet reports onDismiss', () => {
  const onDismiss = jest.fn();
  const { view, props } = frame({ onDismiss });
  act(() => sheetOf(view).onIsPresentedChange(true));
  expect(props.onCancel).not.toHaveBeenCalled();
  act(() => sheetOf(view).onIsPresentedChange(false));
  expect(props.onCancel).toHaveBeenCalledTimes(1);
  act(() => sheetOf(view).onDismiss());
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

test('the picker row shows a badge, the label, the value and a chevron, and opens its menu items', () => {
  const view = createRoot();
  act(() => view.render(
    <PickerRow label="List" value="Groceries" icon="cart.fill" color="#FF9500" testID="list-picker">
      <Option />
    </PickerRow>,
  ));
  const [row] = view.container.queryAll((i: Node) => i.props.testID === 'list-picker');
  const parts = row.children as Node[];
  expect(parts.map((p) => p.type)).toEqual(['Image', 'Text', 'Spacer', 'Text', 'Image']);
  expect(parts[0].props).toMatchObject({ systemName: 'cart.fill', color: '#FFFFFF' });
  expect(parts[0].props.modifiers).toContainEqual({ name: 'background', args: ['#FF9500', 'circle'] });
  expect(parts[1].props.children).toBe('List');
  expect(parts[3].props.children).toBe('Groceries');
  expect(parts[4].props.systemName).toBe('chevron.right');
  expect(view.container.queryAll((i: Node) => i.type === 'Option')).toHaveLength(1);
});

const groceries = DEMO_LISTS[1];

async function taskSheet() {
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos: createDemoStore(), lists: new MemoryListCollections(DEMO_LISTS) });
  await store.refresh();
  const [uid] = Object.keys(store.controllerFor(groceries.url).getSnapshot().ui.tasks);
  const onClose = jest.fn();
  const view = createRoot();
  await act(async () => view.render(
    <TaskDetailsSheet env={{ store, meta: new LocalMeta(local) }} target={{ listUrl: groceries.url, uid }} onClose={onClose} />,
  ));
  return { view, store, onClose };
}

test('task sheet renders the List row after subtasks', async () => {
  const { view, store } = await taskSheet();
  const order = ids(view);
  expect(order).toContain('subtask-input');
  expect(order).toContain('list-picker');
  expect(order.indexOf('list-picker')).toBeGreaterThan(order.indexOf('subtask-input'));
  expect(order.indexOf('details-cancel')).toBeLessThan(order.indexOf('details-title'));
  expect(byId(view, 'details-done')).toBeDefined();
  await act(async () => view.unmount());
  store.dispose();
});

test('task sheet asks before discarding an edited draft', async () => {
  const { view, store } = await taskSheet();
  const dialog = () => view.container.queryAll((i: Node) => i.type === 'Dialog')[0].props;
  expect(dismissDisabled(view)).toBe(false);
  await act(async () => byId(view, 'details-title').onChange('Something else'));
  expect(dismissDisabled(view)).toBe(true);
  await act(async () => byId(view, 'details-cancel').onPress());
  expect(dialog().isPresented).toBe(true);
  await act(async () => byId(view, 'details-discard').onPress());
  expect(sheetOf(view).isPresented).toBe(false);
  await act(async () => view.unmount());
  store.dispose();
});
