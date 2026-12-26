import type { Card, Column, Label } from '../../../model';
import { writeCardFields } from '../../deck/client';
import { deckHttpError } from '../../deck/transport';
import type { CardRef, CardWriteFields } from '../../deck/types';
import { archiveCard, createCard, deleteCard, deleteColumn, deleteLabel, moveCard, setCardDone, setDraft, updateBoard, updateCard } from '../../store/boards';
import type { Row } from '../../store/types';
import { conflictId, type Conflict } from '../../sync/conflicts';
import { cardDirty } from '../contentRows';
import type { CardSync } from '../types';
import { BACKEND, harness, type Harness } from './harness';

const NOW = '2026-12-25T10:00:00.000Z';
const BOARDS = { kind: 'boards' } as const;
const RETRY = { id: 'retry', label: 'Try Again' };
const DISCARD_MINE = { id: 'discard', label: 'Discard My Change' };

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const option = (option: string) => ({ kind: 'option' as const, option });
const rowsOf = <T>(table: ReadonlyMap<string, Row<T>>, test: (data: T) => boolean) => [...table.entries()].filter(([, r]) => test(r.data));

/** The requests the device sent to Deck since `from` that change something. */
const writes = (h: Harness, from: number) => h.deck.calls.slice(from).filter((call) => !call.startsWith('GET'));

/**
 * The board "Plans" with the tags Red and Blue, the columns "To do" and "Doing", and in "To do" the
 * cards "Draft" (a description, a start date set elsewhere, tag Red) and "Other", on the server
 * and (pulled by a pass) on the device.
 */
async function synced() {
  const h = await harness({ deck: true });
  const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9', labels: [{ title: 'Red', color: 'FF0000' }, { title: 'Blue', color: '0000FF' }] });
  const serverLabels = h.deck.board(remote)!.labels;
  const red = serverLabels.find((l) => l.title === 'Red')!.id;
  const blue = serverLabels.find((l) => l.title === 'Blue')!.id;
  const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
  const doing = h.deck.addStack(remote, { title: 'Doing', order: 1 });
  const draft = h.deck.addCard(todo, { title: 'Draft', description: 'Text', startdate: '2026-12-01T09:00:00+00:00', labelIds: [red] });
  const other = h.deck.addCard(todo, { title: 'Other' });
  expect(await h.pass()).toEqual([]);
  const id = h.boardId('Plans');
  const tables = () => h.store.getState().tables;
  const cardId = (title: string) => rowsOf(tables().cards, (c: Card) => c.boardId === id && c.title === title)[0]?.[0];
  const columnId = (title: string) => rowsOf(tables().columns, (c: Column) => c.boardId === id && c.title === title)[0][0];
  const labelId = (title: string) => rowsOf(tables().labels, (l: Label) => l.boardId === id && l.title === title)[0][0];
  const syncOf = (card: string) => tables().cards.get(card)?.sync as CardSync | undefined;
  const refOf = (card: number): CardRef => ({ boardId: remote, stackId: h.deck.card(card)!.stackId, cardId: card });
  const cloudEdit = (card: number, fields: Partial<CardWriteFields>) => writeCardFields(h.deckCloud, refOf(card), fields);
  /** The card as another client reads it (dues in the model's format). */
  const cloudCard = async (card: number) => (await h.deckCloud.readCard(refOf(card))).card;
  const owner = { kind: 'board' as const, id };
  const conflictOf = (key: string, kind: Conflict['kind']) => conflicts(h).find((c) => c.id === conflictId(owner, key, kind));
  return {
    h, id, remote, red, blue, todo, doing, draft, other, tables, cardId, columnId, labelId, syncOf, refOf, cloudEdit, cloudCard, owner, conflictOf,
  };
}

describe('cards', () => {
  it('pulls cards and keeps a clean card equal to the cloud', async () => {
    const { h, id, remote, red, todo, doing, draft, other, tables, cardId, columnId, labelId, syncOf, refOf, cloudEdit } = await synced();
    const card = cardId('Draft');
    const base = { title: 'Draft', description: 'Text', due: null, done: null, labelIds: [labelId('Red')], columnId: columnId('To do'), order: 0, archived: false };
    expect(tables().cards.get(card)).toEqual({
      data: { id: card, boardId: id, ...base, createdAt: expect.any(String) },
      sync: { backend: BACKEND, remote: { id: draft, column: todo, lastModified: h.deck.card(draft)!.lastModified }, base },
      origin: expect.objectContaining({ id: draft }),
    });
    expect(h.deck.card(draft)?.labelIds).toEqual([red]);

    // The cloud edits a card, adds one and deletes one: clean rows take the cloud's version.
    await cloudEdit(draft, { title: 'Renamed', duedate: '2026-12-30', done: NOW });
    const added = (await h.deckCloud.createCard(remote, doing, { title: 'Added', order: 0 })).id;
    await h.deckCloud.deleteCard(refOf(other));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const renamed = { ...base, title: 'Renamed', due: '2026-12-30', done: NOW };
    expect(tables().cards.get(card)?.data).toEqual(expect.objectContaining(renamed));
    expect(syncOf(card)?.base).toEqual(renamed);
    expect(cardId('Other')).toBeUndefined();
    const addedRow = tables().cards.get(cardId('Added'))!;
    expect(addedRow.data).toEqual(expect.objectContaining({ columnId: columnId('Doing'), title: 'Added', labelIds: [] }));
    expect((addedRow.sync as CardSync).remote).toEqual({ id: added, column: doing, lastModified: expect.any(Number) });
    expect(cardDirty(addedRow)).toBe(false);

    // Nothing changed: the board isn't read again, nothing is written.
    const again = h.deck.calls.length;
    const batch = jest.spyOn(h.records, 'batch');
    expect(await h.pass()).toEqual([]);
    expect(h.deck.calls.slice(again)).toEqual(['GET /boards?details=true']);
    expect(batch).not.toHaveBeenCalled();
  });

  it('an edit is sent with one full PUT and nothing when the cloud already has it', async () => {
    const { h, remote, red, todo, draft, cardId, syncOf, cloudEdit } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { title: 'Edited', description: 'New text' }));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`PUT /boards/${remote}/stacks/${todo}/cards/${draft}`]);
    // The full body: the start date set elsewhere, the order and the tag survive.
    expect(h.deck.card(draft)).toEqual(expect.objectContaining({
      title: 'Edited', description: 'New text', startdate: '2026-12-01T09:00:00+00:00', order: 0, labelIds: [red], archived: false,
    }));
    expect(syncOf(card)?.base).toEqual(expect.objectContaining({ title: 'Edited', description: 'New text' }));
    expect(cardDirty(h.store.getState().tables.cards.get(card)!)).toBe(false);

    // The cloud already has the next edit: nothing is written.
    await cloudEdit(draft, { title: 'Both' });
    h.edit((tx) => updateCard(tx, card, { title: 'Both' }));
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
    expect(syncOf(card)?.base?.title).toBe('Both');
    expect(cardDirty(h.store.getState().tables.cards.get(card)!)).toBe(false);
  });

  it('adopts a lost card create across a restart', async () => {
    const { h, remote, blue, todo, draft, other, tables, columnId, labelId } = await synced();
    let created = '';
    h.edit((tx) => {
      created = createCard(tx, columnId('To do'), 'New', { description: 'Body' }, NOW);
      setCardDone(tx, created, NOW);
      updateCard(tx, created, { labelIds: [labelId('Blue')] });
    });
    h.deckFaults.after = (req) => (req.method === 'POST' && req.path === `/boards/${remote}/stacks/${todo}/cards` ? new TypeError('Network request failed') : undefined);
    expect(await h.pass()).toEqual(['offline']);
    expect(tables().cards.get(created)?.sync).toEqual({ backend: BACKEND, sent: { at: NOW, known: [String(draft), String(other)], title: 'New', column: todo } });
    await h.restart();
    h.deckFaults.after = undefined;

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    const landed = (await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)!.cards.filter((c) => c.title === 'New');
    expect(landed).toHaveLength(1);
    const remoteId = landed[0].id;
    expect(writes(h, from)).toEqual([
      `PUT /boards/${remote}/stacks/${todo}/cards/${remoteId}/assignLabel`,
      `PUT /boards/${remote}/stacks/${todo}/cards/${remoteId}`,
    ]);
    expect(h.deck.card(remoteId)).toEqual(expect.objectContaining({ description: 'Body', labelIds: [blue], done: '2026-12-25T10:00:00+00:00' }));
    const row = h.store.getState().tables.cards.get(created)!;
    expect((row.sync as CardSync).remote?.id).toBe(remoteId);
    expect(cardDirty(row)).toBe(false);

    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('a card renamed and moved after a lost POST is adopted by the title and column it was sent with', async () => {
    const { h, remote, todo, doing, tables, columnId } = await synced();
    let created = '';
    h.edit((tx) => {
      created = createCard(tx, columnId('To do'), 'New', { description: 'Body' }, NOW);
    });
    h.deckFaults.after = (req) => (req.method === 'POST' && req.path === `/boards/${remote}/stacks/${todo}/cards` ? new TypeError('Network request failed') : undefined);
    expect(await h.pass()).toEqual(['offline']);
    h.deckFaults.after = undefined;
    h.edit((tx) => {
      updateCard(tx, created, { title: 'Renamed' });
      moveCard(tx, created, columnId('Doing'), 0);
    });

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from).filter((call) => call.startsWith('POST'))).toEqual([]);
    const stacks = await h.deckCloud.listStacks(remote);
    const all = stacks.flatMap((s) => s.cards.map((c) => ({ title: c.title, stack: s.id, id: c.id })));
    expect(all.filter((c) => c.title === 'New' || c.title === 'Renamed')).toEqual([{ title: 'Renamed', stack: doing, id: expect.any(Number) }]);
    const row = tables().cards.get(created)!;
    expect((row.sync as CardSync).remote).toEqual(expect.objectContaining({ column: doing }));
    expect(cardDirty(row)).toBe(false);
  });

  it('two lost creates with the same title keep their own cards after a move', async () => {
    const { h, remote, todo, doing, draft, other, tables, columnId } = await synced();
    let first = '';
    let second = '';
    h.edit((tx) => {
      first = createCard(tx, columnId('Doing'), 'New', {}, NOW);
      second = createCard(tx, columnId('To do'), 'New', {}, NOW);
    });
    // Both POSTs landed but their answers were lost: each row has its stamp, the server both cards.
    const inDoing = (await h.deckCloud.createCard(remote, doing, { title: 'New', order: 0 })).id;
    const inTodo = (await h.deckCloud.createCard(remote, todo, { title: 'New', order: 2 })).id;
    h.edit((tx) => {
      tx.setSync('cards', first, { backend: BACKEND, sent: { at: NOW, known: [], title: 'New', column: doing } } as CardSync);
      tx.setSync('cards', second, { backend: BACKEND, sent: { at: NOW, known: [String(draft), String(other)], title: 'New', column: todo } } as CardSync);
      // The first is moved to "To do" before the next pass: the card the second sent there must stay the second's.
      moveCard(tx, first, columnId('To do'), 0);
    });

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from).filter((call) => call.startsWith('POST'))).toEqual([]);
    expect((tables().cards.get(first)?.sync as CardSync).remote?.id).toBe(inDoing);
    expect((tables().cards.get(second)?.sync as CardSync).remote?.id).toBe(inTodo);
    const stacks = await h.deckCloud.listStacks(remote);
    expect(stacks.flatMap((s) => s.cards).filter((c) => c.title === 'New')).toHaveLength(2);
    expect(h.deck.card(inDoing)?.stackId).toBe(todo);
  });

  it('an edit made during the PUT is sent next pass', async () => {
    const { h, remote, todo, draft, tables, cardId, syncOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { title: 'First' }));
    h.deckFaults.before = (req) => {
      if (req.method === 'PUT' && req.path === `/boards/${remote}/stacks/${todo}/cards/${draft}`) {
        h.deckFaults.before = undefined;
        h.edit((tx) => updateCard(tx, card, { title: 'Second', description: 'Later' }));
      }
      return undefined;
    };
    expect(await h.pass()).toEqual([]);
    expect(h.deck.card(draft)).toEqual(expect.objectContaining({ title: 'First', description: 'Text' }));
    // Neither lost nor reverted: the newer edit waits for the next pass.
    expect(tables().cards.get(card)?.data).toEqual(expect.objectContaining({ title: 'Second', description: 'Later' }));
    expect(syncOf(card)?.base).toEqual(expect.objectContaining({ title: 'First', description: 'Text' }));

    expect(await h.pass()).toEqual([]);
    expect(h.deck.card(draft)).toEqual(expect.objectContaining({ title: 'Second', description: 'Later' }));
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);
  });

  it('a due date changed on both sides is a fields conflict and stays editable', async () => {
    const { h, draft, tables, cardId, syncOf, cloudEdit, cloudCard, owner, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { due: '2026-12-30' }));
    await cloudEdit(draft, { duedate: '2026-12-31' });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);

    const conflict = conflictOf(card, 'fields');
    expect(conflict).toEqual(expect.objectContaining({
      owner, object: { type: 'card', key: card, title: 'Draft', where: 'Plans › To do' }, kind: 'fields',
      fields: [{ field: 'duedate', label: 'Due Date', type: 'scalar', base: null, mine: '2026-12-30', cloud: '2026-12-31' }],
    }));
    expect(syncOf(card)?.held).toBe(conflict!.id);
    expect(tables().cards.get(card)?.data.due).toBe('2026-12-30');

    // Held, it stays editable: the conflict shows the new "mine", nothing is sent.
    h.edit((tx) => updateCard(tx, card, { due: '2027-01-02', title: 'Renamed' }));
    const held = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, held)).toEqual([]);
    expect(conflictOf(card, 'fields')).toEqual(expect.objectContaining({
      object: { type: 'card', key: card, title: 'Renamed', where: 'Plans › To do' },
      fields: [expect.objectContaining({ field: 'duedate', mine: '2027-01-02', cloud: '2026-12-31' })],
    }));

    await h.center.resolve(conflict!.id, { kind: 'fields', choices: { duedate: 'mine' } });
    expect(await h.pass()).toEqual([]);
    expect(await cloudCard(draft)).toEqual(expect.objectContaining({ title: 'Renamed', duedate: '2027-01-02' }));
    expect(conflicts(h)).toEqual([]);
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);
  });

  it('a fields hold made moot by the cloud is released', async () => {
    const { h, draft, tables, cardId, syncOf, cloudEdit, cloudCard, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { due: '2026-12-30' }));
    await cloudEdit(draft, { duedate: '2026-12-31' });
    expect(await h.pass()).toEqual([]);
    expect(syncOf(card)?.held).toBe(conflictOf(card, 'fields')!.id);

    // Another client sets the due date I typed: nothing is left to ask, and the card syncs as merged.
    await cloudEdit(draft, { duedate: '2026-12-30' });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(conflictOf(card, 'fields')).toBeUndefined();
    expect(syncOf(card)?.held).toBeUndefined();
    expect(writes(h, from)).toEqual([]);
    expect(tables().cards.get(card)?.data.due).toBe('2026-12-30');
    expect((await cloudCard(draft)).duedate).toBe('2026-12-30');
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('typing the cloud\'s value keeps a card\'s fields hold (decision 12)', async () => {
    const { h, draft, cardId, syncOf, cloudEdit, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { due: '2026-12-30' }));
    await cloudEdit(draft, { duedate: '2026-12-31' });
    expect(await h.pass()).toEqual([]);
    h.edit((tx) => updateCard(tx, card, { due: '2026-12-31' }));
    expect(await h.pass({ full: true })).toEqual([]);
    expect(conflictOf(card, 'fields')).toBeDefined();
    expect(syncOf(card)?.held).toBe(conflictOf(card, 'fields')!.id);
  });

  it('a description clash keeps both, once across a restart', async () => {
    const { h, id, remote, todo, draft, tables, cardId, labelId, cloudEdit } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { description: 'Mine text' }));
    await cloudEdit(draft, { description: 'Cloud text' });
    // The copy's POST lands but its answer is lost.
    h.deckFaults.after = (req) => (req.method === 'POST' && req.path === `/boards/${remote}/stacks/${todo}/cards` ? new TypeError('Network request failed') : undefined);
    expect(await h.pass()).toEqual(['offline']);

    const message = '"Draft" changed here and in the cloud in ways that can’t be merged. Yours is now "Draft (copy)".';
    expect(h.notices).toEqual([{ listId: id, message }]);
    expect(tables().cards.get(card)?.data).toEqual(expect.objectContaining({ title: 'Draft', description: 'Cloud text' }));
    const copies = () => rowsOf(tables().cards, (c: Card) => c.title === 'Draft (copy)');
    expect(copies()).toHaveLength(1);
    expect(copies()[0][1].data).toEqual(expect.objectContaining({
      boardId: id, columnId: tables().cards.get(card)!.data.columnId, description: 'Mine text', labelIds: [labelId('Red')],
    }));
    expect(conflicts(h)).toEqual([]);

    await h.restart();
    h.deckFaults.after = undefined;
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from).filter((call) => call.startsWith('POST'))).toEqual([]);
    const titles = (await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)!.cards.map((c) => [c.title, c.description]);
    expect(titles).toEqual([['Draft', 'Cloud text'], ['Other', ''], ['Draft (copy)', 'Mine text']]);
    expect(copies()).toHaveLength(1);
    expect(cardDirty(copies()[0][1])).toBe(false);
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);
    expect(h.notices).toHaveLength(1);

    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('two clashing fields make a copy with my done and tags', async () => {
    const { h, id, red, blue, todo, draft, tables, cardId, labelId, cloudEdit, cloudCard } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => {
      updateCard(tx, card, { title: 'Mine', due: '2026-12-30', labelIds: [labelId('Red'), labelId('Blue')] });
      setCardDone(tx, card, NOW);
    });
    await cloudEdit(draft, { title: 'Theirs', duedate: '2026-12-31' });
    expect(await h.pass()).toEqual([]);

    expect(h.notices).toEqual([{ listId: id, message: '"Draft" changed here and in the cloud in ways that can’t be merged. Yours is now "Mine (copy)".' }]);
    const copy = rowsOf(tables().cards, (c: Card) => c.title === 'Mine (copy)');
    expect(copy).toHaveLength(1);
    expect(copy[0][1].data).toEqual(expect.objectContaining({ description: 'Text', due: '2026-12-30', done: NOW, labelIds: [labelId('Red'), labelId('Blue')] }));
    expect(cardDirty(copy[0][1])).toBe(false);
    const copyId = (copy[0][1].sync as CardSync).remote!.id;
    expect(await cloudCard(copyId)).toEqual(expect.objectContaining({ title: 'Mine (copy)', description: 'Text', duedate: '2026-12-30', done: expect.any(String) }));
    expect([...h.deck.card(copyId)!.labelIds].sort()).toEqual([red, blue].sort());
    expect(h.deck.card(copyId)?.stackId).toBe(todo);

    // The original takes the cloud's title and due; my done and tags still merge into it.
    expect(await cloudCard(draft)).toEqual(expect.objectContaining({ title: 'Theirs', duedate: '2026-12-31', done: expect.any(String) }));
    expect([...h.deck.card(draft)!.labelIds].sort()).toEqual([red, blue].sort());
    expect(tables().cards.get(card)?.data).toEqual(expect.objectContaining({ title: 'Theirs', due: '2026-12-31' }));
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('a tag deleted in the cloud is dropped from the edit, the rest goes out (#36)', async () => {
    const { h, remote, red, blue, todo, draft, other, tables, cardId, labelId, syncOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { title: 'Edited', labelIds: [labelId('Red'), labelId('Blue')] }));
    await h.deckCloud.deleteLabel(remote, blue);
    expect(await h.pass()).toEqual([]);
    expect(h.deck.card(draft)).toEqual(expect.objectContaining({ title: 'Edited', labelIds: [red] }));
    expect(tables().cards.get(card)?.data.labelIds).toEqual([labelId('Red')]);
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);

    // The tag goes while the edit is out (after the board was read): dropped, the rest still goes out.
    const green = (await h.deckCloud.createLabel(remote, { title: 'Green', color: '00FF00' })).id;
    expect(await h.pass()).toEqual([]);
    const otherRow = cardId('Other');
    h.edit((tx) => updateCard(tx, otherRow, { title: 'Other edited', labelIds: [labelId('Green')] }));
    h.deckFaults.before = (req) => {
      if (req.path.endsWith('/assignLabel')) {
        h.deckFaults.before = undefined;
        h.deck.serve({ api: 'rest', method: 'DELETE', path: `/boards/${remote}/labels/${green}` });
      }
      return undefined;
    };
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([
      `PUT /boards/${remote}/stacks/${todo}/cards/${other}/assignLabel`,
      `PUT /boards/${remote}/stacks/${todo}/cards/${other}`,
    ]);
    expect(h.deck.card(other)).toEqual(expect.objectContaining({ title: 'Other edited', labelIds: [] }));
    expect(tables().cards.get(otherRow)?.data.labelIds).toEqual([]);
    expect(syncOf(otherRow)?.base?.labelIds).toEqual([]);
    expect(cardDirty(tables().cards.get(otherRow)!)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('an edit of a card archived in the cloud: Unarchive and Apply', async () => {
    const { h, remote, todo, draft, other, tables, cardId, syncOf, refOf, owner, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { title: 'Edited' }));
    await h.deckCloud.setArchived(refOf(draft), true);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const conflict = conflictOf(card, 'editedDeleted');
    expect(conflict).toEqual(expect.objectContaining({
      owner, object: { type: 'card', key: card, title: 'Edited', where: 'Plans › To do' }, kind: 'editedDeleted',
      options: [{ id: 'unarchive', label: 'Unarchive and Apply' }, { id: 'keepArchived', label: 'Keep Archived' }],
    }));
    expect(syncOf(card)?.held).toBe(conflict!.id);

    await h.center.resolve(conflict!.id, option('unarchive'));
    const resolved = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, resolved)).toEqual([
      `PUT /boards/${remote}/stacks/${todo}/cards/${draft}/unarchive`,
      `PUT /boards/${remote}/stacks/${todo}/cards/${draft}`,
    ]);
    expect(h.deck.card(draft)).toEqual(expect.objectContaining({ title: 'Edited', archived: false }));
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);
    expect(conflicts(h)).toEqual([]);

    // Keep Archived: the edit goes, and so does the card (archived cards aren't on the device).
    const otherRow = cardId('Other');
    h.edit((tx) => updateCard(tx, otherRow, { title: 'Other edited' }));
    await h.deckCloud.setArchived(refOf(other), true);
    expect(await h.pass()).toEqual([]);
    await h.center.resolve(conflictOf(otherRow, 'editedDeleted')!.id, option('keepArchived'));
    expect(tables().cards.has(otherRow)).toBe(false);
    const kept = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, kept)).toEqual([]);
    expect(h.deck.card(other)).toEqual(expect.objectContaining({ title: 'Other', archived: true }));
    expect(conflicts(h)).toEqual([]);
  });

  it('an edit of a card deleted in the cloud: Restore with My Edits makes a new card', async () => {
    const { h, remote, red, todo, draft, other, tables, cardId, syncOf, refOf, owner, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { title: 'Edited' }));
    await h.deckCloud.deleteCard(refOf(draft));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const conflict = conflictOf(card, 'editedDeleted');
    expect(conflict).toEqual(expect.objectContaining({
      owner, object: { type: 'card', key: card, title: 'Edited', where: 'Plans › To do' }, kind: 'editedDeleted',
      options: [{ id: 'restore', label: 'Restore with My Edits' }, { id: 'accept', label: 'Accept Deletion' }],
      detail: { texts: ['Edited', 'Text'] },
    }));

    await h.center.resolve(conflict!.id, option('restore'));
    expect(syncOf(card)).toEqual({ backend: BACKEND });
    const resolved = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    const restored = (await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)!.cards.find((c) => c.title === 'Edited')!;
    expect(restored.id).not.toBe(draft);
    // Posted at the end, it goes back to its place (first) in the same pass (#38).
    expect(writes(h, resolved)).toEqual([
      `POST /boards/${remote}/stacks/${todo}/cards`,
      `PUT /boards/${remote}/stacks/${todo}/cards/${restored.id}/assignLabel`,
      `PUT ocs:/apps/deck/api/v1.0/cards/${restored.id}/reorder`,
    ]);
    expect(h.deck.card(restored.id)).toEqual(expect.objectContaining({ description: 'Text', labelIds: [red] }));
    expect(h.deck.card(draft)?.deletedAt).not.toBe(0);
    expect(syncOf(card)?.remote?.id).toBe(restored.id);
    expect((await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)!.cards.map((c) => c.title)).toEqual(['Edited', 'Other']);
    const placed = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, placed)).toEqual([]);
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);
    expect(conflicts(h)).toEqual([]);

    // Accept Deletion: the card leaves the device.
    const otherRow = cardId('Other');
    h.edit((tx) => updateCard(tx, otherRow, { title: 'Other edited' }));
    await h.deckCloud.deleteCard(refOf(other));
    expect(await h.pass()).toEqual([]);
    await h.center.resolve(conflictOf(otherRow, 'editedDeleted')!.id, option('accept'));
    expect(tables().cards.has(otherRow)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('a clean card gone from the cloud keeps an unsaved draft and asks (#40, #39)', async () => {
    const { h, remote, todo, draft, other, tables, cardId, syncOf, refOf, conflictOf } = await synced();
    const card = cardId('Draft');
    const key = `comment:${card}`;
    h.edit((tx) => setDraft(tx, key, { text: 'Unsaved text', original: 'Text' }));
    await h.deckCloud.deleteCard(refOf(draft));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(tables().cards.has(card)).toBe(true);
    expect(tables().drafts.get(key)?.data.text).toBe('Unsaved text');
    const conflict = conflictOf(card, 'editedDeleted');
    expect(conflict).toEqual(expect.objectContaining({
      kind: 'editedDeleted', options: [{ id: 'restore', label: 'Restore with My Edits' }, { id: 'accept', label: 'Accept Deletion' }],
      detail: { texts: ['Draft', 'Text', 'Unsaved text'] },
    }));
    expect(syncOf(card)?.held).toBe(conflict!.id);

    // Restore with My Edits: a new card, the draft stays with it (same row).
    await h.center.resolve(conflict!.id, option('restore'));
    expect(await h.pass()).toEqual([]);
    const restored = (await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)!.cards.find((c) => c.title === 'Draft')!;
    expect(restored.id).not.toBe(draft);
    expect(syncOf(card)?.remote?.id).toBe(restored.id);
    expect(tables().drafts.get(key)?.data.text).toBe('Unsaved text');
    expect(conflicts(h)).toEqual([]);

    // Archived in the cloud: Unarchive and Apply / Keep Archived; Keep Archived takes the draft along.
    const otherRow = cardId('Other');
    const otherKey = `comment:${otherRow}`;
    h.edit((tx) => setDraft(tx, otherKey, { text: 'Typing', original: '' }));
    await h.deckCloud.setArchived(refOf(other), true);
    expect(await h.pass()).toEqual([]);
    const archived = conflictOf(otherRow, 'editedDeleted');
    expect(archived?.options).toEqual([{ id: 'unarchive', label: 'Unarchive and Apply' }, { id: 'keepArchived', label: 'Keep Archived' }]);
    expect(tables().drafts.get(otherKey)?.data.text).toBe('Typing');
    await h.center.resolve(archived!.id, option('keepArchived'));
    expect(tables().cards.has(otherRow)).toBe(false);
    expect(tables().drafts.has(otherKey)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('on a board without edit rights, a card gone from the cloud with an unsaved draft asks once, with only what can be done', async () => {
    const { h, remote, draft, other, tables, cardId, syncOf, refOf, conflictOf } = await synced();
    const card = cardId('Draft');
    const key = `comment:${card}`;
    h.edit((tx) => setDraft(tx, key, { text: 'Unsent thought' }));
    const otherRow = cardId('Other');
    const otherKey = `comment:${otherRow}`;
    h.edit((tx) => setDraft(tx, otherKey, { text: 'Typing', original: '' }));
    await h.deckCloud.deleteCard(refOf(draft));
    await h.deckCloud.setArchived(refOf(other), true);
    h.deck.setRights(remote, { canEdit: false, canManage: false });

    let from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    // Restore and Unarchive can't be sent here: only the cloud's outcome is offered, the drafts to copy.
    const deleted = conflictOf(card, 'editedDeleted');
    expect(deleted).toEqual(expect.objectContaining({
      options: [{ id: 'accept', label: 'Accept Deletion' }], detail: { texts: ['Draft', 'Text', 'Unsent thought'] },
    }));
    const archived = conflictOf(otherRow, 'editedDeleted');
    expect(archived).toEqual(expect.objectContaining({
      options: [{ id: 'keepArchived', label: 'Keep Archived' }], detail: { texts: ['Other', 'Typing'] },
    }));
    expect(syncOf(card)?.held).toBe(deleted!.id);
    expect(syncOf(otherRow)?.held).toBe(archived!.id);

    // Held now: after the read that finds them held, the board isn't read again for them.
    expect(await h.pass()).toEqual([]);
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(h.deck.calls.slice(from).filter((call) => call.includes('/stacks'))).toEqual([]);

    await h.center.resolve(deleted!.id, option('accept'));
    await h.center.resolve(archived!.id, option('keepArchived'));
    expect(tables().cards.has(card)).toBe(false);
    expect(tables().cards.has(otherRow)).toBe(false);
    expect(tables().drafts.has(key)).toBe(false);
    expect(tables().drafts.has(otherKey)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('deleting a card the cloud changed asks; deleting one the cloud only moved does not', async () => {
    const { h, remote, doing, draft, other, tables, cardId, syncOf, refOf, cloudEdit, owner, conflictOf } = await synced();
    const draftRow = cardId('Draft');
    const otherRow = cardId('Other');
    h.edit((tx) => {
      deleteCard(tx, draftRow);
      deleteCard(tx, otherRow);
    });
    await cloudEdit(draft, { title: 'Changed' });
    await h.deckCloud.moveCard(refOf(other), { stackId: doing, order: 0 });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`DELETE /boards/${remote}/stacks/${doing}/cards/${other}`]);
    expect(h.deck.card(other)?.deletedAt).not.toBe(0);
    expect(tables().cards.has(otherRow)).toBe(false);

    const conflict = conflictOf(draftRow, 'deletedEdited');
    expect(conflict).toEqual(expect.objectContaining({
      owner, kind: 'deletedEdited', object: expect.objectContaining({ type: 'card', key: draftRow }),
      options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep Cloud Version' }],
    }));
    expect(syncOf(draftRow)?.held).toBe(conflict!.id);
    expect(h.deck.card(draft)?.deletedAt).toBe(0);

    // Keep Cloud Version: the card is back as the cloud has it, nothing is sent.
    await h.center.resolve(conflict!.id, option('keep'));
    const row = tables().cards.get(draftRow)!;
    expect(row.sync?.deleted).toBeUndefined();
    expect(row.data.title).toBe('Changed');
    expect(cardDirty(row)).toBe(false);
    const kept = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, kept)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('archiving a card here archives it in the cloud, and the card leaves the device', async () => {
    const { h, remote, todo, draft, tables, cardId } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => archiveCard(tx, card));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`PUT /boards/${remote}/stacks/${todo}/cards/${draft}/archive`]);
    expect(h.deck.card(draft)).toEqual(expect.objectContaining({ title: 'Draft', archived: true }));
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);
    expect(await h.pass()).toEqual([]);
    expect(tables().cards.has(card)).toBe(false);
  });

  it('a held card holds the delete of a tag it carries, of its column and of its board (decision 12)', async () => {
    const { h, id, remote, red, todo, draft, tables, cardId, labelId, cloudEdit, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { due: '2026-12-30' }));
    await cloudEdit(draft, { duedate: '2026-12-31' });
    expect(await h.pass()).toEqual([]);
    const conflict = conflictOf(card, 'fields')!;
    const redRow = labelId('Red');
    h.edit((tx) => {
      deleteLabel(tx, redRow);
      deleteColumn(tx, tables().cards.get(card)!.data.columnId);
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(h.deck.board(remote)?.labels.map((l) => l.id)).toContain(red);
    expect((await h.deckCloud.listStacks(remote)).map((s) => s.id)).toContain(todo);

    h.edit((tx) => updateBoard(tx, id, { archived: true }));
    const archived = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, archived)).toEqual([]);
    expect(h.deck.board(remote)?.archived).toBe(false);

    await h.center.resolve(conflict.id, { kind: 'fields', choices: { duedate: 'cloud' } });
    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.archived).toBe(true);
  });

  it('a 500 "This board is archived." refuses the change at once', async () => {
    const { h, id, draft, tables, cardId, syncOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { title: 'Edited' }));
    h.deckFaults.before = (req) => (req.method === 'PUT' ? deckHttpError(500, 'Operation not allowed. This board is archived.') : undefined);
    expect(await h.pass()).toEqual([]);
    expect(syncOf(card)?.refused).toEqual({ message: 'This board is archived.', attempts: 1 });
    expect(h.engine.stalled()).toBe(false);
    expect(tables().cards.get(card)?.data.title).toBe('Edited');
    expect(h.deck.card(draft)?.title).toBe('Draft');
    expect(conflicts(h).find((c) => c.id === conflictId(BOARDS, id, 'readOnly'))).toEqual(expect.objectContaining({
      kind: 'readOnly', options: [RETRY, DISCARD_MINE], detail: expect.objectContaining({ reason: 'refused' }),
    }));

    // It waits for the user: the next pass sends nothing.
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
  });

  it('a 503 counts an attempt; the fifth refuses', async () => {
    const { h, id, draft, cardId, syncOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { title: 'Edited' }));
    h.deckFaults.before = (req) => (req.method === 'PUT' ? deckHttpError(503) : undefined);
    for (let attempt = 1; attempt < 5; attempt++) {
      expect(await h.pass()).toEqual([]);
      expect(syncOf(card)?.attempts).toBe(attempt);
      expect(syncOf(card)?.refused).toBeUndefined();
      expect(h.engine.stalled()).toBe(true);
    }
    expect(await h.pass()).toEqual([]);
    expect(syncOf(card)?.refused).toEqual({ message: expect.any(String), attempts: 5 });
    expect(conflicts(h).find((c) => c.id === conflictId(BOARDS, id, 'readOnly'))).toEqual(expect.objectContaining({ kind: 'readOnly' }));
    expect(h.deck.card(draft)?.title).toBe('Draft');
  });
});

describe('part 6 residuals', () => {
  it('a moot card hold compares mine to the conflict\'s cloud value, not the base', async () => {
    const { h, draft, other, cardId, syncOf, cloudEdit, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { due: '2026-12-30' }));
    await cloudEdit(draft, { duedate: '2026-12-31' });
    expect(await h.pass()).toEqual([]);
    const cid = conflictOf(card, 'fields')!.id;
    expect(syncOf(card)?.held).toBe(cid);

    // The row's base no longer says what the conflict recorded (it moved on since the hold). Typing
    // the conflict's cloud value still ends nothing (decision 12): the cloud didn't change it.
    h.store.transact((tx) => {
      const row = tx.raw('cards', card)!;
      const sync = row.sync as CardSync;
      tx.setSync('cards', card, { ...sync, base: { ...sync.base!, due: '2026-12-29' } } as CardSync);
    }, { source: 'sync' });
    h.edit((tx) => updateCard(tx, card, { due: '2026-12-31' }));
    await cloudEdit(other, { title: 'Other, renamed' }); // the board is read again
    expect(await h.pass()).toEqual([]);
    expect(syncOf(card)?.held).toBe(cid);
    expect(conflictOf(card, 'fields')).toBeDefined();
  });

  it('a fields hold made moot while the cloud also changed the tags merges the tags (coverage)', async () => {
    const { h, draft, red, blue, tables, cardId, labelId, syncOf, refOf, cloudEdit, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { due: '2026-12-30' }));
    await cloudEdit(draft, { duedate: '2026-12-31' });
    expect(await h.pass()).toEqual([]);
    expect(syncOf(card)?.held).toBe(conflictOf(card, 'fields')!.id);
    // Held, the tags stay editable: one added here.
    h.edit((tx) => updateCard(tx, card, { labelIds: [labelId('Red'), labelId('Blue')] }));

    // Another client sets my due date and drops Red: the hold is moot, the tags merge as sets.
    await cloudEdit(draft, { duedate: '2026-12-30' });
    await h.deckCloud.removeLabel(refOf(draft), red);
    expect(await h.pass()).toEqual([]);
    expect(conflictOf(card, 'fields')).toBeUndefined();
    expect(syncOf(card)?.held).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(tables().cards.get(card)?.data.labelIds).toEqual([labelId('Blue')]);
    expect(h.deck.card(draft)?.labelIds).toEqual([blue]);
    expect(h.deck.card(draft)?.labelIds).not.toContain(red);
    expect(cardDirty(tables().cards.get(card)!)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });
});
