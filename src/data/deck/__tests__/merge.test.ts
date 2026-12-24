import { mergeCard, mergeComment, mergeNamed, cardFields, type CardFields } from '../merge';
import type { DeckCard } from '../types';

const base: CardFields = { title: 'Buy milk', description: 'a\nb\nc', duedate: null, done: null, labels: [1, 2] };

describe('mergeCard', () => {
  it('cardFields picks the editable fields and label ids', () => {
    const card = {
      id: 1, title: 'T', description: 'D', stackId: 2, order: 0, duedate: '2026-03-01', done: null,
      archived: false, labels: [{ id: 5, title: 'x', color: 'FFFFFF' }], commentsCount: 0, lastModified: 1, ownerUid: 'u',
    } satisfies DeckCard;
    expect(cardFields(card)).toEqual({ title: 'T', description: 'D', duedate: '2026-03-01', done: null, labels: [5] });
  });

  it('#32 merges title words and description lines changed on both sides', () => {
    const b = { ...base, title: 'Buy milk today please' };
    const r = mergeCard(
      { ...b, description: 'a\nb\nc\nd\ne' },
      { title: 'Buy oat milk today please', description: 'a\nB\nc\nd\ne' },
      { ...b, title: 'Buy milk today thanks', description: 'a\nb\nc\nd\nE' },
    );
    expect(r.conflicts).toEqual([]);
    expect(r.value.title).toBe('Buy oat milk today thanks');
    expect(r.value.description).toBe('a\nB\nc\nd\nE');
  });

  it('#32 a clashing title is a text conflict that keeps mine', () => {
    const r = mergeCard(base, { title: 'Buy oats' }, { ...base, title: 'Buy eggs' });
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0]).toMatchObject({ field: 'title', label: 'Title', type: 'text', unit: 'words', base: 'Buy milk', mine: 'Buy oats', cloud: 'Buy eggs' });
    expect(r.value.title).toBe('Buy oats');
  });

  it('#32 a clashing description is labelled Description', () => {
    const r = mergeCard(base, { description: 'x' }, { ...base, description: 'y' });
    expect(r.conflicts.map((c) => [c.field, c.label, c.type, c.unit])).toEqual([['description', 'Description', 'text', 'lines']]);
  });

  it('absent fields count as unchanged, so cloud changes survive', () => {
    const r = mergeCard(base, { title: 'Mine' }, { ...base, description: 'new', duedate: '2026-03-01' });
    expect(r.conflicts).toEqual([]);
    expect(r.value).toMatchObject({ title: 'Mine', description: 'new', duedate: '2026-03-01' });
  });

  it('#33 due changed on both sides is a scalar conflict', () => {
    const r = mergeCard(base, { duedate: '2026-03-01' }, { ...base, duedate: '2026-04-01' });
    expect(r.conflicts).toEqual([
      { field: 'duedate', label: 'Due Date', type: 'scalar', base: null, mine: '2026-03-01', cloud: '2026-04-01' },
    ]);
    expect(r.value.duedate).toBe('2026-03-01');
  });

  it('#33 a date-only due equals the local 23:59 instant of that day', () => {
    const local2359 = new Date(2026, 2, 1, 23, 59, 0).toISOString();
    const r = mergeCard(base, { duedate: '2026-03-01' }, { ...base, duedate: local2359 });
    expect(r.conflicts).toEqual([]);
    expect(r.value.duedate).toBe(local2359);
  });

  it('#33 the same timed instant in another spelling is equal; clearing on one side wins', () => {
    const t = { ...base, duedate: '2026-03-01T09:00:00.000Z' };
    expect(mergeCard(base, { duedate: '2026-03-01T09:00:00Z' }, t).conflicts).toEqual([]);
    const r = mergeCard(t, { duedate: null }, t);
    expect(r.value.duedate).toBeNull();
    expect(r.conflicts).toEqual([]);
  });

  it('#34 done here, cloud unchanged: mine', () => {
    const r = mergeCard(base, { done: '2026-03-01T10:00:00.000Z' }, base);
    expect(r.value.done).toBe('2026-03-01T10:00:00.000Z');
    expect(r.conflicts).toEqual([]);
  });

  it('#34 both done keeps the cloud timestamp', () => {
    const r = mergeCard(base, { done: '2026-03-01T10:00:00.000Z' }, { ...base, done: '2026-03-01T11:00:00.000Z' });
    expect(r.value.done).toBe('2026-03-01T11:00:00.000Z');
    expect(r.conflicts).toEqual([]);
  });

  it('#34 base done, mine done unchanged, cloud undone: the cloud wins (null)', () => {
    const b = { ...base, done: '2026-03-01T10:00:00.000Z' };
    const r = mergeCard(b, { done: '2026-03-01T10:00:00.000Z' }, { ...b, done: null });
    expect(r.value.done).toBeNull();
    expect(r.conflicts).toEqual([]);
  });

  it('#34 base done, mine absent, cloud undone: null', () => {
    const b = { ...base, done: '2026-03-01T10:00:00.000Z' };
    const r = mergeCard(b, {}, { ...b, done: null });
    expect(r.value.done).toBeNull();
    expect(r.conflicts).toEqual([]);
  });

  it('#34 base done, mine undone, cloud unchanged: mine (null)', () => {
    const b = { ...base, done: '2026-03-01T10:00:00.000Z' };
    expect(mergeCard(b, { done: null }, b).value.done).toBeNull();
  });

  it('#34 base open, mine done, cloud done with another timestamp: the cloud timestamp', () => {
    const r = mergeCard(base, { done: '2026-03-01T10:00:00.000Z' }, { ...base, done: '2026-03-02T09:00:00.000Z' });
    expect(r.value.done).toBe('2026-03-02T09:00:00.000Z');
    expect(r.conflicts).toEqual([]);
  });

  it('#34 cloud done and mine unchanged: cloud', () => {
    const r = mergeCard(base, { title: 'x' }, { ...base, done: '2026-03-01T11:00:00.000Z' });
    expect(r.value.done).toBe('2026-03-01T11:00:00.000Z');
  });

  it('#35 merges label ids: removals and additions from both sides', () => {
    const b = { ...base, labels: [1, 2, 3] };
    const r = mergeCard(b, { labels: [1, 2, 4] }, { ...b, labels: [3, 1, 2, 5] });
    expect(r.conflicts).toEqual([]);
    // mine removed 3 and added 4; cloud added 5. Cloud order first, then my additions.
    expect(r.value.labels).toEqual([1, 2, 5, 4]);
  });

  it('#35 a one-sided label change is taken exactly', () => {
    expect(mergeCard(base, { labels: [2] }, base).value.labels).toEqual([2]);
    expect(mergeCard(base, {}, { ...base, labels: [2, 1] }).value.labels).toEqual([2, 1]);
  });
});

describe('mergeNamed', () => {
  const b = { title: 'Work', color: '0082C9' };

  it('#43 #46 #47 merges title and colour changed on different sides', () => {
    const r = mergeNamed(b, { title: 'Job' }, { ...b, color: 'FF0000' });
    expect(r.conflicts).toEqual([]);
    expect(r.value).toEqual({ title: 'Job', color: 'FF0000' });
  });

  it('#43 a renamed-on-both-sides title is a scalar conflict labelled Name', () => {
    const r = mergeNamed(b, { title: 'Job' }, { ...b, title: 'Office' });
    expect(r.conflicts).toEqual([{ field: 'title', label: 'Name', type: 'scalar', base: 'Work', mine: 'Job', cloud: 'Office' }]);
    expect(r.value.title).toBe('Job');
  });

  it('#46 colours compare ignoring case and #', () => {
    const r = mergeNamed(b, { color: '#ff0000' }, { ...b, color: 'FF0000' });
    expect(r.conflicts).toEqual([]);
    expect(r.value.color).toBe('FF0000');
  });

  it('#47 differing colours conflict, labelled Colour', () => {
    const r = mergeNamed(b, { color: '00FF00' }, { ...b, color: 'FF0000' });
    expect(r.conflicts.map((c) => [c.field, c.label, c.type])).toEqual([['color', 'Colour', 'scalar']]);
    expect(r.value.color).toBe('00FF00');
  });

  it('keeps other fields from the cloud, and works without a colour (stack)', () => {
    const s = { title: 'To do', order: 1 };
    const r = mergeNamed(s, { title: 'Doing' }, { ...s, order: 3 });
    expect(r.value).toEqual({ title: 'Doing', order: 3 });
  });
});

describe('mergeComment', () => {
  it('#49 merges words edited on both sides', () => {
    const r = mergeComment('call me about the plan today', 'call me about the new plan today', 'call me about the plan tomorrow');
    expect(r.conflicts).toEqual([]);
    expect(r.value).toBe('call me about the new plan tomorrow');
  });

  it('#49 a clashing edit is a text conflict labelled Comment', () => {
    const r = mergeComment('hello', 'hi', 'hey');
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0]).toMatchObject({ field: 'message', label: 'Comment', type: 'text', unit: 'words', base: 'hello', mine: 'hi', cloud: 'hey' });
    expect(r.value).toBe('hi');
  });
});
