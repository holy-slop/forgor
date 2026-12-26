import { DeckClient } from '../../deck/client';
import { MemoryDeckServer } from '../../deck/memoryServer';
import { deckHttpError, type DeckRequest } from '../../deck/transport';
import { createDemoAdapter } from '../demo';
import { createBoardsBackend } from '../nextcloud/boards';
import type { CardRef, WriteResult } from '../types';

const NOW = new Date('2026-12-25T10:00:00Z');

function setup() {
  // A fault for the next matching requests: what the server answers instead of serving them.
  const fault: { on?: (req: DeckRequest) => Error | undefined } = {};
  const server = new MemoryDeckServer({
    now: () => NOW,
    beforeRequest: (req) => {
      const error = fault.on?.(req);
      if (error) throw error;
    },
  });
  const boardId = server.addBoard({ title: 'Plan', color: '0082C9', labels: [{ title: 'Red', color: 'FF0000' }, { title: 'Blue', color: '0000FF' }] });
  const [red, blue] = server.board(boardId)!.labels.map((l) => l.id);
  const todo = server.addStack(boardId, { title: 'To do', order: 0 });
  const done = server.addStack(boardId, { title: 'Done', order: 1, isDoneColumn: true });
  const cardId = server.addCard(todo, { title: 'Draft', description: 'Text', labelIds: [red] });
  const backend = createDemoAdapter({ deck: server }).boards!;
  const board = { id: boardId };
  const card: CardRef = { boardId, stackId: todo, cardId };
  const writes = () => server.calls.filter((c) => !c.startsWith('GET'));
  return { server, fault, backend, board, card, boardId, todo, done, cardId, red, blue, writes };
}

function value<T>(result: WriteResult<T>): T {
  if (!result.ok) throw new Error(`${result.outcome}: ${result.message}`);
  return result.value;
}

async function readCard(h: ReturnType<typeof setup>, ref: CardRef = h.card) {
  const found = await h.backend.readCard(ref);
  if (typeof found === 'string') throw new Error(found);
  return found;
}

describe('Deck boards backend: reading', () => {
  it('lists active boards with rights and lastModified as token', async () => {
    const h = setup();
    h.server.addBoard({ title: 'Old', color: 'FF0000', archived: true });
    const shared = h.server.addBoard({ title: 'Shared', color: '00FF00', canEdit: false, canManage: false });
    const gone = h.server.addBoard({ title: 'Gone', color: '000000' });
    value(await h.backend.removeBoard({ id: gone }));

    const listed = await h.backend.listContainers();
    expect(listed.map((b) => b.ref.id)).toEqual([h.boardId, shared]);
    expect(listed[0]).toEqual(expect.objectContaining({
      fields: { title: 'Plan', color: '0082C9' }, archived: false, canEdit: true, canManage: true,
      token: String(h.server.board(h.boardId)!.lastModified),
    }));
    expect(listed[1]).toEqual(expect.objectContaining({ canEdit: false, canManage: false }));
  });

  it('lists only the boards includeBoard keeps', async () => {
    const h = setup();
    const kept = h.server.addBoard({ title: 'Kept', color: '00FF00' });
    const backend = createBoardsBackend(new DeckClient(h.server.transport, { now: h.server.now }), {
      includeBoard: (board) => board.title.startsWith('Kept'),
    });
    expect((await backend.listContainers()).map((b) => b.ref.id)).toEqual([kept]);
  });

  it('reads the columns, cards and tags of a board', async () => {
    const h = setup();
    h.server.addCard(h.todo, { title: 'Old', archived: true });
    const contents = await h.backend.readContents(h.board);
    if (contents === 'gone') throw new Error('gone');
    expect(contents.columns.map((c) => [c.id, c.boardId, c.title, c.order, c.isDoneColumn])).toEqual([
      [h.todo, h.boardId, 'To do', 0, false], [h.done, h.boardId, 'Done', 1, true],
    ]);
    expect(contents.labels).toEqual([
      { id: h.red, boardId: h.boardId, title: 'Red', color: 'FF0000' },
      { id: h.blue, boardId: h.boardId, title: 'Blue', color: '0000FF' },
    ]);
    expect(contents.cards).toEqual([expect.objectContaining({
      ref: h.card,
      card: expect.objectContaining({ title: 'Draft', description: 'Text', duedate: null, done: null, archived: false, labelIds: [h.red], commentsCount: 0 }),
      lastModified: h.server.card(h.cardId)!.lastModified,
    })]);
  });

  it('readContents of a deleted or archived board is gone', async () => {
    const h = setup();
    value(await h.backend.archiveBoard(h.board));
    expect(await h.backend.readContents(h.board)).toBe('gone');
    value(await h.backend.removeBoard(h.board));
    expect(await h.backend.readContents(h.board)).toBe('gone');
  });

  it('a stacks 403 is gone only when the board is', async () => {
    const h = setup();
    h.fault.on = (req) => (req.path.endsWith('/stacks') ? deckHttpError(403) : undefined);
    await expect(h.backend.readContents(h.board)).rejects.toMatchObject({ status: 403 });
    h.fault.on = (req) => {
      if (!req.path.endsWith('/stacks')) return undefined;
      h.fault.on = undefined;
      h.server.serve({ api: 'rest', method: 'DELETE', path: `/boards/${h.boardId}` });
      return deckHttpError(403);
    };
    expect(await h.backend.readContents(h.board)).toBe('gone');
  });

  it('readCard finds a card at its listed stack after a stale route (Cat §1.6)', async () => {
    const h = setup();
    h.server.serve({ api: 'ocs', method: 'PUT', path: `/apps/deck/api/v1.0/cards/${h.cardId}/reorder`, body: { stackId: h.done, order: 0 } });
    h.fault.on = (req) => (req.path.includes(`/stacks/${h.todo}/cards/`) ? deckHttpError(404) : undefined);
    const found = await readCard(h);
    expect(found.card.ref).toEqual({ ...h.card, stackId: h.done });
    expect(found.read.ref).toEqual(found.card.ref);
    expect(found.card.origin).toEqual(found.read.put);
  });

  it('readCard says gone for a deleted card or board, and archived for an archived card', async () => {
    const h = setup();
    value(await h.backend.setArchived(h.card, true));
    expect(await h.backend.readCard(h.card)).toBe('archived');
    value(await h.backend.setArchived(h.card, false));
    value(await h.backend.removeCard(h.card));
    expect(await h.backend.readCard(h.card)).toBe('gone');
    value(await h.backend.removeBoard(h.board));
    expect(await h.backend.readCard(h.card)).toBe('gone');
  });
});

describe('Deck boards backend: writing', () => {
  it('creates, updates, archives and removes a board', async () => {
    const h = setup();
    const made = value(await h.backend.createBoard({ title: 'New', color: '#ff2d55' }));
    expect(made.fields).toEqual({ title: 'New', color: 'FF2D55' });
    const renamed = value(await h.backend.updateBoard(made.ref, { title: 'Newer' }, made));
    expect(renamed.fields).toEqual({ title: 'Newer', color: 'FF2D55' });
    expect(h.server.calls).not.toContain(`GET /boards/${made.ref.id}`);
    value(await h.backend.archiveBoard(made.ref));
    expect(h.server.board(made.ref.id)!.archived).toBe(true);
    value(await h.backend.removeBoard(made.ref));
    expect(await h.backend.updateBoard(made.ref, { title: 'x' })).toMatchObject({ ok: false, outcome: 'gone' });
    expect(await h.backend.archiveBoard(made.ref)).toEqual({ ok: true, value: undefined });
  });

  it('creates, updates and removes columns and tags', async () => {
    const h = setup();
    const column = value(await h.backend.createColumn(h.board, { title: 'Later', order: 2 }));
    expect(column).toEqual(expect.objectContaining({ boardId: h.boardId, title: 'Later', order: 2 }));
    expect(value(await h.backend.updateColumn(h.board, column.id, { order: 5 }))).toEqual(expect.objectContaining({ title: 'Later', order: 5 }));
    value(await h.backend.removeColumn(h.board, column.id));
    expect(await h.backend.removeColumn(h.board, column.id)).toEqual({ ok: true, value: undefined });
    expect(await h.backend.updateColumn(h.board, column.id, { order: 1 })).toMatchObject({ ok: false, outcome: 'gone' });
    expect(await h.backend.createCard(h.board, column.id, { title: 'x', order: 0 })).toMatchObject({ ok: false, outcome: 'gone' });

    const label = value(await h.backend.createLabel(h.board, { title: 'Green', color: '00FF00' }));
    expect(label).toEqual({ id: label.id, boardId: h.boardId, title: 'Green', color: '00FF00' });
    expect(value(await h.backend.updateLabel(h.board, label.id, { title: 'Lime' }, label))).toEqual({ ...label, title: 'Lime' });
    value(await h.backend.removeLabel(h.board, label.id));
    expect(await h.backend.removeLabel(h.board, label.id)).toEqual({ ok: true, value: undefined });
    expect(await h.backend.updateLabel(h.board, label.id, { title: 'x' })).toMatchObject({ ok: false, outcome: 'gone' });
  });

  it('a 403 on something still there is refused, also for a removal', async () => {
    const h = setup();
    h.server.setRights(h.boardId, { canEdit: false, canManage: false });
    for (const result of [
      await h.backend.removeLabel(h.board, h.red),
      await h.backend.removeColumn(h.board, h.todo),
      await h.backend.removeCard(h.card),
      await h.backend.removeBoard(h.board),
      await h.backend.setArchived(h.card, true),
      await h.backend.moveCard(h.card, { columnId: h.done, index: 0 }),
    ]) {
      expect(result).toMatchObject({ ok: false, outcome: 'refused' });
    }
  });

  it('creates a card and moves it into the done column', async () => {
    const h = setup();
    const made = value(await h.backend.createCard(h.board, h.todo, { title: 'New', order: 3, description: 'd', due: '2026-12-25' }));
    expect(made.ref).toEqual({ boardId: h.boardId, stackId: h.todo, cardId: made.ref.cardId });
    expect(made.card).toEqual(expect.objectContaining({ title: 'New', description: 'd', duedate: '2026-12-25', order: 3, labelIds: [] }));
    value(await h.backend.moveCard(made.ref, { columnId: h.done, index: 0 }));
    expect(h.server.card(made.ref.cardId)).toEqual(expect.objectContaining({ stackId: h.done, order: 0 }));
    expect(h.server.card(made.ref.cardId)!.done).not.toBeNull();
  });

  it('updateCard sends the full body as read: a start date set elsewhere survives', async () => {
    const h = setup();
    h.server.tamper(h.cardId, { startdate: '2026-12-20T09:00:00+00:00' });
    const { read } = await readCard(h);
    const saved = value(await h.backend.updateCard(read, { title: 'Final', description: 'Text', duedate: null, done: null }));
    expect(saved.card).toEqual(expect.objectContaining({ title: 'Final', labelIds: [h.red] }));
    expect(h.server.card(h.cardId)).toEqual(expect.objectContaining({ title: 'Final', startdate: '2026-12-20T09:00:00+00:00' }));
  });

  it('a write on an archived board is refused with the server reason', async () => {
    const h = setup();
    const { read } = await readCard(h);
    value(await h.backend.archiveBoard(h.board));
    expect(await h.backend.updateCard(read, { title: 'x', description: '', duedate: null, done: null }))
      .toEqual({ ok: false, outcome: 'refused', message: 'This board is archived.' });
  });

  it('setLabels drops a tag the cloud deleted and assigns the rest (#36)', async () => {
    const h = setup();
    const green = value(await h.backend.createLabel(h.board, { title: 'Green', color: '00FF00' })).id;
    value(await h.backend.removeLabel(h.board, green));
    expect(value(await h.backend.setLabels(h.card, [green, h.blue], [h.red]))).toEqual({ dropped: [green] });
    expect(h.server.card(h.cardId)!.labelIds).toEqual([h.blue]);
  });

  it('setLabels of a deleted card is gone', async () => {
    const h = setup();
    h.fault.on = (req) => {
      if (req.path.endsWith('/stacks')) return undefined;
      return req.path.includes('/cards/') ? deckHttpError(403) : undefined;
    };
    h.server.serve({ api: 'rest', method: 'DELETE', path: `/boards/${h.boardId}/stacks/${h.todo}/cards/${h.cardId}` });
    expect(await h.backend.setLabels(h.card, [h.blue], [])).toMatchObject({ ok: false, outcome: 'gone' });
  });

  it('adds, edits, lists and removes comments', async () => {
    const h = setup();
    h.server.addComment(h.cardId, { message: 'Theirs', actorId: 'ann', actorDisplayName: 'Ann' });
    const made = value(await h.backend.createComment!(h.card, 'Mine'));
    expect(made).toEqual({ id: made.id, cardId: h.cardId, message: 'Mine', author: 'You', createdAt: NOW.toISOString(), mine: true });
    expect(value(await h.backend.updateComment!(h.card, made.id, 'Edited')).message).toBe('Edited');
    const listed = await h.backend.listComments!(h.card);
    expect(listed.map((c) => [c.message, c.author, c.mine])).toEqual([['Edited', 'You', true], ['Theirs', 'Ann', false]]);
    value(await h.backend.removeComment!(h.card, made.id));
    expect(await h.backend.removeComment!(h.card, made.id)).toEqual({ ok: true, value: undefined });
    expect(await h.backend.updateComment!(h.card, made.id, 'x')).toMatchObject({ ok: false, outcome: 'gone' });
  });

  it('removing a comment still listed after a 403 is refused', async () => {
    const h = setup();
    const theirs = h.server.addComment(h.cardId, { message: 'Theirs', actorId: 'ann' });
    expect(await h.backend.removeComment!(h.card, theirs)).toMatchObject({ ok: false, outcome: 'refused' });
  });

  it('offline writes report offline', async () => {
    const h = setup();
    h.server.network = { online: false };
    expect(await h.backend.createBoard({ title: 'x', color: '000000' })).toMatchObject({ ok: false, outcome: 'offline' });
    expect(h.writes()).toEqual(['POST /boards']);
  });
});

describe('demo adapter parts', () => {
  it('a boards-only demo adapter has no lists part', () => {
    const adapter = createDemoAdapter({ deck: new MemoryDeckServer() });
    expect(adapter.lists).toBeUndefined();
    expect(adapter.boards!.supports).toEqual({ comments: true, labels: true, doneColumns: true });
  });
});
