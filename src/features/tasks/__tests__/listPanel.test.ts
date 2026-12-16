import { ListPanel } from '../ListPanel';
import { disabled } from '@expo/ui/swift-ui/modifiers';

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useState: (init: unknown) => [typeof init === 'function' ? init() : init, jest.fn()],
  useRef: (current: unknown) => ({ current }),
  useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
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
jest.mock('../details/TagEditor', () => ({ TagEditor: 'TagEditor' }));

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
    controller: { getSnapshot: () => ({ ui: { tasks: {} } }) },
    services: { store: { getSnapshot: () => ({ lists: [] }) } },
  } as unknown as Parameters<typeof ListPanel>[0]);
  const done = control(panel, 'panel-done');
  expect(done.modifiers).toContainEqual(disabled(true));
  done.onPress();
  expect(apply).not.toHaveBeenCalled();
  expect(control(panel, 'clear-due')).toBeDefined();
});
