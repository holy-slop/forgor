/** @jest-environment ./src/model/__tests__/timeZone.cjs */
import { readFileSync } from 'fs';
import { join } from 'path';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { TaskListController } from '../../../data/taskListController';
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

const berlin = readFileSync(join(__dirname,
  '../../../model/__tests__/fixtures/synthetic/03-due-tz-priority-notes-alarm.ics'), 'utf8')
  .match(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE/)![0];

test.each([
  ['America/New_York', '', '20261102T013037', '2026-11-01', '20261101T013037', '2026-11-01T05:30:37.000Z'],
  ['Europe/Berlin', berlin, '20261026T023037', '2026-10-25', '20261025T023037', '2026-10-25T00:30:37.000Z'],
  ['America/New_York', '', '20260307T023037', '2026-03-08', '20260308T030000', '2026-03-08T07:00:00.000Z'],
  ['Europe/Berlin', berlin, '20260328T023037', '2026-03-29', '20260329T030000', '2026-03-29T01:00:00.000Z'],
])('UTC device moves %s DUE across DST (#%#)', async (zone, component, from, day, wall, instant) => {
  setTimeZone('UTC');
  try {
    const rule = 'RRULE:FREQ=DAILY;INTERVAL=1';
    const prefix = 'DUE;TZID=' + zone + ':';
    const src = ['BEGIN:VCALENDAR', 'VERSION:2.0', component, 'BEGIN:VTODO', 'UID:a', 'SUMMARY:a',
      prefix + from, rule, 'END:VTODO', 'END:VCALENDAR'].filter(Boolean).join('\r\n');
    const store = new MemoryTodoStore('memory://demo/list/');
    store.seed('a', src);
    const controller = new TaskListController(store, store.listUrl, { now: () => now });
    await controller.refresh();
    const tasks = bulkEdit(controller.getSnapshot().ui.tasks, ['a'], datePatch(day)!, now);
    expect(tasks.a.due).toBe(instant);
    controller.dispatch({ type: 'setTasks', tasks });
    await controller.flush();
    const ics = store.icsOf('a')!;
    expect(ics.split(/\r?\n/)).toEqual(expect.arrayContaining([prefix + wall, rule]));
    expect(parseTodo(ics)!.task.due).toBe(instant);
    await controller.refresh();
    expect(controller.getSnapshot().ui.tasks.a.due).toBe(instant);
  } finally {
    setTimeZone('America/New_York');
  }
});
