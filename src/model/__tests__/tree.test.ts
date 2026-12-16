import {
  childrenOf,
  descendantsOf,
  insertAfter,
  appendChild,
  deleteTask,
  updateTask,
  setCompleted,
  indent,
  outdent,
  moveWithinParent,
  reparent,
} from '../tree';
import { SORT_ORDER_STEP } from '../types';
import { mk, map, seqUid } from './helpers';

const S = SORT_ORDER_STEP;

describe('childrenOf / descendantsOf', () => {
  const tasks = map(
    mk('a', { sortOrder: 2 * S }),
    mk('b', { sortOrder: 1 * S }),
    mk('a1', { parentUid: 'a', sortOrder: 1 * S }),
    mk('a2', { parentUid: 'a', sortOrder: 2 * S }),
    mk('a1x', { parentUid: 'a1', sortOrder: 1 * S }),
    mk('orphan', { parentUid: 'ghost', sortOrder: 3 * S }),
  );

  test('top level is parentUid undefined or pointing at missing task, sorted', () => {
    expect(childrenOf(tasks).map((t) => t.uid)).toEqual(['b', 'a', 'orphan']);
  });

  test('direct children in sibling order', () => {
    expect(childrenOf(tasks, 'a').map((t) => t.uid)).toEqual(['a1', 'a2']);
  });

  test('descendants depth-first, sibling order, excluding self', () => {
    expect(descendantsOf(tasks, 'a')).toEqual(['a1', 'a1x', 'a2']);
  });
});

describe('insertAfter', () => {
  test('midpoint sortOrder when a gap exists', () => {
    const tasks = map(mk('a', { sortOrder: 1 * S }), mk('b', { sortOrder: 2 * S }));
    const { tasks: next, uid } = insertAfter(tasks, 'a', { title: 'x' }, seqUid());
    expect(next[uid].sortOrder).toBe(Math.floor((1 * S + 2 * S) / 2));
    expect(next[uid].parentUid).toBeUndefined();
    expect(childrenOf(next).map((t) => t.uid)).toEqual(['a', uid, 'b']);
    // defaults
    expect(next[uid].completed).toBe(false);
    expect(next[uid].tags).toEqual([]);
    expect(next[uid]).not.toHaveProperty('priority');
    expect(next[uid].title).toBe('x');
  });

  test('renumbers the sibling list when there is no integer gap', () => {
    const tasks = map(mk('a', { sortOrder: 1 }), mk('b', { sortOrder: 2 }));
    const { tasks: next, uid } = insertAfter(tasks, 'a', {}, seqUid());
    const sibs = childrenOf(next);
    expect(sibs.map((t) => t.uid)).toEqual(['a', uid, 'b']);
    expect(sibs.map((t) => t.sortOrder)).toEqual([1 * S, 2 * S, 3 * S]);
  });

  test('placed after the whole subtree of afterUid in sibling order', () => {
    const tasks = map(
      mk('a', { sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S }),
      mk('a1', { parentUid: 'a', sortOrder: 1 * S }),
    );
    const { tasks: next, uid } = insertAfter(tasks, 'a', {}, seqUid());
    // new sibling of a, between a and b
    expect(childrenOf(next).map((t) => t.uid)).toEqual(['a', uid, 'b']);
  });

  test('unknown afterUid is a no-op', () => {
    const tasks = map(mk('a'));
    const { tasks: next } = insertAfter(tasks, 'nope', {}, seqUid());
    expect(next).toBe(tasks);
  });
});

describe('appendChild', () => {
  test('appends as last child', () => {
    const tasks = map(mk('a'), mk('a1', { parentUid: 'a', sortOrder: 1 * S }));
    const { tasks: next, uid } = appendChild(tasks, 'a', { title: 'kid' }, seqUid());
    expect(childrenOf(next, 'a').map((t) => t.uid)).toEqual(['a1', uid]);
    expect(next[uid].sortOrder).toBe(2 * S);
    expect(next[uid].parentUid).toBe('a');
  });

  test('appends as last top-level task when parent is undefined', () => {
    const tasks = map(mk('a', { sortOrder: 1 * S }));
    const { tasks: next, uid } = appendChild(tasks, undefined, {}, seqUid());
    expect(childrenOf(next).map((t) => t.uid)).toEqual(['a', uid]);
    expect(next[uid].parentUid).toBeUndefined();
  });
});

describe('deleteTask', () => {
  test('removes the task and its whole subtree', () => {
    const tasks = map(
      mk('a'),
      mk('a1', { parentUid: 'a' }),
      mk('a1x', { parentUid: 'a1' }),
      mk('b'),
    );
    const next = deleteTask(tasks, 'a');
    expect(Object.keys(next).sort()).toEqual(['b']);
  });

  test('unknown uid is a no-op', () => {
    const tasks = map(mk('a'));
    expect(deleteTask(tasks, 'nope')).toBe(tasks);
  });
});

describe('updateTask', () => {
  test('patches whitelisted fields, ignores uid/parentUid/sortOrder', () => {
    const tasks = map(mk('a', { parentUid: 'p', sortOrder: 5 }));
    const next = updateTask(tasks, 'a', {
      title: 'new',
      notes: 'n',
      uid: 'evil',
      parentUid: 'evil',
      sortOrder: 999,
    } as any);
    expect(next['a'].title).toBe('new');
    expect(next['a'].notes).toBe('n');
    expect(next['a'].uid).toBe('a');
    expect(next['a'].parentUid).toBe('p');
    expect(next['a'].sortOrder).toBe(5);
  });
});

describe('setCompleted', () => {
  const base = map(
    mk('a'),
    mk('a1', { parentUid: 'a' }),
    mk('a1x', { parentUid: 'a1' }),
    mk('a2', { parentUid: 'a' }),
  );

  test('complete cascades down to all not-yet-complete descendants', () => {
    const next = setCompleted(base, 'a', true, '2026-01-01T00:00:00Z');
    for (const uid of ['a', 'a1', 'a1x', 'a2']) {
      expect(next[uid].completed).toBe(true);
      expect(next[uid].completedAt).toBe('2026-01-01T00:00:00Z');
    }
  });

  test('complete keeps identity of already-completed descendants', () => {
    const t = map(
      mk('a'),
      mk('a1', { parentUid: 'a', completed: true, completedAt: 'OLD' }),
    );
    const next = setCompleted(t, 'a', true, 'NEW');
    expect(next['a1'].completedAt).toBe('OLD');
    expect(next['a1']).toBe(t['a1']);
  });

  test('uncomplete clears the task and all completed ancestors', () => {
    const t = map(
      mk('a', { completed: true, completedAt: 'x' }),
      mk('a1', { parentUid: 'a', completed: true, completedAt: 'x' }),
      mk('a1x', { parentUid: 'a1', completed: true, completedAt: 'x' }),
    );
    const next = setCompleted(t, 'a1x', false, 'now');
    expect(next['a1x'].completed).toBe(false);
    expect(next['a1x'].completedAt).toBeUndefined();
    expect(next['a1'].completed).toBe(false);
    expect(next['a'].completed).toBe(false);
  });
});

describe('indent', () => {
  test('becomes last child of previous sibling, children move along', () => {
    const tasks = map(
      mk('a', { sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S }),
      mk('b1', { parentUid: 'b', sortOrder: 1 * S }),
    );
    const next = indent(tasks, 'b');
    expect(next['b'].parentUid).toBe('a');
    expect(childrenOf(next, 'a').map((t) => t.uid)).toEqual(['b']);
    // b1 still child of b
    expect(next['b1'].parentUid).toBe('b');
    expect(childrenOf(next, 'b').map((t) => t.uid)).toEqual(['b1']);
  });

  test('no-op on first sibling', () => {
    const tasks = map(mk('a', { sortOrder: 1 * S }), mk('b', { sortOrder: 2 * S }));
    expect(indent(tasks, 'a')).toBe(tasks);
  });
});

describe('outdent', () => {
  test('placed immediately after its parent, later siblings stay', () => {
    const tasks = map(
      mk('p', { sortOrder: 1 * S }),
      mk('q', { sortOrder: 2 * S }),
      mk('c1', { parentUid: 'p', sortOrder: 1 * S }),
      mk('c2', { parentUid: 'p', sortOrder: 2 * S }),
    );
    const next = outdent(tasks, 'c1');
    expect(next['c1'].parentUid).toBeUndefined();
    // c1 placed right after p, before q
    expect(childrenOf(next).map((t) => t.uid)).toEqual(['p', 'c1', 'q']);
    // c2 stays under p
    expect(next['c2'].parentUid).toBe('p');
  });

  test('no-op for top-level tasks', () => {
    const tasks = map(mk('a'));
    expect(outdent(tasks, 'a')).toBe(tasks);
  });

  test('children of the outdented task move with it', () => {
    const tasks = map(
      mk('p'),
      mk('c', { parentUid: 'p' }),
      mk('gc', { parentUid: 'c' }),
    );
    const next = outdent(tasks, 'c');
    expect(next['c'].parentUid).toBeUndefined();
    expect(next['gc'].parentUid).toBe('c');
  });
});

describe('moveWithinParent', () => {
  test('reorders among siblings to the given final index', () => {
    const tasks = map(
      mk('a', { sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S }),
      mk('c', { sortOrder: 3 * S }),
    );
    const next = moveWithinParent(tasks, 'c', 0);
    expect(childrenOf(next).map((t) => t.uid)).toEqual(['c', 'a', 'b']);
  });

  test('clamps toIndex and is a no-op when position is unchanged', () => {
    const tasks = map(mk('a', { sortOrder: 1 * S }), mk('b', { sortOrder: 2 * S }));
    expect(moveWithinParent(tasks, 'a', 0)).toBe(tasks);
    const moved = moveWithinParent(tasks, 'a', 99);
    expect(childrenOf(moved).map((t) => t.uid)).toEqual(['b', 'a']);
  });
});

describe('reparent', () => {
  test('moves subtree to be child index of new parent', () => {
    const tasks = map(
      mk('a', { sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S }),
      mk('b1', { parentUid: 'b', sortOrder: 1 * S }),
    );
    const next = reparent(tasks, 'a', 'b', 0);
    expect(next['a'].parentUid).toBe('b');
    expect(childrenOf(next, 'b').map((t) => t.uid)).toEqual(['a', 'b1']);
  });

  test('cycle prevention: cannot reparent under itself or a descendant', () => {
    const tasks = map(
      mk('a'),
      mk('a1', { parentUid: 'a' }),
      mk('a1x', { parentUid: 'a1' }),
    );
    expect(reparent(tasks, 'a', 'a', 0)).toBe(tasks);
    expect(reparent(tasks, 'a', 'a1x', 0)).toBe(tasks);
  });

  test('reparent to top level with undefined parent', () => {
    const tasks = map(mk('a'), mk('a1', { parentUid: 'a' }));
    const next = reparent(tasks, 'a1', undefined, 0);
    expect(next['a1'].parentUid).toBeUndefined();
    expect(childrenOf(next).map((t) => t.uid)).toContain('a1');
  });
});

test('cycles use their smallest UID as a root without mutating raw links', () => {
  const tasks = map(mk('b', { parentUid: 'a' }), mk('a', { parentUid: 'b' }), mk('self', { parentUid: 'self' }));
  expect(childrenOf(tasks).map(t => t.uid)).toEqual(['a', 'self']);
  expect(descendantsOf(tasks, 'self')).toEqual([]);
  expect(descendantsOf(tasks, 'a')).toEqual(['b']);
  const done = setCompleted(tasks, 'a', true, 'now');
  expect(done.b.completed).toBe(true);
  expect(setCompleted(done, 'b', false, 'now').a.completed).toBe(false);
  expect(deleteTask(tasks, 'self').self).toBeUndefined();
  expect(reparent(tasks, 'a', 'b', 0)).toBe(tasks);
  expect(tasks.a.parentUid).toBe('b');
});
