import { Children, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { TaskRow } from '../../TaskRow';
import { DueDatePicker } from '../DueDatePicker';
import { FieldText } from '../FieldText';
import { ListPicker } from '../ListPicker';
import { RepeatPicker } from '../RepeatPicker';
import { SubtaskList } from '../SubtaskList';

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  memo: (component: unknown) => component,
  useState: (value: unknown) => [value, jest.fn()],
  useRef: (current: unknown) => ({ current }),
  useEffect: jest.fn(),
  useContext: () => undefined,
  useLayoutEffect: jest.fn(),
}));
jest.mock('../../../../../modules/native-drag', () => ({ EntryField: 'EntryField' }));
jest.mock('@expo/ui/swift-ui', () => new Proxy({}, {
  get: (_, name) => name === 'useNativeState' ? jest.fn() : name,
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, name) => name === 'Animation' ? { easeInOut: jest.fn(), snappy: jest.fn() }
    : name === 'shapes' ? { rectangle: () => 'rectangle', circle: () => 'circle' }
    : (value: unknown) => ({ name, value }),
}));

interface Props {
  testID?: string;
  children?: ReactNode;
  label?: ReactNode;
  onPress?: () => void;
  modifiers?: unknown[];
}

// Expand the JS components down to the native boundary without mounting SwiftUI.
function controls(tree: ReactNode) {
  const found = new Map<string, Props & { type: string; parent?: Props }>();
  function visit(node: ReactNode, parent?: Props) {
    if (Array.isArray(node)) return node.forEach(child => visit(child, parent));
    if (!isValidElement<Props>(node)) return;
    if (typeof node.type === 'function') {
      visit((node.type as (props: Props) => ReactNode)(node.props));
      return;
    }
    const { testID, children } = node.props;
    if (testID) found.set(testID, { ...node.props, parent, type: String(node.type) });
    visit(node.props.label);
    visit(children, node.props);
  }
  visit(tree);
  return found;
}

const accent = '#007AFF';
test('read-only info entry requires no editor', () => {
  const onInfo = jest.fn();
  const rows = controls(TaskRow({
    row: { uid:'a', task:{ uid:'a', title:'Shared', tags:[], completed:false, sortOrder:1 },
      depth:0, hasChildren:false, isCollapsed:false }, actions:{ readOnly:true, accent } as ComponentProps<typeof TaskRow>['actions'],
    isEditing:false, canIndent:false, onInfo,
  }));
  expect(rows.has('title-input-a')).toBe(false);
  rows.get('info-a')!.onPress!();
  expect(onInfo).toHaveBeenCalledWith('a');
});

test('picker choices and step controls are individually identified buttons', () => {
  const onChange = jest.fn();
  const rows = controls([
    RepeatPicker({ due:'2026-01-01', accent, onChange,
      value:{ kind:'structured', frequency:'weekly', interval:3, weekdays:['MO'], end:{ kind:'after', count:3 } } }),
    ListPicker({ value:'a', onChange, lists:[{ id:'b', name:'Work', color:'#007AFF', order:0, readOnly:false }] }),
  ]);
  for (const id of ['repeat-option-weekdays','repeat-frequency-daily','end-repeat-option-onDate',
    'repeat-interval-increment','end-repeat-count-decrement','list-option-0']) {
    expect(rows.get(id)).toMatchObject({ type:'Button', onPress:expect.any(Function) });
  }
  for (const id of ['repeat-picker', 'end-repeat-picker', 'list-picker']) {
    expect(rows.get(id)?.modifiers).toEqual([{ name: 'contentShape', value: 'rectangle' }]);
  }
  rows.get('list-option-0')!.onPress!();
  expect(onChange).toHaveBeenCalledWith('b');
});

test('Repeat and End Repeat show an icon and a primary-coloured label', () => {
  const rows = controls(RepeatPicker({ due:'2026-01-01', accent, onChange:jest.fn(),
    value:{ kind:'structured', frequency:'weekly', interval:3, weekdays:['MO'], end:{ kind:'after', count:3 } } }));
  for (const [id, title, systemImage] of [
    ['repeat-picker', 'Repeat', 'repeat'], ['end-repeat-picker', 'End Repeat', 'calendar.badge.checkmark'],
  ]) {
    const [node] = Children.toArray(rows.get(id)!.children) as ReactElement<Props & { title: string }>[];
    const label = (typeof node.type === 'function' ? (node.type as (p: unknown) => ReactNode)(node.props) : node) as
      ReactElement<Props & { title: string }>;
    expect(label.type).toBe('Label');
    expect(label.props).toMatchObject({ title, systemImage });
    // The Menu's tint colours the icon; the title itself stays primary (white in dark mode).
    const text = label.props.children as ReactElement<Props>;
    expect(text.props).toMatchObject({ children: title, modifiers: [{ name:'foregroundStyle', value:'primary' }] });
  }
});

test('details use shared row treatment', () => {
  const rows = controls([
    FieldText({ testID:'title', label:'Title', placeholder:'Title' }),
    DueDatePicker({ value:'2026-02-01', accent, onChange:jest.fn() }),
  ]);
  // The calendar opens collapsed for an existing date; dueControls.test.tsx checks its row chrome.
  for (const id of ['title','due-date-toggle','due-time-toggle']) {
    const control = rows.get(id);
    const row = control?.type === 'Toggle' ? control.parent : control;
    expect(row?.modifiers).toEqual(expect.arrayContaining([
      { name:'listRowSeparator', value:'hidden' },
      { name:'listRowSeparatorTint', value:'clear' },
      { name:'listRowInsets', value:{ top:10, bottom:10, leading:16, trailing:16 } },
    ]));
  }
});

test('the subtask button includes the space before the chevron', () => {
  const rows = controls(SubtaskList({
    subtasks: [{ uid: 'a', title: 'Child', tags: [], completed: false, sortOrder: 1 }],
    pending: [], typed: '', onOpen: jest.fn(), onAdd: jest.fn(), onType: jest.fn(), accent,
  }));
  const label = rows.get('subtask-a')?.children;
  expect(isValidElement<Props>(label) && label.props.modifiers).toEqual([{ name: 'contentShape', value: 'rectangle' }]);
});
