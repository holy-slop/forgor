import { flattenVisible, applyFlatMove, indentTargets, moveTask } from '../flatten';
import { childrenOf } from '../tree';
import { SORT_ORDER_STEP, TaskMap, VisibleRow } from '../types';
import { mk, map } from './helpers';

const S = SORT_ORDER_STEP;
const uids = (rows: VisibleRow[]) => rows.map((r) => r.uid);

const tree = map(
  mk('a', { sortOrder: 1 * S }),
  mk('a1', { parentUid: 'a', sortOrder: 1 * S }),
  mk('a2', { parentUid: 'a', sortOrder: 2 * S }),
  mk('b', { sortOrder: 2 * S }),
);

describe('flattenVisible', () => {
  test('pre-order walk with depth and hasChildren', () => {
    const rows = flattenVisible(tree, { collapsed: new Set(), showCompleted: true });
    expect(uids(rows)).toEqual(['a', 'a1', 'a2', 'b']);
    const a = rows.find((r) => r.uid === 'a')!;
    expect(a.depth).toBe(0);
    expect(a.hasChildren).toBe(true);
    expect(rows.find((r) => r.uid === 'a1')!.depth).toBe(1);
    expect(rows.find((r) => r.uid === 'b')!.hasChildren).toBe(false);
  });

  test('collapsed parent hides its children but shows itself', () => {
    const rows = flattenVisible(tree, { collapsed: new Set(['a']), showCompleted: true });
    expect(uids(rows)).toEqual(['a', 'b']);
    expect(rows.find((r) => r.uid === 'a')!.isCollapsed).toBe(true);
    expect(rows.find((r) => r.uid === 'a')!.hasChildren).toBe(true);
  });

  test('showCompleted=false hides a completed task and its whole subtree', () => {
    const t = map(
      mk('a', { sortOrder: 1 * S, completed: true }),
      mk('a1', { parentUid: 'a', sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S }),
    );
    const rows = flattenVisible(t, { collapsed: new Set(), showCompleted: false });
    expect(uids(rows)).toEqual(['b']);
  });

  test('hasChildren reflects visibility under showCompleted (ignoring collapse)', () => {
    const t = map(
      mk('a', { sortOrder: 1 * S }),
      mk('a1', { parentUid: 'a', sortOrder: 1 * S, completed: true }),
    );
    const rows = flattenVisible(t, { collapsed: new Set(), showCompleted: false });
    expect(uids(rows)).toEqual(['a']);
    expect(rows[0].hasChildren).toBe(false);
  });
});

describe('applyFlatMove - sameParent', () => {
  const flat = map(
    mk('a', { sortOrder: 1 * S }),
    mk('b', { sortOrder: 2 * S }),
    mk('c', { sortOrder: 3 * S }),
  );
  const rows = flattenVisible(flat, { collapsed: new Set(), showCompleted: true });

  test('drop c to the top reorders among siblings', () => {
    // move c (index 2) to destination 0
    const next = applyFlatMove(flat, rows, 2, 0, 'sameParent');
    expect(childrenOf(next).map((t) => t.uid)).toEqual(['c', 'a', 'b']);
  });

  test('no-op drop returns the same map', () => {
    const next = applyFlatMove(flat, rows, 0, 1, 'sameParent');
    expect(next).toBe(flat);
  });
});

describe('applyFlatMove - reparent', () => {
  test('drop between rows as a sibling right after `above`', () => {
    const t = map(
      mk('a', { sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S }),
      mk('c', { sortOrder: 3 * S }),
    );
    const rows = flattenVisible(t, { collapsed: new Set(), showCompleted: true });
    // move c (index 2) to destination 1 -> between a and b -> sibling after a
    const next = applyFlatMove(t, rows, 2, 1, 'reparent');
    expect(next['c'].parentUid).toBeUndefined();
    expect(childrenOf(next).map((x) => x.uid)).toEqual(['a', 'c', 'b']);
  });

  test('drop as first child of a parent', () => {
    const t = map(
      mk('a', { sortOrder: 1 * S }),
      mk('a1', { parentUid: 'a', sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S }),
    );
    const rows = flattenVisible(t, { collapsed: new Set(), showCompleted: true });
    // rows: a(0), a1(1), b(2). move b (index 2) to destination 1 -> above=a, below=a1 (deeper) -> first child of a
    const next = applyFlatMove(t, rows, 2, 1, 'reparent');
    expect(next['b'].parentUid).toBe('a');
    expect(childrenOf(next, 'a').map((x) => x.uid)).toEqual(['b', 'a1']);
  });

  test('moving a parent carries its visible subtree', () => {
    const t = map(
      mk('a', { sortOrder: 1 * S }),
      mk('a1', { parentUid: 'a', sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S }),
    );
    const rows = flattenVisible(t, { collapsed: new Set(), showCompleted: true });
    // rows: a(0), a1(1), b(2). move block a+a1 (source 0, block [0,2)) to destination 3 (end)
    const next = applyFlatMove(t, rows, 0, 3, 'reparent');
    // a becomes sibling after b; a1 stays a's child
    expect(next['a1'].parentUid).toBe('a');
    expect(childrenOf(next).map((x) => x.uid)).toEqual(['b', 'a']);
  });

  test('destination === rows.length drops at the very end (top level)', () => {
    const t = map(
      mk('a', { sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S }),
      mk('c', { sortOrder: 3 * S }),
    );
    const rows = flattenVisible(t, { collapsed: new Set(), showCompleted: true });
    const next = applyFlatMove(t, rows, 0, rows.length, 'reparent');
    expect(childrenOf(next).map((x) => x.uid)).toEqual(['b', 'c', 'a']);
  });

  test('drop at the very top -> top level index 0', () => {
    const t = map(
      mk('a', { sortOrder: 1 * S }),
      mk('a1', { parentUid: 'a', sortOrder: 1 * S }),
    );
    const rows = flattenVisible(t, { collapsed: new Set(), showCompleted: true });
    // move a1 (index 1) to destination 0 -> no above -> top level
    const next = applyFlatMove(t, rows, 1, 0, 'reparent');
    expect(next['a1'].parentUid).toBeUndefined();
  });
});

describe('flattenVisible - keepVisible', () => {
  test('keeps a just-completed task (and only it) visible while showCompleted is false', () => {
    const t = map(
      mk('a', { sortOrder: 1 * S, completed: true }),
      mk('b', { sortOrder: 2 * S, completed: true }),
      mk('c', { sortOrder: 3 * S }),
    );
    const rows = flattenVisible(t, {
      collapsed: new Set(),
      showCompleted: false,
      keepVisible: new Set(['a']),
    });
    expect(uids(rows)).toEqual(['a', 'c']);
  });
});

describe('applyFlatMove - hidden siblings', () => {
  test('sameParent places the task after the visible sibling it was dropped below', () => {
    // b is completed and hidden; dropping d between a and c must land after a, not after b.
    const t = map(
      mk('a', { sortOrder: 1 * S }),
      mk('b', { sortOrder: 2 * S, completed: true }),
      mk('c', { sortOrder: 3 * S }),
      mk('d', { sortOrder: 4 * S }),
    );
    const rows = flattenVisible(t, { collapsed: new Set(), showCompleted: false });
    expect(uids(rows)).toEqual(['a', 'c', 'd']);
    const next = applyFlatMove(t, rows, 2, 1, 'sameParent');
    expect(childrenOf(next).map((x) => x.uid)).toEqual(['a', 'd', 'b', 'c']);
  });

  test('sameParent clamps a drop outside the sibling range to the nearest sibling slot', () => {
    const t = map(
      mk('a', { sortOrder: 1 * S }),
      mk('a1', { parentUid: 'a', sortOrder: 1 * S }),
      mk('a2', { parentUid: 'a', sortOrder: 2 * S }),
      mk('b', { sortOrder: 2 * S }),
    );
    const rows = flattenVisible(t, { collapsed: new Set(), showCompleted: true });
    // drag a1 below b (destination 4 = end): stays under a, becomes its last child
    const next = applyFlatMove(t, rows, 1, 4, 'sameParent');
    expect(next['a1'].parentUid).toBe('a');
    expect(childrenOf(next, 'a').map((x) => x.uid)).toEqual(['a2', 'a1']);
  });
});

describe('indentTargets (swipe Indent)', () => {
  const all = { collapsed: new Set<string>(), showCompleted: true };

  test('a row goes under its nearest visible sibling above; first children have none', () => {
    const targets = indentTargets(flattenVisible(tree, all));
    expect(Object.fromEntries(targets)).toEqual({ a2: 'a1', b: 'a' });
  });

  test('a flat list: every row but the first can be indented', () => {
    const flat = map(mk('x', { sortOrder: S }), mk('y', { sortOrder: 2 * S }), mk('z', { sortOrder: 3 * S }));
    expect(Object.fromEntries(indentTargets(flattenVisible(flat, all)))).toEqual({ y: 'x', z: 'y' });
  });

  test('skips hidden completed siblings and does not reach into other subtrees', () => {
    const t = map(
      mk('p', { sortOrder: 1 * S }),
      mk('p1', { parentUid: 'p', sortOrder: 1 * S }),
      mk('done', { sortOrder: 2 * S, completed: true }),
      mk('q', { sortOrder: 3 * S }),
      mk('q1', { parentUid: 'q', sortOrder: 1 * S }),
    );
    const targets = indentTargets(flattenVisible(t, { collapsed: new Set(), showCompleted: false }));
    expect(targets.get('q')).toBe('p'); // not the hidden "done"
    expect(targets.has('q1')).toBe(false); // p1 is in another subtree
  });

  test('a collapsed row is still a target (its children are hidden, it is not)', () => {
    const targets = indentTargets(flattenVisible(tree, { collapsed: new Set(['a']), showCompleted: true }));
    expect(targets.get('b')).toBe('a');
  });
});

describe('moveTask', () => {
  const visible = (t: TaskMap, collapsed: string[] = []) =>
    flattenVisible(t, { collapsed: new Set(collapsed), showCompleted: false });
  const show = (t: TaskMap) =>
    flattenVisible(t, { collapsed: new Set(), showCompleted: true })
      .map((r) => '>'.repeat(r.depth) + r.uid)
      .join(' ');

  const t = map(
    mk('a', { sortOrder: 1 * S }),
    mk('b', { sortOrder: 2 * S }),
    mk('b1', { parentUid: 'b', sortOrder: 1 * S }),
    mk('c', { sortOrder: 3 * S }),
    mk('d', { sortOrder: 4 * S }),
  );
  const rows = visible(t);

  test.each<[string, string, string | undefined, string | undefined, string]>([
    ['first subtask', 'd', 'a', 'b', 'a >d b >b1 c'],
    ['beside a subtask', 'd', 'b', 'c', 'a b >b1 >d c'],
    ['two levels down', 'd', 'b1', 'c', 'a b >b1 >>d c'],
    ['out, in place', 'b1', undefined, 'c', 'a b b1 c d'],
    ['takes its subtasks', 'b', undefined, undefined, 'a c d b >b1'],
    ['to the top', 'd', undefined, 'a', 'd a b >b1 c'],
  ])('%s', (_name, uid, parent, before, expected) => {
    expect(show(moveTask(t, rows, uid, parent, before))).toBe(expected);
  });

  test.each<[string, string, string | undefined, string | undefined]>([
    ['in place', 'c', undefined, 'd'],
    ['in place at the end', 'd', undefined, undefined],
    ['unknown parent', 'd', 'gone', 'b'],
    ['unknown next row', 'd', undefined, 'gone'],
    ['unknown task', 'gone', undefined, 'b'],
    ['into its own subtask', 'b', 'b1', 'c'],
    ['above its own subtask', 'b', undefined, 'b1'],
    ['the parent is below the place', 'c', 'd', 'b'],
    ['the place is past the subtasks of the parent', 'd', 'a', 'c'],
    ['the next row is deeper than the place', 'd', undefined, 'b1'],
  ])('moves nothing: %s', (_name, uid, parent, before) => {
    expect(moveTask(t, rows, uid, parent, before)).toBe(t);
  });

  describe('with a hidden completed task', () => {
    const hidden: TaskMap = { ...t, h: mk('h', { sortOrder: 1.5 * S, completed: true }) };
    const hiddenRows = visible(hidden);

    test('a drop in place returns the same map', () => {
      expect(uids(hiddenRows)).toEqual(['a', 'b', 'b1', 'c', 'd']);
      expect(moveTask(hidden, hiddenRows, 'b', undefined, 'c')).toBe(hidden);
    });

    test('lands directly after the visible sibling above', () => {
      const next = moveTask(hidden, hiddenRows, 'd', undefined, 'b');
      expect(childrenOf(next).map((x) => x.uid)).toEqual(['a', 'd', 'h', 'b', 'c']);
    });

    test('becomes the first child when the only subtask is hidden', () => {
      const p = map(
        mk('p', { sortOrder: 1 * S }),
        mk('p1', { parentUid: 'p', sortOrder: 1 * S, completed: true }),
        mk('d', { sortOrder: 2 * S }),
      );
      expect(show(moveTask(p, visible(p), 'd', 'p', undefined))).toBe('p >d >p1');
    });
  });

  describe('with a collapsed task', () => {
    const collapsedRows = visible(t, ['b']);

    test('a drop into it becomes its last child', () => {
      expect(uids(collapsedRows)).toEqual(['a', 'b', 'c', 'd']);
      expect(show(moveTask(t, collapsedRows, 'd', 'b', 'c'))).toBe('a b >b1 >d c');
    });

    test('nothing moves when an id is inside it, out of sight', () => {
      expect(moveTask(t, collapsedRows, 'd', 'b', 'b1')).toBe(t);
      expect(moveTask(t, collapsedRows, 'd', 'b1', 'c')).toBe(t);
      expect(moveTask(t, collapsedRows, 'b1', undefined, 'c')).toBe(t);
    });

    test('it keeps its subtasks when moved', () => {
      expect(show(moveTask(t, collapsedRows, 'b', undefined, undefined))).toBe('a c d b >b1');
    });
  });

  test.each<[string, string | undefined, string | undefined]>([
    ['among its siblings', undefined, 'b'],
    ['under another parent', 'b', 'c'],
  ])('with gaps in the orders only the moved task changes: %s', (_name, parent, before) => {
    const next = moveTask(t, rows, 'd', parent, before);
    expect(next.d.sortOrder).not.toBe(t.d.sortOrder);
    expect(Object.keys(next).filter((uid) => next[uid] !== t[uid])).toEqual(['d']);
  });

  describe('when a sync changed the tasks after the rows were drawn', () => {
    const withoutB = map(t.a, t.b1, t.c, t.d);

    test.each<[string, TaskMap]>([
      ['a new task came in below it', { ...t, x: mk('x', { sortOrder: 2.5 * S }) }],
      ['it went under another task', { ...t, b: { ...t.b, parentUid: 'a' } }],
    ])('a drop where the task was drawn moves nothing: %s', (_name, synced) => {
      expect(moveTask(synced, rows, 'b', undefined, 'c')).toBe(synced);
    });

    test('nothing moves when the task itself was deleted', () => {
      const withoutD = map(t.a, t.b, t.b1, t.c);
      expect(moveTask(withoutD, rows, 'd', undefined, 'b')).toBe(withoutD);
    });

    test('nothing moves when the next row or the parent was deleted', () => {
      expect(moveTask(withoutB, rows, 'd', undefined, 'b')).toBe(withoutB);
      expect(moveTask(withoutB, rows, 'd', 'b', 'c')).toBe(withoutB);
    });

    test('nothing moves when the next row went under another task', () => {
      const nested: TaskMap = { ...t, c: { ...t.c, parentUid: 'b', sortOrder: 2 * S } };
      expect(moveTask(nested, rows, 'd', undefined, 'c')).toBe(nested);
    });

    test('lands above the next row where that is now', () => {
      const swapped: TaskMap = { ...t, a: { ...t.a, sortOrder: 2.5 * S } }; // b a c d
      expect(show(moveTask(swapped, rows, 'd', undefined, 'b'))).toBe('d b >b1 a c');
    });
  });
});
