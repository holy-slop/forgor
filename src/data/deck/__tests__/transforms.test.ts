import { coalesceEdits, labelDelta, resolveOp, withOpId, type DeckOp, type NewDeckOp } from '../ops';
import { applyOp, findCard, type BoardState } from '../transforms';
import type { DeckCard, DeckStack } from '../types';

const AT = '2026-12-15T12:00:00.000Z';
const EARLIER = '2026-12-01T08:00:00.000Z';

const red = { id: 101, title: 'Red', color: 'ff0000' };
const blue = { id: 102, title: 'Blue', color: '0000ff' };

function card(id: number, stackId: number, order: number, extra: Partial<DeckCard> = {}): DeckCard {
  return {
    id, title: `card ${id}`, description: '', stackId, order, duedate: null, done: null, archived: false,
    labels: [], commentsCount: 0, lastModified: 1000 + id, ownerUid: 'alice', ...extra,
  };
}

function state(): BoardState {
  return {
    board: { id: 1, title: 'Board', color: '0082c9', archived: false, labels: [red, blue], canManage: true },
    stacks: [
      { id: 10, title: 'To do', order: 0, cards: [card(11, 10, 0, { labels: [red] }), card(12, 10, 1), card(13, 10, 2)] },
      { id: 20, title: 'Done', order: 1, isDoneColumn: true, cards: [card(21, 20, 0, { done: EARLIER })] },
      { id: 30, title: 'Later', order: 2, cards: [] },
    ],
  };
}

const op = (body: NewDeckOp): DeckOp => withOpId(body, 'op-1');
const shape = (s: BoardState) => s.stacks.map((x: DeckStack) => `${x.title}: ${x.cards.map((c) => c.id).join(' ')}`).join(' | ');
const base = (id: number) => findCard(state(), id)!;

/** One op of every kind, as the controller builds them. */
const EVERY_OP: DeckOp[] = [
  op({ kind: 'createCard', tempId: -1, stackId: 10, title: 'new', order: 3, fields: { description: 'd', duedate: '2026-12-20' } }),
  op({ kind: 'editCard', cardId: 12, base: base(12), fields: { title: 'renamed', description: 'x', duedate: null } }),
  op({ kind: 'editCard', cardId: 12, base: base(12), fields: { title: 'renamed' }, openedDescription: '' }),
  op({ kind: 'editCard', cardId: 12, base: base(12), fields: { done: AT } }),
  op({ kind: 'editCard', cardId: 11, base: base(11), fields: { labels: [101, 102] } }),
  op({ kind: 'moveCard', cardId: 11, base: base(11), stackId: 20, index: 'end', at: AT }),
  op({ kind: 'archiveCard', cardId: 12, base: base(12) }),
  op({ kind: 'deleteCard', cardId: 13, base: base(13) }),
  op({ kind: 'createStack', tempId: -2, title: 'New', order: 3 }),
  op({ kind: 'renameStack', stackId: 30, base: 'Later', title: 'Someday' }),
  op({ kind: 'moveStack', stackId: 30, index: 0 }),
  op({ kind: 'deleteStack', stackId: 20, base: state().stacks[1] }),
  op({ kind: 'createLabel', tempId: -3, title: 'Green', color: '00ff00' }),
  op({ kind: 'updateLabel', labelId: 101, base: red, patch: { title: 'Crimson' } }),
  op({ kind: 'deleteLabel', labelId: 101 }),
  op({ kind: 'updateBoard', base: state().board, patch: { title: 'Renamed', color: '123456' } }),
  op({ kind: 'archiveBoard', base: state().board }),
  op({ kind: 'deleteBoard', base: state().board }),
  op({ kind: 'createBoard', tempId: -4, title: 'Other', color: 'abcdef' }),
  op({ kind: 'addComment', cardId: 11, message: 'hi', draftRev: 2 }),
  op({ kind: 'editComment', cardId: 11, commentId: 7, base: 'hi', message: 'hello' }),
  op({ kind: 'deleteComment', cardId: 11, commentId: 7 }),
];

describe('DeckOp data', () => {
  it('covers every op kind', () => {
    expect(new Set(EVERY_OP.map((o) => o.kind)).size).toBe(19);
  });

  it.each(EVERY_OP.map((o, i) => [`${i} ${o.kind}`, o] as const))('%s survives a JSON round trip', (_name, o) => {
    const copy = JSON.parse(JSON.stringify(o)) as DeckOp;
    expect(copy).toEqual(o);
    expect(applyOp(state(), copy)).toEqual(applyOp(state(), o));
  });

  it('starts with no attempts', () => {
    expect(EVERY_OP.every((o) => o.opId === 'op-1' && o.attempts === 0)).toBe(true);
  });

  it('resolves temporary ids', () => {
    const map = new Map([[-1, 11], [-5, 101], [-9, 30]]);
    const resolve = (id: number) => map.get(id) ?? id;
    const edit = resolveOp(op({ kind: 'editCard', cardId: -1, base: { ...base(11), id: -1, labels: [{ ...red, id: -5 }] }, fields: { labels: [-5, 102] } }), resolve);
    expect(edit).toMatchObject({ cardId: 11, base: { id: 11, labels: [{ id: 101 }] }, fields: { labels: [101, 102] } });
    expect(resolveOp(op({ kind: 'moveCard', cardId: -1, base: base(11), stackId: -9, index: 0, at: AT }), resolve))
      .toMatchObject({ cardId: 11, stackId: 30 });
    expect(resolveOp(op({ kind: 'deleteLabel', labelId: -5 }), resolve)).toMatchObject({ labelId: 101 });
    expect(resolveOp(op({ kind: 'createCard', tempId: -1, stackId: -9, title: 't', order: 0, fields: {} }), resolve))
      .toMatchObject({ tempId: 11, stackId: 30 }); // once created, a create names its item by the server id
  });

  it('coalesces tag sets as deltas: a later edit adds and removes relative to what it showed', () => {
    type Edit = Extract<DeckOp, { kind: 'editCard' }>;
    const earlier = op({ kind: 'editCard', cardId: 11, base: base(11), fields: { labels: [101, 102, 103] }, shownLabels: [101] }) as Edit;
    // The later edit didn't show 103 (a tag the board no longer lists): it neither adds nor removes it.
    const later = op({ kind: 'editCard', cardId: 11, base: base(11), fields: { labels: [102, 104] }, shownLabels: [101, 102] }) as Edit;
    const merged = coalesceEdits(earlier, later);
    expect(merged.fields.labels).toEqual([102, 103, 104]);
    expect(merged.shownLabels).toEqual([101]);
    // Text fields still take the later value; an earlier edit without tags takes the later set.
    const text = op({ kind: 'editCard', cardId: 11, base: base(11), fields: { title: 'x' } }) as Edit;
    expect(coalesceEdits(text, later)).toMatchObject({ fields: { title: 'x', labels: [102, 104] }, shownLabels: [101, 102] });
  });

  it('reads a label change as added and removed ids against the base', () => {
    expect(labelDelta({ base: base(11), fields: { labels: [102] } })).toEqual({ added: [102], removed: [101] });
    expect(labelDelta({ base: base(11), fields: {} })).toEqual({ added: [], removed: [] });
  });
});

describe('applyOp', () => {
  it('createCard puts a temporary card at the bottom of its stack', () => {
    const next = applyOp(state(), EVERY_OP[0]);
    expect(shape(next)).toBe('To do: 11 12 13 -1 | Done: 21 | Later: ');
    expect(findCard(next, -1)).toMatchObject({ title: 'new', description: 'd', duedate: '2026-12-20', order: 3, done: null, labels: [] });
  });

  it('an edit held on a deleted tag (labelGone) still shows that tag while it waits', () => {
    const gone = { id: 109, title: 'Gone', color: '00ff00' };
    const held = {
      ...op({ kind: 'editCard', cardId: 12, base: base(12), fields: { labels: [109] }, shownLabels: [] }),
      hold: { conflict: 'c', label: gone },
    };
    expect(findCard(applyOp(state(), held), 12)?.labels).toEqual([gone]);
    // Not held: a tag the board doesn't list is not shown.
    expect(findCard(applyOp(state(), { ...held, hold: undefined }), 12)?.labels).toEqual([]);
  });

  it('createCard in a missing stack changes nothing', () => {
    const s = state();
    expect(applyOp(s, op({ kind: 'createCard', tempId: -1, stackId: 99, title: 'x', order: 0, fields: {} }))).toBe(s);
  });

  it('a create whose card is there already changes nothing (created before a restart: never shown twice)', () => {
    const s = state();
    expect(applyOp(s, op({ kind: 'createCard', tempId: 12, stackId: 10, title: 'x', order: 0, fields: {} }))).toBe(s);
    expect(applyOp(s, op({ kind: 'createStack', tempId: 30, title: 'Later', order: 2 }))).toBe(s);
    expect(applyOp(s, op({ kind: 'createLabel', tempId: red.id, title: 'Red', color: 'ff0000' }))).toBe(s);
  });

  it('editCard sets text fields and keeps every other card identical', () => {
    const s = state();
    const next = applyOp(s, EVERY_OP[1]);
    expect(findCard(next, 12)).toMatchObject({ title: 'renamed', description: 'x', duedate: null });
    expect(findCard(next, 11)).toBe(findCard(s, 11));
    expect(next.stacks[1]).toBe(s.stacks[1]);
  });

  it('editCard done keeps an earlier completion time and reopens with null', () => {
    const s = state();
    expect(findCard(applyOp(s, EVERY_OP[3]), 12)!.done).toBe(AT);
    expect(findCard(applyOp(s, op({ kind: 'editCard', cardId: 21, base: base(21), fields: { done: AT } })), 21)!.done).toBe(EARLIER);
    expect(findCard(applyOp(s, op({ kind: 'editCard', cardId: 21, base: base(21), fields: { done: null } })), 21)!.done).toBeNull();
  });

  it('editCard labels adds and removes relative to the base, using board definitions', () => {
    const s = state();
    expect(findCard(applyOp(s, EVERY_OP[4]), 11)!.labels).toEqual([red, blue]);
    const unassign = op({ kind: 'editCard', cardId: 11, base: base(11), fields: { labels: [] } });
    expect(findCard(applyOp(s, unassign), 11)!.labels).toEqual([]);
    // A label the board no longer has is not shown; one the card already has is not doubled.
    const gone = op({ kind: 'editCard', cardId: 12, base: base(12), fields: { labels: [999] } });
    expect(applyOp(s, gone)).toBe(s);
    const again = op({ kind: 'editCard', cardId: 11, base: base(12), fields: { labels: [101] } });
    expect(applyOp(s, again)).toBe(s);
  });

  it('editCard of a missing card changes nothing', () => {
    const s = state();
    expect(applyOp(s, op({ kind: 'editCard', cardId: 99, base: base(12), fields: { title: 'x' } }))).toBe(s);
  });

  it('moveCard into a done column renumbers the target and marks it done', () => {
    const next = applyOp(state(), EVERY_OP[5]);
    expect(shape(next)).toBe('To do: 12 13 | Done: 21 11 | Later: ');
    expect(findCard(next, 11)).toMatchObject({ stackId: 20, order: 1, done: AT });
    expect(findCard(next, 21)!.order).toBe(0);
  });

  it('moveCard out of a done column reopens; a reorder by index renumbers the stack', () => {
    const out = applyOp(state(), op({ kind: 'moveCard', cardId: 21, base: base(21), stackId: 10, index: 0, at: AT }));
    expect(shape(out)).toBe('To do: 21 11 12 13 | Done:  | Later: ');
    expect(findCard(out, 21)!.done).toBeNull();
    const reorder = applyOp(state(), op({ kind: 'moveCard', cardId: 13, base: base(13), stackId: 10, index: 0, at: AT }));
    expect(reorder.stacks[0].cards.map((c) => `${c.id}:${c.order}`)).toEqual(['13:0', '11:1', '12:2']);
  });

  it('archiveCard and deleteCard remove the card', () => {
    expect(shape(applyOp(state(), EVERY_OP[6]))).toBe('To do: 11 13 | Done: 21 | Later: ');
    expect(shape(applyOp(state(), EVERY_OP[7]))).toBe('To do: 11 12 | Done: 21 | Later: ');
  });

  it('createStack appends a temporary stack', () => {
    const next = applyOp(state(), EVERY_OP[8]);
    expect(next.stacks.map((s) => `${s.id}:${s.title}:${s.order}`)).toEqual(['10:To do:0', '20:Done:1', '30:Later:2', '-2:New:3']);
  });

  it('renameStack, moveStack and deleteStack', () => {
    expect(applyOp(state(), EVERY_OP[9]).stacks[2].title).toBe('Someday');
    expect(applyOp(state(), EVERY_OP[10]).stacks.map((s) => `${s.id}:${s.order}`)).toEqual(['30:0', '10:1', '20:2']);
    expect(shape(applyOp(state(), EVERY_OP[11]))).toBe('To do: 11 12 13 | Later: ');
  });

  it('createLabel adds a temporary label to the board', () => {
    expect(applyOp(state(), EVERY_OP[12]).board.labels).toEqual([red, blue, { id: -3, title: 'Green', color: '00ff00' }]);
  });

  it('updateLabel and deleteLabel change the board and every card using the label', () => {
    const renamed = applyOp(state(), EVERY_OP[13]);
    expect(renamed.board.labels[0]).toEqual({ ...red, title: 'Crimson' });
    expect(findCard(renamed, 11)!.labels).toEqual([{ ...red, title: 'Crimson' }]);
    const deleted = applyOp(state(), EVERY_OP[14]);
    expect(deleted.board.labels).toEqual([blue]);
    expect(findCard(deleted, 11)!.labels).toEqual([]);
  });

  it('updateBoard patches the board; archiveBoard and deleteBoard mark it removed', () => {
    expect(applyOp(state(), EVERY_OP[15]).board).toMatchObject({ title: 'Renamed', color: '123456' });
    const archived = applyOp(state(), EVERY_OP[16]);
    expect(archived).toMatchObject({ removed: true, board: { archived: true } });
    const deleted = applyOp(state(), EVERY_OP[17]);
    expect(deleted).toMatchObject({ removed: true, board: { archived: false } });
  });

  it('createBoard and comment ops leave the board view alone', () => {
    const s = state();
    for (const o of EVERY_OP.slice(18)) expect(applyOp(s, o)).toBe(s);
  });
});
