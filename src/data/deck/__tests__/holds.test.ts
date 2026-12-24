import { dependsOn, waitingOps, withDependents } from '../holds';
import { withOpId, type DeckOp, type NewDeckOp } from '../ops';
import { findCard, type BoardState } from '../transforms';
import type { DeckCard } from '../types';

/** Decision 12 (docs/conflicts.md): which queued ops wait for a held or refused op. */

const AT = '2026-12-15T12:00:00.000Z';
const red = { id: 101, title: 'Red', color: 'ff0000' };

function card(id: number, stackId: number, extra: Partial<DeckCard> = {}): DeckCard {
  return {
    id, title: `card ${id}`, description: '', stackId, order: id, duedate: null, done: null, archived: false,
    labels: [], commentsCount: 0, lastModified: 1000, ownerUid: 'alice', ...extra,
  };
}

const view: BoardState = {
  board: { id: 1, title: 'Board', color: '0082c9', archived: false, labels: [red], canManage: true },
  stacks: [
    { id: 10, title: 'To do', order: 0, cards: [card(11, 10, { labels: [red] }), card(12, 10)] },
    { id: 20, title: 'Done', order: 1, cards: [card(21, 20)] },
  ],
};

let seq = 0;
const op = (body: NewDeckOp, extra: Partial<DeckOp> = {}): DeckOp => ({ ...withOpId(body, `op-${++seq}`), ...extra } as DeckOp);
const held = { hold: { conflict: 'c1' } };
/** The card as shown; a new (temporary) card is not on the board yet. */
const base = (id: number) => findCard(view, id) ?? card(id, 10);
const edit = (id: number, extra: Partial<DeckOp> = {}) => op({ kind: 'editCard', cardId: id, base: base(id), fields: { title: 'x' } }, extra);
const resolve = (id: number) => id;

describe('dependsOn', () => {
  const heldEdit = edit(11, held);

  it('a later op on the same card, or a delete of its column or of a tag it carries, waits', () => {
    expect(dependsOn(heldEdit, op({ kind: 'moveCard', cardId: 11, base: base(11), stackId: 20, index: 0, at: AT }), view)).toBe(true);
    expect(dependsOn(heldEdit, op({ kind: 'deleteStack', stackId: 10, base: view.stacks[0] }), view)).toBe(true);
    expect(dependsOn(heldEdit, op({ kind: 'deleteLabel', labelId: red.id }), view)).toBe(true);
  });

  it('an op on another card, column or tag runs', () => {
    expect(dependsOn(heldEdit, edit(12), view)).toBe(false);
    expect(dependsOn(heldEdit, op({ kind: 'deleteStack', stackId: 20, base: view.stacks[1] }), view)).toBe(false);
    expect(dependsOn(heldEdit, op({ kind: 'renameStack', stackId: 20, base: 'Done', title: 'Finished' }), view)).toBe(false);
  });

  it('the board going waits for anything held; a held board op holds everything', () => {
    expect(dependsOn(heldEdit, op({ kind: 'archiveBoard', base: view.board }), view)).toBe(true);
    const boardGone = edit(12, { hold: { conflict: 'c2', board: true } });
    expect(dependsOn(boardGone, op({ kind: 'renameStack', stackId: 20, base: 'Done', title: 'x' }), view)).toBe(true);
  });

  it('a held column or tag op holds later ops on that column or tag', () => {
    const rename = op({ kind: 'renameStack', stackId: 20, base: 'Done', title: 'Finished' }, held);
    expect(dependsOn(rename, op({ kind: 'moveStack', stackId: 20, index: 0 }), view)).toBe(true);
    const tag = op({ kind: 'updateLabel', labelId: red.id, base: red, patch: { title: 'Crimson' } }, held);
    expect(dependsOn(tag, op({ kind: 'deleteLabel', labelId: red.id }), view)).toBe(true);
  });

  it('a held column op holds cards put into the column; a held tag op holds edits assigning the tag', () => {
    const rename = op({ kind: 'renameStack', stackId: 20, base: 'Done', title: 'Finished' }, held);
    expect(dependsOn(rename, op({ kind: 'createCard', tempId: -9, stackId: 20, title: 'n', order: 1, fields: {} }), view)).toBe(true);
    expect(dependsOn(rename, op({ kind: 'moveCard', cardId: 12, base: base(12), stackId: 20, index: 0, at: AT }), view)).toBe(true);
    expect(dependsOn(rename, edit(21), view)).toBe(false); // a card merely in the column runs
    const tag = op({ kind: 'updateLabel', labelId: red.id, base: red, patch: { title: 'Crimson' } }, held);
    expect(dependsOn(tag, op({ kind: 'editCard', cardId: 12, base: base(12), fields: { labels: [red.id] } }), view)).toBe(true);
    expect(dependsOn(tag, edit(12), view)).toBe(false);
  });

  it('a waiting create holds what names its item, but never the create the held op waits for', () => {
    const create = op({ kind: 'createCard', tempId: -1, stackId: 10, title: 'new', order: 2, fields: {} }, { refused: 'no' });
    expect(dependsOn(create, edit(-1), view)).toBe(true);
    const restoredEdit = edit(-5, held);
    expect(dependsOn(restoredEdit, op({ kind: 'createCard', tempId: -5, stackId: 10, title: 'again', order: 3, fields: {} }), view)).toBe(false);
  });
});

describe('waitingOps', () => {
  it('lists held and refused ops and those behind them, in queue order', () => {
    const queue = [
      edit(11, held),
      op({ kind: 'moveCard', cardId: 11, base: base(11), stackId: 20, index: 'end', at: AT }),
      edit(12),
      op({ kind: 'deleteStack', stackId: 10, base: view.stacks[0] }),
      op({ kind: 'renameStack', stackId: 20, base: 'Done', title: 'x' }, { refused: 'HTTP 400' }),
      op({ kind: 'moveStack', stackId: 20, index: 0 }),
    ];
    const waiting = waitingOps(queue, resolve, view);
    expect(queue.map((o) => waiting.has(o.opId))).toEqual([true, true, false, true, true, true]);
  });

  it('an op naming an item created later in the queue waits for that create', () => {
    const queue = [edit(-7), op({ kind: 'createCard', tempId: -7, stackId: 10, title: 'n', order: 2, fields: {} })];
    const waiting = waitingOps(queue, resolve, view);
    expect(queue.map((o) => waiting.has(o.opId))).toEqual([true, false]);
    // Once created, it runs.
    expect(waitingOps(queue, (id) => (id === -7 ? 99 : id), view).has(queue[0].opId)).toBe(false);
  });

  it('nothing waits in a queue with nothing held or refused', () => {
    expect(waitingOps([edit(11), edit(12)], resolve, view).size).toBe(0);
  });
});

describe('withDependents', () => {
  it('a dropped create takes the ops naming its item along', () => {
    const create = op({ kind: 'createStack', tempId: -3, title: 'New', order: 2 });
    const into = op({ kind: 'createCard', tempId: -4, stackId: -3, title: 'n', order: 0, fields: {} });
    const editNew = edit(-4);
    const other = edit(12);
    const out = withDependents([create, into, editNew, other], new Set([create.opId]), resolve);
    expect([...out].sort()).toEqual([create.opId, into.opId, editNew.opId].sort());
  });

  it('comments on a dropped card stay: each asks on its own (#50), so its text can be copied', () => {
    const create = op({ kind: 'createCard', tempId: -4, stackId: 10, title: 'n', order: 0, fields: {} });
    const comment = op({ kind: 'addComment', cardId: -4, message: 'hi', draftRev: 1 });
    expect([...withDependents([create, comment], new Set([create.opId]), resolve)]).toEqual([create.opId]);
  });
});
