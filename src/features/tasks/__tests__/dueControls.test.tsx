import { act } from 'react';
import { createRoot } from 'test-renderer';
import { accessibilityElement, accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { DueDatePicker } from '../details/DueDatePicker';

jest.mock('@expo/ui/swift-ui', () => ({
  Button: 'Button', DatePicker: 'DatePicker', HStack: 'HStack', Section: 'Section',
  Label: 'Label', Spacer: 'Spacer', Toggle: 'Toggle',
}));

test('Date and Time combine their labels with the native switch states', async () => {
  const onChange = jest.fn();
  const root = createRoot();
  await act(async () => root.render(
    <DueDatePicker value="2026-01-01" onChange={onChange} accent="#007AFF" />,
  ));
  const switches = root.container.queryAll(i => i.type === 'Toggle');
  expect(switches.map(i => i.props.isOn)).toEqual([true, false]);
  expect(switches.map((i) => i.props.children.props.modifiers[0])).toMatchInlineSnapshot(`
[
  {
    "$type": "contentShape",
    "kind": undefined,
    "shape": "rectangle",
  },
  {
    "$type": "contentShape",
    "kind": undefined,
    "shape": "rectangle",
  },
]
`);
  for (const [index, { props }] of switches.entries()) {
    expect(props.modifiers).toEqual(expect.arrayContaining([
      accessibilityElement('combine'), accessibilityLabel(['Date', 'Time'][index]),
    ]));
  }
  switches[0].props.children.props.modifiers[1].eventListener();
  expect(onChange).toHaveBeenCalledWith(undefined);
  switches[1].props.children.props.modifiers[1].eventListener();
  expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('T'));
  await act(async () => root.unmount());
});
