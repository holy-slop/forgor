/** @jest-environment ./src/model/__tests__/timeZone.cjs */
import { parseTodo, updateTodoIcs } from '../../../model';
import { bulkEdit, datePatch } from '../listLogic';

declare function setTimeZone(zone: string): void;
setTimeZone('America/New_York');
const now = new Date(2026, 0, 7, 8);

test.each([
  ['DUE:20260111T221537Z', '2026-01-11', 'DUE:20260111T221537Z'],
  ['DUE:20260111T221537Z', '2026-01-12', 'DUE:20260112T221537Z'],
  ['DUE:20260307T073037Z', '2026-03-08', 'DUE:20260308T070000Z'],
  ['DUE:20261101T063000Z', '2026-11-01', 'DUE:20261101T063000Z'],
  ['DUE:20260111T171537', '2026-01-12', 'DUE:20260112T171537'],
  ['DUE;VALUE=DATE:20260111', '2026-01-12', 'DUE;VALUE=DATE:20260112'],
  ['DUE;TZID=America/New_York:20260111T171537', '2026-01-12', 'DUE;TZID=America/New_York:20260112T171537'],
  ['DUE;TZID=America/New_York:20260307T023037', '2026-03-08', 'DUE;TZID=America/New_York:20260308T030000'],
])('selection Date moves %s to %s preserving form and recurrence', (line, day, expected) => {
  const rule = 'RRULE:FREQ=DAILY;INTERVAL=1';
  const src = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:a', 'SUMMARY:a', line, rule,
    'END:VTODO', 'END:VCALENDAR'].join('\r\n');
  const a = parseTodo(src)!.task;
  const next = bulkEdit({ a }, ['a'], datePatch(day)!, now).a;
  const { ics } = updateTodoIcs(src, a, next, now);
  expect(ics.split(/\r?\n/)).toContain(expected);
  expect(ics).toContain(rule);
  expect(parseTodo(ics)!.task.due).toBe(next.due);
});
