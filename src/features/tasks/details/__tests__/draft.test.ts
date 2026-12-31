import { parseTodo, updateTodoIcs } from '../../../../model';
import type { Task, TaskMap } from '../../../../model';
import { parseRule, ruleValue } from '../../../../model/recurrence';
import { addTag } from '../../../../model/tags';
import { applyDraft, draftFromTask, isDraftDirty, tagOptions, type TaskDraft } from '../draft';
import { todoIcs } from '../../../../data/__tests__/helpers/caldav';

const base = (over: Partial<Task> = {}): Task =>
  ({ uid: 'a', title: 'Pay rent', completed: false, tags: [], sortOrder: 1024, ...over });
const NOW = '2026-12-16T12:00:00.000Z';

describe('draftFromTask / applyDraft', () => {
  it('round trips without changes', () => {
    const t = base({ notes: 'n', url: 'https://x.test', due: '2026-12-20', tags: ['a'] });
    const tasks: TaskMap = { a: t };
    expect(applyDraft(tasks, 'a', draftFromTask(t), NOW)['a']).toEqual(t);
  });

  it('writes title, notes, url, due and tags in one patch', () => {
    const tasks: TaskMap = { a: base() };
    const draft: TaskDraft = { ...draftFromTask(tasks.a), title: 'Pay rent now', notes: 'Soon', url: 'https://x.test', due: '2026-12-24', tags: ['home'] };
    expect(applyDraft(tasks, 'a', draft, NOW)['a']).toMatchObject({
      title: 'Pay rent now', notes: 'Soon', url: 'https://x.test', due: '2026-12-24', tags: ['home'],
    });
  });

  it('empty notes and url are removed, the title is trimmed and never blank', () => {
    const tasks: TaskMap = { a: base({ notes: 'x', url: 'https://x.test' }) };
    const out = applyDraft(tasks, 'a', { ...draftFromTask(tasks.a), notes: '  ', url: ' ', title: '  New  ' }, NOW)['a'];
    expect(out.notes).toBeUndefined();
    expect(out.url).toBeUndefined();
    expect(out.title).toBe('New');
    expect(applyDraft(tasks, 'a', { ...draftFromTask(tasks.a), title: '   ' }, NOW)['a'].title).toBe('Pay rent');
  });

  it('clearing the date clears the repeat', () => {
    const tasks: TaskMap = { a: base({ due: '2026-12-20', recurrence: parseRule('FREQ=DAILY') }) };
    const out = applyDraft(tasks, 'a', { ...draftFromTask(tasks.a), due: undefined, recurrence: parseRule('FREQ=DAILY') }, NOW)['a'];
    expect(out.due).toBeUndefined();
    expect(out.recurrence).toBeUndefined();
  });

  it('keeps an untouched raw rule the UI cannot express', () => {
    const raw = 'FREQ=MONTHLY;BYHOUR=9';
    const tasks: TaskMap = { a: base({ due: '2026-12-20', recurrence: parseRule(raw) }) };
    const out = applyDraft(tasks, 'a', { ...draftFromTask(tasks.a), title: 'x' }, NOW)['a'];
    expect(ruleValue(out)).toBe(raw);
  });

  it('time toggle re-canonicalises the end date (D1 carry-over)', () => {
    const tasks: TaskMap = { a: base({ due: '2026-12-20', recurrence: parseRule('FREQ=DAILY;UNTIL=20261231') }) };
    const due = '2026-12-20T09:00:00.000Z';
    const out = applyDraft(tasks, 'a', { ...draftFromTask(tasks.a), due }, NOW)['a'];
    const expected = new Date('2026-12-31T23:59:59').toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    expect(ruleValue(out)).toBe('FREQ=DAILY;UNTIL=' + expected);
  });

  it('does not touch other tasks (same identity)', () => {
    const other = base({ uid: 'b' });
    const tasks: TaskMap = { a: base(), b: other };
    expect(applyDraft(tasks, 'a', { ...draftFromTask(tasks.a), title: 'z' }, NOW)['b']).toBe(other);
  });

  it('returns the same map when nothing changed', () => {
    const tasks: TaskMap = { a: base() };
    expect(applyDraft(tasks, 'a', draftFromTask(tasks.a), NOW)).toBe(tasks);
  });

  it('adds new subtasks under the task, after the existing children', () => {
    const tasks: TaskMap = { a: base(), c: base({ uid: 'c', parentUid: 'a', sortOrder: 1024 }) };
    const out = applyDraft(tasks, 'a', { ...draftFromTask(tasks.a), newSubtasks: ['One', ' ', 'Two'] }, NOW);
    const added = Object.values(out).filter((t) => t.parentUid === 'a' && t.uid !== 'c');
    expect(added.map((t) => t.title)).toEqual(['One', 'Two']);
    expect(added[0].sortOrder).toBeGreaterThan(1024);
    expect(added[1].sortOrder).toBeGreaterThan(added[0].sortOrder);
  });

  it('adds the text still in Add Subtask last, unless it is blank', () => {
    const tasks: TaskMap = { a: base() };
    const titles = (typedSubtask: string) => {
      const out = applyDraft(tasks, 'a', { ...draftFromTask(tasks.a), newSubtasks: ['a'], typedSubtask }, NOW);
      return Object.values(out).filter((t) => t.parentUid === 'a')
        .sort((x, y) => x.sortOrder - y.sortOrder).map((t) => t.title);
    };
    expect(titles(' milk ')).toEqual(['a', 'milk']);
    expect(titles('  ')).toEqual(['a']);
    expect(applyDraft(tasks, 'a', { ...draftFromTask(tasks.a), typedSubtask: ' ' }, NOW)).toBe(tasks);
  });
});

describe('isDraftDirty', () => {
  const t = base({ notes: 'n', url: 'https://x.test', due: '2026-12-20', recurrence: parseRule('FREQ=DAILY'), tags: ['a'] });
  const opened = draftFromTask(t);

  it('is clean when opened and after edits that put every field back', () => {
    expect(isDraftDirty(opened)).toBe(false);
    expect(isDraftDirty({ ...opened, title: 'Pay rent', tags: ['a'] })).toBe(false);
  });

  it('ignores blank new subtasks, which Done does not create', () => {
    expect(isDraftDirty({ ...opened, newSubtasks: [' ', ''] })).toBe(false);
  });

  it('counts text in Add Subtask, unless it is blank', () => {
    expect(isDraftDirty({ ...opened, typedSubtask: 'milk' })).toBe(true);
    expect(isDraftDirty({ ...opened, typedSubtask: '  ' })).toBe(false);
  });

  it('is dirty after any field changes or a subtask is added', () => {
    for (const change of [
      { title: 'x' }, { notes: '' }, { url: 'https://y.test' }, { due: undefined }, { due: '2026-12-21' },
      { recurrence: undefined }, { tags: [] }, { tags: ['b'] }, { newSubtasks: ['Sub'] },
    ] satisfies Partial<TaskDraft>[]) {
      expect(isDraftDirty({ ...opened, ...change })).toBe(true);
    }
  });
});

describe('tags', () => {
  const known = [
    { tag: 'home', count: 1 }, { tag: 'work', count: 5 }, { tag: 'homework', count: 2 },
    { tag: 'Ärger', count: 0 }, { tag: 'garden', count: 3 }, { tag: 'misc', count: 4 },
  ];
  it('tagOptions empty query shows recent then most used, max 5', () => {
    expect(tagOptions({ known, recent: [], applied: [], typed: '' }))
      .toEqual(['work', 'misc', 'garden', 'homework', 'home']);
    expect(tagOptions({ known, recent: ['Ärger', 'Home', 'new'], applied: [], typed: ' ' }))
      .toEqual(['Ärger', 'Home', 'new', 'work', 'misc']);
    expect(tagOptions({ known, recent: ['home'], applied: [], typed: '', limit: 2 })).toEqual(['home', 'work']);
  });
  it('tagOptions excludes applied', () => {
    expect(tagOptions({ known, recent: ['misc', 'garden'], applied: ['Misc', 'work'], typed: '' }))
      .toEqual(['garden', 'homework', 'home', 'Ärger']);
    expect(tagOptions({ known, recent: [], applied: ['home'], typed: 'hom' })).toEqual(['homework']);
  });
  it('tagOptions filters by substring ignoring case and diacritics', () => {
    expect(tagOptions({ known, recent: ['garden'], applied: [], typed: 'R' }))
      .toEqual(['garden', 'work', 'homework', 'Ärger']);
    expect(tagOptions({ known, recent: [], applied: [], typed: '#ARG' })).toEqual(['Ärger']);
    expect(tagOptions({ known, recent: ['homework'], applied: [], typed: 'work' })).toEqual(['homework', 'work']);
    expect(tagOptions({ known, recent: [], applied: [], typed: 'xyz' })).toEqual([]);
  });
});


test.each([
  ['FREQ=MONTHLY;BYHOUR=9', {}, 'FREQ=MONTHLY;BYHOUR=9'],
  ['FREQ=DAILY;UNTIL=20261231', { due: NOW }, 'FREQ=DAILY;UNTIL=' +
    new Date('2026-12-31T23:59:59').toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')],
] as const)('DTSTART-only round trip %s', (rule, change, expected) => {
  const src = todoIcs({ UID: 'a', 'DTSTART;VALUE=DATE': '20260101', RRULE: rule });
  const a = parseTodo(src)!.task;
  const next = applyDraft({ a }, 'a', { ...draftFromTask(a), title: 'Edited', ...change }, NOW);
  expect(updateTodoIcs(src, a, next.a, new Date(NOW)).ics).toContain('RRULE:' + expected);
});

test('Date off removes DUE and RRULE but preserves DTSTART', () => {
  const src = todoIcs({
    UID: 'a', 'DTSTART;VALUE=DATE': '20261210', 'DUE;VALUE=DATE': '20261216', RRULE: 'FREQ=DAILY',
  });
  const a = parseTodo(src)!.task;
  const next = applyDraft({ a }, 'a', { ...draftFromTask(a), due: undefined }, NOW);
  expect(next.a.recurrence).toBeUndefined();
  const { ics } = updateTodoIcs(src, a, next.a, new Date(NOW));
  expect(ics).toContain('DTSTART;VALUE=DATE:20261210');
  expect(ics).not.toMatch(/^(DUE|RRULE)[:;]/m);
});

test('existing categories retain punctuation and accents distinguish tag identities', () => {
  expect(addTag(['Cafe'], 'Café')).toEqual(['Cafe','Café']);
  expect(addTag([], 'Client, Inc', true)).toEqual(['Client, Inc']);
  expect(tagOptions({ known: [{ tag: 'Café', count: 1 }], recent: [], applied: ['Cafe'], typed: '' })).toEqual(['Café']);
});

test('turning a new date on then off discards a newly staged rule', () => {
  const a = base();
  const draft = { ...draftFromTask(a), recurrence: parseRule('FREQ=DAILY'), due: undefined };
  expect(applyDraft({ a }, 'a', draft, NOW)).toEqual({ a });
});
