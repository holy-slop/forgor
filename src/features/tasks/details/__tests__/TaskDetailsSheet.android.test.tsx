import { act } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../../../__tests__/helpers/androidTree';
import { restoreTimeZone, setTimeZone } from '../../../../__tests__/helpers/timeZone';
import { is24HourFormat } from '../../../../../modules/forgor-compose';
import type { Recurrence, Task } from '../../../../model';
import { editingActivity } from '../../../../ui/editingActivity';
import { listFixture } from '../../../__tests__/helpers/workspaceSource';
import { LIST_UNAVAILABLE } from '../../listLogic';
import { dueParts, dueSubtitle, setTime } from '../dueLogic';
import { recurrenceForPreset, REPEAT_PRESETS } from '../repeatLogic';
import { FOREIGN_RULE } from '../useRepeatPicker';
import { TaskDetailsSheet } from '../TaskDetailsSheet';

/** The details sheet in Compose, over the real store. */

jest.mock('expo', () => jest.requireActual('../../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../../modules/forgor-compose');
jest.mock('@expo/ui/jetpack-compose', () => jest.requireActual('../../../../__tests__/helpers/androidTree').mockNativeTexts());

type Seed = Partial<Task> & { title: string };

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let fx: Awaited<ReturnType<typeof listFixture>>;
const onClose = jest.fn();
const onUnavailable = jest.fn();
let dispatch: jest.SpyInstance;

async function show(tasks: Seed[] = [{ uid: 'milk', title: 'Milk' }], uid = 'milk') {
  fx = await listFixture(tasks, { name: 'Groceries', others: [{ name: 'Work' }] });
  dispatch = jest.spyOn(fx.source, 'dispatch');
  // The very session the sheet uses.
  jest.spyOn(fx.account, 'listSource').mockImplementation(id => id === fx.listId ? fx.source : fx.workspace.listSession(id));
  root = createRoot();
  screen = androidTree(root);
  await act(async () => root.render(
    <TaskDetailsSheet env={{ account: fx.account, meta: fx.meta }} target={{ listId: fx.listId, uid }} onClose={onClose} onUnavailable={onUnavailable} />,
  ));
}
afterEach(async () => {
  await act(async () => root.unmount());
  fx.workspace.dispose();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  restoreTimeZone();
});

const task = (uid = 'milk') => fx.source.getSnapshot().ui.tasks[uid];
const isOpen = () => screen.all('Sheet').length > 0;
const isAsking = () => screen.has('details-discard');
/** Material's calendar and clock report the shown value by themselves when they appear, as the real ones do. */
const pickerProps = (id: string) => screen.get(id).props;
const report = (id: string, date: number) => act(async () => pickerProps(id).onDateSelected({ nativeEvent: { date } }));
const pickDay = async (day: string) => {
  await report('due-date-picker', pickerProps('due-date-picker').initialDate);
  await report('due-date-picker', Date.parse(day + 'T00:00:00Z'));
};
/** The native clock counts what it reports, and JavaScript says how far it has heard. */
const clock = () => screen.all('ClockFieldView')[0].props;
const pickTime = (hour: number, minute: number) =>
  act(async () => clock().onPick({ nativeEvent: { hour, minute, count: clock().heard + 1 } }));
const setReadOnly = () => act(async () => fx.workspace.store.transact(tx =>
  tx.put('lists', fx.listId, { ...tx.get('lists', fx.listId)!.data, readOnly: true })));
const isOn = (id: string) => screen.get(id).props.value as boolean;
const switchTo = (id: string, on: boolean) => act(async () => screen.get(id).props.onCheckedChange({ nativeEvent: { value: on } }));
/** Return in a field that adds something. */
const submit = (id: string, text: string) => screen.type(id, text + '\n');

describe('the draft', () => {
  test('Done saves the last letters even if it is heard before them', async () => {
    await show();
    screen.nativeText('details-title').value = 'Milk and eggs';
    screen.nativeText('details-notes').value = 'Two';
    await screen.press('details-done');
    expect(task()).toMatchObject({ title: 'Milk and eggs', notes: 'Two' });
  });

  test('nothing is saved before Done, then everything at once', async () => {
    await show();
    await screen.type('details-title', 'Oat milk');
    await screen.type('details-notes', 'Two\ncartons');
    await screen.type('details-url', 'https://example.com');
    await switchTo('due-date-toggle', true);
    await pickDay('2027-03-01');
    await screen.press('repeat-picker');
    await screen.press('repeat-option-daily');
    await submit('tag-field', 'shop');
    await submit('subtask-input', 'Compare prices');
    expect(dispatch).not.toHaveBeenCalled();
    expect(task()).toMatchObject({ title: 'Milk', tags: [] });
    expect(Object.keys(fx.source.getSnapshot().ui.tasks)).toEqual(['milk']);

    await screen.press('details-done');
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(task()).toMatchObject({
      title: 'Oat milk', notes: 'Two\ncartons', url: 'https://example.com', due: '2027-03-01', tags: ['shop'],
      recurrence: { frequency: 'daily', interval: 1 },
    });
    expect(Object.values(fx.source.getSnapshot().ui.tasks).map(t => t.title).sort()).toEqual(['Compare prices', 'Oat milk']);
    expect(isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('Done without a change writes nothing', async () => {
    await show([{ uid: 'milk', title: 'Milk', due: '2026-05-01T08:15:30Z', notes: 'Two', url: 'x' }]);
    await screen.press('due-date-row');
    await report('due-date-picker', pickerProps('due-date-picker').initialDate);
    await screen.press('details-done');
    expect(dispatch).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test.each(['back', 'swipe', 'scrim', 'cancel'])('%s closes a sheet without changes', async (how) => {
    await show();
    if (how === 'cancel') await screen.press('details-cancel');
    else if (how === 'back') await screen.back();
    else await screen.leaveSheet(how as 'swipe');
    expect(isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test.each(['back', 'swipe', 'scrim', 'cancel'])('%s on a changed draft asks first', async (how) => {
    await show();
    await screen.type('details-title', 'Oat milk');
    const leave = async () => {
      if (how === 'cancel') await screen.press('details-cancel');
      else if (how === 'back') await screen.back();
      else await screen.leaveSheet(how as 'swipe');
    };
    await leave();
    expect(isAsking()).toBe(true);
    await screen.press('details-keep');
    expect(isAsking()).toBe(false);
    expect(isOpen()).toBe(true);
    await leave();
    await screen.press('details-discard');
    expect(isOpen()).toBe(false);
    expect(task().title).toBe('Milk');
    expect(dispatch).not.toHaveBeenCalled();
  });

  test.each(['cancel', 'back'])('%s asks about letters that are not heard of yet', async (how) => {
    await show();
    screen.nativeText('details-title').value = 'Oat milk';
    await (how === 'cancel' ? screen.press('details-cancel') : screen.back());
    expect(isAsking()).toBe(true);
    await screen.press('details-keep');
    await screen.press('details-done');
    expect(task().title).toBe('Oat milk');
  });

  test('counts as an editor while it is open', async () => {
    const before = editingActivity.getSnapshot();
    await show();
    expect(editingActivity.getSnapshot()).toBe(before + 1);
    await screen.press('details-cancel');
    expect(editingActivity.getSnapshot()).toBe(before);
  });

  test('Return in the title ends editing and never becomes part of it', async () => {
    await show();
    await screen.type('details-title', 'Oat\n milk');
    await screen.press('details-done');
    expect(task().title).toBe('Oat milk');
  });
});

describe('adding with Return', () => {
  const textOfTitle = () => screen.nativeText('details-title').value;
  const added = () => Object.values(fx.source.getSnapshot().ui.tasks).map(t => t.title).filter(t => t !== 'Milk');

  test('two lines before anything is drawn', async () => {
    await show();
    await act(async () => { screen.keyboard('tag-field').type('shop\nhome\n'); screen.keyboard('subtask-input').type('One\nTwo\n'); });
    await screen.press('details-done');
    expect(task().tags).toEqual(['shop', 'home']);
    expect(added().sort()).toEqual(['One', 'Two']);
  });

  test('Done, Cancel and Back that are heard before Return', async () => {
    await show();
    const tags = screen.keyboard('tag-field');
    const subtasks = screen.keyboard('subtask-input');
    tags.isStalled = subtasks.isStalled = true;
    tags.type('shop\nhome\nle');
    subtasks.type('One\nTwo\nle');
    await screen.press('details-cancel');
    expect(isAsking()).toBe(true);
    await screen.press('details-keep');
    await screen.press('details-done');
    await act(async () => { tags.deliver(); subtasks.deliver(); });
    // Done also adds what has had no Return, once.
    expect(task().tags).toEqual(['shop', 'home', 'le']);
    expect(added().sort()).toEqual(['One', 'Two', 'le']);
  });

  test('Done adds text that is left, but not spaces or a tag that is there', async () => {
    await show([{ uid: 'milk', title: 'Milk', tags: ['shop'] }]);
    await screen.type('tag-field', 'Shop');
    await screen.type('subtask-input', '  ');
    await screen.press('details-done');
    expect(dispatch).not.toHaveBeenCalled();
    expect(isOpen()).toBe(false);
  });

  test.each(['cancel', 'back', 'swipe', 'scrim'])('%s asks about text that is left, and drops it', async how => {
    for (const id of ['tag-field', 'subtask-input']) {
      await show();
      await screen.type(id, 'Left');
      const leave = () => how === 'cancel' ? screen.press('details-cancel') : how === 'back' ? screen.back() : screen.leaveSheet(how as 'swipe');
      await leave();
      expect(isAsking()).toBe(true);
      await screen.press('details-keep');
      expect(screen.keyboard(id).text).toBe('Left');
      await leave();
      await screen.press('details-discard');
      expect(isOpen()).toBe(false);
      expect(dispatch).not.toHaveBeenCalled();
      if (id === 'tag-field') { await act(async () => root.unmount()); fx.workspace.dispose(); }
    }
  });

  test.each(['cancel', 'back'])('%s asks about text that is not heard of yet', async how => {
    await show();
    const field = screen.keyboard('subtask-input');
    field.isStalled = true;
    field.type('Left');
    await (how === 'cancel' ? screen.press('details-cancel') : screen.back());
    expect(isAsking()).toBe(true);
    await screen.press('details-discard');
    await act(async () => field.deliver());
    expect(isOpen()).toBe(false);
    expect(added()).toEqual([]);
  });

  test('only spaces, or text taken out again, are no change', async () => {
    await show();
    await screen.type('subtask-input', '  ');
    await act(async () => { screen.keyboard('tag-field').type('L'); screen.keyboard('tag-field').type('\b'); });
    await screen.leaveSheet('swipe');
    expect(isOpen()).toBe(false);
  });

  test('opening a subtask adds the one that is left', async () => {
    await show([{ uid: 'milk', title: 'Milk' }, { uid: 'sub', title: 'Sub', parentUid: 'milk' }]);
    const field = screen.keyboard('subtask-input');
    field.isStalled = true;
    field.type('Second');
    await screen.press('subtask-sub');
    await act(async () => field.deliver());
    expect(textOfTitle()).toBe('Sub');
    await screen.press('details-cancel');
    expect(screen.texts()).toContain('Second');
    await screen.press('details-done');
    expect(added().sort()).toEqual(['Second', 'Sub']);
  });

  test('a suggestion and a removed pill build on what was just added', async () => {
    await show([{ uid: 'milk', title: 'Milk', tags: ['old'] }, { uid: 'bread', title: 'Bread', tags: ['shop'] }]);
    const tags = screen.keyboard('tag-field');
    await act(async () => { tags.focus(true); tags.type('sh'); });
    const option = screen.modifier('tag-option-0', 'clickable')!.eventListener as (e: unknown) => void;
    const remove = screen.modifier('tag-remove-old', 'clickable')!.eventListener as (e: unknown) => void;
    // The option takes "sh"; the letters after it are the next tag.
    await act(async () => { option({}); tags.type('home\n'); remove({}); });
    await screen.press('details-done');
    expect(task().tags).toEqual(['shop', 'home']);
  });

  test('Return in the empty field ends adding tags, but not subtasks', async () => {
    await show();
    await submit('tag-field', '');
    await submit('subtask-input', ' ');
    expect(screen.keyboard('tag-field').blur).toHaveBeenCalledTimes(1);
    expect(screen.keyboard('subtask-input').blur).not.toHaveBeenCalled();
    await screen.press('details-done');
    expect(dispatch).not.toHaveBeenCalled();
  });

  test('TalkBack, corrections and a form that is off', async () => {
    await show();
    expect([screen.spoken('tag-field'), screen.spoken('subtask-input')]).toEqual(['Add Tag', 'Add subtask']);
    expect(screen.get('tag-field').props.autoCorrect).toBe(false);
    expect(screen.get('subtask-input').props.autoCorrect).not.toBe(false);
    await setReadOnly();
    expect(screen.get('tag-field').props.enabled).toBe(false);
  });
});

// In Compose a field that moves among its siblings is a new one: the focus and the keyboard would go.
test.each([['tag-field', 'shop'], ['subtask-input', 'Compare prices']])('%s stays in its place when something is added', async (id, text) => {
  await show();
  const place = () => {
    const path: number[] = [];
    for (let i = screen.get(id); i.parent; i = i.parent) path.push(i.parent.children.indexOf(i));
    return path;
  };
  const before = place();
  await submit(id, text);
  expect(screen.texts()).toContain(text);
  expect(place()).toEqual(before);
});

describe('a date', () => {
  describe.each(['America/Los_Angeles', 'Pacific/Auckland'])('picked in %s', (zone) => {
    // The second and third: clocks change there.
    test.each(['2027-03-01', '2027-03-14', '2027-04-04', '2026-12-31', '2027-01-01'])('%s is stored as that day', async (day) => {
      setTimeZone(zone);
      await show([{ uid: 'milk', title: 'Milk', due: '2026-05-01' }]);
      await screen.press('due-date-row');
      expect(pickerProps('due-date-picker').initialDate).toBe(Date.UTC(2026, 4, 1));
      await pickDay(day);
      await screen.press('details-done');
      expect(task().due).toBe(day);
    });

    test('keeps its time', async () => {
      setTimeZone(zone);
      await show([{ uid: 'milk', title: 'Milk', due: setTime('2026-05-01', 23, 30) }]);
      await screen.press('due-date-row');
      expect(pickerProps('due-date-picker').initialDate).toBe(Date.UTC(2026, 4, 1));
      await pickDay('2026-12-31');
      await screen.press('details-done');
      expect(dueParts(task().due)).toEqual({ day: '2026-12-31', timed: true, hour: 23, minute: 30 });
    });

    test.each([[0, 0], [2, 30], [9, 5], [23, 59]])('and a time of %i:%i is stored as picked', async (hour, minute) => {
      setTimeZone(zone);
      await show([{ uid: 'milk', title: 'Milk', due: setTime('2026-12-31', 12, 0) }]);
      await screen.press('due-time-row');
      await pickTime(hour, minute);
      await screen.press('details-done');
      expect(dueParts(task().due)).toEqual({ day: '2026-12-31', timed: true, hour, minute });
    });

    test('a time that day does not have moves on, on the same day', async () => {
      setTimeZone(zone);
      const day = zone.startsWith('America') ? '2027-03-14' : '2026-09-27';
      await show([{ uid: 'milk', title: 'Milk', due: setTime(day, 12, 0) }]);
      await screen.press('due-time-row');
      await pickTime(2, 30);
      // The clock shows it, too, and also when that is no change.
      expect(clock()).toMatchObject({ hour: 3, minute: 30, heard: 1 });
      await pickTime(2, 30);
      expect(clock()).toMatchObject({ hour: 3, minute: 30, heard: 2 });
      await screen.press('details-done');
      expect(dueParts(task().due)).toEqual({ day, timed: true, hour: 3, minute: 30 });
    });
  });

  test('fast taps in the calendar are not undone by the ones before', async () => {
    await show([{ uid: 'milk', title: 'Milk', due: '2026-05-01' }]);
    await screen.press('due-date-row');
    const shown = pickerProps('due-date-picker');
    await pickDay('2026-05-04');
    await pickDay('2026-05-05');
    // The calendar already shows what was tapped in it: giving it the date again would start it anew.
    expect(pickerProps('due-date-picker').initialDate).toBe(shown.initialDate);
    expect(screen.texts('due-date-row')).toEqual(['Date', dueSubtitle('2026-05-05').date]);
    // A quick pick is news to it, even when it is the date it started with.
    await screen.press('quick-today');
    const [today] = [new Date()];
    expect(pickerProps('due-date-picker').initialDate).toBe(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  });

  test('a second tap back to the first day counts, however fast', async () => {
    await show([{ uid: 'milk', title: 'Milk', due: '2026-05-01' }]);
    await screen.press('due-date-row');
    const { onDateSelected } = pickerProps('due-date-picker');
    // Both before anything is drawn again.
    await act(async () => {
      for (const day of [4, 1]) onDateSelected({ nativeEvent: { date: Date.UTC(2026, 4, day) } });
    });
    await screen.press('details-done');
    expect(task().due).toBe('2026-05-01');
  });

  test('a quick pick begins the calendar anew, also on the day it began with', async () => {
    await show([{ uid: 'milk', title: 'Milk', due: '2026-05-01' }]);
    await screen.press('due-date-row');
    await screen.press('quick-today');
    const calendar = screen.get('due-date-picker');
    await pickDay('2026-05-04');
    expect(screen.get('due-date-picker')).toBe(calendar);
    await screen.press('quick-today');
    expect(screen.get('due-date-picker')).not.toBe(calendar);
  });

  test('the clock is told the 12 or 24-hour setting, also when it changes', async () => {
    const appStateListeners: ((state: AppStateStatus) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
      appStateListeners.push(listener as (state: AppStateStatus) => void);
      return { remove() {} } as ReturnType<typeof AppState.addEventListener>;
    });
    await show([{ uid: 'milk', title: 'Milk', due: setTime('2026-05-01', 9, 30) }]);
    await screen.press('due-time-row');
    expect(clock()).toMatchObject({ hour: 9, minute: 30, is24Hour: false });
    await pickTime(10, 45);
    jest.mocked(is24HourFormat).mockReturnValue(true);
    // The user comes back from the device's settings.
    await act(async () => appStateListeners.forEach(changed => changed('active')));
    expect(screen.texts('due-time-row')).toEqual(['Time', '10:45']);
    expect(clock()).toMatchObject({ hour: 10, minute: 45, is24Hour: true });
    jest.mocked(is24HourFormat).mockReturnValue(false);
  });

  test('the quick picks scroll sideways, and only while the calendar is open', async () => {
    await show([{ uid: 'milk', title: 'Milk', due: '2026-05-01' }]);
    expect(screen.has('quick-today')).toBe(false);
    await screen.press('due-date-row');
    const row = screen.get('quick-today').parent!;
    expect(row.props.modifiers).toContainEqual(expect.objectContaining({ $type: 'horizontalScroll' }));
    expect(row.queryAll(i => i.type === 'FilterChipView')).toHaveLength(4);
    await screen.press('due-date-row');
    expect(screen.has('quick-today')).toBe(false);
    expect(screen.has('due-date-picker')).toBe(false);
  });

  test('switched off takes the time and the repeat with it', async () => {
    await show([{ uid: 'milk', title: 'Milk', due: setTime('2026-05-01', 9, 0), recurrence: recurrenceForPreset('daily', undefined) }]);
    expect(isOn('due-time-toggle')).toBe(true);
    await switchTo('due-date-toggle', false);
    expect(screen.has('due-time-toggle')).toBe(false);
    expect(screen.has('repeat-picker')).toBe(false);
    await screen.press('details-done');
    expect(task().due).toBeUndefined();
    expect(task().recurrence).toBeUndefined();
  });
});

test('the calendar and the clock are off with the form', async () => {
  await show([{ uid: 'milk', title: 'Milk', due: setTime('2026-05-01', 9, 30) }]);
  await screen.press('due-date-row');
  await screen.press('due-time-row');
  const off = () => ['due-date-picker', 'due-time-picker'].map(id => screen.modifier(id, 'turnedOff')?.off);
  expect([...off(), clock().enabled]).toEqual([false, false, true]);
  await setReadOnly();
  expect([...off(), clock().enabled]).toEqual([true, true, false]);
});

test('fields and suggestions stay above the keyboard', async () => {
  await show([{ uid: 'milk', title: 'Milk' }, { uid: 'bread', title: 'Bread', tags: ['shop'] }]);
  /** Of the elements around it, the nearest with this modifier. */
  const around = (id: string, type: string) => {
    for (let i = screen.get(id).parent; i; i = i.parent) {
      const found = (i.props.modifiers as { $type: string }[] | undefined)?.find(m => m.$type === type);
      if (found) return found;
    }
  };
  const focus = (id: string, value: boolean) => act(async () => screen.keyboard(id).focus(value));
  expect(around('details-notes', 'followTap')).toBeDefined();
  expect(around('tag-field', 'keepVisible')).toMatchObject({ active: false });
  await focus('tag-field', true);
  expect(around('tag-field', 'keepVisible')).toMatchObject({ active: true });
  expect(around('tag-option-0', 'keepVisible')).toBe(around('tag-field', 'keepVisible'));
  await focus('tag-field', false);
  await focus('subtask-input', true);
  await submit('subtask-input', 'One');
  expect(around('subtask-input', 'keepVisible')).toMatchObject({ active: true, key: 1 });
  await submit('subtask-input', 'Two');
  expect(around('subtask-input', 'keepVisible')).toMatchObject({ active: true, key: 2 });
  await focus('subtask-input', false);
  expect(around('subtask-input', 'keepVisible')).toMatchObject({ active: false });
});

describe('repeating', () => {
  test('a rule from another app says that it is kept, and is', async () => {
    const recurrence: Recurrence = { kind: 'custom', raw: 'FREQ=MONTHLY;BYDAY=2TU' };
    await show([{ uid: 'milk', title: 'Milk', due: '2027-03-01', recurrence }]);
    expect(screen.texts()).toContain(FOREIGN_RULE);
    await screen.type('details-title', 'Oat milk');
    await screen.press('details-done');
    expect(task()).toMatchObject({ title: 'Oat milk', recurrence });
  });

  const due = '2027-03-01';
  const start: Seed = { uid: 'milk', title: 'Milk', due };

  test.each(REPEAT_PRESETS)('$label makes the rule iOS makes', async ({ preset }) => {
    await show([{ ...start, recurrence: preset === 'never' ? recurrenceForPreset('daily', undefined) : undefined }]);
    await screen.press('repeat-picker');
    await screen.press('repeat-option-' + preset);
    await screen.press('details-done');
    const { raw: _, ...rule } = (task().recurrence ?? {}) as Extract<Recurrence, { kind: 'structured' }>;
    expect(rule).toEqual(recurrenceForPreset(preset, undefined, due) ?? {});
  });

  test('a custom rule with an end date', async () => {
    setTimeZone('Pacific/Auckland');
    await show([start]);
    await screen.press('repeat-picker');
    await screen.press('repeat-option-custom');
    await screen.press('repeat-frequency-weekly');
    await screen.press('repeat-interval-increment');
    await screen.press('repeat-day-WE');
    await screen.press('end-repeat-picker');
    await screen.press('end-repeat-option-onDate');
    // A month after the due date, until another is picked.
    expect(screen.texts('end-repeat-date').join()).toContain('2027');
    await screen.press('end-repeat-date');
    const [dialog] = screen.all('DatePickerDialogView');
    expect(dialog.props.initialDate).toBe(Date.UTC(2027, 3, 1));
    // Not before the due date. This one is a local day.
    expect(new Date(dialog.props.selectableDates.start).getDate()).toBe(1);
    await act(async () => dialog.props.onDateSelected({ nativeEvent: { date: Date.UTC(2027, 11, 31) } }));
    expect(screen.all('DatePickerDialogView')).toHaveLength(0);
    await screen.press('details-done');
    expect(task().recurrence).toMatchObject({
      frequency: 'weekly', interval: 3, weekdays: ['MO', 'WE'], end: { kind: 'onDate', date: '2027-12-31' },
    });
  });

  test('ends after a number of times', async () => {
    await show([{ ...start, recurrence: recurrenceForPreset('daily', undefined) }]);
    await screen.press('end-repeat-picker');
    await screen.press('end-repeat-option-after');
    await screen.press('end-repeat-count-decrement');
    await screen.press('details-done');
    expect(task().recurrence).toMatchObject({ end: { kind: 'after', count: 4 } });
  });
});

describe('subtasks', () => {
  const family: Seed[] = [
    { uid: 'trip', title: 'Trip' }, { uid: 'hotel', title: 'Hotel', parentUid: 'trip' }, { uid: 'room', title: 'Room', parentUid: 'hotel' },
  ];

  test('Back in a clean subtask goes to its parent, whose draft is still there', async () => {
    await show(family, 'trip');
    await screen.type('details-title', 'Long trip');
    await screen.press('subtask-hotel');
    await screen.press('subtask-room');
    expect(screen.has('subtask-hotel')).toBe(false);
    await screen.back();
    expect(screen.has('subtask-room')).toBe(true);
    await screen.back();
    expect(screen.has('subtask-hotel')).toBe(true);
    expect(isAsking()).toBe(false);
    // The parent has a change, so now it asks.
    await screen.back();
    expect(isAsking()).toBe(true);
    await screen.press('details-keep');
    await screen.press('details-done');
    expect(task('trip').title).toBe('Long trip');
  });

  test('the last letters are in the draft that a subtask is opened from', async () => {
    await show(family, 'trip');
    screen.nativeText('details-title').value = 'Long trip';
    await screen.press('subtask-hotel');
    screen.nativeText('details-title').value = 'Big hotel';
    await screen.back();
    expect(isAsking()).toBe(true);
    await screen.press('details-discard');
    expect(screen.nativeText('details-title').value).toBe('Long trip');
    await screen.press('details-done');
    expect([task('trip').title, task('hotel').title]).toEqual(['Long trip', 'Hotel']);
  });

  test('a clean subtask cannot be swiped away with its parent', async () => {
    await show(family, 'trip');
    await screen.press('subtask-hotel');
    await screen.leaveSheet('swipe');
    await screen.leaveSheet('scrim');
    expect(isAsking()).toBe(false);
    expect(screen.has('subtask-room')).toBe(true);
  });

  test.each(['back', 'swipe', 'scrim'] as const)('%s in a changed subtask asks, and discards only that', async (how) => {
    await show(family, 'trip');
    await screen.press('subtask-hotel');
    await screen.type('details-title', 'Tent');
    if (how === 'back') await screen.back();
    else await screen.leaveSheet(how);
    expect(isAsking()).toBe(true);
    await screen.press('details-discard');
    expect(isOpen()).toBe(true);
    expect(screen.has('subtask-hotel')).toBe(true);
    expect(task('hotel').title).toBe('Hotel');
  });

  test('Done in a subtask saves it and returns', async () => {
    await show(family, 'trip');
    await screen.press('subtask-hotel');
    await screen.type('details-title', 'Tent');
    await screen.press('details-done');
    expect(task('hotel').title).toBe('Tent');
    expect(screen.texts('subtask-hotel')).toContain('Tent');
  });
});

describe('the list', () => {
  test('another one takes the reminder after Done', async () => {
    await show();
    await screen.press('list-picker');
    expect(screen.texts('list-option-1')).toEqual(['Work']);
    await screen.press('list-option-1');
    expect(screen.texts('list-picker')).toEqual(['List', 'Work']);
    expect(task()).toBeDefined();
    await screen.press('details-done');
    expect(task()).toBeUndefined();
    expect(Object.values(fx.workspace.listSession(fx.ids.Work).getSnapshot().ui.tasks).map(t => t.title)).toEqual(['Milk']);
    expect(isOpen()).toBe(false);
  });

  test('can turn read-only: the form goes off and the text stays', async () => {
    await show();
    await screen.type('details-title', 'Oat milk');
    await setReadOnly();
    expect(screen.texts()).toContain('This list is read-only.');
    expect(screen.isEnabled('details-done')).toBe(false);
    expect(screen.isEnabled('list-picker')).toBe(false);
    expect(screen.get('details-title').props.enabled).toBe(false);
  });

  test('can be deleted meanwhile: the sheet closes and says why, once', async () => {
    await show();
    await screen.type('details-title', 'Oat milk');
    await act(async () => fx.workspace.deleteList(fx.listId));
    expect(isOpen()).toBe(false);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(onUnavailable).toHaveBeenCalledWith(LIST_UNAVAILABLE);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('a sync while the sheet is open', () => {
  test('changes only what was not changed here', async () => {
    await show();
    await screen.type('details-title', 'Oat milk');
    await act(async () => { fx.source.dispatch({ type: 'setTasks', tasks: { milk: { ...task(), notes: 'From the web' } } }); });
    await screen.press('details-done');
    expect(task()).toMatchObject({ title: 'Oat milk', notes: 'From the web' });
  });

  test('deletes the reminder: the sheet says so and closes without a question', async () => {
    await show();
    await screen.type('details-title', 'Oat milk');
    await act(async () => { fx.source.dispatch({ type: 'setTasks', tasks: {} }); });
    expect(screen.texts()).toContain('This task is no longer in the list.');
    expect(screen.isEnabled('details-done')).toBe(false);
    await screen.press('details-close');
    expect(isAsking()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

test('TalkBack hears which subtasks are done', async () => {
  await show([{ uid: 'milk', title: 'Milk' }, { uid: 'a', title: 'Compare', parentUid: 'milk', completed: true }, { uid: 'b', title: 'Buy', parentUid: 'milk' }]);
  expect(screen.modifier('subtask-a', 'spoken')).toMatchObject({ button: true, state: 'Completed' });
  expect(screen.modifier('subtask-b', 'spoken')).toMatchObject({ state: 'Not completed' });
  expect(screen.saidTwice()).toEqual([]);
  expect(screen.saidNowhere()).toEqual([]);
});
