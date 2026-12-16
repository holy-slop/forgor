import { act } from 'react';
import { createRoot } from 'test-renderer';
import { accessibilityElement, accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { DueDatePicker } from '../details/DueDatePicker';

jest.mock('@expo/ui/swift-ui', () => ({
  Button: 'Button', DatePicker: 'DatePicker', HStack: 'HStack', Section: 'Section',
  Spacer: 'Spacer', Toggle: 'Toggle',
}));

test('Date and Time combine their labels with the native switch states', async () => {
  const root = createRoot();
  await act(async () => root.render(
    <DueDatePicker value="2026-01-01" onChange={jest.fn()} accent="#007AFF" />,
  ));
  const switches = root.container.queryAll(i => i.type === 'Toggle');
  expect(switches.map(i => i.props.isOn)).toEqual([true, false]);
  for (const { props } of switches) {
    expect(props.modifiers).toEqual(expect.arrayContaining([
      accessibilityElement('combine'), accessibilityLabel(props.label),
    ]));
  }
  await act(async () => root.unmount());
});
