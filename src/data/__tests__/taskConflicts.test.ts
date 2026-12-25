import { mk } from '../../model/__tests__/helpers';
import type { Task, TaskMap } from '../../model';
import { liveFields, planStructure } from '../taskConflicts';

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
