import { act } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../../../__tests__/helpers/androidTree';
import { restoreTimeZone, setTimeZone } from '../../../../__tests__/helpers/timeZone';
import type { Recurrence, Task } from '../../../../model';
import { editingActivity } from '../../../../ui/editingActivity';
import { listFixture } from '../../../__tests__/helpers/workspaceSource';
import { LIST_UNAVAILABLE } from '../../listLogic';
import { dueParts, dueSubtitle, setTime } from '../dueLogic';
import { recurrenceForPreset, REPEAT_PRESETS } from '../repeatLogic';
import { TaskDetailsSheet } from '../TaskDetailsSheet';

/** The details sheet in Compose, over the real store. */

jest.mock('expo', () => jest.requireActual('../../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../../modules/forgor-compose');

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
/** What `@expo/ui` sends: the shown day with the new time, in the device's zone. */
const pickTime = (hour: number, minute: number) => {
  const date = new Date(pickerProps('due-time-picker').initialDate);
  date.setHours(hour, minute);
  return report('due-time-picker', date.getTime());
};
const isOn = (id: string) => screen.get(id).props.value as boolean;
const switchTo = (id: string, on: boolean) => act(async () => screen.get(id).props.onCheckedChange({ nativeEvent: { value: on } }));
/** Return in a field that adds something. */
const submit = (id: string, text: string) => screen.type(id, text + '\n');

describe('the draft', () => {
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
    await screen.press('due-time-row');
    await report('due-time-picker', pickerProps('due-time-picker').initialDate);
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

  test('a drag back to where it began counts, however fast', async () => {
    await show([{ uid: 'milk', title: 'Milk', due: setTime('2026-05-01', 12, 0) }]);
    await screen.press('due-time-row');
    const { initialDate, onDateSelected } = pickerProps('due-time-picker');
    const at = (minute: number) => ({ nativeEvent: { date: new Date(initialDate).setMinutes(minute) } });
    // All before anything is drawn again.
    await act(async () => { onDateSelected(at(30)); onDateSelected(at(0)); });
    await screen.press('details-done');
    expect(task().due).toBe(setTime('2026-05-01', 12, 0));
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

describe('repeating', () => {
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
    await act(async () => fx.workspace.store.transact(tx =>
      tx.put('lists', fx.listId, { ...tx.get('lists', fx.listId)!.data, readOnly: true })));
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
