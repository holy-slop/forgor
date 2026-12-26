import { MemorySyncStore } from '../../sync/store';
import { LocalStore } from '../localStore';
import {
  addComment, archiveCard, createBoard, createCard, createColumn, createLabel, deleteBoard, deleteCard,
  deleteColumn, deleteLabel, deleteComment, editComment, moveCard, moveColumn, renameColumn, setCardDone,
  setDraft, updateBoard, updateCard, updateLabel,
} from '../boards';

function makeStore() {
  let n = 0;
  return new LocalStore(new MemorySyncStore(), { newId: () => `id${++n}` });
}

function setup() {
  const store = makeStore();
  const ids = store.transact((tx) => {
    const board = createBoard(tx, { title: 'B', color: '#fff' });
    const c1 = createColumn(tx, board, 'One');
    const c2 = createColumn(tx, board, 'Two');
    return { board, c1, c2 };
  });
  return { store, ...ids };
}

const orders = (store: LocalStore, col: string) =>
  Object.fromEntries((store.getState().index.cardsByColumn.get(col) ?? []).map((c) => [c.title, c.order]));

describe('boards', () => {
  it('creates a board with no columns and columns in order', () => {
    const { store, board, c1, c2 } = setup();
    const s = store.getState();
    expect(s.tables.boards.get(board)?.data).toMatchObject({ title: 'B', archived: false });
    expect(s.index.columnsByBoard.get(board)?.map((c) => [c.id, c.order])).toEqual([[c1, 0], [c2, 1]]);
  });

  it('updateBoard, renameColumn and moveColumn', () => {
    const { store, board, c1, c2 } = setup();
    store.transact((tx) => {
      updateBoard(tx, board, { title: 'X', archived: true });
      renameColumn(tx, c1, 'Uno');
      moveColumn(tx, c2, 0);
    });
    const s = store.getState();
    expect(s.tables.boards.get(board)?.data).toMatchObject({ title: 'X', archived: true, color: '#fff' });
    expect(s.index.columnsByBoard.get(board)?.map((c) => [c.title, c.order])).toEqual([['Two', 0], ['Uno', 1]]);
  });

  it('moveCard reorders like Deck', () => {
    const { store, c1, c2 } = setup();
    const [a, , c] = store.transact((tx) => ['a', 'b', 'c'].map((t) => createCard(tx, c1, t)));
    expect(orders(store, c1)).toEqual({ a: 0, b: 1, c: 2 });
    store.transact((tx) => moveCard(tx, c, c1, 0));
    expect(orders(store, c1)).toEqual({ c: 0, a: 1, b: 2 });
    store.transact((tx) => moveCard(tx, a, c2, 0));
    expect(orders(store, c2)).toEqual({ a: 0 });
    expect(orders(store, c1)).toEqual({ c: 0, b: 2 });
    expect(store.getState().tables.cards.get(a)?.data.columnId).toBe(c2);
  });

  it('cascades, and nothing deleted comes back after a relaunch', async () => {
    const { store, board, c1, c2 } = setup();
    const r = store.transact((tx) => {
      const l = createLabel(tx, board, 'L', '#000');
      const k1 = createCard(tx, c1, 'k1');
      const k2 = createCard(tx, c2, 'k2');
      const k3 = createCard(tx, c1, 'k3');
      archiveCard(tx, k3);
      addComment(tx, k1, 'hi', '2026-01-01T00:00:00Z');
      addComment(tx, k2, 'yo', '2026-01-01T00:00:00Z');
      setDraft(tx, `comment:${k1}`, { text: 'x' });
      setDraft(tx, `description:${k2}`, { text: 'y' });
      return { l, k1, k2, k3 };
    });
    store.transact((tx) => deleteColumn(tx, c1));
    let t = store.getState().tables;
    expect([...t.cards.keys()]).toEqual([r.k2]);
    expect(t.columns.has(c1)).toBe(false);
    expect(t.comments.size).toBe(1);
    expect([...t.drafts.keys()]).toEqual([`description:${r.k2}`]);
    expect(t.labels.size).toBe(1);
    await store.persisted();
    store.transact((tx) => deleteBoard(tx, board));
    t = store.getState().tables;
    for (const name of ['boards', 'columns', 'cards', 'labels', 'comments', 'drafts'] as const) {
      expect(t[name].size).toBe(0);
    }
    await store.persisted();
    expect(await store.records.scan('')).toEqual([]);
    const relaunched = new LocalStore(store.records);
    await relaunched.hydrate();
    const after = relaunched.getState();
    expect(relaunched.storageIssues()).toEqual([]);
    for (const name of ['boards', 'columns', 'cards', 'labels', 'comments', 'drafts'] as const) {
      expect(after.tables[name].size).toBe(0);
    }
    expect(after.index.cardsByColumn.size + after.index.labelsByBoard.size + after.index.commentsByCard.size).toBe(0);
  });

  it('deleteBoard and deleteColumn throw on a missing id', () => {
    const { store } = setup();
    expect(() => store.transact((tx) => deleteBoard(tx, 'nope'))).toThrow('board not found');
    expect(() => store.transact((tx) => deleteColumn(tx, 'nope'))).toThrow('column not found');
  });

  it('deleteCard cascades comments and drafts', () => {
    const { store, c1 } = setup();
    const k = store.transact((tx) => {
      const k = createCard(tx, c1, 'k');
      addComment(tx, k, 'hi', '2026-01-01T00:00:00Z');
      setDraft(tx, `comment:${k}`, { text: 'x' });
      return k;
    });
    store.transact((tx) => deleteCard(tx, k));
    const t = store.getState().tables;
    expect(t.cards.size + t.comments.size + t.drafts.size).toBe(0);
  });

  it('createCard fields, updateCard, setCardDone, archiveCard', () => {
    const { store, board, c1 } = setup();
    const k = store.transact((tx) =>
      createCard(tx, c1, 'k', { description: 'd', due: '2026-02-01' }, '2026-01-05T00:00:00Z'));
    expect(store.getState().tables.cards.get(k)?.data).toMatchObject({
      boardId: board, columnId: c1, description: 'd', due: '2026-02-01', createdAt: '2026-01-05T00:00:00Z',
      done: null, archived: false, labelIds: [],
    });
    store.transact((tx) => {
      updateCard(tx, k, { title: 'K' });
      setCardDone(tx, k, '2026-01-06T00:00:00Z');
    });
    expect(store.getState().tables.cards.get(k)?.data).toMatchObject({ title: 'K', done: '2026-01-06T00:00:00Z' });
    store.transact((tx) => archiveCard(tx, k));
    expect(store.getState().index.cardsByColumn.get(c1) ?? []).toEqual([]);
  });

  it('createLabel returns the existing label for the same tagKey', () => {
    const { store, board } = setup();
    const [a, b] = store.transact((tx) => [createLabel(tx, board, 'Work', '#111'), createLabel(tx, board, ' work ', '#222')]);
    expect(b).toBe(a);
    expect(store.getState().tables.labels.size).toBe(1);
  });

  it("updateLabel onto another label's name merges", () => {
    const { store, board, c1 } = setup();
    const r = store.transact((tx) => {
      const A = createLabel(tx, board, 'A', '#1');
      const B = createLabel(tx, board, 'B', '#2');
      const k1 = createCard(tx, c1, 'k1');
      const k2 = createCard(tx, c1, 'k2');
      updateCard(tx, k1, { labelIds: [A, B] });
      updateCard(tx, k2, { labelIds: [A] });
      return { A, B, k1, k2 };
    });
    store.transact((tx) => updateLabel(tx, r.A, { title: 'b' }));
    const t = store.getState().tables;
    expect([...t.labels.keys()]).toEqual([r.B]);
    expect(t.cards.get(r.k1)?.data.labelIds).toEqual([r.B]);
    expect(t.cards.get(r.k2)?.data.labelIds).toEqual([r.B]);
  });

  it('updateLabel renames and recolours without a clash', () => {
    const { store, board } = setup();
    const a = store.transact((tx) => createLabel(tx, board, 'A', '#1'));
    store.transact((tx) => updateLabel(tx, a, { title: 'Z', color: '#9' }));
    expect(store.getState().tables.labels.get(a)?.data).toMatchObject({ title: 'Z', color: '#9' });
  });

  it('deleteLabel removes it from cards', () => {
    const { store, board, c1 } = setup();
    const r = store.transact((tx) => {
      const A = createLabel(tx, board, 'A', '#1');
      const B = createLabel(tx, board, 'B', '#2');
      const k = createCard(tx, c1, 'k');
      updateCard(tx, k, { labelIds: [A, B] });
      return { A, B, k };
    });
    store.transact((tx) => deleteLabel(tx, r.A));
    expect(store.getState().tables.cards.get(r.k)?.data.labelIds).toEqual([r.B]);
    expect(store.getState().tables.labels.has(r.A)).toBe(false);
  });

  it('comments', () => {
    const { store, c1 } = setup();
    const { k, m } = store.transact((tx) => {
      const k = createCard(tx, c1, 'k');
      return { k, m: addComment(tx, k, 'hi', '2026-01-01T00:00:00Z') };
    });
    expect(store.getState().tables.comments.get(m)?.data).toMatchObject({ cardId: k, author: '', mine: true, message: 'hi' });
    store.transact((tx) => editComment(tx, m, 'edited'));
    expect(store.getState().tables.comments.get(m)?.data.message).toBe('edited');
    store.transact((tx) => deleteComment(tx, m));
    expect(store.getState().tables.comments.size).toBe(0);
  });

  it("someone else's comment can be neither edited nor deleted", () => {
    const { store, c1 } = setup();
    const k = store.transact((tx) => createCard(tx, c1, 'k'));
    store.transact((tx) => tx.put('comments', 'theirs', { id: 'theirs', cardId: k, message: 'Looks good', author: 'Alice', createdAt: '2026-01-01T00:00:00Z', mine: false }));
    store.transact((tx) => editComment(tx, 'theirs', 'edited'));
    expect(store.getState().tables.comments.get('theirs')?.data.message).toBe('Looks good');
    store.transact((tx) => deleteComment(tx, 'theirs'));
    expect(store.getState().tables.comments.get('theirs')?.data.message).toBe('Looks good');
  });

  it('setDraft increments rev and null deletes', () => {
    const { store } = setup();
    store.transact((tx) => setDraft(tx, 'comment:x', { text: 'a' }));
    store.transact((tx) => setDraft(tx, 'comment:x', { text: 'b', plain: true }));
    expect(store.getState().tables.drafts.get('comment:x')?.data).toEqual({ key: 'comment:x', text: 'b', plain: true, rev: 2 });
    store.transact((tx) => setDraft(tx, 'comment:x', null));
    expect(store.getState().tables.drafts.size).toBe(0);
  });
});
