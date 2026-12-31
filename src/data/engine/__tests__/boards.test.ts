import type { Card, Column, Comment, Label } from '../../../model';
import { deckHttpError } from '../../deck/transport';
import {
  addComment, archiveCard, createBoard, createCard, createColumn, deleteBoard, deleteComment, editComment, moveCard, renameColumn, setDraft, updateBoard,
  updateCard, updateLabel,
} from '../../store/boards';
import type { Row } from '../../store/types';
import { conflictId, type Conflict } from '../../sync/conflicts';
import type { CardSync } from '../types';
import { BACKEND, boardRow, harness, pullBoard, type Harness } from './harness';

const BOARDS = { kind: 'boards' } as const;
const DEVICE = { id: 'device', label: 'Keep on This iPhone' };
const DISCARD = { id: 'discard', label: 'Discard' };
const RETRY = { id: 'retry', label: 'Try Again' };
const DISCARD_MINE = { id: 'discard', label: 'Discard My Change' };
const KEEP = { id: 'keep', label: 'Keep Board' };
const NOW = '2026-12-25T10:00:00.000Z';

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const conflictOf = (h: Harness, id: string, kind: Conflict['kind']) => conflicts(h).find((c) => c.id === conflictId(BOARDS, id, kind));
const option = (option: string) => ({ kind: 'option' as const, option });
const rowsOf = <T>(table: ReadonlyMap<string, Row<T>>, test: (data: T) => boolean) => [...table.values()].filter((r) => test(r.data));

/** The requests the device sent to Deck since `from` that change something. */
const writes = (h: Harness, from: number) => h.deck.calls.slice(from).filter((call) => !call.startsWith('GET'));

/** A board made here while the backend is connected (Task 7's workspace sets `sync.backend`). */
function newBoard(h: Harness, title: string, color = '#FF9500'): string {
  let id = '';
  h.edit((tx) => {
    id = createBoard(tx, { title, color });
    tx.setSync('boards', id, { backend: BACKEND });
  });
  return id;
}

/** The board "Plans" on the server and the device, with a column, a tag, a card and two comments as rows. */
async function synced() {
  const h = await harness({ deck: true });
  const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9', labels: [{ title: 'Red', color: 'FF0000' }] });
  const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
  const remoteCard = h.deck.addCard(todo, { title: 'Draft', description: 'Text' });
  h.deck.addComment(remoteCard, { message: 'First' });
  h.deck.addComment(remoteCard, { message: 'Second' });
  expect(await h.pass()).toEqual([]);
  await pullBoard(h, 'Plans');
  const id = h.boardId('Plans');
  const tables = () => h.store.getState().tables;
  const column = rowsOf(tables().columns, (c: Column) => c.boardId === id)[0].data.id;
  const label = rowsOf(tables().labels, (l: Label) => l.boardId === id)[0].data.id;
  const card = rowsOf(tables().cards, (c: Card) => c.boardId === id)[0].data.id;
  const comment = (message: string) => rowsOf(tables().comments, (c: Comment) => c.cardId === card && c.message === message)[0].data.id;
  const [first, second] = [comment('First'), comment('Second')];
  return { h, id, remote, todo, remoteCard, column, label, card, first, second, tables };
}

describe('listing', () => {
  it('pulls the listed boards into the store', async () => {
    const h = await harness({ deck: true });
    const plans = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
    h.deck.addBoard({ title: 'Shared', color: 'ff0000', canEdit: false, canManage: false });
    h.deck.addBoard({ title: 'Old', color: '000000', archived: true });
    expect(await h.pass()).toEqual([]);

    const id = h.boardId('Plans');
    expect(boardRow(h, id)).toEqual({
      data: { id, title: 'Plans', color: '0082c9', archived: false, canEdit: true, canManage: true },
      sync: {
        backend: BACKEND, remote: { id: plans, token: String(h.deck.board(plans)!.lastModified), contentToken: String(h.deck.board(plans)!.lastModified) },
        base: { title: 'Plans', color: '0082c9' },
      },
      origin: expect.objectContaining({ id: plans, title: 'Plans' }),
    });
    expect(boardRow(h, h.boardId('Shared'))?.data).toEqual(expect.objectContaining({ canEdit: false, canManage: false }));
    expect(() => h.boardId('Old')).toThrow();

    // Rights are the server's: taken as they are listed, never sent back.
    h.deck.setRights(plans, { canManage: false });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(boardRow(h, id)?.data.canManage).toBe(false);
    expect(writes(h, from)).toEqual([]);
    expect(conflicts(h)).toEqual([]);

    const batch = jest.spyOn(h.records, 'batch');
    expect(await h.pass()).toEqual([]);
    expect(batch).not.toHaveBeenCalled();
  });

  it('a server without Deck skips the boards step', async () => {
    const { h, id } = await synced();
    h.deckFaults.before = (req) => (req.path.startsWith('/boards') ? deckHttpError(404) : undefined);
    expect(await h.pass()).toEqual([]);
    expect(h.engine.stalled()).toBe(false);
    expect(boardRow(h, id)?.sync?.remote).toBeDefined();
    expect(h.store.getState().tables.lists.size).toBe(2);
    expect(h.removedBoards).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('creates', () => {
  it('a board created here is created once; a lost POST is adopted by its stamp', async () => {
    const h = await harness({ deck: true });
    const ideas = newBoard(h, 'Ideas');
    expect(await h.pass()).toEqual([]);
    expect(h.deck.calls.filter((c) => c === 'POST /boards')).toHaveLength(1);
    const ideasRemote = boardRow(h, ideas)?.sync?.remote?.id;
    expect(h.deck.board(ideasRemote!)?.title).toBe('Ideas');
    expect(boardRow(h, ideas)?.sync).toEqual({
      backend: BACKEND, remote: { id: ideasRemote, token: expect.any(String), contentToken: expect.any(String) }, base: { title: 'Ideas', color: expect.any(String) },
    });

    // The POST lands, its answer is lost; the app restarts.
    const trip = newBoard(h, 'Trip');
    h.deckFaults.after = (req) => (req.method === 'POST' && req.path === '/boards' ? new TypeError('Network request failed') : undefined);
    expect(await h.pass()).toEqual(['offline']);
    expect(boardRow(h, trip)?.sync).toEqual({ backend: BACKEND, sent: { at: NOW, known: [String(ideasRemote)] } });
    await h.restart();
    h.deckFaults.after = undefined;

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const onServer = (await h.deckCloud.listBoards()).filter((b) => b.title === 'Trip');
    expect(onServer).toHaveLength(1);
    expect(boardRow(h, trip)?.sync).toEqual({
      backend: BACKEND, remote: { id: onServer[0].id, token: expect.any(String), contentToken: expect.any(String) }, base: { title: 'Trip', color: onServer[0].color },
    });

    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('a board create the server refuses waits on a readOnly conflict; Keep on This iPhone keeps it', async () => {
    const h = await harness({ deck: true });
    const id = newBoard(h, 'Trip');
    h.deckFaults.before = (req) => (req.method === 'POST' ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]);
    const conflict = conflictOf(h, id, 'readOnly');
    expect(conflict).toEqual(expect.objectContaining({
      owner: BOARDS, object: { type: 'board', key: id, title: 'Trip', where: 'Boards' }, kind: 'readOnly', options: [DEVICE, RETRY, DISCARD],
      detail: { texts: ['Trip'], reason: 'createRefused' },
    }));
    expect(await h.pass()).toEqual([]);
    expect(h.deck.calls.filter((c) => c === 'POST /boards')).toHaveLength(1);

    await h.center.resolve(conflict!.id, option('device'));
    expect(boardRow(h, id)).toEqual({ data: expect.objectContaining({ title: 'Trip' }) });
    expect(conflicts(h)).toEqual([]);
  });
});

describe('fields', () => {
  it('a board renamed on both sides is a fields conflict', async () => {
    const { h, id, remote } = await synced();
    h.edit((tx) => updateBoard(tx, id, { title: 'Mine' }));
    await h.deckCloud.updateBoard(remote, { title: 'Theirs' });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);

    const conflict = conflictOf(h, id, 'fields');
    expect(conflict).toEqual(expect.objectContaining({
      owner: BOARDS, object: { type: 'board', key: id, title: 'Mine', where: 'Boards' }, kind: 'fields',
      fields: [{ field: 'title', label: 'Name', type: 'scalar', base: 'Plans', mine: 'Mine', cloud: 'Theirs' }],
    }));
    expect(boardRow(h, id)?.sync?.held).toBe(conflict!.id);

    await h.center.resolve(conflict!.id, { kind: 'fields', choices: { title: 'mine' } });
    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.title).toBe('Mine');
    expect(boardRow(h, id)?.sync).toEqual(expect.objectContaining({ base: { title: 'Mine', color: '0082c9' } }));
    expect(boardRow(h, id)?.sync?.held).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('a colour changed here and a name changed in the cloud merge: only the colour is sent', async () => {
    const { h, id, remote } = await synced();
    h.edit((tx) => updateBoard(tx, id, { color: '#FF2D55' }));
    await h.deckCloud.updateBoard(remote, { title: 'Theirs' });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`PUT /boards/${remote}`]);
    expect(h.deck.board(remote)).toEqual(expect.objectContaining({ title: 'Theirs', color: 'FF2D55' }));
    expect(boardRow(h, id)?.data).toEqual(expect.objectContaining({ title: 'Theirs', color: '#FF2D55' }));
    expect(conflicts(h)).toEqual([]);

    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('a refused board rename keeps the typed title; Try Again sends it', async () => {
    const { h, id, remote } = await synced();
    h.edit((tx) => updateBoard(tx, id, { title: 'Mine' }));
    h.deckFaults.before = (req) => (req.method === 'PUT' && req.path === `/boards/${remote}` ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]);
    h.deckFaults.before = undefined;
    expect(boardRow(h, id)?.data.title).toBe('Mine');
    expect(boardRow(h, id)?.sync?.refused).toEqual({ message: expect.any(String), attempts: 1 });
    const conflict = conflictOf(h, id, 'readOnly');
    expect(conflict).toEqual(expect.objectContaining({
      object: { type: 'board', key: id, title: 'Mine', where: 'Boards' }, options: [RETRY, DISCARD_MINE],
      detail: expect.objectContaining({ reason: 'refused', texts: expect.arrayContaining(['Mine']) }),
    }));
    // Refused: never sent again on its own, and the next listing keeps the typed title.
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(boardRow(h, id)?.data.title).toBe('Mine');

    await h.center.resolve(conflict!.id, option('retry'));
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([`PUT /boards/${remote}`]);
    expect(h.deck.board(remote)?.title).toBe('Mine');
    expect(boardRow(h, id)?.sync).toEqual(expect.objectContaining({ base: { title: 'Mine', color: '0082c9' } }));
    expect(conflicts(h)).toEqual([]);
  });

  it('Discard My Change rolls a refused board rename back', async () => {
    const { h, id, remote } = await synced();
    h.edit((tx) => updateBoard(tx, id, { title: 'Mine' }));
    h.deckFaults.before = (req) => (req.method === 'PUT' && req.path === `/boards/${remote}` ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]);
    h.deckFaults.before = undefined;
    await h.center.resolve(conflictOf(h, id, 'readOnly')!.id, option('discard'));
    expect(boardRow(h, id)?.data.title).toBe('Plans');
    expect(boardRow(h, id)?.sync?.refused).toBeUndefined();
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(h.deck.board(remote)?.title).toBe('Plans');
    expect(conflicts(h)).toEqual([]);
  });
});

describe('lost rights (#48)', () => {
  it("lost edit rights roll back the board's changes, comments included, and keep the draft", async () => {
    const { h, id, remote, column, label, card, first, second, tables } = await synced();
    let added = '';
    let freshColumn = '';
    let freshCard = '';
    h.edit((tx) => {
      updateBoard(tx, id, { title: 'Mine' });
      renameColumn(tx, column, 'Doing');
      updateLabel(tx, label, { title: 'Crimson' });
      updateCard(tx, card, { title: 'Edited' });
      added = addComment(tx, card, 'New', NOW);
      editComment(tx, first, 'Changed');
      deleteComment(tx, second);
      setDraft(tx, `comment:${card}`, { text: 'typing' });
      freshColumn = createColumn(tx, id, 'Fresh');
      freshCard = createCard(tx, column, 'New card', {}, NOW);
    });
    h.deck.setRights(remote, { canEdit: false, canManage: false });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);

    expect(boardRow(h, id)?.data).toEqual({ id, title: 'Plans', color: '0082c9', archived: false, canEdit: false, canManage: false });
    expect(tables().columns.get(column)?.data.title).toBe('To do');
    expect(tables().columns.has(freshColumn)).toBe(false);
    expect(tables().labels.get(label)?.data.title).toBe('Red');
    expect(tables().cards.get(card)?.data.title).toBe('Draft');
    expect(tables().cards.has(freshCard)).toBe(false);
    expect(tables().comments.has(added)).toBe(false);
    expect(tables().comments.get(first)?.data.message).toBe('First');
    expect(tables().comments.get(second)?.sync?.deleted).toBeUndefined();
    expect(tables().drafts.get(`comment:${card}`)?.data.text).toBe('typing');
    expect(conflicts(h)).toEqual([]);
  });

  it('lost manage rights roll back column changes but send card edits', async () => {
    const { h, id, remote, remoteCard, column, label, card, tables } = await synced();
    let freshColumn = '';
    let added = '';
    h.edit((tx) => {
      updateBoard(tx, id, { title: 'Mine' });
      renameColumn(tx, column, 'Doing');
      updateLabel(tx, label, { title: 'Crimson' });
      freshColumn = createColumn(tx, id, 'Fresh');
      updateCard(tx, card, { title: 'Edited' });
      added = addComment(tx, card, 'New', NOW);
    });
    h.deck.setRights(remote, { canManage: false });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from).filter((call) => !call.includes('/cards'))).toEqual([]);

    expect(boardRow(h, id)?.data).toEqual(expect.objectContaining({ title: 'Plans', canEdit: true, canManage: false }));
    expect(tables().columns.get(column)?.data.title).toBe('To do');
    expect(tables().columns.has(freshColumn)).toBe(false);
    expect(tables().labels.get(label)?.data.title).toBe('Red');
    // The card edit and the comment need edit rights only: they stay, and the edit is sent.
    const kept = tables().cards.get(card)!;
    expect(kept.data.title).toBe('Edited');
    expect(h.deck.card(remoteCard)?.title).toBe('Edited');
    expect((kept.sync as CardSync).base?.title).toBe('Edited');
    expect(tables().comments.get(added)?.data.message).toBe('New');
    expect(conflicts(h)).toEqual([]);
  });

  it('lost manage rights move new cards of a discarded new column to the end of the first cloud column', async () => {
    const { h, id, remote, todo, column, tables } = await synced();
    let freshColumn = '';
    let note = '';
    let second = '';
    h.edit((tx) => {
      freshColumn = createColumn(tx, id, 'Fresh');
      note = createCard(tx, freshColumn, 'Important note', { description: 'Do not lose this' }, NOW);
      second = createCard(tx, freshColumn, 'Second note', {}, NOW);
    });
    h.deck.setRights(remote, { canManage: false });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST /boards/${remote}/stacks/${todo}/cards`, `POST /boards/${remote}/stacks/${todo}/cards`]);

    expect(tables().columns.has(freshColumn)).toBe(false);
    expect(tables().cards.get(note)?.data).toEqual(expect.objectContaining({ columnId: column, title: 'Important note', description: 'Do not lose this' }));
    expect(tables().cards.get(second)?.data.columnId).toBe(column);
    const cloud = (await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)!.cards;
    expect(cloud.map((c) => c.title)).toEqual(['Draft', 'Important note', 'Second note']);
    expect(cloud[1].description).toBe('Do not lose this');
    expect(conflicts(h)).toEqual([]);
  });

  it('lost manage rights on a board without a column in the cloud: a new column’s card goes, with a notice', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Empty', color: '0082c9' });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Empty');
    let freshColumn = '';
    let note = '';
    h.edit((tx) => {
      freshColumn = createColumn(tx, id, 'Fresh');
      note = createCard(tx, freshColumn, 'Important note', { description: 'Do not lose this' }, NOW);
    });
    h.deck.setRights(remote, { canManage: false });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const tables = h.store.getState().tables;
    expect(tables.columns.has(freshColumn)).toBe(false);
    expect(tables.cards.has(note)).toBe(false);
    expect(h.notices).toEqual([{ listId: id, message: '"Important note" was removed with its new column: the board has no other column for it.' }]);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('gone and removed', () => {
  it('a board gone with pending work is kept on the device', async () => {
    const { h, id, remote, column, card, first, tables } = await synced();
    h.edit((tx) => updateCard(tx, card, { title: 'Edited' }));
    await h.deckCloud.deleteBoard(remote);
    expect(await h.pass()).toEqual([]);

    const conflict = conflictOf(h, id, 'containerGone');
    expect(conflict).toEqual(expect.objectContaining({
      owner: BOARDS, object: { type: 'board', key: id, title: 'Plans', where: 'Boards' }, kind: 'containerGone', options: [DEVICE, DISCARD],
      detail: { texts: ['Plans', 'Edited'] },
    }));
    expect(boardRow(h, id)?.sync).toBeDefined();
    expect(h.removedBoards).toEqual([]);

    await h.center.resolve(conflict!.id, option('device'));
    expect(boardRow(h, id)).toEqual({ data: { id, title: 'Plans', color: '0082c9', archived: false, canEdit: true, canManage: true }, origin: expect.anything() });
    expect(tables().cards.get(card)).toEqual({ data: expect.objectContaining({ title: 'Edited' }), origin: expect.anything() });
    expect(tables().columns.get(column)?.sync).toBeUndefined();
    expect(tables().comments.get(first)?.sync).toBeUndefined();
    expect(conflicts(h)).toEqual([]);

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(boardRow(h, id)?.data.title).toBe('Plans');
  });

  it('archiving here while the cloud added a card asks first', async () => {
    const { h, id, remote, todo } = await synced();
    h.edit((tx) => updateBoard(tx, id, { archived: true }));
    const added = (await h.deckCloud.createCard(remote, todo, { title: 'Added elsewhere', order: 1 })).id;
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);

    const conflict = conflictOf(h, id, 'containerDeleteChanged');
    expect(conflict).toEqual(expect.objectContaining({
      owner: BOARDS, object: { type: 'board', key: id, title: 'Plans', where: 'Boards' }, kind: 'containerDeleteChanged',
      options: [{ id: 'delete', label: 'Archive Anyway' }, KEEP], detail: { affected: ['Added elsewhere'], keys: [String(added)] },
    }));
    expect(boardRow(h, id)?.sync?.held).toBe(conflict!.id);
    expect(h.deck.board(remote)?.archived).toBe(false);

    await h.center.resolve(conflict!.id, option('delete'));
    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.archived).toBe(true);
    expect(boardRow(h, id)).toBeUndefined();
    expect(h.removedBoards).toEqual([id]);
    expect(conflicts(h)).toEqual([]);
  });

  it('the cloud adds a card, a pass reads the board, then archiving the board here asks first (#47)', async () => {
    const { h, id, remote, todo, tables } = await synced();
    const seen = (await h.deckCloud.createCard(remote, todo, { title: 'Seen here', order: 1 })).id;
    expect(await h.pass()).toEqual([]);
    // The read made a row of the card, so the device knows it from now on.
    expect(rowsOf(tables().cards, (c: Card) => c.boardId === id && c.title === 'Seen here')).toHaveLength(1);
    const token = boardRow(h, id)?.sync?.remote?.token;
    expect(boardRow(h, id)?.sync?.remote?.contentToken).toBe(token);

    const added = (await h.deckCloud.createCard(remote, todo, { title: 'Added elsewhere', order: 2 })).id;
    h.edit((tx) => updateBoard(tx, id, { archived: true }));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    // Only the card the device never had is asked about.
    const conflict = conflictOf(h, id, 'containerDeleteChanged');
    expect(conflict?.detail).toEqual({ affected: ['Added elsewhere'], keys: [String(added)] });
    expect(conflict?.detail?.keys).not.toContain(String(seen));
    expect(h.deck.board(remote)?.archived).toBe(false);
  });

  it('a refused card change holds the board archive until its readOnly conflict is resolved', async () => {
    const { h, id, remote, todo, remoteCard, card, tables } = await synced();
    h.edit((tx) => updateCard(tx, card, { description: 'Words to keep' }));
    h.deckFaults.before = (req) => (req.method === 'PUT' && req.path === `/boards/${remote}/stacks/${todo}/cards/${remoteCard}` ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]);
    h.deckFaults.before = undefined;
    expect(tables().cards.get(card)?.sync?.refused).toBeDefined();

    h.edit((tx) => updateBoard(tx, id, { archived: true }));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(h.deck.board(remote)?.archived).toBe(false);
    expect(tables().cards.get(card)?.data.description).toBe('Words to keep');
    const conflict = conflictOf(h, id, 'readOnly');
    expect(conflict).toEqual(expect.objectContaining({ options: [RETRY, DISCARD_MINE], detail: expect.objectContaining({ texts: expect.arrayContaining(['Draft']) }) }));

    await h.center.resolve(conflict!.id, option('discard'));
    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.archived).toBe(true);
    expect(h.deck.card(remoteCard)?.description).toBe('Text');
    expect(boardRow(h, id)).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('a refused comment holds the board archive too', async () => {
    const { h, id, remote, remoteCard, card, tables } = await synced();
    let added = '';
    h.edit((tx) => void (added = addComment(tx, card, 'Comment to keep', NOW)));
    h.deckFaults.before = (req) => (req.method === 'POST' && req.path === `/apps/deck/api/v1.0/cards/${remoteCard}/comments` ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]);
    h.deckFaults.before = undefined;
    expect(tables().comments.get(added)?.sync?.refused).toBeDefined();

    h.edit((tx) => updateBoard(tx, id, { archived: true }));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(h.deck.board(remote)?.archived).toBe(false);
    expect(tables().comments.get(added)?.data.message).toBe('Comment to keep');
    expect(conflictOf(h, id, 'readOnly')).toBeDefined();
  });

  it('a failing content check before a board archive refuses after five attempts', async () => {
    const { h, id, remote, todo } = await synced();
    await h.deckCloud.createCard(remote, todo, { title: 'Added elsewhere', order: 5 });
    h.edit((tx) => updateBoard(tx, id, { archived: true }));
    // The board changed since its contents were read: the check before the archive reads it, and fails every time.
    h.deckFaults.before = (req) => (req.method === 'GET' && req.path.startsWith(`/boards/${remote}/stacks`) ? deckHttpError(503) : undefined);
    for (let attempt = 1; attempt < 5; attempt++) {
      expect(await h.pass()).toEqual([]);
      expect(boardRow(h, id)?.sync?.attempts).toBe(attempt);
      expect(boardRow(h, id)?.sync?.refused).toBeUndefined();
      expect(boardRow(h, id)?.data.archived).toBe(true);
      expect(h.engine.stalled()).toBe(true);
    }
    expect(await h.pass()).toEqual([]);
    expect(boardRow(h, id)?.sync?.refused).toEqual({ message: expect.any(String), attempts: 5, unchecked: true });
    expect(boardRow(h, id)?.data.archived).toBe(true);
    expect(conflictOf(h, id, 'readOnly')).toEqual(expect.objectContaining({ detail: expect.objectContaining({ reason: 'refused' }) }));
    expect(h.deck.board(remote)?.archived).toBe(false);
  });

  it('a refused board archive: Try Again archives it; Discard keeps it', async () => {
    for (const choice of ['retry', 'discard'] as const) {
      const { h, id, remote, card, tables } = await synced();
      h.edit((tx) => updateBoard(tx, id, { archived: true }));
      h.deckFaults.before = (req) => (req.method === 'PUT' && req.path === `/boards/${remote}` ? deckHttpError(403) : undefined);
      expect(await h.pass()).toEqual([]);
      h.deckFaults.before = undefined;
      expect(boardRow(h, id)?.data.archived).toBe(true);
      expect(boardRow(h, id)?.sync?.refused).toBeDefined();
      const conflict = conflictOf(h, id, 'readOnly');
      expect(conflict?.options).toEqual([RETRY, DISCARD_MINE]);
      const from = h.deck.calls.length;
      expect(await h.pass()).toEqual([]);
      expect(writes(h, from)).toEqual([]);

      await h.center.resolve(conflict!.id, option(choice));
      expect(await h.pass()).toEqual([]);
      if (choice === 'retry') {
        expect(h.deck.board(remote)?.archived).toBe(true);
        expect(boardRow(h, id)).toBeUndefined();
      } else {
        expect(h.deck.board(remote)?.archived).toBe(false);
        expect(boardRow(h, id)?.data.archived).toBe(false);
        expect(boardRow(h, id)?.sync?.refused).toBeUndefined();
        expect(tables().cards.get(card)?.sync?.deleted).toBeUndefined();
      }
      expect(conflicts(h)).toEqual([]);
    }
  });

  it('a refused board delete: Try Again deletes it; Discard brings it back with its cards', async () => {
    for (const choice of ['retry', 'discard'] as const) {
      const { h, id, remote, card, tables } = await synced();
      h.edit((tx) => deleteBoard(tx, id));
      h.deckFaults.before = (req) => (req.method === 'DELETE' && req.path === `/boards/${remote}` ? deckHttpError(403) : undefined);
      expect(await h.pass()).toEqual([]);
      h.deckFaults.before = undefined;
      expect(boardRow(h, id)?.sync?.deleted).toBeDefined();
      expect(boardRow(h, id)?.sync?.refused).toBeDefined();
      const conflict = conflictOf(h, id, 'readOnly');
      expect(conflict?.options).toEqual([RETRY, DISCARD_MINE]);

      await h.center.resolve(conflict!.id, option(choice));
      expect(await h.pass()).toEqual([]);
      if (choice === 'retry') {
        expect(h.deck.board(remote)?.deletedAt).toBeTruthy();
        expect(boardRow(h, id)).toBeUndefined();
      } else {
        expect(h.deck.board(remote)?.deletedAt).toBeFalsy();
        expect(boardRow(h, id)?.sync?.deleted).toBeUndefined();
        expect(boardRow(h, id)?.sync?.refused).toBeUndefined();
        expect(tables().cards.get(card)?.sync?.deleted).toBeUndefined();
      }
      expect(conflicts(h)).toEqual([]);
    }
  });

  it('deleting here while the cloud added a card asks first; Keep Board brings it back', async () => {
    const { h, id, remote, todo, card, tables } = await synced();
    h.edit((tx) => deleteBoard(tx, id));
    await h.deckCloud.createCard(remote, todo, { title: 'Added elsewhere', order: 1 });
    expect(await h.pass()).toEqual([]);
    const conflict = conflictOf(h, id, 'containerDeleteChanged');
    expect(conflict?.options).toEqual([{ id: 'delete', label: 'Delete Anyway' }, KEEP]);

    await h.center.resolve(conflict!.id, option('keep'));
    expect(boardRow(h, id)?.sync?.deleted).toBeUndefined();
    expect(tables().cards.get(card)?.sync?.deleted).toBeUndefined();
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(h.deck.board(remote)?.deletedAt).toBe(0);
    expect(conflicts(h)).toEqual([]);
  });

  it('a board deleted here with nothing new in the cloud is deleted there', async () => {
    const { h, id, remote, tables } = await synced();
    h.edit((tx) => deleteBoard(tx, id));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`DELETE /boards/${remote}`]);
    expect(boardRow(h, id)).toBeUndefined();
    expect(rowsOf(tables().cards, (c: Card) => c.boardId === id)).toEqual([]);
    expect(h.removedBoards).toEqual([id]);
  });

  it('deleting here while the cloud retitled a card the device has asks first, deleting nothing (#47)', async () => {
    const { h, id, remote, todo, remoteCard, card, tables } = await synced();
    h.edit((tx) => deleteBoard(tx, id));
    const read = await h.deckCloud.readCard({ boardId: remote, stackId: todo, cardId: remoteCard });
    await h.deckCloud.updateCard(read, { title: 'Retitled', description: read.card.description, duedate: read.card.duedate, done: read.card.done });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const conflict = conflictOf(h, id, 'containerDeleteChanged');
    expect(conflict).toEqual(expect.objectContaining({
      options: [{ id: 'delete', label: 'Delete Anyway' }, KEEP], detail: { affected: ['Retitled'], keys: [String(remoteCard)] },
    }));
    expect(h.deck.board(remote)?.deletedAt).toBe(0);
    expect(h.deck.card(remoteCard)?.deletedAt).toBe(0);
    expect(tables().cards.get(card)).toBeDefined();

    await h.center.resolve(conflict!.id, option('delete'));
    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.deletedAt).toBeTruthy();
    expect(boardRow(h, id)).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('archiving here while the cloud moved a card the device has to another column asks first (#47)', async () => {
    const { h, id, remote, remoteCard } = await synced();
    const doing = h.deck.addStack(remote, { title: 'Doing', order: 1 });
    expect(await h.pass()).toEqual([]);
    h.edit((tx) => updateBoard(tx, id, { archived: true }));
    h.deck.serve({ api: 'ocs', method: 'PUT', path: `/apps/deck/api/v1.0/cards/${remoteCard}/reorder`, body: { stackId: doing, order: 0 } });
    expect(await h.pass()).toEqual([]);
    expect(conflictOf(h, id, 'containerDeleteChanged')?.detail).toEqual({ affected: ['Draft'], keys: [String(remoteCard)] });
    expect(h.deck.board(remote)?.archived).toBe(false);
  });

  it('deleting a board right after my own tag, archive or move of a card sends the delete, without a question (#47)', async () => {
    for (const change of ['assign', 'remove', 'archive', 'move'] as const) {
      const { h, id, remote, label, card, tables } = await synced();
      if (change === 'remove') {
        h.edit((tx) => updateCard(tx, card, { labelIds: [label] }));
        expect(await h.pass()).toEqual([]);
      }
      if (change === 'move') {
        h.edit((tx) => { createCard(tx, tables().cards.get(card)!.data.columnId, 'Second', {}, NOW); });
        expect(await h.pass()).toEqual([]);
      }
      h.edit((tx) => {
        if (change === 'assign') updateCard(tx, card, { labelIds: [label] });
        else if (change === 'remove') updateCard(tx, card, { labelIds: [] });
        else if (change === 'archive') archiveCard(tx, card);
        else moveCard(tx, card, tables().cards.get(card)!.data.columnId, 1);
      });
      expect(await h.pass()).toEqual([]);
      h.edit((tx) => deleteBoard(tx, id));
      const from = h.deck.calls.length;
      expect(await h.pass()).toEqual([]);
      expect([change, writes(h, from)]).toEqual([change, [`DELETE /boards/${remote}`]]);
      expect(conflicts(h)).toEqual([]);
    }
  });

  it('without a card\'s last change time the check compares its fields with the base (#47)', async () => {
    for (const changed of [false, true]) {
      const { h, id, remote, remoteCard, card, tables } = await synced();
      // An older row without the card's last change time, and a board whose contents must be read again.
      h.edit((tx) => {
        const sync = tables().cards.get(card)!.sync as CardSync;
        tx.setSync('cards', card, { ...sync, remote: { id: sync.remote!.id, column: sync.remote!.column } } as CardSync);
        const board = boardRow(h, id)!.sync!;
        tx.setSync('boards', id, { ...board, remote: { id: board.remote!.id, token: board.remote!.token } });
      });
      h.edit((tx) => deleteBoard(tx, id));
      h.deck.tamper(remoteCard, changed ? { description: 'Cloud text' } : {});
      const from = h.deck.calls.length;
      expect(await h.pass()).toEqual([]);
      if (changed) {
        expect(writes(h, from)).toEqual([]);
        expect(conflictOf(h, id, 'containerDeleteChanged')?.detail).toEqual({ affected: ['Draft'], keys: [String(remoteCard)] });
      } else {
        expect(writes(h, from)).toEqual([`DELETE /boards/${remote}`]);
        expect(conflicts(h)).toEqual([]);
      }
    }
  });

  it('a clean board gone in the cloud leaves the device', async () => {
    const { h, id, remote, card, tables } = await synced();
    h.edit((tx) => setDraft(tx, `comment:${card}`, { text: 'Text', original: 'Text' }));
    await h.deckCloud.updateBoard(remote, { archived: true });
    expect(await h.pass()).toEqual([]);
    expect(boardRow(h, id)).toBeUndefined();
    for (const table of ['columns', 'labels', 'cards'] as const) {
      expect(rowsOf(tables()[table] as ReadonlyMap<string, Row<{ boardId: string }>>, (r) => r.boardId === id)).toEqual([]);
    }
    expect(tables().comments.size).toBe(0);
    expect(tables().drafts.size).toBe(0);
    expect(h.removedBoards).toEqual([id]);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('part 6 residuals', () => {
  it('Keep List and Keep Board reset attempts', async () => {
    const { h, id, remote, todo } = await synced();
    await h.deckCloud.createCard(remote, todo, { title: 'Added elsewhere', order: 5 });
    h.edit((tx) => updateBoard(tx, id, { archived: true }));
    // The check before the archive fails once with server trouble: an attempt counts.
    let fail = true;
    h.deckFaults.before = (req) => {
      if (!fail || req.method !== 'GET' || !req.path.startsWith(`/boards/${remote}/stacks`)) return undefined;
      fail = false;
      return deckHttpError(503);
    };
    expect(await h.pass()).toEqual([]);
    expect(boardRow(h, id)?.sync?.attempts).toBe(1);
    // The next check finds the card the cloud added: #47 asks; Keep Board starts the board over.
    expect(await h.pass()).toEqual([]);
    const conflict = conflictOf(h, id, 'containerDeleteChanged');
    expect(conflict).toBeDefined();
    await h.center.resolve(conflict!.id, option('keep'));
    expect(boardRow(h, id)?.data.archived).toBe(false);
    expect(boardRow(h, id)?.sync?.attempts).toBeUndefined();
  });

  it('deleting a board whose rename was refused sends the delete', async () => {
    const { h, id, remote } = await synced();
    h.edit((tx) => updateBoard(tx, id, { title: 'Mine' }));
    h.deckFaults.before = (req) => (req.method === 'PUT' && req.path === `/boards/${remote}` ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]);
    h.deckFaults.before = undefined;
    expect(boardRow(h, id)?.sync?.refused).toBeDefined();

    h.edit((tx) => deleteBoard(tx, id));
    expect(boardRow(h, id)?.sync?.refused).toBeUndefined();
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`DELETE /boards/${remote}`]);
    expect(boardRow(h, id)).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });
});
