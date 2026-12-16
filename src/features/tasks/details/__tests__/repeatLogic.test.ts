import type { Recurrence, Task } from '../../../../model';
import { parseRule, ruleValue } from '../../../../model/recurrence';
import {
  customRecurrence, endOf, presetOf, recurrenceForPreset, REPEAT_PRESETS, retargetRecurrence, withEnd,
} from '../repeatLogic';

const rec = (raw: string) => parseRule(raw);
const task = (due: string, recurrence?: Recurrence): Task =>
  ({ uid: 'u', title: 't', completed: false, tags: [], sortOrder: 1, due, recurrence });

describe('presetOf', () => {
  it.each([
    ['FREQ=DAILY', 'daily'],
    ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'weekdays'],
    ['FREQ=WEEKLY', 'weekly'],
    ['FREQ=WEEKLY;INTERVAL=2', 'biweekly'],
    ['FREQ=MONTHLY', 'monthly'],
    ['FREQ=MONTHLY;INTERVAL=3', 'every3Months'],
    ['FREQ=MONTHLY;INTERVAL=6', 'every6Months'],
    ['FREQ=YEARLY', 'yearly'],
    ['FREQ=DAILY;INTERVAL=2', 'custom'],
    ['FREQ=WEEKLY;BYDAY=MO,WE', 'custom'],
    ['FREQ=DAILY;COUNT=3', 'daily'],
    ['FREQ=DAILY;BYHOUR=9', 'custom'],
  ])('%s -> %s', (raw, preset) => expect(presetOf(rec(raw))).toBe(preset));

  it('no rule is never', () => expect(presetOf(undefined)).toBe('never'));

  it('weekly on the due weekday counts as weekly', () => {
    // 2026-12-16 is a Wednesday.
    expect(presetOf(rec('FREQ=WEEKLY;BYDAY=WE'), '2026-12-16')).toBe('weekly');
    expect(presetOf(rec('FREQ=WEEKLY;BYDAY=TH'), '2026-12-16')).toBe('custom');
  });

  it('weekdays in another order are still weekdays', () => {
    expect(presetOf(rec('FREQ=WEEKLY;BYDAY=FR,MO,TU,WE,TH'))).toBe('weekdays');
  });

  it('offers the presets in the Reminders order, then Custom', () => {
    expect(REPEAT_PRESETS.map((p) => p.preset)).toEqual([
      'never', 'daily', 'weekdays', 'weekly', 'biweekly', 'monthly', 'every3Months', 'every6Months', 'yearly', 'custom',
    ]);
  });
});

describe('recurrenceForPreset', () => {
  it.each([
    ['daily', 'FREQ=DAILY'],
    ['weekdays', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
    ['weekly', 'FREQ=WEEKLY'],
    ['biweekly', 'FREQ=WEEKLY;INTERVAL=2'],
    ['monthly', 'FREQ=MONTHLY'],
    ['every3Months', 'FREQ=MONTHLY;INTERVAL=3'],
    ['every6Months', 'FREQ=MONTHLY;INTERVAL=6'],
    ['yearly', 'FREQ=YEARLY'],
  ] as const)('%s writes %s', (preset, rule) => {
    const r = recurrenceForPreset(preset, undefined);
    expect(ruleValue(task('2026-12-16', r))).toBe(rule);
    expect(presetOf(r)).toBe(preset);
  });

  it('never clears the rule', () => expect(recurrenceForPreset('never', rec('FREQ=DAILY'))).toBeUndefined());

  it('keeps the end when switching between structured presets', () => {
    const prev = rec('FREQ=DAILY;COUNT=5');
    const next = recurrenceForPreset('weekly', prev);
    expect(next).toMatchObject({ kind: 'structured', frequency: 'weekly', end: { kind: 'after', count: 5 } });
  });

  it('the same preset returns the same rule, so a raw rule survives untouched', () => {
    const prev = rec('FREQ=DAILY;COUNT=5');
    expect(recurrenceForPreset('daily', prev)).toBe(prev);
    const odd = rec('FREQ=DAILY;BYHOUR=9');
    expect(recurrenceForPreset('custom', odd)).toBe(odd);
  });

  it('custom on a non-custom rule keeps it for the editor to refine', () => {
    const prev = rec('FREQ=DAILY');
    expect(recurrenceForPreset('custom', prev)).toBe(prev);
    expect(recurrenceForPreset('custom', undefined)).toMatchObject({ frequency: 'daily', interval: 2 });
  });

  it('a raw rule the UI cannot express is dropped for another preset', () => {
    expect(recurrenceForPreset('daily', rec('FREQ=DAILY;BYHOUR=9'))).toMatchObject({ frequency: 'daily', interval: 1, end: { kind: 'never' } });
  });
});

describe('customRecurrence', () => {
  it('builds frequency, interval and weekdays', () => {
    const r = customRecurrence({ frequency: 'weekly', interval: 3, weekdays: ['MO', 'FR'] }, { kind: 'never' });
    expect(ruleValue(task('2026-12-16', r))).toBe('FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,FR');
  });
  it('ignores weekdays for other frequencies and clamps the interval', () => {
    const r = customRecurrence({ frequency: 'monthly', interval: 0, weekdays: ['MO'] }, { kind: 'after', count: 4 });
    expect(ruleValue(task('2026-12-16', r))).toBe('FREQ=MONTHLY;COUNT=4');
    expect(customRecurrence({ frequency: 'daily', interval: 500 }, { kind: 'never' })).toMatchObject({ interval: 99 });
  });
  it('orders weekdays Monday first', () => {
    const r = customRecurrence({ frequency: 'weekly', interval: 1, weekdays: ['SU', 'MO'] }, { kind: 'never' });
    expect(r).toMatchObject({ weekdays: ['MO', 'SU'] });
  });
});

describe('end repeat', () => {
  it('endOf reads the end; a custom raw rule has none', () => {
    expect(endOf(undefined)).toEqual({ kind: 'never' });
    expect(endOf(rec('FREQ=DAILY;COUNT=3'))).toEqual({ kind: 'after', count: 3 });
    expect(endOf(rec('FREQ=DAILY;BYHOUR=9'))).toBeUndefined();
  });

  it('withEnd writes COUNT or UNTIL', () => {
    const base = rec('FREQ=DAILY');
    expect(ruleValue(task('2026-12-16', withEnd(base, { kind: 'after', count: 10 })))).toBe('FREQ=DAILY;COUNT=10');
    expect(ruleValue(task('2026-12-16', withEnd(base, { kind: 'onDate', date: '2027-01-31' })))).toBe('FREQ=DAILY;UNTIL=20270131');
    expect(ruleValue(task('2026-12-16', withEnd(rec('FREQ=DAILY;COUNT=3'), { kind: 'never' })))).toBe('FREQ=DAILY');
  });

  it('withEnd with the same end keeps the object (and its raw)', () => {
    const base = rec('FREQ=DAILY;COUNT=3');
    expect(withEnd(base, { kind: 'after', count: 3 })).toBe(base);
  });

  it('withEnd clamps the count and leaves a custom raw rule alone', () => {
    expect(withEnd(rec('FREQ=DAILY'), { kind: 'after', count: 0 })).toMatchObject({ end: { kind: 'after', count: 1 } });
    const odd = rec('FREQ=DAILY;BYHOUR=9');
    expect(withEnd(odd, { kind: 'after', count: 2 })).toBe(odd);
    expect(withEnd(undefined, { kind: 'after', count: 2 })).toBeUndefined();
  });
});

describe('retargetRecurrence (D1 carry-over: end date follows the time toggle)', () => {
  const untilUtc = (day: string) =>
    new Date(day + 'T23:59:59').toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

  it('all-day -> timed rewrites a DATE end as the UTC end of the local day', () => {
    const before = task('2026-12-20', rec('FREQ=DAILY;UNTIL=20261231'));
    expect(ruleValue(before)).toBe('FREQ=DAILY;UNTIL=20261231');
    const due = '2026-12-20T08:00:00.000Z';
    const after = { ...before, due, recurrence: retargetRecurrence(before.recurrence, before.due, due) };
    expect(ruleValue(after)).toBe('FREQ=DAILY;UNTIL=' + untilUtc('2026-12-31'));
    // without the fix the all-day form would stay and end the series one occurrence early
    expect(ruleValue({ ...before, due })).toBe('FREQ=DAILY;UNTIL=20261231');
  });

  it('timed -> all-day rewrites a UTC end as a DATE', () => {
    const timedDue = '2026-12-20T08:00:00.000Z';
    const raw = 'FREQ=WEEKLY;UNTIL=' + untilUtc('2026-12-31');
    const before = task(timedDue, rec(raw));
    expect(ruleValue(before)).toBe(raw);
    const after = { ...before, due: '2026-12-20', recurrence: retargetRecurrence(before.recurrence, timedDue, '2026-12-20') };
    expect(ruleValue(after)).toBe('FREQ=WEEKLY;UNTIL=20261231');
  });

  it('is a no-op when the form does not change, or there is no end date', () => {
    const r = rec('FREQ=DAILY;UNTIL=20261231');
    expect(retargetRecurrence(r, '2026-12-20', '2026-12-22')).toBe(r);
    const never = rec('FREQ=DAILY');
    expect(retargetRecurrence(never, '2026-12-20', '2026-12-20T08:00:00.000Z')).toBe(never);
    expect(retargetRecurrence(undefined, '2026-12-20', '2026-12-20T08:00:00.000Z')).toBeUndefined();
  });

  it('leaves a custom raw rule untouched', () => {
    const odd = rec('FREQ=DAILY;BYHOUR=9;UNTIL=20261231');
    expect(retargetRecurrence(odd, '2026-12-20', '2026-12-20T08:00:00.000Z')).toBe(odd);
  });
});
