import type { Task, TaskMap } from '../../model';
import { structuralConflicts } from '../structure';

/**
 * C3: the structural checks after a refresh (docs/behaviour-rules.md, "Sync and conflicts",
 * docs/conflicts.md #17–#20). `base` is the server's version before the refresh, `local` the tasks
 * after it (unsent changes kept over the cloud's), `cloud` the refreshed listing and `deleted` the
 * unsent local deletes.
 */

function t(uid: string, extra: Partial<Task> = {}): Task {
  return { uid, title: uid, tags: [], completed: false, sortOrder: 1, ...extra };
}

const map = (...tasks: Task[]): TaskMap => Object.fromEntries(tasks.map((task) => [task.uid, task]));
const none = new Map<string, 'user' | 'clear'>();
const empty = { orphans: [], deletedWithNewChildren: [], cycles: [] };

describe('structuralConflicts', () => {
  it('finds nothing in an unchanged list', () => {
    const tasks = map(t('p'), t('k', { parentUid: 'p' }));
    expect(structuralConflicts(tasks, tasks, tasks, none)).toEqual(empty);
  });

  describe('#17: created or moved here under a parent the cloud deleted', () => {
    it('a local create under a parent gone from the cloud is an orphan', () => {
      const base = map(t('p'));
      const local = map(t('c', { parentUid: 'p' }));
      expect(structuralConflicts(base, local, map(), none).orphans).toEqual(['c']);
    });

    it('a task moved here under a parent gone from the cloud is an orphan', () => {
      const base = map(t('p'), t('c'));
      const local = map(t('c', { parentUid: 'p' }));
      expect(structuralConflicts(base, local, map(t('c')), none).orphans).toEqual(['c']);
    });

    it('a parent created here, or still kept here (its own write decides), is no orphan case', () => {
      const created = map(t('p'), t('c', { parentUid: 'p' }));
      expect(structuralConflicts(map(), created, map(), none).orphans).toEqual([]);
      const kept = map(t('p', { title: 'edited' }), t('c', { parentUid: 'p' }));
      expect(structuralConflicts(map(t('p')), kept, map(), none).orphans).toEqual([]);
    });

    it('a parent never on the server (or already gone from the old base) is an orphan case too', () => {
      expect(structuralConflicts(map(), map(t('c', { parentUid: 'x' })), map(), none).orphans).toEqual(['c']);
      // Found on any later refresh: only the current state counts.
      expect(structuralConflicts(map(t('c')), map(t('c', { parentUid: 'p' })), map(t('c')), none).orphans).toEqual(['c']);
    });

    it("the cloud's own parent link and a task gone itself are no orphan cases", () => {
      // The cloud put c under p and deleted p: that is the cloud's structure.
      const cloud = map(t('c', { parentUid: 'p' }));
      expect(structuralConflicts(map(t('p'), t('c')), cloud, cloud, none).orphans).toEqual([]);
      // Unchanged here.
      const same = map(t('p'), t('c', { parentUid: 'p' }));
      expect(structuralConflicts(same, map(t('c', { parentUid: 'p' })), map(t('c', { parentUid: 'p' })), none).orphans).toEqual([]);
      // The moved task is gone from the cloud too: its own write records editedDeleted.
      expect(structuralConflicts(map(t('p'), t('c')), map(t('c', { parentUid: 'p' })), map(), none).orphans).toEqual([]);
    });
  });

  describe('#18: deleted here, the cloud added children', () => {
    it('reports the delete with its new children', () => {
      const base = map(t('d'));
      const cloud = map(t('d'), t('x', { parentUid: 'd' }), t('y', { parentUid: 'd', completed: true }));
      const local = map(t('x', { parentUid: 'd' }), t('y', { parentUid: 'd', completed: true }));
      const deleted = new Map([['d', 'user' as const]]);
      expect(structuralConflicts(base, local, cloud, deleted).deletedWithNewChildren).toEqual([
        { uid: 'd', children: ['x', 'y'] },
      ]);
    });

    it('lists only the new children, not one known before and kept here', () => {
      const base = map(t('d'), t('k', { parentUid: 'd' }));
      const cloud = map(t('d'), t('k', { parentUid: 'd' }), t('x', { parentUid: 'd' }));
      const local = map(t('k', { parentUid: 'd' }), t('x', { parentUid: 'd' }));
      const deleted = new Map([['d', 'user' as const]]);
      expect(structuralConflicts(base, local, cloud, deleted).deletedWithNewChildren).toEqual([{ uid: 'd', children: ['x'] }]);
    });

    it('a child the cloud moved under the deleted task counts as new', () => {
      const base = map(t('d'), t('x'));
      const cloud = map(t('d'), t('x', { parentUid: 'd' }));
      const local = map(t('x', { parentUid: 'd' }));
      const deleted = new Map([['d', 'user' as const]]);
      expect(structuralConflicts(base, local, cloud, deleted).deletedWithNewChildren).toEqual([{ uid: 'd', children: ['x'] }]);
    });

    it('children known before, a task gone from the cloud too and a Clear with an open child (#24) are not reported', () => {
      const known = map(t('d'), t('x', { parentUid: 'd' }));
      const kept = map(t('x', { parentUid: 'd' }));
      expect(structuralConflicts(known, kept, known, new Map([['d', 'user']])).deletedWithNewChildren).toEqual([]);

      const gone = map(t('x', { parentUid: 'd' }));
      expect(structuralConflicts(map(t('d')), gone, gone, new Map([['d', 'user']])).deletedWithNewChildren).toEqual([]);

      const cloud = map(t('d'), t('x', { parentUid: 'd' }));
      expect(structuralConflicts(map(t('d')), kept, cloud, new Map([['d', 'clear']])).deletedWithNewChildren).toEqual([]);
    });

    it('a Clear whose new children are all completed is reported', () => {
      const cloud = map(t('d'), t('x', { parentUid: 'd', completed: true }));
      const local = map(t('x', { parentUid: 'd', completed: true }));
      expect(structuralConflicts(map(t('d')), local, cloud, new Map([['d', 'clear']])).deletedWithNewChildren).toEqual([
        { uid: 'd', children: ['x'] },
      ]);
    });
  });

  it('#19: a parent completed here and a new open child in the cloud are no conflict', () => {
    const base = map(t('p'));
    const cloud = map(t('p'), t('x', { parentUid: 'p' }));
    const local = map(t('p', { completed: true, completedAt: '2026-12-15T10:00:00Z' }), t('x', { parentUid: 'p' }));
    expect(structuralConflicts(base, local, cloud, none)).toEqual(empty);
  });

  describe('#20: each side made one of A and B the child of the other', () => {
    it('reports the local task whose parent changed here, with that parent', () => {
      const base = map(t('a'), t('b'));
      const cloud = map(t('a'), t('b', { parentUid: 'a' }));
      const local = map(t('a', { parentUid: 'b' }), t('b', { parentUid: 'a' }));
      expect(structuralConflicts(base, local, cloud, none).cycles).toEqual([['a', 'b']]);
    });

    it('a longer cycle reports only the edge changed here', () => {
      const base = map(t('a'), t('b', { parentUid: 'a' }), t('c'));
      const cloud = map(t('a'), t('b', { parentUid: 'a' }), t('c', { parentUid: 'b' }));
      const local = map(t('a', { parentUid: 'c' }), t('b', { parentUid: 'a' }), t('c', { parentUid: 'b' }));
      expect(structuralConflicts(base, local, cloud, none).cycles).toEqual([['a', 'c']]);
    });

    it('a cycle made by the cloud alone is left to the display', () => {
      const cloud = map(t('a', { parentUid: 'b' }), t('b', { parentUid: 'a' }));
      expect(structuralConflicts(map(t('a'), t('b')), cloud, cloud, none).cycles).toEqual([]);
    });
  });
});
