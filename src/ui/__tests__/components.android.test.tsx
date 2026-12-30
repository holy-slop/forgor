import { act, useState, type ReactElement } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../__tests__/helpers/androidTree';
import { DetailToggle } from '../components/DetailToggle';
import { FormContext, FormRow } from '../components/Form';
import { Menu, MenuItem } from '../components/Menu';
import { PickerRow } from '../details/PickerRow';
import { TagCombobox } from '../details/TagCombobox';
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
afterEach(() => act(async () => root.unmount()));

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
  await act(async () => screen.get('tags-field').props.onFocusChanged({ nativeEvent: { value: true } }));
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
