import { act } from 'react';
import { createRoot } from 'test-renderer';
import {
  accessibilityHidden, accessibilityLabel, accessibilityValue, font, labelsHidden, lineLimit, tint,
} from '@expo/ui/swift-ui/modifiers';
import { DetailToggle } from '../../../ui/components/DetailToggle';
import { DueDatePicker } from '../details/DueDatePicker';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ default: () => ({ width: 390, fontScale: 2 }) }));
jest.mock('@expo/ui/swift-ui', () => ({
  Button: 'Button', DatePicker: 'DatePicker', HStack: 'HStack', Section: 'Section',
  Label: 'Label', Spacer: 'Spacer', Toggle: 'Toggle', VStack: 'VStack',
}));

// @ts-expect-error The native switch and its accessibility value require controlled state.
void <DetailToggle label="Date" />;

test('only the native switches expose Date and Time, with explicit states and tappable visual labels', async () => {
  const onChange = jest.fn();
  const root = createRoot();
  await act(async () => root.render(
    <DueDatePicker value="2026-01-01" onChange={onChange} accent="#007AFF" />,
  ));
  const switches = root.container.queryAll(i => i.type === 'Toggle');
  expect(switches.map(i => i.props.isOn)).toEqual([true, false]);
  for (const [index, { props }] of switches.entries()) {
    expect(props.children).toBeUndefined();
    expect(props.modifiers).toEqual([
      labelsHidden(), accessibilityLabel(['Date', 'Time'][index]), accessibilityValue(index ? 'Off' : 'On'),
    ]);
  }
  const stacks = root.container.queryAll(i => i.type === 'HStack');
  expect(stacks.filter(i => i.props.modifiers?.some((m: any) => m.$type === 'tint'))
    .map(i => i.props.modifiers.at(-1))).toEqual([tint('#007AFF'), tint('#007AFF')]);
  const labels = stacks.filter(i => i.props.modifiers?.some((m: any) => m.$type === 'accessibilityHidden'));
  expect(labels).toHaveLength(2);
  for (const label of labels) {
    expect(label.props.modifiers).toContainEqual(accessibilityHidden());
    label.props.modifiers.find((m: any) => m.$type === 'onTapGesture').eventListener();
  }
  expect(onChange).toHaveBeenNthCalledWith(1, undefined);
  expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('T'));
  await act(async () => root.unmount());
});

test('accessibility sizes give each quick pick a row and a scalable single-line label', async () => {
  const root = createRoot();
  await act(async () => root.render(
    <DueDatePicker value="2026-01-01" onChange={jest.fn()} accent="#007AFF" />,
  ));
  const rows = root.container.queryAll(i => i.type === 'VStack')[0].props.children;
  expect(rows).toHaveLength(4);
  for (const row of rows) {
    expect(row.props.children).toHaveLength(1);
    expect(row.props.children[0].props.modifiers).toEqual(expect.arrayContaining([
      font({ textStyle: 'subheadline' }), lineLimit(1),
    ]));
  }
  await act(async () => root.unmount());
});
