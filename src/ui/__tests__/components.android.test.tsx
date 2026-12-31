import { act, useState, type ReactElement } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../__tests__/helpers/androidTree';
import { Badge } from '../components/Badge';
import { BottomSearchField } from '../components/BottomSearchField';
import { DetailToggle } from '../components/DetailToggle';
import { FormContext, FormRow } from '../components/Form';
import { Menu, MenuItem, Submenu } from '../components/Menu';
import { DetailsSheetFrame } from '../details/DetailsSheetFrame';
import { PickerRow } from '../details/PickerRow';
import { SettingsSheet } from '../details/SettingsSheet';
import { TagCombobox } from '../details/TagCombobox';
import { editingActivity } from '../editingActivity';
import { useBack } from '../useBack';

jest.mock('expo', () => jest.requireActual('../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../modules/forgor-compose');

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
async function show(element: ReactElement) {
  root = createRoot();
  screen = androidTree(root);
  await act(async () => root.render(element));
}
afterEach(async () => {
  const twice = screen.saidTwice();
  const nowhere = screen.saidNowhere();
  await act(async () => root.unmount());
  expect(twice).toEqual([]);
  expect(nowhere).toEqual([]);
});

// Compose throws on a colour it cannot read, and the store keeps '' for a list the server has no colour for.
test.each([undefined, ''])('a badge without a colour (%p) is blue', async color => {
  await show(<Badge icon="list.bullet" color={color} />);
  const [box] = root.container.queryAll(i => Array.isArray(i.props.modifiers) && i.props.modifiers.some((m: { $type: string }) => m.$type === 'background'));
  expect(box.props.modifiers).toContainEqual(expect.objectContaining({ $type: 'background', color: '#007AFF' }));
});

describe('DetailToggle', () => {
  test('the whole row is the switch', async () => {
    const change = jest.fn();
    await show(<DetailToggle label="Date" isOn={false} testID="date" onIsOnChange={change} />);
    await screen.press('date');
    expect(change).toHaveBeenCalledWith(true);
  });

  test('with its own label button, the label switches on while off and acts while on', async () => {
    const change = jest.fn();
    const label = jest.fn();
    const toggle = (isOn: boolean) => (
      <DetailToggle label="Date" isOn={isOn} testID="date" labelTestID="date-label" onIsOnChange={change} onPressLabel={label} />
    );
    await show(toggle(false));
    await screen.press('date-label');
    expect(change).toHaveBeenCalledWith(true);
    await act(async () => root.render(toggle(true)));
    await screen.press('date-label');
    expect(label).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledTimes(1);
  });

  test('is off with its form', async () => {
    await show(<FormContext.Provider value={{ disabled: true }}><DetailToggle label="Date" isOn testID="date" /></FormContext.Provider>);
    expect(screen.isEnabled('date')).toBe(false);
  });
});

describe('a disabled form row', () => {
  const show2 = (row: ReactElement) => show(<FormContext.Provider value={{ disabled: true }}>{row}</FormContext.Provider>);

  test('that is a switch or check box stays one, with its state', async () => {
    await show2(<FormRow label="Work" checked control="switch" testID="row" onPress={() => {}} />);
    expect(screen.modifier('row', 'toggleable')).toMatchObject({ value: true, role: 'switch', enabled: false });
    expect(screen.isEnabled('row')).toBe(false);
  });

  test('that is a button is a disabled one', async () => {
    await show2(<FormRow label="Delete" testID="row" onPress={() => {}} />);
    expect(screen.modifier('row', 'spoken')).toMatchObject({ button: true, disabled: true });
    expect(screen.isEnabled('row')).toBe(false);
  });
});

describe('the sheet frame while it may not be dismissed', () => {
  const cancel = jest.fn();
  const frame = (dirty: boolean, dismissDisabled: boolean) => (
    <DetailsSheetFrame isPresented dirty={dirty} dismissDisabled={dismissDisabled} testIDPrefix="details" onCancel={cancel} onDone={() => {}}>
      <FormRow label="Row" />
    </DetailsSheetFrame>
  );
  afterEach(() => cancel.mockClear());

  test.each([
    ['both from the start', [[true, true]]],
    ['changes first', [[true, false], [true, true]]],
    ['changes last', [[false, true], [true, true]]],
  ])('with changes it asks: %s', async (_, steps) => {
    await show(frame(steps[0][0], steps[0][1]));
    for (const [dirty, dismissDisabled] of steps.slice(1)) await act(async () => root.render(frame(dirty, dismissDisabled)));
    for (const leave of [() => screen.leaveSheet('swipe'), () => screen.back()]) {
      await leave();
      expect(screen.texts()).toContain('Discard changes?');
      await screen.press('details-keep');
    }
    expect(cancel).not.toHaveBeenCalled();
  });

  test('without changes nothing happens', async () => {
    await show(frame(false, true));
    await screen.leaveSheet('swipe');
    expect(screen.texts()).not.toContain('Discard changes?');
    expect(cancel).not.toHaveBeenCalled();
  });
});

test('an error in a disabled settings sheet is not dimmed', async () => {
  await show(<SettingsSheet title="List" name="Work" placeholder="List Name" disabled error="No room" onSave={() => {}} onCancel={() => {}} />);
  const row = screen.all('RowView').find(r => r.queryAll(i => i.props.text === 'No room').length > 0)!;
  expect(row.props.modifiers.map((m: { $type: string }) => m.$type)).not.toContain('alpha');
});

test('an open search counts as an editor, also before anything is typed, unless its screen counts it', async () => {
  const field = (isEditor?: boolean) => <BottomSearchField query="" onChange={() => {}} onCancel={() => {}} isEditor={isEditor} />;
  await show(field());
  expect(editingActivity.getSnapshot()).toBe(1);
  await act(async () => root.render(field(false)));
  expect(editingActivity.getSnapshot()).toBe(0);
});

test('a field\'s placeholder is not read beside its name', async () => {
  await show(<BottomSearchField query="" onChange={() => {}} onCancel={() => {}} />);
  expect(screen.spoken('list-search-field')).toBe('Search');
  const [placeholder] = screen.get('list-search-field').queryAll(i => i.type === 'TextView');
  expect(placeholder.props.modifiers).toContainEqual(expect.objectContaining({ $type: 'spoken', hidden: true }));
});

test('a submenu stays while the menu closes, and the next opening starts at the top', async () => {
  await show(
    <Menu trigger={open => <FormRow label="More" testID="more" onPress={open} />}>
      <MenuItem label="Edit" testID="edit" onPress={() => {}} />
      <Submenu label="Sort" testID="sort"><MenuItem label="Title" testID="by-title" onPress={() => {}} /></Submenu>
    </Menu>,
  );
  const expanded = () => screen.all('DropdownMenuView')[0].props.expanded;
  await screen.press('more');
  await screen.press('sort');
  await screen.press('by-title');
  expect(expanded()).toBe(false);
  expect([screen.has('by-title'), screen.has('edit')]).toEqual([true, false]);
  await screen.press('more');
  expect(expanded()).toBe(true);
  expect([screen.has('by-title'), screen.has('edit')]).toEqual([false, true]);
});

test('PickerRow opens its menu, and an item closes it', async () => {
  const pick = jest.fn();
  await show(
    <PickerRow label="List" value="Work" icon="list.bullet" color="#FF3B30" testID="list">
      <MenuItem label="Home" testID="pick-home" onPress={pick} />
      <MenuItem label="Work" testID="pick-work" selected onPress={pick} />
    </PickerRow>,
  );
  const expanded = () => screen.all('DropdownMenuView')[0].props.expanded;
  await screen.press('list');
  expect(expanded()).toBe(true);
  expect(screen.modifier('pick-work', 'spoken')).toMatchObject({ selected: true });
  await screen.press('pick-home');
  expect(pick).toHaveBeenCalledTimes(1);
  expect(expanded()).toBe(false);
});

test('TagCombobox: options show while focused; a pill removes its tag', async () => {
  const seen: string[][] = [];
  function Tags() {
    const [tags, setTags] = useState(['home']);
    return <TagCombobox applied={tags} onChange={next => { seen.push(next); setTags(next); }} options={() => ['errand']}
      color={() => '#007AFF'} placeholder="Add Tag" testID="tags" />;
  }
  await show(<Tags />);
  expect(screen.has('tags-option-0')).toBe(false);
  await act(async () => screen.keyboard('tags-field').focus(true));
  await screen.press('tags-option-0');
  expect(screen.spoken('tags-remove-home')).toBe('Remove home');
  await screen.press('tags-remove-home');
  expect(seen).toEqual([['home', 'errand'], ['errand']]);
});

test('useBack: the last one enabled wins; none enabled leaves the app', async () => {
  const calls: string[] = [];
  function Back({ name, enabled }: { name: string; enabled: boolean }) {
    useBack(enabled, () => calls.push(name));
    return null;
  }
  const backs = (first: boolean, second: boolean) => <><Back name="first" enabled={first} /><Back name="second" enabled={second} /></>;
  await show(backs(false, true));
  await act(async () => root.render(backs(true, true)));
  expect(await screen.back()).toBe(true);
  await act(async () => root.render(backs(false, true)));
  expect(await screen.back()).toBe(true);
  await act(async () => root.render(backs(false, false)));
  expect(await screen.back()).toBe(false);
  expect(calls).toEqual(['first', 'second']);
});

test('a menu can disable an item', async () => {
  await show(<Menu trigger={() => <FormRow label="More" />}><MenuItem label="Clear" testID="clear" disabled onPress={() => {}} /></Menu>);
  expect(screen.isEnabled('clear')).toBe(false);
});
