import { createTodoIcs, parseTodo, updateTodoIcs, setCompleted, updateTask, type Task } from '..';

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
  'WEEKLY;BYDAY=MO,TU,WE,TH,FR','DAILY;UNTIL=20260131'])('preset %s', rule => {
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
  const a = read(fixture('DTSTART:20260306T090000','RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20260309'));
  const next = setCompleted({ a }, 'a', true, now.toISOString()).a;
  expect(next.start).toBe(new Date(2026,2,9,9).toISOString());
  expect(setCompleted({ a: next }, 'a', true, now.toISOString()).a.completed).toBe(true);
});

test('custom raw survives unrelated edits', () => {
  const raw = 'FREQ=YEARLY;INTERVAL=1;BYDAY=2MO';
  const src = fixture('RRULE:' + raw);
  expect(read(src).recurrence).toEqual({ kind: 'custom', raw });
  expect(edit(src, { title: 'new' })).toContain(raw);
});
