import { mk } from '../../model/__tests__/helpers';
import type { Task, TaskMap } from '../../model';
import { liveFields, planMerge, planStructure, type MergeInput } from '../taskConflicts';

it('liveFields reads "mine" from the task as it is now', () => {
  const [f] = liveFields(
    [{ field: 'title', label: 'Title', type: 'text', base: 'a b c', mine: 'old', cloud: 'a Y c' }],
    mk('t1', { title: 'a X c' }),
  );
  expect(f).toEqual({ field: 'title', label: 'Title', type: 'text', base: 'a b c', mine: 'a X c', cloud: 'a Y c' });
});

describe('planStructure', () => {
  const map = (...tasks: Task[]): TaskMap => Object.fromEntries(tasks.map((t) => [t.uid, t]));
  const none = new Map<string, 'user' | 'clear'>();
  const accepted = () => undefined;

  it('#17: a task created or moved here under a parent that is gone goes to the top level, with no conflict', () => {
    const base = map(mk('p'), mk('m'));
    const cloud = map(mk('m'));
    const next = map(mk('m', { parentUid: 'p' }), mk('c', { parentUid: 'p' }), mk('k', { parentUid: 'c' }));
    const found = planStructure({ base, cloud, current: next, next }, none, accepted);
    expect(found.topLevel.sort()).toEqual(['c', 'm']);
    expect(found.holds).toEqual([]);
  });

  it('#18 and #20 are still held', () => {
    const base = map(mk('d'), mk('a'), mk('b'));
    const cloud = map(mk('d'), mk('x', { parentUid: 'd' }), mk('a'), mk('b', { parentUid: 'a' }));
    const next = map(mk('x', { parentUid: 'd' }), mk('a', { parentUid: 'b' }), mk('b', { parentUid: 'a' }));
    const found = planStructure({ base, cloud, current: next, next }, new Map([['d', 'user']]), accepted);
    expect(found.topLevel).toEqual([]);
    expect(found.holds.map((h) => [h.uid, h.draft.kind])).toEqual([['d', 'deletedEdited'], ['a', 'fields']]);
  });
});

describe('planMerge: a complex conflict keeps both versions (decision 13)', () => {
  const base = mk('t1', { title: 'Weekend trip', notes: 'Pack', parentUid: 'p', url: 'https://a.test', due: '2026-12-26' });
  const input = (local: Task, cloud: Task, recordable = true): MergeInput => ({
    base,
    local,
    fresh: { url: 't1.ics', etag: '2', ics: '', task: cloud },
    reason: undefined,
    named: 'Weekend trip',
    recordable,
    editDuringWrite: false,
    newUid: () => 'new',
  });
  const notice =
    '"Weekend trip" changed here and in the cloud in ways that can’t be merged. Yours is now "Weekend trip (copy)".';

  it('a notes clash: the original takes the cloud notes, mine become a new reminder', () => {
    const local = { ...base, notes: 'Pack socks', tags: ['mine'], createdAt: '2026-12-01T00:00:00Z', modifiedAt: '2026-12-02T00:00:00Z' };
    const plan = planMerge(input(local, { ...base, notes: 'Pack shoes' }));
    expect(plan.next).toBe('write');
    expect(plan.conflict).toBeUndefined();
    expect(plan.local).toMatchObject({ uid: 't1', title: 'Weekend trip', notes: 'Pack shoes', tags: ['mine'] });
    // Mine whole, as a new reminder without the original's stamps.
    expect(plan.copy).toEqual({
      uid: 'new', title: 'Weekend trip (copy)', notes: 'Pack socks', parentUid: 'p', url: 'https://a.test',
      due: '2026-12-26', tags: ['mine'], completed: false, sortOrder: 0,
    });
    expect(plan.notice).toBe(notice);
  });

  it('two scalar clashes (schedule and URL) copy too', () => {
    const plan = planMerge(input(
      { ...base, due: '2026-12-27', url: 'https://mine.test' },
      { ...base, due: '2026-12-28', url: 'https://cloud.test' },
    ));
    expect(plan.next).toBe('write');
    expect(plan.conflict).toBeUndefined();
    expect(plan.local).toMatchObject({ uid: 't1', due: '2026-12-28', url: 'https://cloud.test' });
    expect(plan.copy).toMatchObject({ uid: 'new', title: 'Weekend trip (copy)', due: '2026-12-27', url: 'https://mine.test', parentUid: 'p' });
    expect(plan.notice).toBe(notice);
  });

  it('one scalar clash is still asked about', () => {
    const plan = planMerge(input({ ...base, url: 'https://mine.test' }, { ...base, url: 'https://cloud.test' }));
    expect(plan.next).toBe('hold');
    expect(plan.conflict).toMatchObject({ kind: 'fields', fields: [expect.objectContaining({ field: 'url' })] });
    expect(plan.copy).toBeUndefined();
  });

  it('without a conflict center the server wins, without a copy', () => {
    const plan = planMerge(input({ ...base, notes: 'Pack socks' }, { ...base, notes: 'Pack shoes' }, false));
    expect(plan.next).toBe('write');
    expect(plan.local).toMatchObject({ notes: 'Pack shoes' });
    expect(plan.copy).toBeUndefined();
    expect(plan.notice).toBe('"Weekend trip" was changed on the server. Showing the latest version.');
  });
});
