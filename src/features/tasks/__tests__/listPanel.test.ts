import { ListPanel } from '../ListPanel';
import { disabled } from '@expo/ui/swift-ui/modifiers';

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useState: (init: unknown) => [typeof init === 'function' ? init() : init, jest.fn()],
  useRef: (current: unknown) => ({ current }),
  useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
  useEffect: () => {},
}));
jest.mock('@expo/ui/swift-ui', () => ({
  Button: 'Button',
  BottomSheet: 'BottomSheet',
  VStack: 'VStack',
  HStack: 'HStack',
  Form: 'Form',
  Text: 'Text',
  Spacer: 'Spacer',
}));
jest.mock('../../home/Editor', () => ({ HomeEditor: 'HomeEditor' }));
jest.mock('../details/DueDatePicker', () => ({ DueDatePicker: 'DueDatePicker' }));
jest.mock('../details/FieldText', () => ({ FieldText: 'FieldText' }));
jest.mock('../../../ui/details/TagCombobox', () => ({ TagCombobox: 'TagCombobox' }));
jest.mock('../../../ui/details/sheetFields', () => ({
  SheetFieldsContext: { Provider: 'Provider' },
  useSheetFields: () => ({ fields: { finish() {} }, hasText: false }),
}));
jest.mock('../details/useRecentTags', () => ({ useRecentTags: () => [] }));
jest.mock('../../../ui/TagColorContext', () => ({ useTagColor: () => () => '#000000' }));

function control(node: any, id: string): any {
  if (node?.props?.testID === id) return node.props;
  for (const child of [node?.props?.children].flat()) {
    if (!child?.props) continue;
    const found = control(child, id);
    if (found) return found;
  }
}
test('bulk Date starts disabled and a stale Done press cannot submit', () => {
  const apply = jest.fn();
  const panel = ListPanel({
    panel: { kind: 'date' },
    ids: ['a'],
    apply,
    source: { getSnapshot: () => ({ ui: { tasks: {} } }) },
    account: { subscribe: () => () => {}, lists: () => [], tasks: () => [] },
  } as unknown as Parameters<typeof ListPanel>[0]);
  const done = control(panel, 'panel-done');
  expect(done.modifiers).toContainEqual(disabled(true));
  done.onPress();
  expect(apply).not.toHaveBeenCalled();
  expect(control(panel, 'clear-due')).toBeDefined();
});

function renderPanel(ids: string[], kind: 'delete' | 'move', message?: string) {
  return ListPanel({
    panel: { kind },
    ids,
    batch: kind === 'move' ? { to: 'target', items: [{ uid: 'a', status: 'Moved' }], message } : undefined,
    source: { getSnapshot: () => ({ ui: { tasks: {} } }) },
    account: { subscribe: () => () => {}, lists: () => [], tasks: () => [] },
  } as unknown as Parameters<typeof ListPanel>[0]);
}

test('delete confirmation matches the number of reminders', () => {
  expect(JSON.stringify(renderPanel(['a'], 'delete'))).toContain('Permanently delete 1 reminder and its subtasks?');
  expect(JSON.stringify(renderPanel(['a', 'b'], 'delete'))).toContain('Permanently delete 2 reminders and their subtasks?');
});

test('an interrupted move keeps Cancel and offers Retry', () => {
  const failed = renderPanel(['a'], 'move', 'Try again');
  expect(control(failed, 'panel-cancel').label).toBe('Cancel');
  expect(control(failed, 'panel-done').label).toBe('Retry');
  expect(JSON.stringify(failed)).toContain('Try again');
});
