import { flattenVisible } from '../flatten';
import { generateMockTasks, sampleTasks } from '../mock';
import { indent } from '../tree';
import type { TaskMap } from '../types';

function depthOf(tasks: TaskMap, uid: string): number {
  let d = 0;
  let p = tasks[uid].parentUid;
  while (p) {
    d++;
    p = tasks[p]?.parentUid;
  }
  return d;
}

describe('generateMockTasks', () => {
  const tasks = generateMockTasks(500);

  test('is deterministic for a seed', () => {
    expect(generateMockTasks(500)).toEqual(tasks);
    expect(generateMockTasks(500, 7)).not.toEqual(tasks);
  });

  test('has exactly 500 tasks, no dangling parents, depth 0..3 with every level used', () => {
    const uids = Object.keys(tasks);
    expect(uids).toHaveLength(500);
    const depths = new Set<number>();
    for (const uid of uids) {
      const t = tasks[uid];
      if (t.parentUid) expect(tasks[t.parentUid]).toBeDefined();
      depths.add(depthOf(tasks, uid));
    }
    expect([...depths].sort()).toEqual([0, 1, 2, 3]);
  });

  test('never has an open task under a completed parent', () => {
    for (const t of Object.values(tasks)) {
      if (t.parentUid && tasks[t.parentUid].completed) expect(t.completed).toBe(true);
    }
  });

  test('flattens to 500 rows with nothing collapsed and completed shown', () => {
    const rows = flattenVisible(tasks, { collapsed: new Set(), showCompleted: true });
    expect(rows).toHaveLength(500);
  });

  test('perf sanity: flatten and one indent on 500 tasks each take < 50 ms', () => {
    const rows = flattenVisible(tasks, { collapsed: new Set(), showCompleted: true });
    let t0 = performance.now();
    flattenVisible(tasks, { collapsed: new Set(), showCompleted: false });
    expect(performance.now() - t0).toBeLessThan(50);
    t0 = performance.now();
    indent(tasks, rows[250].uid);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

describe('sampleTasks', () => {
  test('has at least 3 nesting levels and the uids the UI flows rely on', () => {
    const s = sampleTasks();
    for (const uid of ['trip', 'trip-hotel', 'trip-hotel-compare', 'trip-hotel-compare-policy', 'groceries-coffee', 'dentist', 'passport', 'plants']) {
      expect(s[uid]).toBeDefined();
    }
    expect(depthOf(s, 'trip-hotel-compare-policy')).toBe(3);
  });
});
