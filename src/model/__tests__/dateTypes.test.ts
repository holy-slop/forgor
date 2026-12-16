/** @jest-environment ./src/model/__tests__/timeZone.cjs */
import { bulkEdit } from '../../features/tasks/listLogic';
import { applyDraft, draftFromTask } from '../../features/tasks/details/draft';
import { advance, normalizeDates, parseRule } from '../recurrence';
import { setCompleted } from '../tree';
import type { Task } from '../types';
import { createTodoIcs, parseTodo, updateTodoIcs } from '../vtodo';
import { loadFixtures } from './icsDiff';
import { join } from 'path';

declare function setTimeZone(zone: string): void;
setTimeZone('America/New_York');

const NOW = new Date('2026-12-15T12:00:00Z');
const base = (over: Partial<Task>): Task => ({
  uid: 's', title: 's', tags: [], completed: false, sortOrder: 0, ...over,
});
const dateLines = (ics: string) =>
  ics.split(/\r?\n/).filter((l) => /^(DUE|DTSTART)[;:]/.test(l) && !/^DTSTART:19/.test(l));

// DUE and DTSTART keep one value type (DATE or DATE-TIME), as the Nextcloud Tasks web app does:
// sabre/vobject refuses a mixed pair.
describe('DUE/DTSTART value-type parity', () => {
  it('bulk day move on a DTSTART-only timed task writes a DATE pair (W3)', () => {
    const ics = createTodoIcs(base({ start: '2026-12-10T08:00:00.000Z' }), NOW);
    const parsed = parseTodo(ics)!.task;
    const tasks = bulkEdit({ s: parsed }, ['s'], { selectionDay: '2026-12-20' }, NOW);
    expect(dateLines(updateTodoIcs(ics, parsed, tasks.s, NOW).ics))
      .toEqual(['DTSTART;VALUE=DATE:20261210', 'DUE;VALUE=DATE:20261220']);
  });

  it('the details Date toggle on a DTSTART-only timed task writes a DATE pair (W3b)', () => {
    const ics = createTodoIcs(base({ start: '2026-12-10T08:00:00.000Z' }), NOW);
    const parsed = parseTodo(ics)!.task;
    const tasks = applyDraft({ s: parsed }, 's', { ...draftFromTask(parsed), due: '2026-12-20' }, NOW.toISOString());
    expect(dateLines(updateTodoIcs(ics, parsed, tasks.s, NOW).ics))
      .toEqual(['DTSTART;VALUE=DATE:20261210', 'DUE;VALUE=DATE:20261220']);
  });

  it('mirror: an all-day DTSTART gets local midnight when the due becomes timed', () => {
    const ics = createTodoIcs(base({ start: '2026-12-10', due: '2026-12-12' }), NOW);
    const parsed = parseTodo(ics)!.task;
    const next = { ...parsed, due: '2026-12-20T15:00:00.000Z' };
    // New York local midnight of 12-10 is 05:00Z.
    expect(dateLines(updateTodoIcs(ics, parsed, next, NOW).ics))
      .toEqual(['DTSTART:20261210T050000Z', 'DUE:20261220T150000Z']);
  });

  it('mirror: editing the start to a time converts an all-day due', () => {
    const out = normalizeDates(
      base({ start: '2026-12-10', due: '2026-12-20' }),
      base({ start: '2026-12-10T09:00:00.000Z', due: '2026-12-20' }),
      NOW.toISOString(),
    );
    expect(out).toMatchObject({ start: '2026-12-10T09:00:00.000Z', due: '2026-12-20T05:00:00.000Z' });
  });

  it('a timed edit of a pair that is already aligned changes nothing else', () => {
    const before = base({ start: '2026-12-10T08:00:00.000Z', due: '2026-12-12T08:00:00.000Z' });
    const out = normalizeDates(before, { ...before, due: '2026-12-13T08:00:00.000Z' }, NOW.toISOString());
    expect(out).toMatchObject({ start: before.start, due: '2026-12-13T08:00:00.000Z' });
  });

  it('a TZID pair edited to an all-day due converts the TZID DTSTART to its local date', () => {
    const f = loadFixtures(join(__dirname, 'fixtures', 'synthetic'))
      .find((x) => x.name === '03-due-tz-priority-notes-alarm.ics')!;
    const parsed = parseTodo(f.ics)!.task;
    const lines = dateLines(updateTodoIcs(f.ics, parsed, { ...parsed, due: '2026-12-24' }, NOW).ics);
    expect(lines).toEqual(['DTSTART;VALUE=DATE:20261216', 'DUE;VALUE=DATE:20261224']);
  });

  it('a task whose DUE is not edited keeps an externally mixed pair', () => {
    const ics = createTodoIcs(base({ start: '2026-12-10T08:00:00.000Z' }), NOW)
      .replace('END:VTODO', 'DUE;VALUE=DATE:20261220\r\nEND:VTODO');
    const parsed = parseTodo(ics)!.task;
    const out = updateTodoIcs(ics, parsed, { ...parsed, title: 'renamed' }, NOW).ics;
    expect(dateLines(out)).toEqual(['DTSTART:20261210T080000Z', 'DUE;VALUE=DATE:20261220']);
  });

  describe('a recurrence end follows a converted anchor', () => {
    const rule = (ics: string) => ics.replace(/\r?\n[ \t]/g, '').match(/^RRULE:.*$/m)![0];
    const withRule = (task: Partial<Task>, raw: string) =>
      createTodoIcs(base(task), NOW).replace(/^END:VTODO/m, `RRULE:${raw}\r\nEND:VTODO`);

    it('DATE anchor -> timed: UNTIL becomes a timed value on the same end day, completion reaches July 5', () => {
      const ics = withRule({ start: '2026-06-05' }, 'FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270705');
      const parsed = parseTodo(ics)!.task;
      const tasks = bulkEdit({ s: parsed }, ['s'], { due: '2026-06-05T12:00:00.000Z' }, NOW);
      const out = updateTodoIcs(ics, parsed, tasks.s, NOW).ics;
      // New York 2027-07-05 23:59:59 is 2027-07-06 03:59:59Z (EDT).
      expect(rule(out)).toBe('RRULE:FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270706T035959Z');
      expect(advance(parseTodo(out)!.task)?.due).toMatch(/^2026-07-05T/);
    });

    it('timed anchor -> DATE: UNTIL becomes a date on the same local end day, completion reaches July 5', () => {
      const ics = withRule({ start: '2026-06-05T12:00:00.000Z' }, 'FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270706T035959Z');
      const parsed = parseTodo(ics)!.task;
      const tasks = applyDraft({ s: parsed }, 's', { ...draftFromTask(parsed), due: '2026-06-05' }, NOW.toISOString());
      const out = updateTodoIcs(ics, parsed, tasks.s, NOW).ics;
      expect(rule(out)).toBe('RRULE:FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270705');
      expect(advance(parseTodo(out)!.task)?.due).toBe('2026-07-05');
    });

    it('a direct codec call (no bulkEdit/applyDraft) also writes the retargeted UNTIL', () => {
      const ics = withRule({ start: '2026-06-05' }, 'FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270705');
      const parsed = parseTodo(ics)!.task;
      const out = updateTodoIcs(ics, parsed, { ...parsed, due: '2026-06-05T12:00:00.000Z' }, NOW).ics;
      expect(rule(out)).toBe('RRULE:FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270706T035959Z');
      const back = withRule({ start: '2026-06-05T12:00:00.000Z' }, 'FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270706T035959Z');
      const p2 = parseTodo(back)!.task;
      expect(rule(updateTodoIcs(back, p2, { ...p2, due: '2026-06-05' }, NOW).ics))
        .toBe('RRULE:FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270705');
    });

    it('only the UNTIL value changes: unknown parts, their order, INTERVAL=1 and RRULE parameters survive', () => {
      const raw = 'FREQ=MONTHLY;X-FOO=1;INTERVAL=1;BYMONTHDAY=5;UNTIL=20270705;WKST=SU;X-BAR=a,b';
      const ics = createTodoIcs(base({ start: '2026-06-05' }), NOW)
        .replace(/^END:VTODO/m, `RRULE;X-CLIENT=keep:${raw}\r\nEND:VTODO`);
      const parsed = parseTodo(ics)!.task;
      const out = updateTodoIcs(ics, parsed, { ...parsed, due: '2026-06-05T12:00:00.000Z' }, NOW).ics;
      expect(out.replace(/\r?\n[ \t]/g, '')).toContain(
        'RRULE;X-CLIENT=keep:FREQ=MONTHLY;X-FOO=1;INTERVAL=1;BYMONTHDAY=5;UNTIL=20270706T035959Z;WKST=SU;X-BAR=a,b');
    });

    it('a floating timed UNTIL is retargeted to a DATE on its own day', () => {
      const ics = createTodoIcs(base({ start: '2026-06-05T12:00:00.000Z' }), NOW)
        .replace(/^END:VTODO/m, 'RRULE:FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270705T090000\r\nEND:VTODO');
      const parsed = parseTodo(ics)!.task;
      const out = updateTodoIcs(ics, parsed, { ...parsed, due: '2026-06-05' }, NOW).ics;
      expect(rule(out)).toBe('RRULE:FREQ=MONTHLY;BYMONTHDAY=5;UNTIL=20270705');
    });

    it.each(['z', 'Z'])('an imported %s UTC cutoff keeps July 5 as the last occurrence in both date forms', suffix => {
      const due = '2027-07-05T12:00:00.000Z';
      // The cutoff is July 5 at 23:00 in New York, although its UTC date is July 6.
      const ics = withRule({ start: due, due }, `FREQ=DAILY;UNTIL=20270706T030000${suffix}`);
      const timed = parseTodo(ics)!.task;
      const dayIcs = updateTodoIcs(ics, timed, { ...timed, due: '2027-07-05' }, NOW).ics;
      expect(rule(dayIcs)).toBe('RRULE:FREQ=DAILY;UNTIL=20270705');
      expect(timed.recurrence).toMatchObject({ kind: 'structured', end: { kind: 'onDate', date: '2027-07-05' } });

      const day = parseTodo(dayIcs)!.task;
      expect(setCompleted({ s: day }, 's', true, NOW.toISOString()).s).toMatchObject({ due: '2027-07-05', completed: true });

      const timedIcs = updateTodoIcs(dayIcs, day, { ...day, due }, NOW).ics;
      expect(rule(timedIcs)).toBe('RRULE:FREQ=DAILY;UNTIL=20270706T035959Z');
      const roundTrip = parseTodo(timedIcs)!.task;
      expect(roundTrip.recurrence).toMatchObject({ kind: 'structured', end: { kind: 'onDate', date: '2027-07-05' } });
      expect(setCompleted({ s: roundTrip }, 's', true, NOW.toISOString()).s).toMatchObject({ due, completed: true });
    });

    it('writing or completing a model rule with a lowercase UTC cutoff keeps it in UTC', () => {
      const start = '2027-07-05T05:00:00.000Z';
      const task = base({ start, recurrence: parseRule('FREQ=DAILY;UNTIL=20270706T030000z') });
      expect(rule(createTodoIcs(task, NOW))).toBe('RRULE:FREQ=DAILY;UNTIL=20270706T030000Z');
      expect(setCompleted({ s: task }, 's', true, NOW.toISOString()).s).toMatchObject({ start, completed: true });
    });

    describe('RRULE property parameters (quoted, folded) go through ical.js', () => {
      const long = 'x'.repeat(75);
      const unfold = (ics: string) => ics.replace(/\r?\n[ \t]/g, '');
      const rrule = (ics: string) => unfold(ics).match(/^RRULE[^\r\n]*/m)![0];
      const seed = (param: string, raw: string) =>
        createTodoIcs(base({ start: '2026-06-05' }), NOW)
          .replace(/^END:VTODO/m, `RRULE;X-CLIENT=${param}:${raw}\r\nEND:VTODO`);
      const rawRule = 'FREQ=MONTHLY;X-FOO=1;INTERVAL=1;BYMONTHDAY=5;UNTIL=20270705;WKST=SU;X-BAR=a,b';

      for (const [label, param] of [['quoted with colons', '"urn:client:keep"'], ['75 characters (folds before the colon)', long]] as const) {
        it(`${label}: an UNTIL retarget keeps the parameter and every rule part, and reads back as recurring`, () => {
          const ics = seed(param, rawRule);
          const parsed = parseTodo(ics)!.task;
          const out = updateTodoIcs(ics, parsed, { ...parsed, due: '2026-06-05T12:00:00.000Z' }, NOW).ics;
          expect(rrule(out)).toBe(`RRULE;X-CLIENT=${param}:FREQ=MONTHLY;X-FOO=1;INTERVAL=1;BYMONTHDAY=5;UNTIL=20270706T035959Z;WKST=SU;X-BAR=a,b`);
          expect(parseTodo(out)!.recurring).toBe(true);
        });

        it(`${label}: editing the repeat writes the new rule, keeps the parameter, and reads back as recurring`, () => {
          const ics = seed(param, 'FREQ=WEEKLY;UNTIL=20270705');
          const parsed = parseTodo(ics)!.task;
          const out = updateTodoIcs(ics, parsed, { ...parsed, recurrence: parseRule('FREQ=DAILY') }, NOW).ics;
          expect(rrule(out)).toBe(`RRULE;X-CLIENT=${param}:FREQ=DAILY`);
          expect(parseTodo(out)).toMatchObject({ recurring: true, task: { recurrence: { frequency: 'daily' } } });
        });
      }

      it('removing the repeat removes the property', () => {
        const ics = seed('keep', rawRule);
        const parsed = parseTodo(ics)!.task;
        expect(updateTodoIcs(ics, parsed, { ...parsed, recurrence: undefined }, NOW).ics).not.toContain('RRULE');
      });

      it('a read of a folded or quoted header returns the rule value', () => {
        expect(parseTodo(seed(long, 'FREQ=DAILY'))!.task.recurrence).toMatchObject({ frequency: 'daily' });
        expect(parseTodo(seed('"urn:a:b"', 'FREQ=DAILY'))!.task.recurrence).toMatchObject({ frequency: 'daily' });
      });

      it('recognizes a folded UTC suffix without changing parameter or extension values', () => {
        const param = '"urn:client;UNTIL=20270706T030000z:keep"';
        const ics = seed(param, 'FREQ=DAILY;UNTIL=20270706T030000\r\n z;X-UNTIL=20270706T030000z')
          .replace('DTSTART;VALUE=DATE:20260605', 'DTSTART:20260605T120000Z');
        const parsed = parseTodo(ics)!.task;
        const out = updateTodoIcs(ics, parsed, { ...parsed, start: '2026-06-05' }, NOW).ics;
        expect(rrule(out)).toBe(`RRULE;X-CLIENT=${param}:FREQ=DAILY;UNTIL=20270705;X-UNTIL=20270706T030000z`);
      });
    });

    it('a rule without UNTIL, and a conversion that keeps the anchor type, are left alone', () => {
      const plain = base({ start: '2026-06-05', recurrence: { kind: 'custom', raw: 'FREQ=MONTHLY;BYMONTHDAY=5' } });
      const out = normalizeDates(plain, { ...plain, due: '2026-06-07T12:00:00.000Z' }, NOW.toISOString());
      expect(out.recurrence).toBe(plain.recurrence);
      const dated = base({ due: '2026-06-05', recurrence: { kind: 'custom', raw: 'FREQ=DAILY;UNTIL=20270705' } });
      expect(normalizeDates(dated, { ...dated, due: '2026-06-06' }, NOW.toISOString()).recurrence).toBe(dated.recurrence);
    });
  });
});
