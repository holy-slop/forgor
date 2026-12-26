import type { Card, Column } from '../../../model';
import { deckHttpError } from '../../deck/transport';
import { createColumn, deleteColumn, moveColumn, renameColumn } from '../../store/boards';
import type { Row } from '../../store/types';
import { conflictId, type Conflict } from '../../sync/conflicts';
import type { ColumnSync } from '../types';
import { BACKEND, boardRow, harness, pullBoard, type Harness } from './harness';

const NOW = '2026-12-25T10:00:00.000Z';

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const option = (option: string) => ({ kind: 'option' as const, option });
const rowsOf = <T>(table: ReadonlyMap<string, Row<T>>, test: (data: T) => boolean) => [...table.entries()].filter(([, r]) => test(r.data));

/** The requests the device sent to Deck since `from` that change something. */
const writes = (h: Harness, from: number) => h.deck.calls.slice(from).filter((call) => !call.startsWith('GET'));

/** The board "Plans" with the columns "To do" (a card "Draft" in it) and "Doing", on the server and the device. */
async function synced() {
  const h = await harness({ deck: true });
  const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9', labels: [] });
  const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
  const doing = h.deck.addStack(remote, { title: 'Doing', order: 1 });
  h.deck.addCard(todo, { title: 'Draft' });
  expect(await h.pass()).toEqual([]);
  await pullBoard(h, 'Plans');
  const id = h.boardId('Plans');
  const tables = () => h.store.getState().tables;
  const columnId = (title: string) => rowsOf(tables().columns, (c: Column) => c.boardId === id && c.title === title)[0][0];
  const owner = { kind: 'board' as const, id };
  const conflictOf = (key: string, kind: Conflict['kind']) => conflicts(h).find((c) => c.id === conflictId(owner, key, kind));
  /** The board's columns on the server, in order. */
  const serverColumns = async () => (await h.deckCloud.listStacks(remote)).map((s) => s.title);
  /** The board's live columns on the device, in order. */
  const localColumns = () => [...(h.store.getState().index.columnsByBoard.get(id) ?? [])].map((c) => c.title);
  return { h, id, remote, todo, doing, tables, columnId, owner, conflictOf, serverColumns, localColumns };
}

describe('columns', () => {
  it('pulls the board’s columns with its contents', async () => {
    const { h, id, todo, doing, tables } = await synced();
    const rows = rowsOf(tables().columns, (c: Column) => c.boardId === id).map(([, row]) => row);
    expect(rows).toEqual([
      { data: { id: expect.any(String), boardId: id, title: 'To do', order: 0, isDoneColumn: false }, sync: { backend: BACKEND, remote: { id: todo }, base: { title: 'To do', order: 0 } }, origin: expect.objectContaining({ id: todo }) },
      { data: { id: expect.any(String), boardId: id, title: 'Doing', order: 1, isDoneColumn: false }, sync: { backend: BACKEND, remote: { id: doing }, base: { title: 'Doing', order: 1 } }, origin: expect.objectContaining({ id: doing }) },
    ]);
    const token = String(h.deck.board(boardRow(h, id)!.sync!.remote!.id)!.lastModified);
    expect(boardRow(h, id)?.sync?.remote).toEqual({ id: expect.any(Number), token, contentToken: token });

    // Nothing changed: the board isn't read again, nothing is written.
    const from = h.deck.calls.length;
    const batch = jest.spyOn(h.records, 'batch');
    expect(await h.pass()).toEqual([]);
    expect(h.deck.calls.slice(from)).toEqual(['GET /boards?details=true']);
    expect(batch).not.toHaveBeenCalled();
  });

  it('a column created here is adopted after a lost POST', async () => {
    const { h, id, remote, todo, doing, tables, serverColumns } = await synced();
    let created = '';
    h.edit((tx) => {
      created = createColumn(tx, id, 'Done');
    });
    h.deckFaults.after = (req) => (req.method === 'POST' && req.path === `/boards/${remote}/stacks` ? new TypeError('Network request failed') : undefined);
    expect(await h.pass()).toEqual(['offline']);
    expect(tables().columns.get(created)?.sync).toEqual({ backend: BACKEND, sent: { at: NOW, known: [String(todo), String(doing)], title: 'Done' } });
    await h.restart();
    h.deckFaults.after = undefined;

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(await serverColumns()).toEqual(['To do', 'Doing', 'Done']);
    const done = (await h.deckCloud.listStacks(remote)).find((s) => s.title === 'Done')!;
    expect(h.store.getState().tables.columns.get(created)).toEqual({
      data: { id: created, boardId: id, title: 'Done', order: done.order, isDoneColumn: false },
      sync: { backend: BACKEND, remote: { id: done.id }, base: { title: 'Done', order: done.order } },
      origin: expect.objectContaining({ id: done.id }),
    });

    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('a column renamed after a lost POST is adopted by the title it was sent with', async () => {
    const { h, id, remote, tables, serverColumns } = await synced();
    let created = '';
    h.edit((tx) => {
      created = createColumn(tx, id, 'Done');
    });
    h.deckFaults.after = (req) => (req.method === 'POST' && req.path === `/boards/${remote}/stacks` ? new TypeError('Network request failed') : undefined);
    expect(await h.pass()).toEqual(['offline']);
    h.deckFaults.after = undefined;
    h.edit((tx) => renameColumn(tx, created, 'Finished'));

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    const done = (await h.deckCloud.listStacks(remote)).find((s) => s.title === 'Finished')!;
    expect(writes(h, from)).toEqual([`PUT /boards/${remote}/stacks/${done.id}`]);
    expect(await serverColumns()).toEqual(['To do', 'Doing', 'Finished']);
    expect((tables().columns.get(created)?.sync as ColumnSync).remote).toEqual({ id: done.id });
  });

  it('a stamp stored without the sent title adopts by the current title', async () => {
    const { h, id, remote, todo, doing, tables, serverColumns } = await synced();
    let created = '';
    h.edit((tx) => {
      created = createColumn(tx, id, 'Done');
    });
    h.deckFaults.after = (req) => (req.method === 'POST' && req.path === `/boards/${remote}/stacks` ? new TypeError('Network request failed') : undefined);
    expect(await h.pass()).toEqual(['offline']);
    h.deckFaults.after = undefined;
    // As an earlier version stored it.
    h.store.transact((tx) => tx.setSync('columns', created, { backend: BACKEND, sent: { at: NOW, known: [String(todo), String(doing)] } }), { source: 'sync' });

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(await serverColumns()).toEqual(['To do', 'Doing', 'Done']);
    expect((tables().columns.get(created)?.sync as ColumnSync).remote).toBeDefined();
  });

  it('column order merges without asking (#43)', async () => {
    const { h, remote, todo, doing, columnId, serverColumns, localColumns } = await synced();
    const done = (await h.deckCloud.createStack(remote, 'Done', 2)).id;
    expect(await h.pass()).toEqual([]);
    // The cloud adds a column and moves it first; here Done moves between To do and Doing.
    const third = (await h.deckCloud.createStack(remote, 'Third', 3)).id;
    await h.deckCloud.updateStack(remote, third, { order: -1 });
    h.edit((tx) => moveColumn(tx, columnId('Done'), 1));
    expect(localColumns()).toEqual(['To do', 'Done', 'Doing']);

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(await serverColumns()).toEqual(['Third', 'To do', 'Done', 'Doing']);
    expect(localColumns()).toEqual(['Third', 'To do', 'Done', 'Doing']);
    // Dense among the cloud's columns, and only the orders that changed are written (Done stays 2).
    expect(writes(h, from)).toEqual([`PUT /boards/${remote}/stacks/${third}`, `PUT /boards/${remote}/stacks/${todo}`, `PUT /boards/${remote}/stacks/${doing}`]);
    expect(h.deck.calls.slice(from)).not.toContain(`PUT /boards/${remote}/stacks/${done}`);
    expect(conflicts(h)).toEqual([]);
    for (const title of ['Third', 'To do', 'Done', 'Doing']) {
      const row = h.store.getState().tables.columns.get(columnId(title))!;
      expect((row.sync as ColumnSync).base?.order).toBe(row.data.order);
    }

    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('a column renamed on both sides is a fields conflict', async () => {
    const { h, id, remote, todo, tables, columnId, owner, conflictOf } = await synced();
    const column = columnId('To do');
    h.edit((tx) => renameColumn(tx, column, 'Mine'));
    await h.deckCloud.updateStack(remote, todo, { title: 'Theirs' });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);

    const conflict = conflictOf(column, 'fields');
    expect(conflict).toEqual(expect.objectContaining({
      owner, object: { type: 'stack', key: column, title: 'Mine', where: 'Plans' }, kind: 'fields',
      fields: [{ field: 'title', label: 'Name', type: 'scalar', base: 'To do', mine: 'Mine', cloud: 'Theirs' }],
    }));
    expect(tables().columns.get(column)?.sync?.held).toBe(conflict!.id);
    expect(tables().columns.get(column)?.data.title).toBe('Mine');
    expect(boardRow(h, id)?.sync?.held).toBeUndefined();

    // Held, it stays editable: the conflict shows the new "mine".
    h.edit((tx) => renameColumn(tx, column, 'Mine again'));
    expect(await h.pass()).toEqual([]);
    expect(conflictOf(column, 'fields')?.fields?.[0]).toEqual(expect.objectContaining({ mine: 'Mine again', cloud: 'Theirs' }));

    await h.center.resolve(conflict!.id, { kind: 'fields', choices: { title: 'mine' } });
    expect(await h.pass()).toEqual([]);
    expect((await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)?.title).toBe('Mine again');
    expect(tables().columns.get(column)?.sync).toEqual({ backend: BACKEND, remote: { id: todo }, base: { title: 'Mine again', order: 0 } });
    expect(conflicts(h)).toEqual([]);
  });

  it('a fields hold made moot by the cloud is released', async () => {
    const { h, remote, todo, tables, columnId, conflictOf } = await synced();
    const column = columnId('To do');
    h.edit((tx) => renameColumn(tx, column, 'Mine'));
    await h.deckCloud.updateStack(remote, todo, { title: 'Theirs' });
    expect(await h.pass()).toEqual([]);
    expect(conflictOf(column, 'fields')).toBeDefined();

    await h.deckCloud.updateStack(remote, todo, { title: 'Mine' });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(conflictOf(column, 'fields')).toBeUndefined();
    expect(tables().columns.get(column)?.sync).toEqual({ backend: BACKEND, remote: { id: todo }, base: { title: 'Mine', order: 0 } });
    expect(writes(h, from)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a column renamed here and deleted in the cloud: Recreate Column makes it again', async () => {
    const { h, remote, doing, tables, columnId, owner, conflictOf, serverColumns } = await synced();
    const column = columnId('Doing');
    h.edit((tx) => renameColumn(tx, column, 'In progress'));
    await h.deckCloud.deleteStack(remote, doing);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);

    const conflict = conflictOf(column, 'editedDeleted');
    expect(conflict).toEqual(expect.objectContaining({
      owner, object: { type: 'stack', key: column, title: 'In progress', where: 'Plans' }, kind: 'editedDeleted',
      options: [{ id: 'recreate', label: 'Recreate Column' }, { id: 'accept', label: 'Accept Deletion' }],
    }));
    expect(tables().columns.get(column)?.sync?.held).toBe(conflict!.id);

    await h.center.resolve(conflict!.id, option('recreate'));
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([`POST /boards/${remote}/stacks`]);
    expect(await serverColumns()).toEqual(['To do', 'In progress']);
    const recreated = (await h.deckCloud.listStacks(remote)).find((s) => s.title === 'In progress')!;
    expect(tables().columns.get(column)?.sync).toEqual({ backend: BACKEND, remote: { id: recreated.id }, base: { title: 'In progress', order: recreated.order } });
    expect(conflicts(h)).toEqual([]);
  });

  it('a column renamed here and deleted in the cloud, then restored in the cloud: the question goes away and the rename is sent', async () => {
    const { h, remote, doing, tables, columnId, conflictOf, serverColumns } = await synced();
    const column = columnId('Doing');
    h.edit((tx) => renameColumn(tx, column, 'In progress'));
    await h.deckCloud.deleteStack(remote, doing);
    expect(await h.pass()).toEqual([]);
    expect(conflictOf(column, 'editedDeleted')).toBeDefined();

    // Deck's PUT brings a deleted stack back (another client undid the delete).
    h.deck.serve({ api: 'rest', method: 'PUT', path: `/boards/${remote}/stacks/${doing}`, body: { title: 'Doing', order: 1 } });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`PUT /boards/${remote}/stacks/${doing}`]);
    expect(await serverColumns()).toEqual(['To do', 'In progress']);
    expect(tables().columns.get(column)?.sync).toEqual({ backend: BACKEND, remote: { id: doing }, base: { title: 'In progress', order: 1 } });
    expect(conflicts(h)).toEqual([]);
  });

  it('a column renamed here and deleted in the cloud: Accept Deletion lets it go', async () => {
    const { h, remote, doing, tables, columnId, conflictOf } = await synced();
    const column = columnId('Doing');
    h.edit((tx) => renameColumn(tx, column, 'In progress'));
    await h.deckCloud.deleteStack(remote, doing);
    expect(await h.pass()).toEqual([]);

    await h.center.resolve(conflictOf(column, 'editedDeleted')!.id, option('accept'));
    expect(tables().columns.has(column)).toBe(false);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('deleting a column the cloud added a card to asks (#44); Delete Anyway deletes it', async () => {
    const { h, id, remote, todo, tables, columnId, owner, conflictOf, serverColumns } = await synced();
    const column = columnId('To do');
    const draft = rowsOf(tables().cards, (c: Card) => c.columnId === column)[0][0];
    h.edit((tx) => deleteColumn(tx, column));
    const added = (await h.deckCloud.createCard(remote, todo, { title: 'Added elsewhere', order: 1 })).id;
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);

    const conflict = conflictOf(column, 'containerDeleteChanged');
    expect(conflict).toEqual(expect.objectContaining({
      owner, object: { type: 'stack', key: column, title: 'To do', where: 'Plans' }, kind: 'containerDeleteChanged',
      options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep Column' }],
      detail: { affected: ['Added elsewhere'], keys: [String(added)] },
    }));
    expect(tables().columns.get(column)?.sync?.held).toBe(conflict!.id);
    expect(await serverColumns()).toEqual(['To do', 'Doing']);

    await h.center.resolve(conflict!.id, option('delete'));
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([`DELETE /boards/${remote}/stacks/${todo}`]);
    expect(await serverColumns()).toEqual(['Doing']);
    // Deck deletes the column's cards with it: so does the device.
    expect(tables().columns.has(column)).toBe(false);
    expect(tables().cards.has(draft)).toBe(false);
    expect(rowsOf(tables().cards, (c: Card) => c.boardId === id)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a column deleted here with nothing new in the cloud is deleted there; Keep Column brings one back', async () => {
    const { h, remote, todo, doing, tables, columnId, conflictOf, serverColumns, localColumns } = await synced();
    const column = columnId('Doing');
    h.edit((tx) => deleteColumn(tx, column));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`DELETE /boards/${remote}/stacks/${doing}`]);
    expect(tables().columns.has(column)).toBe(false);

    const todoColumn = columnId('To do');
    const draft = rowsOf(tables().cards, (c: Card) => c.columnId === todoColumn)[0][0];
    h.edit((tx) => deleteColumn(tx, todoColumn));
    await h.deckCloud.createCard(remote, todo, { title: 'Added elsewhere', order: 1 });
    expect(await h.pass()).toEqual([]);
    await h.center.resolve(conflictOf(todoColumn, 'containerDeleteChanged')!.id, option('keep'));
    expect(localColumns()).toEqual(['To do']);
    expect(tables().cards.get(draft)?.sync?.deleted).toBeUndefined();
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
    expect(await serverColumns()).toEqual(['To do']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a clean column deleted in the cloud leaves the device with its cards', async () => {
    const { h, id, remote, todo, tables, columnId, localColumns } = await synced();
    const column = columnId('To do');
    await h.deckCloud.deleteStack(remote, todo);
    expect(await h.pass()).toEqual([]);
    expect(localColumns()).toEqual(['Doing']);
    expect(tables().columns.has(column)).toBe(false);
    expect(rowsOf(tables().cards, (c: Card) => c.boardId === id)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a column rename the server refuses waits on the board’s readOnly conflict; Discard rolls it back', async () => {
    const { h, id, remote, todo, tables, columnId } = await synced();
    const column = columnId('To do');
    h.edit((tx) => renameColumn(tx, column, 'Mine'));
    h.deckFaults.before = (req) => (req.method === 'PUT' ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]);
    expect(tables().columns.get(column)?.sync?.refused).toEqual({ message: expect.any(String), attempts: 1 });
    const conflict = conflicts(h).find((c) => c.id === conflictId({ kind: 'boards' }, id, 'readOnly'));
    expect(conflict).toEqual(expect.objectContaining({
      kind: 'readOnly', options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' }],
      detail: expect.objectContaining({ reason: 'refused' }),
    }));
    h.deckFaults.before = undefined;
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]); // refused: never resent on its own

    await h.center.resolve(conflict!.id, option('discard'));
    expect(tables().columns.get(column)?.data.title).toBe('To do');
    expect(tables().columns.get(column)?.sync).toEqual({ backend: BACKEND, remote: { id: todo }, base: { title: 'To do', order: 0 } });
    expect(await h.pass()).toEqual([]);
    expect((await h.deckCloud.listStacks(remote))[0].title).toBe('To do');
    expect(conflicts(h)).toEqual([]);
  });
});

describe('columns: part 6 coverage', () => {
  it('typing the cloud\'s title keeps a column\'s fields hold (decision 12)', async () => {
    const { h, remote, todo, doing, tables, columnId, conflictOf, localColumns } = await synced();
    const column = columnId('To do');
    h.edit((tx) => renameColumn(tx, column, 'Mine'));
    await h.deckCloud.updateStack(remote, todo, { title: 'Theirs' });
    expect(await h.pass()).toEqual([]);
    const cid = conflictOf(column, 'fields')!.id;

    h.edit((tx) => renameColumn(tx, column, 'Theirs'));
    await h.deckCloud.updateStack(remote, doing, { title: 'Doing now' }); // the board is read again
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(localColumns()).toContain('Doing now');
    expect(tables().columns.get(column)?.sync?.held).toBe(cid);
    expect(conflictOf(column, 'fields')).toBeDefined();
    expect(writes(h, from)).toEqual([]);
  });

  it('Try Again on a refused column title sends it again', async () => {
    const { h, id, remote, todo, tables, columnId } = await synced();
    const column = columnId('To do');
    h.edit((tx) => renameColumn(tx, column, 'Mine'));
    h.deckFaults.before = (req) => (req.method === 'PUT' ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]);
    const cid = conflictId({ kind: 'boards' }, id, 'readOnly');
    expect(conflicts(h).find((c) => c.id === cid)).toBeDefined();
    h.deckFaults.before = undefined;

    await h.center.resolve(cid, option('retry'));
    expect(tables().columns.get(column)?.sync?.refused).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect((await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)?.title).toBe('Mine');
    expect(tables().columns.get(column)?.sync).toEqual({ backend: BACKEND, remote: { id: todo }, base: { title: 'Mine', order: 0 } });
    expect(conflicts(h)).toEqual([]);
  });
});
