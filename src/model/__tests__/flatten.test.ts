import { flattenVisible, applyFlatMove, indentTargets } from '../flatten';
import { childrenOf } from '../tree';
import { SORT_ORDER_STEP, VisibleRow } from '../types';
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
