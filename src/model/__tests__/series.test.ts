/** @jest-environment ./src/model/__tests__/timeZone.cjs */
import { createTodoIcs, parseTodo, updateTodoIcs, setCompleted, updateTask, type Task } from '..';

declare function setTimeZone(zone: string): void;
setTimeZone('America/New_York');

const now = new Date('2026-01-01T10:00:00Z');
const fixture = (...fields: string[]) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:a', ...fields,
  'END:VTODO', 'END:VCALENDAR',
].join('\r\n');
const read = (ics: string) => parseTodo(ics)!.task;
const edit = (ics: string, patch: Partial<Task>) =>
  updateTodoIcs(ics, read(ics), { ...read(ics), ...patch }, now).ics;

test('multiple categories retain groups and parameters, URL and Markdown round trip', () => {
  const src = fixture('CATEGORIES;LANGUAGE=en:a,b', 'CATEGORIES:c', 'URL:https://example.org');
  expect(read(src)).toMatchObject({ tags: ['a','b','c'], url: 'https://example.org' });
  const notes = '  **bold**\n- [ ] x, y;  ';
  const out = edit(src, { tags: ['b','d'], url: undefined, notes });
  expect(out).toContain('CATEGORIES;LANGUAGE=en:b,d');
  expect(out).not.toContain('URL:');
  expect(read(out)).toMatchObject({ tags: ['b','d'], notes });
  expect(edit(out, { tags: [] })).not.toContain('CATEGORIES');
  expect(edit(fixture(), { tags: ['a','b'] })).toContain('CATEGORIES:a,b');
});

test('date bounds shift and removing both clears the rule', () => {
  const src = fixture('DTSTART;VALUE=DATE:20260110','DUE;VALUE=DATE:20260112','RRULE:FREQ=DAILY');
  expect(read(edit(src, { due: '2026-01-09' })).start).toBe('2026-01-07');
  expect(updateTask({ a: read(src) }, 'a', { start: '2026-01-15' }).a.due).toBe('2026-01-17');
  expect(edit(src, { start: undefined, due: undefined })).not.toContain('RRULE');
});

test.each(['DAILY','WEEKLY;INTERVAL=2','MONTHLY;INTERVAL=3','MONTHLY;INTERVAL=6','YEARLY',
  'WEEKLY;BYDAY=MO,TU,WE,TH,FR'])('preset %s', rule => {
  const task = read(fixture('RRULE:FREQ=' + rule));
  expect(task.recurrence?.kind).toBe('structured');
  const src = createTodoIcs({ ...task, recurrence: { ...task.recurrence!, raw: undefined } as Task['recurrence'] }, now);
  expect(src).toContain('RRULE:FREQ=' + rule);
  expect(read(src).start).toBe(now.toISOString());
});

test('monthly skips February, resets progress and completes children', () => {
  const src = fixture('DTSTART;VALUE=DATE:20260130','DUE;VALUE=DATE:20260131',
    'RRULE:FREQ=MONTHLY;COUNT=2','STATUS:IN-PROCESS','PERCENT-COMPLETE:45');
  const a = read(src);
  const result = setCompleted({ a, b: { ...read(fixture()), uid: 'b', parentUid: 'a' } }, 'a', true, now.toISOString());
  expect(result.b.completed).toBe(true);
  expect(result.a).toMatchObject({ completed: false, due: '2026-03-31', start: '2026-03-30' });
  const out = updateTodoIcs(src, a, result.a, now).ics;
  expect(out).not.toMatch(/STATUS|PERCENT-COMPLETE|COMPLETED|RECURRENCE-ID/);
  expect(out).toContain('COUNT=1');
  expect(setCompleted({ a: read(out) }, 'a', true, now.toISOString()).a.completed).toBe(true);
});

test('weekdays preserve local time across March DST and stop at inclusive UNTIL', () => {
  const a = read(fixture('DTSTART:20260306T090000','RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20260310T035959Z'));
  const next = setCompleted({ a }, 'a', true, now.toISOString()).a;
  expect(next.start).toBe('2026-03-09T13:00:00.000Z');
  expect(setCompleted({ a: next }, 'a', true, now.toISOString()).a.completed).toBe(true);
});

test('custom raw survives unrelated edits', () => {
  const raw = 'FREQ=YEARLY;INTERVAL=1;BYDAY=2MO';
  const src = fixture('RRULE:' + raw);
  expect(read(src).recurrence).toEqual({ kind: 'custom', raw });
  expect(edit(src, { title: 'new' })).toContain(raw);
});

test('IANA TZID without embedded definitions and timed span through DST', () => {
  const src = fixture('DTSTART;TZID=America/Chicago:20260306T080000',
    'DUE;TZID=America/Chicago:20260306T090000', 'RRULE:FREQ=WEEKLY');
  const a = read(src);
  expect(a.due).toBe('2026-03-06T15:00:00.000Z');
  const next = setCompleted({ a }, 'a', true, now.toISOString()).a;
  const out = updateTodoIcs(src, a, next, now).ics;
  expect(out).not.toContain('TZID');
  expect(Date.parse(next.due!) - Date.parse(next.start!)).toBe(3600000);
  expect(new Date(next.due!).getHours()).toBe(new Date(a.due!).getHours());
});

test('exception alone is never treated as an editable master', () => {
  expect(parseTodo(fixture('RECURRENCE-ID;VALUE=DATE:20260101'))).toBeNull();
});

test('a structured edit supersedes stale raw and a manual move retains progress', () => {
  const src = fixture('RRULE:FREQ=DAILY', 'DUE;VALUE=DATE:20260101', 'PERCENT-COMPLETE:20');
  const recurrence = read(src).recurrence;
  if (recurrence?.kind !== 'structured') throw Error('missing daily rule');
  const out = edit(src, { recurrence: { ...recurrence, interval: 3 }, due: '2026-01-02' });
  expect(out).toContain('RRULE:FREQ=DAILY;INTERVAL=3');
  expect(out).toContain('PERCENT-COMPLETE:20');
});

test('off-pattern instance moves to first matching day and preserves exceptions', () => {
  const src = fixture('DUE;VALUE=DATE:20260104', 'RRULE:FREQ=WEEKLY;BYDAY=MO')
    .replace('END:VCALENDAR', 'BEGIN:VTODO\r\nUID:a\r\nRECURRENCE-ID;VALUE=DATE:20251229\r\nEND:VTODO\r\nEND:VCALENDAR');
  const a = read(src);
  const next = setCompleted({ a }, 'a', true, now.toISOString()).a;
  const out = updateTodoIcs(src, a, next, now).ics;
  expect(out).toContain('DUE;VALUE=DATE:20260105');
  expect(out.match(/RECURRENCE-ID/g)).toHaveLength(1);
});

test('exhausted UTC UNTIL completes normally and retains the original rule', () => {
  const src = fixture('DUE:20260104T120000Z', 'RRULE:FREQ=DAILY;UNTIL=20260104T120000Z');
  const a = read(src);
  const next = setCompleted({ a }, 'a', true, now.toISOString()).a;
  const out = updateTodoIcs(src, a, next, now).ics;
  expect(out).toContain('STATUS:COMPLETED');
  expect(out).toContain('PERCENT-COMPLETE:100');
  expect(out).toContain('COMPLETED:20260101T100000Z');
  expect(out).toContain('RRULE:FREQ=DAILY;UNTIL=20260104T120000Z');
});

test('new dates clamp to the edited endpoint, URL writes and last-date removal', () => {
  const src = fixture('DTSTART;VALUE=DATE:20260110','RRULE:FREQ=DAILY');
  const out = edit(src, { due: '2026-01-08', url: 'https://example.org/a' });
  expect(read(out)).toMatchObject({ start: '2026-01-08', url: 'https://example.org/a' });
  expect(edit(src, { start: undefined })).not.toContain('RRULE');
});

test('a calendar day toggle converts both dates in the model', () => {
  const a = read(fixture('DTSTART:20260101T090000', 'DUE:20260102T100000'));
  const day = updateTask({ a }, 'a', { due: '2026-01-02' }).a;
  expect(day.start).toBe('2026-01-01');
  const timed = updateTask({ a: day }, 'a', { due: new Date(2026,0,2).toISOString() }).a;
  expect(timed.start).toBe(new Date(2026,0,1).toISOString());
});


test('onDate writes the local end of day for timed series and DATE for all-day', () => {
  const recurrence: Task['recurrence'] = {
    kind: 'structured', frequency: 'daily', interval: 1, end: { kind: 'onDate', date: '2026-03-08' },
  };
  const out = edit(fixture('DUE:20260307T120000Z'), { recurrence });
  expect(out).toContain('UNTIL=20260309T035959Z');
  expect(read(out).recurrence).toMatchObject(recurrence);
  expect(edit(fixture('DUE;VALUE=DATE:20260307'), { recurrence })).toContain('UNTIL=20260308\r\n');
});

test.each(['090000', '000000'])('DATE UNTIL excludes timed occurrences from midnight (%s)', time => {
  const a = read(fixture('DTSTART:20260306T' + time,'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20260309'));
  expect(setCompleted({ a }, 'a', true, now.toISOString()).a.completed).toBe(true);
});

test.each(['BYDAY=MO', 'FREQ=HOURLY'])('unusable rule %s completes normally', rule => {
  const a = read(fixture('DUE;VALUE=DATE:20260105', 'RRULE:' + rule));
  expect(setCompleted({ a }, 'a', true, now.toISOString()).a.completed).toBe(true);
});

test('completing a parent advances its weekly child and closes a plain grandchild', () => {
  const a = read(fixture());
  const b = { ...read(fixture('DUE;VALUE=DATE:20260105','RRULE:FREQ=WEEKLY')), uid: 'b', parentUid: 'a' };
  const c = { ...a, uid: 'c', parentUid: 'b' };
  const result = setCompleted({ a, b, c }, 'a', true, now.toISOString());
  expect(result.b).toMatchObject({ completed: false, due: '2026-01-12' });
  expect(result.a.completed && result.c.completed).toBe(true);
});

test('mixed endpoints shift seven calendar days over a 167-hour week', () => {
  const a = read(fixture('DTSTART;VALUE=DATE:20260306','DUE:20260306T150000Z','RRULE:FREQ=WEEKLY'));
  expect(setCompleted({ a }, 'a', true, now.toISOString()).a)
    .toMatchObject({ start: '2026-03-13', due: '2026-03-13T14:00:00.000Z' });
});

test('empty categories produce no badge', () => {
  expect(read(fixture('CATEGORIES:')).tags).toEqual([]);
});

test('IANA midnight resolves to the same calendar day in Chicago', () => {
  expect(read(fixture('DUE;TZID=America/Chicago:20260306T000000')).due).toBe('2026-03-06T06:00:00.000Z');
});
