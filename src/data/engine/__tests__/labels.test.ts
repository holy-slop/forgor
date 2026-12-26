import { sameColor, tagKey, type Card, type Label } from '../../../model';
import { createLabel, deleteLabel, updateLabel } from '../../store/boards';
import type { Row } from '../../store/types';
import { conflictId, type Conflict } from '../../sync/conflicts';
import type { CardSync } from '../types';
import { BACKEND, harness, pullBoard, type Harness } from './harness';

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const option = (option: string) => ({ kind: 'option' as const, option });
const rowsOf = <T>(table: ReadonlyMap<string, Row<T>>, test: (data: T) => boolean) => [...table.entries()].filter(([, r]) => test(r.data));

/** The requests the device sent to Deck since `from` that change something. */
const writes = (h: Harness, from: number) => h.deck.calls.slice(from).filter((call) => !call.startsWith('GET'));

/** The board "Plans" with the tags Red and Blue and a card "Draft" carrying Red, on the server and the device. */
async function synced() {
  const h = await harness({ deck: true });
  const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9', labels: [{ title: 'Red', color: 'FF0000' }, { title: 'Blue', color: '0000FF' }] });
  const labels = h.deck.board(remote)!.labels;
  const red = labels.find((l) => l.title === 'Red')!.id;
  const blue = labels.find((l) => l.title === 'Blue')!.id;
  const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
  const remoteCard = h.deck.addCard(todo, { title: 'Draft', labelIds: [red] });
  expect(await h.pass()).toEqual([]);
  await pullBoard(h, 'Plans');
  const id = h.boardId('Plans');
  const tables = () => h.store.getState().tables;
  const labelId = (title: string) => rowsOf(tables().labels, (l: Label) => l.boardId === id && l.title === title)[0][0];
  const card = rowsOf(tables().cards, (c: Card) => c.boardId === id)[0][0];
  const owner = { kind: 'board' as const, id };
  const conflictOf = (key: string, kind: Conflict['kind']) => conflicts(h).find((c) => c.id === conflictId(owner, key, kind));
  const serverLabels = () => h.deck.board(remote)!.labels;
  return { h, id, remote, red, blue, todo, remoteCard, tables, labelId, card, owner, conflictOf, serverLabels };
}

describe('tags', () => {
  it('pulls the board’s tags with its contents', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9', labels: [{ title: 'Red', color: 'FF0000' }, { title: 'Blue', color: '0000FF' }] });
    const [red, blue] = h.deck.board(remote)!.labels.map((l) => l.id);
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    const tables = () => h.store.getState().tables;
    expect(rowsOf(tables().labels, (l: Label) => l.boardId === id).map(([, row]) => row)).toEqual([
      { data: { id: expect.any(String), boardId: id, title: 'Red', color: 'FF0000' }, sync: { backend: BACKEND, remote: { id: red }, base: { title: 'Red', color: 'FF0000' } }, origin: expect.objectContaining({ id: red }) },
      { data: { id: expect.any(String), boardId: id, title: 'Blue', color: '0000FF' }, sync: { backend: BACKEND, remote: { id: blue }, base: { title: 'Blue', color: '0000FF' } }, origin: expect.objectContaining({ id: blue }) },
    ]);
    const token = String(h.deck.board(remote)!.lastModified);
    expect((tables().boards.get(id)?.sync?.remote as { contentToken?: string }).contentToken).toBe(token);

    // Nothing changed: the board isn't read again, nothing is written.
    const from = h.deck.calls.length;
    const batch = jest.spyOn(h.records, 'batch');
    expect(await h.pass()).toEqual([]);
    expect(h.deck.calls.slice(from)).toEqual(['GET /boards?details=true']);
    expect(batch).not.toHaveBeenCalled();
  });

  it('a tag created here with a name the cloud has is adopted, no POST (#45)', async () => {
    const { h, id, remote, tables, serverLabels } = await synced();
    let created = '';
    h.edit((tx) => {
      created = createLabel(tx, id, 'Urgent', '#FF9500');
    });
    const theirs = await h.deckCloud.createLabel(remote, { title: 'urgent', color: '00ff00' });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);

    expect(tables().labels.get(created)).toEqual({
      data: { id: created, boardId: id, title: 'urgent', color: theirs.color },
      sync: { backend: BACKEND, remote: { id: theirs.id }, base: { title: 'urgent', color: theirs.color } },
      origin: expect.objectContaining({ id: theirs.id }),
    });
    expect(rowsOf(tables().labels, (l: Label) => l.boardId === id && tagKey(l.title) === 'urgent')).toHaveLength(1);
    expect(serverLabels().filter((l) => tagKey(l.title) === 'urgent')).toHaveLength(1);
  });

  it('a tag created here with a new name is created once', async () => {
    const { h, id, remote, tables, serverLabels } = await synced();
    let created = '';
    h.edit((tx) => {
      created = createLabel(tx, id, 'Urgent', '#FF9500');
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST /boards/${remote}/labels`]);
    const urgent = serverLabels().find((l) => l.title === 'Urgent')!;
    expect(sameColor(urgent.color, '#FF9500')).toBe(true);
    expect(tables().labels.get(created)?.sync).toEqual({ backend: BACKEND, remote: { id: urgent.id }, base: { title: 'Urgent', color: urgent.color } });
    expect(tables().labels.get(created)?.data.color).toBe('#FF9500');

    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('a tag renamed here to an existing name merges into it', async () => {
    const { h, remote, red, blue, remoteCard, tables, labelId, card, serverLabels } = await synced();
    const redRow = labelId('Red');
    const blueRow = labelId('Blue');
    // The cloud renamed Blue to Shared; here Red is renamed to "shared", not knowing that.
    await h.deckCloud.updateLabel(remote, blue, { title: 'Shared' });
    h.edit((tx) => updateLabel(tx, redRow, { title: 'shared' }));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);

    expect(serverLabels().map((l) => l.title)).toEqual(['Shared']);
    expect(h.deck.card(remoteCard)?.labelIds).toEqual([blue]);
    expect(writes(h, from).filter((call) => call.includes('/labels/') || call.endsWith('assignLabel'))).toEqual([
      expect.stringMatching(/assignLabel$/), `DELETE /boards/${remote}/labels/${red}`,
    ]);
    expect(tables().labels.has(redRow)).toBe(false);
    expect(tables().labels.get(blueRow)?.data.title).toBe('Shared');
    const cardRow = tables().cards.get(card)!;
    expect(cardRow.data.labelIds).toEqual([blueRow]);
    expect((cardRow.sync as CardSync).base?.labelIds).toEqual([blueRow]);
    expect(conflicts(h)).toEqual([]);

    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('a tag’s name and colour changed on both sides is a fields conflict (#46)', async () => {
    const { h, remote, red, tables, labelId, owner, conflictOf, serverLabels } = await synced();
    const redRow = labelId('Red');
    await h.deckCloud.updateLabel(remote, red, { title: 'Theirs', color: '00ff00' });
    h.edit((tx) => updateLabel(tx, redRow, { title: 'Mine', color: '#0000AA' }));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);

    const conflict = conflictOf(redRow, 'fields');
    expect(conflict).toEqual(expect.objectContaining({
      owner, object: { type: 'label', key: redRow, title: 'Mine', where: 'Plans' }, kind: 'fields',
      fields: [
        { field: 'title', label: 'Name', type: 'scalar', base: 'Red', mine: 'Mine', cloud: 'Theirs' },
        { field: 'color', label: 'Colour', type: 'scalar', base: 'FF0000', mine: '#0000AA', cloud: '00FF00' },
      ],
    }));
    expect(tables().labels.get(redRow)?.sync?.held).toBe(conflict!.id);

    await h.center.resolve(conflict!.id, { kind: 'fields', choices: { title: 'mine', color: 'cloud' } });
    expect(await h.pass()).toEqual([]);
    expect(serverLabels().find((l) => l.id === red)).toEqual(expect.objectContaining({ title: 'Mine', color: '00FF00' }));
    expect(tables().labels.get(redRow)?.data).toEqual(expect.objectContaining({ title: 'Mine', color: '00FF00' }));
    expect(tables().labels.get(redRow)?.sync?.held).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('a tag renamed here and deleted in the cloud: Recreate Tag makes it again, on its cards too', async () => {
    const { h, remote, red, remoteCard, tables, labelId, card, conflictOf, serverLabels } = await synced();
    const redRow = labelId('Red');
    h.edit((tx) => updateLabel(tx, redRow, { title: 'Crimson' }));
    await h.deckCloud.deleteLabel(remote, red);
    expect(await h.pass()).toEqual([]);
    const conflict = conflictOf(redRow, 'editedDeleted');
    expect(conflict).toEqual(expect.objectContaining({
      object: { type: 'label', key: redRow, title: 'Crimson', where: 'Plans' }, kind: 'editedDeleted',
      options: [{ id: 'recreate', label: 'Recreate Tag' }, { id: 'accept', label: 'Accept Deletion' }],
    }));

    await h.center.resolve(conflict!.id, option('recreate'));
    expect(await h.pass()).toEqual([]);
    const crimson = serverLabels().find((l) => l.title === 'Crimson')!;
    expect(tables().labels.get(redRow)?.sync).toEqual({ backend: BACKEND, remote: { id: crimson.id }, base: { title: 'Crimson', color: crimson.color } });
    // The card still carries it here; the cloud lost the assignment, so it is sent again.
    const cardRow = tables().cards.get(card)!;
    expect(cardRow.data.labelIds).toEqual([redRow]);
    expect((cardRow.sync as CardSync).base?.labelIds).toEqual([redRow]);
    expect(h.deck.card(remoteCard)?.labelIds).toEqual([crimson.id]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a tag deleted on either side leaves its cards', async () => {
    const { h, remote, red, blue, tables, labelId, card, serverLabels } = await synced();
    const blueRow = labelId('Blue');
    h.edit((tx) => deleteLabel(tx, blueRow));
    await h.deckCloud.deleteLabel(remote, red);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`DELETE /boards/${remote}/labels/${blue}`]);
    expect(serverLabels()).toEqual([]);
    expect(rowsOf(tables().labels, () => true)).toEqual([]);
    const cardRow = tables().cards.get(card)!;
    expect(cardRow.data.labelIds).toEqual([]);
    expect((cardRow.sync as CardSync).base?.labelIds).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('tags: part 6 coverage', () => {
  it('typing the cloud\'s name keeps a tag\'s fields hold (decision 12)', async () => {
    const { h, remote, red, blue, tables, labelId, conflictOf } = await synced();
    const redRow = labelId('Red');
    await h.deckCloud.updateLabel(remote, red, { title: 'Theirs', color: 'FF0000' });
    h.edit((tx) => updateLabel(tx, redRow, { title: 'Mine' }));
    expect(await h.pass()).toEqual([]);
    const cid = conflictOf(redRow, 'fields')!.id;

    h.edit((tx) => updateLabel(tx, redRow, { title: 'Theirs' }));
    await h.deckCloud.updateLabel(remote, blue, { title: 'Navy', color: '0000FF' }); // the board is read again
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(labelId('Navy')).toBeDefined();
    expect(tables().labels.get(redRow)?.sync?.held).toBe(cid);
    expect(conflictOf(redRow, 'fields')).toBeDefined();
    expect(writes(h, from)).toEqual([]);
  });
});
