/** @jest-environment ./src/model/__tests__/timeZone.cjs */
import { selectionDue } from '../due';
import { normalizeDates } from '../recurrence';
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
    const next = { ...parsed, due: selectionDue(parsed, '2026-12-20') };
    expect(dateLines(updateTodoIcs(ics, parsed, next, NOW).ics))
      .toEqual(['DTSTART;VALUE=DATE:20261210', 'DUE;VALUE=DATE:20261220']);
  });

  it('the details Date toggle on a DTSTART-only timed task converts DTSTART (W3b)', () => {
    const start = '2026-12-10T08:00:00.000Z';
    const out = normalizeDates(base({ start }), base({ start, due: '2026-12-20' }), NOW.toISOString(), true);
    expect(out).toMatchObject({ start: '2026-12-10', due: '2026-12-20' });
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
});
