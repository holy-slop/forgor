import { ResolutionRefused, type Conflict, type Resolution } from '../../sync/conflicts';
import { mergeText } from '../../../model';
import { liveFields, planResolution, type ResolutionContext } from '../conflicts';
import { withOpId, type DeckOp, type NewDeckOp } from '../ops';
import { findCard, type BoardState } from '../transforms';
import type { DeckCard } from '../types';

/** `planResolution`: each conflict kind's choices as changes to the queue (a local change). */

const AT = '2026-12-15T12:00:00.000Z';
const red = { id: 101, title: 'Red', color: 'ff0000' };

function card(id: number, stackId: number, extra: Partial<DeckCard> = {}): DeckCard {
  return {
    id, title: `card ${id}`, description: 'desc', stackId, order: id, duedate: null, done: null, archived: false,
    labels: [], commentsCount: 0, lastModified: 1000, ownerUid: 'alice', ...extra,
  };
}

const view: BoardState = {
  board: { id: 1, title: 'Board', color: '0082c9', archived: false, labels: [red], canManage: true },
  stacks: [
    { id: 10, title: 'To do', order: 0, cards: [card(11, 10), card(12, 10)] },
    { id: 20, title: 'Done', order: 1, cards: [] },
  ],
};

const held = (body: NewDeckOp, hold: Partial<NonNullable<DeckOp['hold']>> = {}): DeckOp =>
  ({ ...withOpId(body, 'op-1'), attempts: 3, hold: { conflict: 'c1', ...hold } } as DeckOp);
const conflict = (kind: Conflict['kind'], extra: Partial<Conflict> = {}): Conflict => ({
  id: 'c1', owner: { kind: 'board', id: 1 }, kind, object: { type: 'card', key: '11', title: 'card 11', where: 'Board' },
  detectedAt: AT, ...extra,
});
const option = (id: string): Resolution => ({ kind: 'option', option: id });

function ctx(): ResolutionContext {
  let next = -100;
  return { temp: () => next--, view };
}

it('fields: each field takes its choice, its base becomes the cloud value, the hold ends', () => {
  const op = held({ kind: 'editCard', cardId: 11, base: findCard(view, 11)!, fields: { title: 'mine', duedate: '2026-12-20' } });
  const c = conflict('fields', {
    fields: [
      { field: 'title', label: 'Title', type: 'text', base: 'card 11', mine: 'mine', cloud: 'theirs' },
      { field: 'duedate', label: 'Due Date', type: 'scalar', base: null, mine: '2026-12-20', cloud: '2026-12-21' },
    ],
  });
  const plan = planResolution(c, { kind: 'fields', choices: { title: { text: 'both' }, duedate: 'cloud' } }, op, ctx());
  expect(plan.op).toMatchObject({ fields: { title: 'both', duedate: '2026-12-21' }, base: { title: 'theirs', duedate: '2026-12-21' }, attempts: 0 });
  expect(plan.op?.hold).toBeUndefined();
});

it('#40 Restore: a new card with my version, its tags and done, and later ops follow it', () => {
  const base = card(11, 10, { labels: [red] });
  const op = held({ kind: 'editCard', cardId: 11, base, fields: { title: 'mine', done: AT } });
  const plan = planResolution(conflict('editedDeleted'), option('restore'), op, ctx());
  expect(plan.add).toEqual([
    { kind: 'createCard', tempId: -100, stackId: 10, title: 'mine', order: 0, fields: { description: 'desc', duedate: null } },
    expect.objectContaining({ kind: 'editCard', cardId: -100, fields: { done: AT, labels: [red.id] }, shownLabels: [] }),
  ]);
  expect(plan.remap).toEqual({ from: 11, to: -100 });
  expect(plan.op).toBeUndefined(); // the held edit goes
});

it('#40 Restore on a board without columns is refused with a reason the editor shows', () => {
  const op = held({ kind: 'editCard', cardId: 11, base: card(11, 10), fields: { title: 'mine' } });
  const plan = () => planResolution(conflict('editedDeleted'), option('restore'), op, { temp: () => -100, view: { ...view, stacks: [] } });
  expect(plan).toThrow(ResolutionRefused);
  expect(plan).toThrow('The board has no column to restore the card in.');
});

it('#40 Accept Deletion drops every op on the card', () => {
  const op = held({ kind: 'editCard', cardId: 11, base: card(11, 10), fields: { title: 'mine' } });
  expect(planResolution(conflict('editedDeleted'), option('accept'), op, ctx())).toEqual({ dropCard: 11 });
});

describe('#43 a column renamed here and deleted in the cloud', () => {
  const op = held({ kind: 'renameStack', stackId: 20, base: 'Done', title: 'Finished' });
  const c = conflict('editedDeleted', { object: { type: 'stack', key: '20', title: 'Finished', where: 'Board' } });

  it('Recreate makes a column with my name, and later ops on the old column use the new one', () => {
    const plan = planResolution(c, option('recreate'), op, ctx());
    expect(plan.add).toEqual([{ kind: 'createStack', tempId: -100, title: 'Finished', order: 2 }]);
    expect(plan.remap).toEqual({ from: 20, to: -100 });
  });

  it('Accept Deletion drops the rename', () => {
    expect(planResolution(c, option('accept'), op, ctx())).toEqual({});
  });
});

describe('#46 a tag changed here and deleted in the cloud', () => {
  const op = held({ kind: 'updateLabel', labelId: red.id, base: red, patch: { title: 'Crimson' } });
  const c = conflict('editedDeleted', { object: { type: 'label', key: String(red.id), title: 'Crimson', where: 'Board' } });

  it('Recreate makes a tag with my name and colour, and later ops on the old tag use the new one', () => {
    const plan = planResolution(c, option('recreate'), op, ctx());
    expect(plan.add).toEqual([{ kind: 'createLabel', tempId: -100, title: 'Crimson', color: 'ff0000' }]);
    expect(plan.remap).toEqual({ from: red.id, to: -100 });
  });

  it('Accept Deletion drops the change', () => {
    expect(planResolution(c, option('accept'), op, ctx())).toEqual({});
  });
});

it('#36 Recreate Tag: the edit and later ops use the new tag; Drop It takes the tag out of the edit', () => {
  const op = held({ kind: 'editCard', cardId: 11, base: card(11, 10), fields: { labels: [red.id] } }, { label: red });
  const recreate = planResolution(conflict('labelGone'), option('recreate'), op, ctx());
  expect(recreate.add).toEqual([{ kind: 'createLabel', tempId: -100, title: 'Red', color: 'ff0000' }]);
  expect(recreate.op).toMatchObject({ fields: { labels: [-100] } });
  expect(recreate.remap).toEqual({ from: red.id, to: -100 });
  expect(planResolution(conflict('labelGone'), option('drop'), op, ctx()).op).toMatchObject({ fields: { labels: [] } });
});

it('#41 Recreate Column: a new column with the old name, the op and later ones moved to it', () => {
  const op = held(
    { kind: 'moveCard', cardId: 11, base: card(11, 10), stackId: 30, index: 'end', at: AT },
    { column: { id: 30, title: 'Later' } },
  );
  const plan = planResolution(conflict('containerGone'), option('recreate'), op, ctx());
  expect(plan.add).toEqual([{ kind: 'createStack', tempId: -100, title: 'Later', order: 2 }]);
  expect(plan.op).toMatchObject({ stackId: -100 });
  expect(plan.remap).toEqual({ from: 30, to: -100 });
  expect(planResolution(conflict('containerGone'), option('discard'), op, ctx())).toEqual({});
});

it('#47 the board gone: Discard drops every op', () => {
  const op = held({ kind: 'editCard', cardId: 11, base: card(11, 10), fields: { title: 'x' } }, { board: true });
  expect(planResolution(conflict('containerGone'), option('discard'), op, ctx())).toEqual({ dropAll: true });
});

it('#37 Move to mine moves from where the cloud put it; Keep in cloud reads the board again', () => {
  const op = held({ kind: 'moveCard', cardId: 11, base: card(11, 10), stackId: 20, index: 0, at: AT }, { cloudStack: 30 });
  expect(planResolution(conflict('moveClash'), option('mine'), op, ctx()).op).toMatchObject({ base: { stackId: 30 } });
  expect(planResolution(conflict('moveClash'), option('cloud'), op, ctx())).toEqual({ refresh: true });
});

it('#40/#44/#47 deleting anyway forces the delete; keeping reads the board again', () => {
  const op = held({ kind: 'deleteStack', stackId: 10, base: view.stacks[0] });
  expect(planResolution(conflict('containerDeleteChanged'), option('delete'), op, ctx()).op).toMatchObject({ force: true });
  expect(planResolution(conflict('containerDeleteChanged'), option('keep'), op, ctx())).toEqual({ refresh: true });
});

it('a resolution that does not fit the conflict throws', () => {
  const op = held({ kind: 'deleteStack', stackId: 10, base: view.stacks[0] });
  expect(() => planResolution(conflict('moveClash'), option('mine'), op, ctx())).toThrow(/does not fit/);
});

it('liveFields re-plans a text field with its stored unit, not one inferred from the field name', () => {
  const op = withOpId({ kind: 'editComment', cardId: 11, commentId: 5, base: 'a b c', message: 'a X c' }, 'op-1');
  const [f] = liveFields(
    [{ field: 'message', label: 'Comment', type: 'text', unit: 'lines', base: 'a b c', mine: 'old', cloud: 'a Y c' }],
    op,
  );
  expect(f.unit).toBe('lines');
  expect(f.hunks).toEqual(mergeText('a b c', 'a X c', 'a Y c', 'lines').hunks);
});
