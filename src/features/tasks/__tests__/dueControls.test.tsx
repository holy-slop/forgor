import { act } from 'react';
import { createRoot, type TestInstance } from 'test-renderer';
import {
  accessibilityHidden, accessibilityLabel, accessibilityValue, buttonStyle, font, foregroundStyle, labelsHidden,
  lineLimit, listRowInsets, padding, tint,
} from '@expo/ui/swift-ui/modifiers';
import { DetailToggle } from '../../../ui/components/DetailToggle';
import { DueDatePicker } from '../details/DueDatePicker';
import { dueSubtitle, setTime } from '../details/dueLogic';

jest.mock('@expo/ui/swift-ui', () => new Proxy({}, { get: (_, key: string) => key }));

// @ts-expect-error The native switch and its accessibility value require controlled state.
void <DetailToggle label="Date" />;

const byId = (root: ReturnType<typeof createRoot>, id: string) =>
  root.container.queryAll(i => i.props.testID === id && typeof i.type === 'string');
const press = (root: ReturnType<typeof createRoot>, id: string) => act(async () => byId(root, id)[0].props.onPress());

test('only the native switches expose Date and Time, with explicit states', async () => {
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
  await act(async () => root.unmount());
});

test('a detail toggle without a label action keeps its visual label out of accessibility and toggles on tap', async () => {
  const onIsOnChange = jest.fn();
  const root = createRoot();
  await act(async () => root.render(<DetailToggle label="Done" isOn={false} onIsOnChange={onIsOnChange} />));
  const label = root.container.queryAll(i => i.type === 'HStack'
    && i.props.modifiers?.some((m: any) => m.$type === 'accessibilityHidden'));
  expect(label).toHaveLength(1);
  expect(label[0].props.modifiers).toContainEqual(accessibilityHidden());
  label[0].props.modifiers.find((m: any) => m.$type === 'onTapGesture').eventListener();
  expect(onIsOnChange).toHaveBeenCalledWith(true);
  expect(root.container.queryAll(i => i.type === 'Button')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('the Date and Time rows show the chosen date and time as a tinted subtitle', async () => {
  const due = setTime('2027-03-01', 9, 5);
  const { date, time } = dueSubtitle(due);
  const root = createRoot();
  await act(async () => root.render(<DueDatePicker value={due} onChange={jest.fn()} accent="#FF9500" />));
  for (const [id, label, subtitle] of [['due-date-row', 'Date', date], ['due-time-row', 'Time', time]] as const) {
    const [row] = byId(root, id);
    expect(row.type).toBe('Button');
    expect(row.props.modifiers).toEqual(expect.arrayContaining([buttonStyle('plain'), accessibilityLabel(`${label}, ${subtitle}`)]));
    const texts = row.queryAll(i => i.type === 'Text');
    expect(texts.map(t => t.children.join(''))).toEqual([label, subtitle]);
    expect(texts[1].props.modifiers).toContainEqual(foregroundStyle('#FF9500'));
  }
  await act(async () => root.unmount());
});

test('tapping the Date row collapses and expands the calendar', async () => {
  const onChange = jest.fn();
  const root = createRoot();
  const render = (value: string | undefined) => act(async () => root.render(
    <DueDatePicker value={value} onChange={onChange} accent="#007AFF" now={new Date(2026, 0, 1, 8)} />,
  ));
  await render(undefined);
  expect(byId(root, 'due-date-picker')).toHaveLength(0);

  // Switching Date on opens the calendar.
  await act(async () => root.container.queryAll(i => i.type === 'Toggle')[0].props.onIsOnChange(true));
  expect(onChange).toHaveBeenLastCalledWith('2026-01-01');
  await render('2026-01-01');
  expect(byId(root, 'due-date-picker')).toHaveLength(1);

  // Tapping the row while on collapses and expands it without touching the value.
  // The quick picks go with the calendar.
  expect(byId(root, 'quick-today')).toHaveLength(1);
  await press(root, 'due-date-row');
  expect(byId(root, 'due-date-picker')).toHaveLength(0);
  expect(byId(root, 'quick-today')).toHaveLength(0);
  await press(root, 'due-date-row');
  expect(byId(root, 'due-date-picker')).toHaveLength(1);
  expect(byId(root, 'quick-today')).toHaveLength(1);
  expect(onChange).toHaveBeenCalledTimes(1);

  // Tapping the Time row while off switches Time on, which opens the wheel.
  await press(root, 'due-time-row');
  expect(onChange).toHaveBeenCalledTimes(2);
  const timed = onChange.mock.lastCall[0];
  expect(timed).toContain('T');
  await render(timed);
  expect(byId(root, 'due-time-picker')).toHaveLength(1);
  await press(root, 'due-time-row');
  expect(byId(root, 'due-time-picker')).toHaveLength(0);
  await press(root, 'due-time-row');
  expect(byId(root, 'due-time-picker')).toHaveLength(1);
  expect(onChange).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});

test('an existing date opens collapsed, like Reminders', async () => {
  const root = createRoot();
  await act(async () => root.render(
    <DueDatePicker value={setTime('2026-01-01', 9, 0)} onChange={jest.fn()} accent="#007AFF" />,
  ));
  expect(byId(root, 'due-date-picker')).toHaveLength(0);
  expect(byId(root, 'due-time-picker')).toHaveLength(0);
  expect(byId(root, 'quick-today')).toHaveLength(0);
  await press(root, 'due-date-row');
  const [calendar] = byId(root, 'due-date-picker');
  expect(calendar.props.modifiers).toContainEqual(
    listRowInsets({ top: 10, bottom: 10, leading: 16, trailing: 16 }),
  );
  await act(async () => root.unmount());
});

test('quick picks render in one HStack', async () => {
  const root = createRoot();
  await act(async () => root.render(
    <DueDatePicker value="2026-01-01" onChange={jest.fn()} accent="#007AFF" now={new Date(2026, 0, 1, 8)} />,
  ));
  await press(root, 'due-date-row');
  const ids = ['quick-today', 'quick-tomorrow', 'quick-weekend', 'quick-nextWeek'];
  const holds = (stack: TestInstance) => ids.every(id => stack.queryAll(i => i.props.testID === id).length > 0);
  const [row, ...others] = root.container.queryAll(i => i.type === 'HStack' && holds(i))
    .filter(stack => !stack.queryAll(i => i !== stack && i.type === 'HStack' && holds(i)).length);
  expect(others).toHaveLength(0);
  expect(row.props.spacing).toBe(8);
  expect(row.children.map(c => typeof c === 'string' ? c : c.props.testID)).toEqual(ids);
  // Scrolls sideways instead of wrapping; the pills start at the rows' text inset.
  expect(row.props.modifiers).toEqual([padding({ leading: 16, trailing: 16 })]);
  const scroll = row.parent!;
  expect(scroll.type).toBe('ScrollView');
  expect(scroll.props).toMatchObject({ axes: 'horizontal', showsIndicators: false });
  expect(scroll.props.modifiers).toContainEqual(listRowInsets({ top: 10, bottom: 10, leading: 0, trailing: 0 }));
  for (const pick of row.children as TestInstance[]) {
    expect(pick.props.modifiers).toEqual(expect.arrayContaining([font({ textStyle: 'subheadline' }), lineLimit(1)]));
  }
  // The selected pill is filled.
  expect(byId(root, 'quick-today')[0].props.modifiers).toContainEqual(buttonStyle('borderedProminent'));
  expect(byId(root, 'quick-tomorrow')[0].props.modifiers).toContainEqual(buttonStyle('bordered'));
  await act(async () => root.unmount());
});

test.each([undefined, '2026-01-01', setTime('2027-03-01', 9, 5)])(
  'Date and Time share one Section, like Reminders (due %s)', async (value) => {
    const root = createRoot();
    await act(async () => root.render(<DueDatePicker value={value} onChange={jest.fn()} accent="#007AFF" />));
    const sections = root.container.queryAll(i => i.type === 'Section');
    expect(sections).toHaveLength(1);
    const inside = (id: string) => sections[0].queryAll(i => i.props.testID === id).length;
    expect(inside('due-date-toggle')).toBeGreaterThan(0);
    expect(inside('due-time-toggle') > 0).toBe(value !== undefined);
    if (value) {
      await press(root, 'due-date-row');
      expect(inside('quick-today')).toBeGreaterThan(0);
    }
    await act(async () => root.unmount());
  });

test('Today reads the clock when pressed', async () => {
  const onChange = jest.fn();
  const root = createRoot();
  await act(async () => root.render(<DueDatePicker value="2026-02-01" onChange={onChange} accent="#007AFF" />));
  await press(root, 'due-date-row');
  jest.useFakeTimers().setSystemTime(new Date(2026, 1, 2, 1));
  try {
    byId(root, 'quick-today')[0].props.onPress();
  } finally {
    jest.useRealTimers();
  }
  expect(onChange).toHaveBeenCalledWith('2026-02-02');
  await act(async () => root.unmount());
});
