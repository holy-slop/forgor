import { planLabelEdit } from '../labels';
import type { DeckBoard, DeckLabel } from '../types';

const label = (id: number, title: string): DeckLabel => ({ id, title, color: 'FF0000' });
const board = (labels: DeckLabel[], canManage = true): DeckBoard => ({
  id: 1, title: 'B', color: '0082C9', archived: false, canManage, labels,
});
const rename = (l: DeckLabel, title: string) => ({ kind: 'updateLabel', labelId: l.id, base: l, patch: { title } });

describe('planLabelEdit', () => {
  it('plans label ops only: a rename, or a delete per matching label', () => {
    const b = board([label(5, 'Work'), label(6, 'Home')]);
    expect(planLabelEdit(b, ' work ', 'Office')).toEqual([rename(b.labels[0], 'Office')]);
    expect(planLabelEdit(b, 'WORK', null)).toEqual([{ kind: 'deleteLabel', labelId: 5 }]);
    // Nothing to do: no such tag, an empty name or a board whose tags can't be changed.
    expect(planLabelEdit(b, 'Play', 'Fun')).toEqual([]);
    expect(planLabelEdit(b, 'Work', '  ')).toEqual([]);
    expect(planLabelEdit(board(b.labels, false), 'Work', 'Office')).toEqual([]);
  });

  it('merges into an existing label: the source is renamed onto it, the existing one is left alone', () => {
    const work = label(5, 'Work');
    const job = label(6, 'Job');
    expect(planLabelEdit(board([work, job]), 'Work', 'JOB')).toEqual([rename(work, 'JOB')]);
    expect(planLabelEdit(board([work, job]), 'Work', 'Job')).toEqual([rename(work, 'Job')]);
  });

  it('deletes every label matching the tag', () => {
    const work = label(5, 'Work');
    const shout = label(7, 'WORK');
    expect(planLabelEdit(board([work, label(6, 'Job'), shout]), ' WORK ', null)).toEqual([
      { kind: 'deleteLabel', labelId: 7 }, { kind: 'deleteLabel', labelId: 5 },
    ]);
  });

  it('a case-only rename is one update, never a merge', () => {
    const work = label(5, 'Work');
    expect(planLabelEdit(board([work, label(6, 'Job')]), 'Work', 'work')).toEqual([rename(work, 'work')]);
  });

  it.each([
    // An existing target keeps its own id: both sources are renamed onto it.
    ['Job', (w: DeckLabel, s: DeckLabel) => [rename(w, 'Job'), rename(s, 'Job')]],
    // Case only: the others first (they still share its key), the one spelled like the tag last.
    ['work', (w: DeckLabel, s: DeckLabel) => [rename(s, 'work'), rename(w, 'work')]],
    // A new name: the one spelled like the tag first, so the others find it by its new name.
    ['Office', (w: DeckLabel, s: DeckLabel) => [rename(w, 'Office'), rename(s, 'Office')]],
  ] as const)('several labels on one board matching the tag end up as one (to %s)', (to, expected) => {
    const work = label(5, 'Work');
    const shout = label(7, 'WORK');
    expect(planLabelEdit(board([work, shout, label(6, 'Job')]), 'Work', to)).toEqual(expected(work, shout));
  });

  it.each(['Office', 'Job', null])('plans nothing on a shared board where the user cannot manage labels (to %s)', (to) => {
    expect(planLabelEdit(board([label(5, 'work'), label(6, 'Job')], false), 'work', to)).toEqual([]);
  });
});
