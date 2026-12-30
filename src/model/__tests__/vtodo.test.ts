import ICAL from 'ical.js';
import { existsSync } from 'fs';
import { join } from 'path';

import type { Task } from '../types';
import { createTodoIcs, hasOnlyTitleAndPlace, parseTodo, updateTodoIcs, withUid } from '../vtodo';
import { changedNames, loadFixtures, semanticDiff } from './icsDiff';

const NOW = new Date('2026-12-15T12:00:00Z');
const STAMPS = ['DTSTAMP', 'LAST-MODIFIED'];

const SYNTHETIC = join(__dirname, 'fixtures', 'synthetic');
// Raw resources downloaded from the "Spike Test" list after creating tasks in the Nextcloud Tasks
// web app (scripts/nc-fixtures.ts). Absent until that has run.
const NEXTCLOUD = join(__dirname, 'fixtures', 'nextcloud');
const fixtureSets = [
  { label: 'synthetic', dir: SYNTHETIC },
  ...(existsSync(NEXTCLOUD) ? [{ label: 'nextcloud', dir: NEXTCLOUD }] : []),
];
const allFixtures = fixtureSets.flatMap(({ label, dir }) =>
  loadFixtures(dir).map((f) => ({ ...f, label: `${label}/${f.name}` }))
);

function fixture(name: string): string {
  const f = loadFixtures(SYNTHETIC).find((x) => x.name === name);
  if (!f) throw new Error(`missing fixture ${name}`);
  return f.ics;
}

function edit(ics: string, patch: Partial<Task>) {
  const base = parseTodo(ics)!.task;
  return updateTodoIcs(ics, base, { ...base, ...patch }, NOW);
}

describe('parseTodo (synthetic Nextcloud-shaped fixtures)', () => {
  it('top-level task without X-APPLE-SORT-ORDER uses seconds from 2001-01-01 to CREATED', () => {
    const { task, recurring } = parseTodo(fixture('01-top-level-no-sort-order.ics'))!;
    expect(task).toEqual({
      uid: '9b3c2f4e-1111-4a5b-9c1d-000000000001',
      title: 'Plan weekend trip',
      createdAt: '2026-12-10T08:15:00.000Z', modifiedAt: '2026-12-10T08:15:00.000Z',
      tags: [],
      completed: false,
      sortOrder: (Date.UTC(2026, 11, 10, 8, 15) - Date.UTC(2001, 0, 1)) / 1000,
    });
    expect(recurring).toBe(false);
  });

  it('RELATED-TO without RELTYPE is the parent; SIBLING links are ignored', () => {
    const { task } = parseTodo(fixture('02-subtask-related-no-reltype.ics'))!;
    expect(task.parentUid).toBe('9b3c2f4e-1111-4a5b-9c1d-000000000001');
    expect(task.sortOrder).toBe(7);
  });

  it('reads notes and a TZID due date as UTC; PRIORITY is not part of the model', () => {
    const { task } = parseTodo(fixture('03-due-tz-priority-notes-alarm.ics'))!;
    expect(task.notes).toBe('Use the blue folder.\nReceipt is in the drawer.');
    expect(task.due).toBe('2026-12-18T16:00:00.000Z'); // 17:00 CET
    expect(task.tags).toEqual(['Home', 'Bills']);
    expect(task.start).toBe('2026-12-16T08:00:00.000Z');
    expect(task).not.toHaveProperty('priority');
  });

  it('recurring: parses the master, not the RECURRENCE-ID exception', () => {
    const { task, recurring } = parseTodo(fixture('04-recurring-with-exception.ics'))!;
    expect(recurring).toBe(true);
    expect(task.completed).toBe(false);
    expect(task.due).toBe('2026-12-22');
  });

  it('completed task with negative sort order', () => {
    const { task } = parseTodo(fixture('05-completed.ics'))!;
    expect(task.completed).toBe(true);
    expect(task.completedAt).toBe('2026-12-12T10:00:00.000Z');
    expect(task.sortOrder).toBe(-42);
  });

  it('STATUS:CANCELLED counts as completed (the web calls it "closed")', () => {
    const ics = fixture('01-top-level-no-sort-order.ics').replace(
      'SUMMARY:Plan weekend trip',
      'SUMMARY:Plan weekend trip\r\nSTATUS:CANCELLED'
    );
    expect(parseTodo(ics)!.task.completed).toBe(true);
  });
});

describe.each(allFixtures)('round trip: $label', ({ ics }) => {
  it('parse -> serialize without edits is semantically identical', () => {
    const reserialized = new ICAL.Component(ICAL.parse(ics)).toString();
    expect(semanticDiff(ics, reserialized)).toEqual([]);
  });

  it('updateTodoIcs with no model change returns the resource unchanged', () => {
    const base = parseTodo(ics)!.task;
    const out = updateTodoIcs(ics, base, { ...base }, NOW);
    expect(out.changed).toEqual([]);
    expect(out.ics).toBe(ics);
  });

  it('a title edit changes only SUMMARY (+ timestamps), nothing else anywhere', () => {
    const out = edit(ics, { title: 'Renamed ✓ with, comma; and "quotes"' });
    expect(out.changed).toEqual(['SUMMARY']);
    expect(changedNames(ics, out.ics)).toEqual(['DTSTAMP', 'LAST-MODIFIED', 'SUMMARY']);
    expect(parseTodo(out.ics)!.task.title).toBe('Renamed ✓ with, comma; and "quotes"');
  });

  it('a sort-order edit changes only X-APPLE-SORT-ORDER (+ timestamps)', () => {
    const out = edit(ics, { sortOrder: 123456 });
    expect(changedNames(ics, out.ics)).toEqual(['DTSTAMP', 'LAST-MODIFIED', 'X-APPLE-SORT-ORDER']);
    expect(parseTodo(out.ics)!.task.sortOrder).toBe(123456);
  });

  it('a reparent changes only RELATED-TO (+ timestamps)', () => {
    const out = edit(ics, { parentUid: 'new-parent-uid' });
    expect(changedNames(ics, out.ics)).toEqual(['DTSTAMP', 'LAST-MODIFIED', 'RELATED-TO']);
    expect(parseTodo(out.ics)!.task.parentUid).toBe('new-parent-uid');
  });

  it('toggling completion changes only the completion properties (+ timestamps)', () => {
    const base = parseTodo(ics)!.task;
    const out = edit(ics, { completed: !base.completed, completedAt: base.completed ? undefined : NOW.toISOString() });
    const allowed = ['COMPLETED', 'PERCENT-COMPLETE', 'STATUS', ...STAMPS];
    for (const name of changedNames(ics, out.ics)) expect(allowed).toContain(name);
    expect(parseTodo(out.ics)!.task.completed).toBe(!base.completed);
  });
});

describe('updateTodoIcs: write rules', () => {
  it('reparent keeps RELTYPE=SIBLING links and the parent link stays RELTYPE-less', () => {
    const ics = fixture('02-subtask-related-no-reltype.ics');
    const out = edit(ics, { parentUid: 'p2' });
    const todo = new ICAL.Component(ICAL.parse(out.ics)).getFirstSubcomponent('vtodo')!;
    const rel = todo.getAllProperties('related-to').map((p) => [p.getFirstParameter('reltype') ?? null, p.getFirstValue()]);
    expect(rel).toEqual([[null, 'p2'], ['SIBLING', 'some-other-uid']]);
  });

  it('outdent to top level removes only the parent link', () => {
    const ics = fixture('02-subtask-related-no-reltype.ics');
    const out = edit(ics, { parentUid: undefined });
    expect(parseTodo(out.ics)!.task.parentUid).toBeUndefined();
    expect(out.ics).toContain('RELATED-TO;RELTYPE=SIBLING:some-other-uid');
  });

  it('a first parent link is written as RELTYPE=PARENT', () => {
    const out = edit(fixture('01-top-level-no-sort-order.ics'), { parentUid: 'p1' });
    expect(out.ics).toContain('RELATED-TO;RELTYPE=PARENT:p1');
  });

  it('completing writes COMPLETED + PERCENT-COMPLETE:100 + STATUS:COMPLETED, like the web', () => {
    const out = edit(fixture('01-top-level-no-sort-order.ics'), { completed: true, completedAt: NOW.toISOString() });
    expect(out.ics).toContain('COMPLETED:20261215T120000Z');
    expect(out.ics).toContain('PERCENT-COMPLETE:100');
    expect(out.ics).toContain('STATUS:COMPLETED');
  });

  it('un-completing removes COMPLETED and PERCENT-COMPLETE and sets NEEDS-ACTION, like the web', () => {
    const out = edit(fixture('05-completed.ics'), { completed: false, completedAt: undefined });
    expect(out.ics).not.toMatch(/^COMPLETED:/m);
    expect(out.ics).not.toContain('PERCENT-COMPLETE');
    expect(out.ics).toContain('STATUS:NEEDS-ACTION');
  });

  it('editing notes drops the stale X-ALT-DESC (as the web does) and keeps the VALARM', () => {
    const ics = fixture('03-due-tz-priority-notes-alarm.ics');
    const out = edit(ics, { notes: 'New note' });
    expect(changedNames(ics, out.ics)).toEqual(['DESCRIPTION', 'DTSTAMP', 'LAST-MODIFIED', 'X-ALT-DESC']);
    expect(out.ics).toContain('BEGIN:VALARM');
    expect(out.ics).toContain('TRIGGER;RELATED=END:-PT1H');
  });

  it('a due-date edit replaces the TZID property instead of keeping a stale TZID', () => {
    const out = edit(fixture('03-due-tz-priority-notes-alarm.ics'), { due: '2026-12-24' });
    expect(out.ics).toContain('DUE;VALUE=DATE:20261224');
    // The untouched DTSTART follows the due's value type (see dateTypes.test.ts), so it is no longer TZID.
    expect(out.ics).not.toContain('DTSTART;TZID=Europe/Berlin');
    expect(out.ics).toMatch(/DTSTART;VALUE=DATE:202612(15|16)/);
  });

  it('recurring: editing the title touches the master only, the exception stays identical', () => {
    const ics = fixture('04-recurring-with-exception.ics');
    const out = edit(ics, { title: 'Water all plants' });
    const changes = semanticDiff(ics, out.ics);
    expect(changes.every((c) => c.path === 'vcalendar/vtodo[0]')).toBe(true);
  });
});

describe('PRIORITY: not in the model, preserved on every write', () => {
  const ics = fixture('03-due-tz-priority-notes-alarm.ics'); // PRIORITY:5

  const keepsPriority = (out: { ics: string; changed: string[] }) => {
    expect(out.changed).not.toContain('PRIORITY');
    expect(changedNames(ics, out.ics)).not.toContain('PRIORITY');
    expect(out.ics).toMatch(/^PRIORITY:5\r?$/m);
  };

  it.each<[string, Partial<Task>]>([
    ['title', { title: 'Pay the bill' }],
    ['notes', { notes: 'Changed' }],
    ['completion', { completed: true, completedAt: NOW.toISOString() }],
    ['due', { due: '2026-12-24' }],
    ['parent', { parentUid: 'p9' }],
    ['sort order', { sortOrder: 99 }],
  ])('a %s edit keeps PRIORITY untouched', (_, patch) => {
    keepsPriority(edit(ics, patch));
  });

  it('a write from a task built by the app (no priority field) keeps PRIORITY', () => {
    const base = parseTodo(ics)!.task;
    const next: Task = {
      uid: base.uid,
      title: 'Pay the bill',
      notes: base.notes,
      due: base.due,
      tags: [],
      completed: base.completed,
      sortOrder: base.sortOrder,
    };
    keepsPriority(updateTodoIcs(ics, base, next, NOW));
  });

  it('a new resource has no PRIORITY', () => {
    const ics = createTodoIcs({ uid: 'n', title: 'New', tags: [], completed: false, sortOrder: 1024 }, NOW);
    expect(ics).not.toContain('PRIORITY');
  });
});

describe('createTodoIcs', () => {
  it('creates a resource that parses back to the same task', () => {
    const task: Task = {
      uid: 'new-1',
      parentUid: 'p1',
      title: 'Buy milk',
      notes: 'Oat',
      tags: [],
      completed: false,
      sortOrder: 2048,
      due: '2026-12-20',
    };
    const ics = createTodoIcs(task, NOW);
    expect(parseTodo(ics)!.task).toEqual({ ...task, createdAt: NOW.toISOString(), modifiedAt: NOW.toISOString() });
    expect(ics).toContain('RELATED-TO;RELTYPE=PARENT:p1');
    expect(ics).toContain('X-APPLE-SORT-ORDER:2048');
    expect(ics).toContain('CREATED:20261215T120000Z');
  });

  it("names the app in PRODID", () => {
    const ics = createTodoIcs({ uid: 'n', title: 'New', tags: [], completed: false, sortOrder: 1024 }, NOW);
    expect(ics).toMatch(/^PRODID:-\/\/Forgor\/\/Forgor for iOS\/\/EN\r?$/m);
  });
});

describe('withUid', () => {
  it('withUid replaces the UID of every VTODO (the master and its RRULE exceptions), not of an alarm', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Other client//EN',
      'BEGIN:VTODO',
      'UID:old-uid',
      'RECURRENCE-ID:20261216T090000Z',
      'SUMMARY:Exception',
      'END:VTODO',
      'BEGIN:VTODO',
      'UID:old-',
      ' uid',
      'SUMMARY:Master',
      'PRIORITY:1',
      'X-OTHER;FOO=bar:keep',
      'RRULE:FREQ=DAILY',
      'BEGIN:VALARM',
      'UID:alarm-uid',
      'ACTION:DISPLAY',
      'TRIGGER:-PT15M',
      'END:VALARM',
      'END:VTODO',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const out = withUid(ics, 'new-uid');
    expect(out).toBe(ics.replace('UID:old-uid\r\n', 'UID:new-uid\r\n').replace('UID:old-\r\n uid\r\n', 'UID:new-uid\r\n'));
    expect(out).toContain('UID:alarm-uid\r\n');
    expect(parseTodo(out)!.task.uid).toBe('new-uid');
  });

  it('gives an exception without a UID the new one too', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VTODO',
      'UID:a',
      'RRULE:FREQ=DAILY',
      'END:VTODO',
      'BEGIN:VTODO',
      'RECURRENCE-ID:20261216T090000Z',
      'END:VTODO',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    expect(withUid(ics, 'b')).toBe(ics.replace('UID:a', 'UID:b').replace('BEGIN:VTODO\r\nRECURRENCE-ID', 'BEGIN:VTODO\r\nUID:b\r\nRECURRENCE-ID'));
  });

  it('keeps LF line endings', () => {
    const ics = createTodoIcs({ uid: 'a', title: 'A', tags: [], completed: false, sortOrder: 1 }, NOW).replace(/\r\n/g, '\n');
    expect(withUid(ics, 'b')).toBe(ics.replace('\nUID:a\n', '\nUID:b\n'));
  });
});

describe('hasOnlyTitleAndPlace', () => {
  const made = createTodoIcs({ uid: 'a', title: 'Ca', tags: [], completed: false, sortOrder: 5, parentUid: 'p' });
  const plus = (line: string) => made.replace('END:VTODO', line + '\r\nEND:VTODO');
  test('what the app writes for a new row', () => expect(hasOnlyTitleAndPlace(made)).toBe(true));
  test.each(['STATUS:NEEDS-ACTION', 'PRIORITY:0', 'PERCENT-COMPLETE:0', 'SEQUENCE:2'])('and %s', line => {
    expect(hasOnlyTitleAndPlace(plus(line))).toBe(true);
  });
  test.each([
    'LOCATION:Office', 'DESCRIPTION:Notes', 'DUE;VALUE=DATE:20260601', 'PRIORITY:1', 'STATUS:IN-PROCESS', 'PERCENT-COMPLETE:50',
    'X-SOMETHING:1', 'RELATED-TO;RELTYPE=CHILD:b', 'BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT5M\r\nEND:VALARM',
  ])('not with %s', line => expect(hasOnlyTitleAndPlace(plus(line))).toBe(false));
  test('not what can\'t be read', () => expect(hasOnlyTitleAndPlace('nonsense')).toBe(false));
});
