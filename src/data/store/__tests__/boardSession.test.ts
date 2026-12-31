import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

import { MemorySyncStore } from '../../sync/store';
import { BoardSession } from '../boardSession';
import { createBoard, createCard, createColumn, updateBoard } from '../boards';
import { LocalStore } from '../localStore';

const NOW = '2026-01-02T03:04:05.000Z';

function makeStore(records = new MemorySyncStore()) {
  let n = 0;
  return new LocalStore(records, { newId: () => `id${++n}` });
}

function setup() {
  const store = makeStore();
  const ids = store.transact((tx) => {
    const board = createBoard(tx, { title: 'B', color: '#fff' });
    const c1 = createColumn(tx, board, 'One');
    const c2 = createColumn(tx, board, 'Two');
    const k1 = createCard(tx, c1, 'first');
    return { board, c1, c2, k1 };
  });
  const session = new BoardSession(store, ids.board, () => NOW);
  return { store, session, ...ids };
}

describe('BoardSession', () => {
  it('getSnapshot lists columns in order with their open cards', () => {
    const { store, session, board, c1, c2, k1 } = setup();
    store.setSync('boards', board, { backend: 'deck' });
    const archived = session.createCard(c1, 'gone');
    session.archiveCard(archived);
    const snap = session.getSnapshot();
    expect(snap.board.title).toBe('B');
    expect(snap.columns.map((c) => c.id)).toEqual([c1, c2]);
    expect(snap.columns[0].cards.map((c) => c.id)).toEqual([k1]);
    expect(snap.removed).toBeUndefined();
  });

  it('a snapshot keeps the view of every column whose cards did not change', () => {
    const { session, c1, c2, k1 } = setup();
    const before = session.getSnapshot();
    session.createCard(c1, 'second');
    const added = session.getSnapshot();
    // The Columns view's other pages skip rendering only if their column stays the same object.
    expect(added.columns[0]).not.toBe(before.columns[0]);
    expect(added.columns[1]).toBe(before.columns[1]);
    session.setDone(k1, true);
    session.note('a notice');
    const later = session.getSnapshot();
    expect(later.columns[1]).toBe(before.columns[1]);
    session.renameColumn(c2, 'Renamed');
    expect(session.getSnapshot().columns[1]).toMatchObject({ id: c2, title: 'Renamed', cards: [] });
  });

  it('setDone writes now() as done and clears it', () => {
    const { session, k1 } = setup();
    session.setDone(k1, true);
    expect(session.card(k1)?.done).toBe(NOW);
    session.setDone(k1, false);
    expect(session.card(k1)?.done).toBeNull();
  });

  it('deleteBoard keeps the last board with removed deleted', () => {
    const { session } = setup();
    session.deleteBoard();
    const snap = session.getSnapshot();
    expect(snap.removed).toBe('deleted');
    expect(snap.board.title).toBe('B');
    expect(session.createColumn('x')).toBe('');
    expect(() => session.updateBoard({ title: 'y' })).not.toThrow();
  });

  it('a board deleted here is not gone; one deleted elsewhere is, and says nothing until it is back', () => {
    const { store, session, board } = setup();
    const row = store.getState().tables.boards.get(board)!;
    const purge = () => store.transact((tx) => tx.purge('boards', board), { source: 'sync' });
    session.deleteBoard();
    expect(session.getSnapshot()).toMatchObject({ removed: 'deleted' });
    expect(session.getSnapshot().gone).toBeUndefined();
    store.transact((tx) => tx.putRow('boards', board, row));
    expect(session.getSnapshot().removed).toBeUndefined();
    purge();
    expect(session.getSnapshot()).toMatchObject({ removed: 'deleted', gone: true });
    session.recoverTitle('milk');
    expect(session.getSnapshot()).toMatchObject({ recoveredTitle: 'milk' });
    expect(session.getSnapshot().notice).toBeUndefined();
    store.transact((tx) => tx.putRow('boards', board, row));
    expect(session.getSnapshot()).toMatchObject({ recoveredTitle: 'milk', notice: expect.stringContaining('Tap Add') });
    expect(session.getSnapshot().gone).toBeUndefined();
  });

  it('archiveBoard sets removed archived', () => {
    const { store, session, board } = setup();
    store.setSync('boards', board, { backend: 'deck' });
    session.archiveBoard();
    expect(session.getSnapshot().removed).toBe('archived');
  });

  it('offers archiving only while the board has a sync backend (a device board has no archive)', () => {
    const { store, session, board, k1 } = setup();
    const before = session.getSnapshot();
    expect(before.archivable).toBe(false);
    session.archiveCard(k1);
    session.archiveBoard();
    expect(session.card(k1)?.archived).toBe(false);
    expect(session.getSnapshot().removed).toBeUndefined();
    store.setSync('boards', board, { backend: 'deck' });
    expect(session.getSnapshot().archivable).toBe(true);
    session.archiveCard(k1);
    expect(session.card(k1)?.archived).toBe(true);
    store.setSync('boards', board, undefined);
    expect(session.getSnapshot().archivable).toBe(false);
  });

  it('writeComment add, edit and delete', () => {
    const { session, k1 } = setup();
    session.writeComment(k1, { kind: 'add', message: 'hi' });
    const [c] = session.comments(k1);
    expect(c).toMatchObject({ message: 'hi', createdAt: NOW, mine: true });
    session.writeComment(k1, { kind: 'edit', id: c.id, message: 'yo' });
    expect(session.comments(k1)[0].message).toBe('yo');
    session.writeComment(k1, { kind: 'delete', id: c.id });
    expect(session.comments(k1)).toEqual([]);
    session.writeComment(k1, { kind: 'delete', id: 'missing' });
  });

  it('the comment draft survives a new session on the same store', async () => {
    const records = new MemorySyncStore();
    const store = makeStore(records);
    const { board, k1 } = store.transact((tx) => {
      const b = createBoard(tx, { title: 'B', color: '#fff' });
      const c = createColumn(tx, b, 'One');
      return { board: b, k1: createCard(tx, c, 'first') };
    });
    new BoardSession(store, board).setCommentDraft(k1, 'half written');
    await store.persisted();
    const again = makeStore(records);
    await again.hydrate();
    const session = new BoardSession(again, board);
    expect(session.commentDraft(k1)).toBe('half written');
    session.setCommentDraft(k1, '');
    expect(session.commentDraft(k1)).toBe('');
  });

  it('a read-only board refuses card edits with a notice', () => {
    const { store, session, board, c1, k1 } = setup();
    store.transact((tx) => {
      const row = tx.get('boards', board)!.data;
      tx.put('boards', board, { ...row, canEdit: false, canManage: false });
    });
    session.updateCard(k1, { title: 'nope' });
    expect(session.card(k1)?.title).toBe('first');
    const snap = session.getSnapshot();
    expect(snap.notice).toBe('This board is read-only.');
    expect(session.createCard(c1, 'x')).toBe('');
    session.clearNotice(session.getSnapshot().noticeId);
    expect(session.getSnapshot().notice).toBeUndefined();
    session.renameColumn(c1, 'Z');
    expect(session.getSnapshot().columns[0].title).toBe('One');
  });

  it('writes to a card that went (deleted between render and Done) are silent no-ops', () => {
    const { store, session, board, c2, k1 } = setup();
    const labelId = session.createLabel('L', '#f00');
    store.transact((tx) => tx.remove('cards', k1));
    const before = store.getState();
    session.updateCard(k1, { title: 'typed', description: 'text' });
    session.setDone(k1, true);
    session.assignLabel(k1, labelId);
    session.moveCardToColumnEnd(k1, c2);
    expect(store.getState()).toBe(before);
    expect(session.card(k1)).toBeUndefined();
    expect(session.getSnapshot().notice).toBeUndefined();
    expect(store.getState().tables.boards.get(board)).toBeDefined();
  });

  it('a read-only board takes no comment draft text; a draft kept from before can still be cleared', () => {
    const { store, session, board, k1 } = setup();
    session.setCommentDraft(k1, 'written before');
    store.transact((tx) => {
      const row = tx.get('boards', board)!.data;
      tx.put('boards', board, { ...row, canEdit: false });
    });
    session.setCommentDraft(k1, 'written before, and more');
    expect(session.commentDraft(k1)).toBe('written before');
    session.setCommentDraft(k1, '');
    expect(session.commentDraft(k1)).toBe('');
    session.setCommentDraft(k1, 'new');
    expect(session.commentDraft(k1)).toBe('');
  });

  it('comments of others can be neither edited nor deleted', () => {
    const { store, session, k1 } = setup();
    store.transact((tx) => tx.put('comments', 'theirs', { id: 'theirs', cardId: k1, message: 'Looks good', author: 'Alice', createdAt: NOW, mine: false }));
    session.writeComment(k1, { kind: 'edit', id: 'theirs', message: 'Changed' });
    expect(store.getState().tables.comments.get('theirs')?.data.message).toBe('Looks good');
    session.writeComment(k1, { kind: 'delete', id: 'theirs' });
    expect(store.getState().tables.comments.get('theirs')?.data.message).toBe('Looks good');
  });

  it('snapshot identity is stable when another board changes', () => {
    const { store, session } = setup();
    const before = session.getSnapshot();
    store.transact((tx) => {
      const other = createBoard(tx, { title: 'O', color: '#000' });
      createColumn(tx, other, 'c');
      updateBoard(tx, other, { title: 'O2' });
    });
    expect(session.getSnapshot()).toBe(before);
    session.createColumn('Three');
    expect(session.getSnapshot()).not.toBe(before);
  });

  it('recoverTitle sets a title and notice; unknown targets are no-ops', () => {
    const { session } = setup();
    session.recoverTitle('t');
    const snap = session.getSnapshot();
    expect(snap.recoveredTitle).toBe('t');
    session.clearNotice(999);
    expect(session.getSnapshot().notice).toBeDefined();
    session.clearRecoveredTitle();
    expect(session.getSnapshot().recoveredTitle).toBeUndefined();
    session.moveCard('nope', 'nope', 0);
    session.deleteLabel('nope');
    session.assignLabel('nope', 'nope');
  });

  it('labels and card moves', () => {
    const { session, c2, k1 } = setup();
    const l = session.createLabel('Bug', '#f00');
    session.assignLabel(k1, l);
    expect(session.card(k1)?.labelIds).toEqual([l]);
    session.unassignLabel(k1, l);
    expect(session.card(k1)?.labelIds).toEqual([]);
    session.moveCard(k1, c2, 0);
    expect(session.cardsOf(c2).map((c) => c.id)).toEqual([k1]);
    session.deleteColumn(c2);
    expect(session.card(k1)).toBeUndefined();
  });
});

/** Every app and script source file (tests left out). */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : sources(path);
    return /\.tsx?$/.test(path) ? [path] : [];
  });
}

it('no code path writes a description draft', () => {
  // Only comment drafts are written: a `description:<cardId>` draft key appears nowhere, and the
  // board session has no description-draft methods (the card sheet writes the description on Done).
  const root = join(__dirname, '../../../..');
  const named = [...sources(join(root, 'src')), ...sources(join(root, 'scripts'))]
    .filter((path) => /description:\$\{|['"`]description:['"`]/.test(readFileSync(path, 'utf8')));
  expect(named.map((path) => path.slice(root.length + 1))).toEqual([]);
  for (const method of ['descriptionDraft', 'saveDescription', 'discardDescription']) {
    expect(method in BoardSession.prototype).toBe(false);
  }
});
