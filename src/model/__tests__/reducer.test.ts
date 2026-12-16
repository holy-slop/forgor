import { flattenVisible } from '../flatten';
import { initialState, reducer, type State } from '../reducer';
import { childrenOf } from '../tree';
import { SORT_ORDER_STEP } from '../types';
import { map, mk } from './helpers';

const S = SORT_ORDER_STEP;
const base = () =>
  initialState(
    map(
      mk('a', { sortOrder: 1 * S, title: 'A' }),
      mk('a1', { parentUid: 'a', sortOrder: 1 * S, title: 'A1' }),
      mk('b', { sortOrder: 2 * S, title: 'B' }),
    )
  );

describe('reducer', () => {
  test('initialState: nothing collapsed, completed hidden, not editing', () => {
    const s = base();
    expect(s.collapsed.size).toBe(0);
    expect(s.showCompleted).toBe(false);
    expect(s.editingUid).toBeUndefined();
  });

  test('submitEdit with a title renames, inserts a new sibling below and moves editing to it', () => {
    let s: State = reducer(base(), { type: 'startEditing', uid: 'a1' });
    s = reducer(s, { type: 'submitEdit', uid: 'a1', title: 'A1 renamed' });
    expect(s.tasks['a1'].title).toBe('A1 renamed');
    const kids = childrenOf(s.tasks, 'a').map((t) => t.uid);
    expect(kids).toHaveLength(2);
    expect(kids[0]).toBe('a1');
    expect(s.editingUid).toBe(kids[1]);
    expect(s.tasks[kids[1]].title).toBe('');
  });

  test('submitEdit with an empty title preserves the task and stops editing', () => {
    let s: State = reducer(base(), { type: 'startEditing', uid: 'b' });
    s = reducer(s, { type: 'submitEdit', uid: 'b', title: '   ' });
    expect(s.tasks.b.title).toBe('B');
    expect(s.editingUid).toBeUndefined();
  });

  test('blurEdit with an empty title preserves the task', () => {
    let s: State = reducer(base(), { type: 'startEditing', uid: 'b' });
    s = reducer(s, { type: 'blurEdit', uid: 'b', title: '' });
    expect(s.tasks.b.title).toBe('B');
    expect(s.editingUid).toBeUndefined();
  });

  test('blurEdit of a row that is no longer the editing row keeps the current editing row', () => {
    let s: State = reducer(base(), { type: 'startEditing', uid: 'a1' });
    s = reducer(s, { type: 'submitEdit', uid: 'a1', title: 'A1' });
    const editing = s.editingUid;
    s = reducer(s, { type: 'blurEdit', uid: 'a1', title: 'A1' });
    expect(s.editingUid).toBe(editing);
  });

  test('addAtEnd reuses a draft and stopEditing drops it', () => {
    const s = reducer(base(), { type: 'addAtEnd' });
    const again = reducer(s, { type: 'addAtEnd' });
    expect(again.editingUid).toBe(s.editingUid);
    expect(reducer(again, { type: 'stopEditing' }).tasks).toEqual(base().tasks);
  });

  test('addAtEnd appends an empty top-level task and starts editing it', () => {
    const s = reducer(base(), { type: 'addAtEnd' });
    const top = childrenOf(s.tasks).map((t) => t.uid);
    expect(top).toHaveLength(3);
    expect(s.editingUid).toBe(top[2]);
  });

  test('indent under a collapsed parent expands that parent', () => {
    let s: State = reducer(base(), { type: 'toggleCollapsed', uid: 'a' });
    expect(s.collapsed.has('a')).toBe(true);
    s = reducer(s, { type: 'indent', uid: 'b' });
    expect(s.tasks['b'].parentUid).toBe('a');
    expect(s.collapsed.has('a')).toBe(false);
    const rows = flattenVisible(s.tasks, { collapsed: s.collapsed, showCompleted: s.showCompleted });
    expect(rows.map((r) => r.uid)).toEqual(['a', 'a1', 'b']);
  });

  test('delete removes the subtree and clears editing when it was the editing row', () => {
    let s: State = reducer(base(), { type: 'startEditing', uid: 'a1' });
    s = reducer(s, { type: 'delete', uid: 'a' });
    expect(Object.keys(s.tasks)).toEqual(['b']);
    expect(s.editingUid).toBeUndefined();
  });

  test('flatMove uses the visible rows (reparent mode)', () => {
    // rows: a, a1, b -> move b between a and a1 -> first child of a
    const s = reducer(base(), { type: 'flatMove', sourceIndex: 2, destination: 1, mode: 'reparent' });
    expect(s.tasks['b'].parentUid).toBe('a');
  });

  test('setTasks replaces tasks but keeps UI state; load resets UI state', () => {
    let s: State = reducer(base(), { type: 'toggleCollapsed', uid: 'a' });
    s = reducer(s, { type: 'setTasks', tasks: map(mk('x')) });
    expect(s.collapsed.has('a')).toBe(true);
    s = reducer(s, { type: 'load', tasks: map(mk('y')) });
    expect(s.collapsed.size).toBe(0);
    expect(Object.keys(s.tasks)).toEqual(['y']);
  });

  test('setCompleted delegates to the tree operation', () => {
    const s = reducer(base(), { type: 'setCompleted', uid: 'a', completed: true, nowIso: '2026-12-15T00:00:00Z' });
    expect(s.tasks['a1'].completed).toBe(true);
  });
});
