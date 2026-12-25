import { act } from 'react';
import { createRoot } from 'test-renderer';
import { ListPanel } from '../ListPanel';

// Spec 26: List Settings opened inside a list offers Delete List, like the Home gear sheet.
jest.mock('@expo/ui/swift-ui', () => new Proxy({}, { get: (_, key) => key }));
jest.mock('../../home/Editor', () => ({ HomeEditor: 'HomeEditor' }));
jest.mock('../details/DueDatePicker', () => ({ DueDatePicker: 'DueDatePicker' }));
jest.mock('../details/ListPicker', () => ({ ListPicker: 'ListPicker' }));
jest.mock('../../../ui/details/TagCombobox', () => ({ TagCombobox: 'TagCombobox' }));
jest.mock('../details/useRecentTags', () => ({ useRecentTags: () => [] }));
jest.mock('../../../ui/TagColorContext', () => ({ useTagColor: () => () => '#000000' }));

const list = { id: 'a', name: 'Work', color: '#007AFF', order: 0, readOnly: false };

async function render({ readOnly = false, deleteList }: {
  readOnly?: boolean; deleteList?: () => Promise<string | undefined>;
} = {}) {
  const lists = [{ ...list, readOnly }];
  const none: never[] = [];
  const snap = { ui: { tasks: {} }, readOnly: false };
  const props = {
    panel: { kind: 'info' as const },
    runMove: jest.fn(), moving: false, ids: [], apply: jest.fn(), accent: '#007AFF',
    source: { listId: 'a', subscribe: () => () => {}, getSnapshot: () => snap },
    account: { subscribe: () => () => {}, lists: () => lists, tasks: () => none },
    meta: {}, saveList: jest.fn(),
    onClose: jest.fn(), onDeleted: jest.fn(), deleteList,
  };
  const root = createRoot();
  await act(async () => root.render(<ListPanel {...(props as unknown as Parameters<typeof ListPanel>[0])} />));
  const one = (type: string) => root.container.queryAll(i => i.type === type)[0].props;
  return { root, props, editor: () => one('HomeEditor'), sheet: () => one('BottomSheet') };
}

test('a writable list offers Delete List; a read-only list or no removal path does not', async () => {
  const writable = await render({ deleteList: jest.fn() });
  expect(writable.editor().remove).toEqual(expect.any(Function));
  const readOnly = await render({ readOnly: true, deleteList: jest.fn() });
  expect(readOnly.editor().remove).toBeUndefined();
  const none = await render();
  expect(none.editor().remove).toBeUndefined();
  for (const view of [writable, readOnly, none]) await act(async () => view.root.unmount());
});

test('a confirmed delete closes the sheet, then leaves the list', async () => {
  const deleteList = jest.fn(async () => undefined);
  const { root, props, editor, sheet } = await render({ deleteList });
  await act(async () => { editor().remove(); });
  expect(deleteList).toHaveBeenCalledTimes(1);
  expect(sheet().isPresented).toBe(false);
  expect(props.onDeleted).not.toHaveBeenCalled();
  await act(async () => sheet().onDismiss());
  expect(props.onClose).toHaveBeenCalledWith(true);
  expect(props.onDeleted).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('a failed delete keeps the sheet open with the error and stays on the list', async () => {
  const deleteList = jest.fn(async () => 'Could not reach the server.');
  const { root, props, editor, sheet } = await render({ deleteList });
  await act(async () => { editor().remove(); });
  expect(sheet().isPresented).toBe(true);
  expect(editor().error).toBe('Could not reach the server.');
  expect(props.onDeleted).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
