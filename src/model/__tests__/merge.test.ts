import { applyTaskChoices, mergeScalarField, mergeSets, mergeTagSets, mergeTask, mergeTextField, sameFields, scalar3, withMine, type FieldConflict } from '../merge';
import { advance, advancedTo, type AdvancedTask } from '../recurrence';
import type { Recurrence } from '../types';
import { mk } from './helpers';

const weekly: Recurrence = { kind: 'structured', frequency: 'weekly', interval: 1, end: { kind: 'never' } };

describe('mergeTask', () => {
  it('#1 keeps changes to different fields from both sides without conflicts', () => {
    const base = mk('a', { title: 'buy milk', notes: 'old' });
    const mine = { ...base, title: 'buy oat milk' };
    const cloud = { ...base, notes: 'new' };
    const r = mergeTask(base, mine, cloud);
    expect(r.conflicts).toEqual([]);
    expect(r.value).toMatchObject({ title: 'buy oat milk', notes: 'new' });
  });

  it('#2 treats the same instant in another spelling as equal', () => {
    const base = mk('a', { due: '2026-02-01T09:00:00Z' });
    const mine = { ...base, due: '2026-03-01T09:00:00Z' };
    const cloud = { ...base, due: '2026-03-01T09:00:00.000Z' };
    const r = mergeTask(base, mine, cloud);
    expect(r.conflicts).toEqual([]);
    expect(Date.parse(r.value.due!)).toBe(Date.parse('2026-03-01T09:00:00Z'));
  });

  it('#2 treats an offset spelling of the same instant as equal', () => {
    const base = mk('a', { due: '2026-02-01T09:00:00Z' });
    const r = mergeTask(base, { ...base, due: '2026-03-01T09:00:00Z' }, { ...base, due: '2026-03-01T10:00:00+01:00' });
    expect(r.conflicts).toEqual([]);
  });

  it('#2 a date-only due equals only the same date string', () => {
    const base = mk('a');
    expect(mergeTask(base, { ...base, due: '2026-03-01' }, { ...base, due: '2026-03-01' }).conflicts).toEqual([]);
    const r = mergeTask(base, { ...base, due: '2026-03-01' }, { ...base, due: '2026-03-01T00:00:00Z' });
    expect(r.conflicts.map(c => c.field)).toEqual(['schedule']);
  });

  it('#2 compares structured rules by their fields, not raw; custom rules by raw', () => {
    const base = mk('a', { due: '2026-03-01' });
    const mine = { ...base, recurrence: { ...weekly, raw: 'FREQ=WEEKLY' } };
    const cloud = { ...base, recurrence: { ...weekly, raw: 'FREQ=WEEKLY;INTERVAL=1' } };
    expect(mergeTask(base, mine, cloud).conflicts).toEqual([]);
    const custom = mergeTask(
      base,
      { ...base, recurrence: { kind: 'custom', raw: 'FREQ=WEEKLY;BYSETPOS=1' } },
      { ...base, recurrence: { kind: 'custom', raw: 'FREQ=WEEKLY;BYSETPOS=2' } },
    );
    expect(custom.conflicts.map(c => c.field)).toEqual(['schedule']);
  });

  it('#3 merges non-overlapping title words and conflicts on overlapping ones', () => {
    const base = mk('a', { title: 'buy milk' });
    const clean = mergeTask(base, { ...base, title: 'buy oat milk' }, { ...base, title: 'buy milk today' });
    expect(clean.conflicts).toEqual([]);
    expect(clean.value.title).toBe('buy oat milk today');

    const b = mk('a', { title: 'a b c' });
    const r = mergeTask(b, { ...b, title: 'a X c' }, { ...b, title: 'a Y c' });
    expect(r.value.title).toBe('a X c');
    expect(r.conflicts).toEqual([
      {
        field: 'title', label: 'Title', type: 'text', unit: 'words', base: 'a b c', mine: 'a X c', cloud: 'a Y c',
        hunks: [
          { kind: 'ok', text: 'a ' },
          { kind: 'conflict', base: 'b', mine: 'X', cloud: 'Y' },
          { kind: 'ok', text: ' c' },
        ],
      },
    ]);
  });

  it('#4 merges non-overlapping note lines and conflicts on overlapping ones', () => {
    const base = mk('a', { notes: '1\n2\n3\n' });
    const clean = mergeTask(base, { ...base, notes: 'one\n2\n3\n' }, { ...base, notes: '1\n2\nthree\n' });
    expect(clean.conflicts).toEqual([]);
    expect(clean.value.notes).toBe('one\n2\nthree\n');

    const r = mergeTask(base, { ...base, notes: '1\n3\n' }, { ...base, notes: '1\n two\n3\n' });
    expect(r.value.notes).toBe('1\n3\n');
    expect(r.conflicts).toEqual([
      {
        field: 'notes', label: 'Notes', type: 'text', unit: 'lines', base: '1\n2\n3\n', mine: '1\n3\n', cloud: '1\n two\n3\n',
        hunks: [
          { kind: 'ok', text: '1\n' },
          { kind: 'conflict', base: '2\n', mine: '', cloud: ' two\n' },
          { kind: 'ok', text: '3\n' },
        ],
      },
    ]);
  });

  it('#4 treats missing notes as empty', () => {
    const base = mk('a');
    const r = mergeTask(base, { ...base, notes: '' }, { ...base, notes: 'added' });
    expect(r.conflicts).toEqual([]);
    expect(r.value.notes).toBe('added');
  });

  it('#5 conflicts on the schedule unit when both change it differently', () => {
    const base = mk('a', { due: '2026-03-01' });
    const mine = { ...base, due: '2026-03-02' };
    const cloud = { ...base, due: '2026-03-03', recurrence: weekly };
    const r = mergeTask(base, mine, cloud);
    expect(r.value.due).toBe('2026-03-02');
    expect(r.value.recurrence).toBeUndefined();
    expect(r.conflicts).toEqual([
      {
        field: 'schedule', label: 'Date and Repeat', type: 'scalar',
        base: { due: '2026-03-01', start: undefined, recurrence: undefined },
        mine: { due: '2026-03-02', start: undefined, recurrence: undefined },
        cloud: { due: '2026-03-03', start: undefined, recurrence: weekly },
      },
    ]);
  });

  it('#5 takes a one-sided schedule change whole', () => {
    const base = mk('a', { due: '2026-03-01', start: '2026-02-28' });
    const cloud = { ...base, due: '2026-03-05', start: undefined, recurrence: weekly };
    const r = mergeTask(base, { ...base, title: 'renamed' }, cloud);
    expect(r.conflicts).toEqual([]);
    expect(r.value).toMatchObject({ title: 'renamed', due: '2026-03-05', recurrence: weekly });
    expect(r.value.start).toBeUndefined();
  });

  it('#6 completion on one side wins; both completed keep the cloud completedAt', () => {
    const base = mk('a');
    const done = { ...base, completed: true, completedAt: '2026-03-01T10:00:00.000Z' };
    const one = mergeTask(base, done, base);
    expect(one.conflicts).toEqual([]);
    expect(one.value).toMatchObject({ completed: true, completedAt: '2026-03-01T10:00:00.000Z' });

    const both = mergeTask(base, done, { ...base, completed: true, completedAt: '2026-03-02T08:00:00.000Z' });
    expect(both.conflicts).toEqual([]);
    expect(both.value.completedAt).toBe('2026-03-02T08:00:00.000Z');
  });

  it('#6 a reopen on one side wins and clears completedAt', () => {
    const base = mk('a', { completed: true, completedAt: '2026-03-01T10:00:00.000Z' });
    const r = mergeTask(base, base, { ...base, completed: false, completedAt: undefined });
    expect(r.conflicts).toEqual([]);
    expect(r.value.completed).toBe(false);
    expect(r.value.completedAt).toBeUndefined();
  });

  it('#7 both sides advancing the same occurrence merge without conflict', () => {
    const base = mk('a', { due: '2026-03-02', recurrence: weekly });
    const mine = advance(base)!;
    expect(mine.due).toBe('2026-03-09');
    const cloud = { ...base, due: '2026-03-09' };
    const r = mergeTask(base, mine, cloud);
    expect(r.conflicts).toEqual([]);
    expect(r.value).toMatchObject({ due: '2026-03-09', completed: false });
  });

  it('#7 keeps mine advancement intent when the cloud left the schedule alone', () => {
    const base = mk('a', { due: '2026-03-02', recurrence: weekly });
    const mine = advance(base)!;
    const r = mergeTask(base, mine, { ...base, title: 'cloud title' });
    expect(r.conflicts).toEqual([]);
    expect(r.value).toMatchObject({ title: 'cloud title', due: '2026-03-09' });
    expect((r.value as AdvancedTask)[advancedTo]).toBe('2026-03-09');
  });

  it('#7 mine advancing against a plain cloud completion keeps the advanced open task', () => {
    const base = mk('a', { due: '2026-03-02', recurrence: weekly });
    const mine = advance(base)!;
    const cloud = { ...base, completed: true, completedAt: '2026-03-02T10:00:00.000Z' };
    const r = mergeTask(base, mine, cloud);
    expect(r.conflicts).toEqual([]);
    expect(r.value).toMatchObject({ completed: false, due: '2026-03-09' });
    expect(r.value.completedAt).toBeUndefined();
  });

  it('#7 a cloud advance against a plain local completion keeps the cloud advanced open task', () => {
    const base = mk('a', { due: '2026-03-02', recurrence: weekly });
    const mine = { ...base, completed: true, completedAt: '2026-03-02T10:00:00.000Z' };
    const cloud = { ...base, due: '2026-03-09' };
    const r = mergeTask(base, mine, cloud);
    expect(r.conflicts).toEqual([]);
    expect(r.value).toMatchObject({ completed: false, due: '2026-03-09' });
    expect(r.value.completedAt).toBeUndefined();
  });

  it('a manual date move against a plain cloud completion keeps the completion', () => {
    const base = mk('a', { due: '2026-03-02', recurrence: weekly });
    const mine = { ...base, due: '2026-03-04' };
    const cloud = { ...base, completed: true, completedAt: '2026-03-02T10:00:00.000Z' };
    expect(mergeTask(base, mine, cloud).value).toMatchObject({ completed: true, due: '2026-03-04' });
  });

  describe('the advance guard: only an advance to the next occurrence counts as the same completion', () => {
    const cloudDone = (base: ReturnType<typeof mk>) => ({ ...base, completed: true, completedAt: '2026-03-02T10:00:00.000Z' });

    it('a custom rule ical.js reads advances like any other: moving to its next occurrence is the same completion', () => {
      const base = mk('a', { due: '2026-03-02', recurrence: { kind: 'custom', raw: 'FREQ=WEEKLY;BYSETPOS=1' } });
      expect(advance(base)?.due).toBe('2026-03-09');
      const r = mergeTask(base, { ...base, due: '2026-03-09' }, cloudDone(base));
      expect(r.conflicts).toEqual([]);
      expect(r.value).toMatchObject({ completed: false, due: '2026-03-09' });
    });

    it('a rule that can’t be read never advances: a date move against a cloud completion keeps the completion', () => {
      const base = mk('a', { due: '2026-03-02', recurrence: { kind: 'custom', raw: 'FREQ=SOMETIMES' } });
      expect(advance(base)).toBeUndefined();
      const r = mergeTask(base, { ...base, due: '2026-03-09' }, cloudDone(base));
      expect(r.conflicts).toEqual([]);
      expect(r.value).toMatchObject({ completed: true, due: '2026-03-09' });
    });

    it('an exhausted rule has no next occurrence: a date move against a cloud completion keeps the completion', () => {
      const once: Recurrence = { kind: 'structured', frequency: 'weekly', interval: 1, end: { kind: 'after', count: 1 } };
      const base = mk('a', { due: '2026-03-02', recurrence: once });
      expect(advance(base)).toBeUndefined();
      const r = mergeTask(base, { ...base, due: '2026-03-09' }, cloudDone(base));
      expect(r.conflicts).toEqual([]);
      expect(r.value).toMatchObject({ completed: true, due: '2026-03-09' });
    });

    it('a task that does not repeat: a date move against a cloud completion keeps the completion', () => {
      const base = mk('a', { due: '2026-03-02' });
      const r = mergeTask(base, { ...base, due: '2026-03-09' }, cloudDone(base));
      expect(r.conflicts).toEqual([]);
      expect(r.value).toMatchObject({ completed: true, due: '2026-03-09' });
    });

    it('the cloud moving a task that does not repeat against a local completion keeps the completion', () => {
      const base = mk('a', { due: '2026-03-02' });
      const r = mergeTask(base, cloudDone(base), { ...base, due: '2026-03-09' });
      expect(r.conflicts).toEqual([]);
      expect(r.value).toMatchObject({ completed: true, due: '2026-03-09' });
    });
  });

  it('#8 recurring completion against a rule change conflicts on the schedule', () => {
    const base = mk('a', { due: '2026-03-02', recurrence: weekly });
    const mine = advance(base)!;
    const cloud = { ...base, recurrence: { ...weekly, interval: 2 } };
    expect(mergeTask(base, mine, cloud).conflicts.map(c => c.field)).toEqual(['schedule']);
  });

  it('#9 merges tags as sets, cloud first, local additions appended', () => {
    const base = mk('a', { tags: ['a', 'b'] });
    const r = mergeTask(base, { ...base, tags: ['a', 'b', 'c'] }, { ...base, tags: ['b', 'D'] });
    expect(r.conflicts).toEqual([]);
    expect(r.value.tags).toEqual(['b', 'D', 'c']);
  });

  it('#10 conflicts on the URL', () => {
    const base = mk('a', { url: 'https://example.com/a' });
    const r = mergeTask(base, { ...base, url: 'https://example.com/m' }, { ...base, url: 'https://example.com/c' });
    expect(r.value.url).toBe('https://example.com/m');
    expect(r.conflicts).toEqual([
      {
        field: 'url', label: 'URL', type: 'scalar',
        base: 'https://example.com/a', mine: 'https://example.com/m', cloud: 'https://example.com/c',
      },
    ]);
  });

  it('#11 conflicts on the parent', () => {
    const base = mk('a', { parentUid: 'p' });
    const r = mergeTask(base, { ...base, parentUid: 'm' }, { ...base, parentUid: undefined });
    expect(r.value.parentUid).toBe('m');
    expect(r.conflicts).toEqual([
      { field: 'parentUid', label: 'Parent', type: 'scalar', base: 'p', mine: 'm', cloud: undefined },
    ]);
  });

  it('#12 sortOrder: mine wins when changed, else the cloud', () => {
    const base = mk('a', { sortOrder: 10 });
    expect(mergeTask(base, { ...base, sortOrder: 20 }, { ...base, sortOrder: 30 }).value.sortOrder).toBe(20);
    expect(mergeTask(base, base, { ...base, sortOrder: 30 }).value.sortOrder).toBe(30);
    expect(mergeTask(base, { ...base, sortOrder: 20 }, { ...base, sortOrder: 30 }).conflicts).toEqual([]);
  });

  it('#13 stamps come from the cloud', () => {
    const base = mk('a', { createdAt: '2026-01-01T00:00:00Z', modifiedAt: '2026-01-02T00:00:00Z' });
    const mine = { ...base, title: 'mine', modifiedAt: '2026-01-03T00:00:00Z' };
    const cloud = { ...base, createdAt: '2026-01-01T00:00:01Z', modifiedAt: '2026-01-04T00:00:00Z' };
    const r = mergeTask(base, mine, cloud);
    expect(r.value).toMatchObject({ createdAt: '2026-01-01T00:00:01Z', modifiedAt: '2026-01-04T00:00:00Z' });
  });

  it('does not mutate its inputs', () => {
    const base = mk('a', { tags: ['x'] });
    const mine = { ...base, tags: ['x', 'y'] };
    const cloud = { ...base, title: 'c' };
    const frozen = JSON.stringify([base, mine, cloud]);
    mergeTask(base, mine, cloud);
    expect(JSON.stringify([base, mine, cloud])).toBe(frozen);
  });
});

describe('applyTaskChoices', () => {
  const base = mk('a', { title: 'a b c', due: '2026-03-01', url: 'https://example.com/a' });
  const mine = { ...base, title: 'a X c', due: '2026-03-02', url: 'https://example.com/m' };
  const cloud = { ...base, title: 'a Y c', due: '2026-03-03', start: '2026-03-01', recurrence: weekly, url: 'https://example.com/c' };
  const { value, conflicts } = mergeTask(base, mine, cloud);

  it('choosing cloud for schedule sets due, start and recurrence from the cloud', () => {
    const t = applyTaskChoices(value, conflicts, { schedule: 'cloud' });
    expect(t).toMatchObject({ due: '2026-03-03', start: '2026-03-01', recurrence: weekly });
    expect(t.title).toBe('a X c');
  });

  it('{ text } sets the title', () => {
    expect(applyTaskChoices(value, conflicts, { title: { text: 'a X Y c' } }).title).toBe('a X Y c');
  });

  it('mine and cloud choose that side; a missing choice leaves mine', () => {
    const t = applyTaskChoices(value, conflicts, { url: 'cloud', title: 'mine' });
    expect(t.url).toBe('https://example.com/c');
    expect(t.title).toBe('a X c');
    expect(t.due).toBe('2026-03-02');
  });

  it('a cloud choice of an absent value removes the field', () => {
    const b = mk('a', { parentUid: 'p', notes: 'x\n' });
    const r = mergeTask(b, { ...b, parentUid: 'm', notes: 'y\n' }, { ...b, parentUid: undefined, notes: undefined });
    const t = applyTaskChoices(r.value, r.conflicts, { parentUid: 'cloud', notes: 'cloud' });
    expect(t.parentUid).toBeUndefined();
    expect(t.notes).toBeUndefined();
  });

  it('ignores { text } for a scalar conflict', () => {
    const t = applyTaskChoices(value, conflicts, { url: { text: 'https://example.com/t' }, schedule: { text: 'x' } });
    expect(t).toEqual(value);
  });

  it('ignores choices for fields without a conflict', () => {
    const conflict: FieldConflict[] = [];
    expect(applyTaskChoices(value, conflict, { title: 'cloud' })).toEqual(value);
  });
});

describe('scalar3', () => {
  it('takes the changed side, equal sides, or flags a conflict keeping mine', () => {
    expect(scalar3(1, 1, 2)).toEqual({ value: 2, conflict: false });
    expect(scalar3(1, 2, 1)).toEqual({ value: 2, conflict: false });
    expect(scalar3(1, 2, 2)).toEqual({ value: 2, conflict: false });
    expect(scalar3(1, 2, 3)).toEqual({ value: 2, conflict: true });
    expect(scalar3('a', 'A', 'a', (x, y) => x.toLowerCase() === y.toLowerCase())).toEqual({ value: 'a', conflict: false });
  });
});

describe('mergeTagSets', () => {
  it('drops removals from either side, matching case-insensitively', () => {
    expect(mergeTagSets(['a', 'b'], ['A', 'b', 'c'], ['b', 'D'])).toEqual(['b', 'D', 'c']);
    expect(mergeTagSets(['a', 'b'], ['b'], ['a', 'b', 'e'])).toEqual(['b', 'e']);
  });
  it('does not duplicate a tag added on both sides', () => {
    expect(mergeTagSets([], ['Work'], ['work'])).toEqual(['work']);
  });
  it('takes a one-sided change exactly, spelling included', () => {
    expect(mergeTagSets(['work'], ['Work'], ['work'])).toEqual(['Work']);
    expect(mergeTagSets(['work'], ['work'], ['WORK', 'x'])).toEqual(['WORK', 'x']);
  });
});

describe('sameFields', () => {
  it('compares completedAt at second precision and missing notes as empty', () => {
    const a = mk('a', { completedAt: '2026-03-01T10:00:00.123Z' });
    expect(sameFields(a, { ...a, completedAt: '2026-03-01T10:00:00Z' })).toBe(true);
    expect(sameFields(a, { ...a, notes: '' })).toBe(true);
    expect(sameFields(a, { ...a, title: 'other' })).toBe(false);
  });
});

describe('shared field merges', () => {
  it('mergeSets merges any items by key; mergeTagSets is it with the tag key', () => {
    expect(mergeSets([1, 2], [1, 2, 3], [2, 4])).toEqual([2, 4, 3]);
    expect(mergeSets(['a'], ['a', 'B'], ['a', 'b'], (t) => t.toLowerCase())).toEqual(['a', 'b']);
  });

  it('mergeTextField and mergeScalarField record a conflict with the given field and label', () => {
    const conflicts: FieldConflict[] = [];
    expect(mergeTextField('description', 'Description', 'lines', 'a\n', 'b\n', 'c\n', conflicts)).toBe('b\n');
    expect(mergeScalarField('duedate', 'Due Date', 1, 2, 3, conflicts)).toBe(2);
    expect(conflicts.map((c) => [c.field, c.label, c.type])).toEqual([['description', 'Description', 'text'], ['duedate', 'Due Date', 'scalar']]);
    expect(mergeTextField('title', 'Title', 'words', 'a b', 'A b', 'a B', conflicts)).toBe('A B');
  });

  it('withMine reads mine again and recomputes a text conflict’s hunks', () => {
    const text: FieldConflict = { field: 'title', label: 'Title', type: 'text', unit: 'words', base: 'a', mine: 'b', cloud: 'c', hunks: [] };
    expect(withMine(text, 'd')).toMatchObject({ mine: 'd', hunks: [{ kind: 'conflict', base: 'a', mine: 'd', cloud: 'c' }] });
    const scalar: FieldConflict = { field: 'url', label: 'URL', type: 'scalar', base: 1, mine: 2, cloud: 3 };
    expect(withMine(scalar, 4)).toEqual({ ...scalar, mine: 4 });
  });
});
