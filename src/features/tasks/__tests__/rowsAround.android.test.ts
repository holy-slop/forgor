import type { RowAbove } from '../../../../modules/forgor-compose';
import type { VisibleRow } from '../../../model';
import { ROWS_ABOVE, rowsAround } from '../rowsAround';

/** One row per word, a ">" per level. "a+" has subtasks, "a-" hidden ones. */
const rowsOf = (text: string) => text.split(' ').map((word): VisibleRow => {
  const uid = word.replace(/[>+-]/g, '');
  const task = { uid, title: uid.toUpperCase(), completed: false, tags: [], sortOrder: 0 };
  return { uid, depth: word.lastIndexOf('>') + 1, hasChildren: /[+-]/.test(word), isCollapsed: word.endsWith('-'), task };
});
type Place = Parameters<typeof rowsAround>[2];
const show = (text: string, uid: string, place: Place) => {
  const { above, next, kept } = rowsAround(rowsOf(text), { editingUid: uid }, place);
  return [above, next, kept].map((list: RowAbove[]) => list.map(r => r.uid ?? '?').join(' '));
};

test('a new row goes below the subtasks in a list', () => {
  expect(show('a p+ >s+ >>u >t b', 'p', 'subtasks')).toEqual(['a', 'a p s u t', 'a p s u t']);
  expect(show('a p+ >s+ >>u >t b', 's', 'subtasks')).toEqual(['a p', 'a p s u', 'a p s u']);
  expect(show('a p+ >s b', 'b', 'subtasks')).toEqual(['a p s', 'a p s b', 'a p s b']);
  expect(show('p- b', 'p', 'subtasks')).toEqual(['', 'p', 'p']);
});

test('in a smart list it goes right below, and under the subtasks once it is left', () => {
  expect(show('a p+ >s b', 'p', 'row')).toEqual(['a', 'a p', 'a p s']);
  // The new row itself, still above the subtasks of the row it follows.
  expect(show('a p+ n >s b', 'n', 'row')).toEqual(['a p', 'a p s n', 'a p s n']);
});

test('a smart list has a row from the add button on top, and nobody knows yet where it goes from there', () => {
  const around = (place: Place, text: string) => {
    const { above, next, kept } = rowsAround(rowsOf(text), { editingUid: 'n', draftUid: 'n' }, place);
    return [above, next, kept].map((list: RowAbove[]) => list.map(r => r.uid ?? '?').join(' '));
  };
  expect(around('row', 'n a b')).toEqual(['', '? n', '? n']);
  expect(around('row', 'a n b')).toEqual(['a', 'a n', 'a n']);
  expect(around('subtasks', 'n')).toEqual(['', 'n', 'n']);
});

test('in a flat smart list a row is sorted once it is left, and nobody knows yet where', () => {
  expect(show('a b c', 'b', 'flat')).toEqual(['a', '? b', '?']);
  const { above, next, kept } = rowsAround(rowsOf('a b n c'), { editingUid: 'n', draftUid: 'n' }, 'flat');
  expect([above, next, kept].map(list => list.map(r => r.uid ?? '?').join(' '))).toEqual(['a b', '? n', '? n']);
  expect(above.map(r => [r.isNextHere, r.staysHere])).toEqual([[false, false], [false, false]]);
});

test('it tells which rows keep a new one right below them', () => {
  const rows = rowsOf('p+ >s c- b');
  const flags = (place: Place) => rowsAround(rows, { editingUid: 'b' }, place).above.map(r => [r.uid, r.title, r.isNextHere, r.staysHere]);
  expect(flags('subtasks')).toEqual([['p', 'P', false, false], ['s', 'S', true, true], ['c', 'C', true, true]]);
  expect(flags('row')).toEqual([['p', 'P', true, false], ['s', 'S', true, true], ['c', 'C', true, true]]);
});

test('it gives the nearest rows, and says that there are more', () => {
  const { above } = rowsAround(rowsOf('a b c d e f g h i j'), { editingUid: 'j' }, 'subtasks');
  expect(above).toHaveLength(ROWS_ABOVE + 1);
  expect(above[0].uid).toBeNull();
  expect(above.at(-1)!.uid).toBe('i');
});

test('a row that is not there has nothing known around it', () => {
  expect(show('a b', 'x', 'row')).toEqual(['?', '?', '?']);
});

test('a blank new row that editing has left is as good as gone', () => {
  const rows = rowsOf('a n b');
  const above = (title: string, editingUid: string) => {
    rows[1].task.title = title;
    return rowsAround(rows, { editingUid, draftUid: 'n' }, 'subtasks').above.map(r => r.uid);
  };
  expect(above('', 'b')).toEqual(['a']);
  expect(above('typed', 'b')).toEqual(['a', 'n']);
  expect(above('', 'n')).toEqual(['a']);
});

test('it tells which reminders Backspace must not delete: those with subtasks, also hidden ones', () => {
  const rows = rowsOf('p+ >s c- b');
  const tasks = Object.fromEntries([...rows.map(r => r.task), { ...rows[0].task, uid: 'done', parentUid: 'c' }, { ...rows[1].task, parentUid: 'p' }]
    .map(task => [task.uid, task]));
  const around = (editingUid: string, draftUid?: string) => rowsAround(rows, { editingUid, draftUid, tasks }, 'subtasks');
  expect(around('b').above.map(r => [r.uid, r.isKept])).toEqual([['p', true], ['s', false], ['c', true]]);
  expect(around('c')).toMatchObject({ isKept: true, stored: 'C' });
  expect(around('b')).toMatchObject({ isKept: false, stored: 'B' });
  expect(around('b', 'b')).toMatchObject({ stored: '' });
});
