import type { Card, Column } from '../../../model';
import { writeCardFields } from '../../deck/client';
import { deckHttpError } from '../../deck/transport';
import type { CardRef, CardWriteFields } from '../../deck/types';
import { createCard, createColumn, deleteBoard, deleteCard, deleteColumn, moveCard, renameColumn, setCardDone, updateBoard, updateCard } from '../../store/boards';
import type { Row } from '../../store/types';
import { conflictId, type Conflict } from '../../sync/conflicts';
import { cardDirty } from '../contentRows';
import type { CardSync } from '../types';
import { harness, type Harness } from './harness';

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const option = (option: string) => ({ kind: 'option' as const, option });
const rowsOf = <T>(table: ReadonlyMap<string, Row<T>>, test: (data: T) => boolean) => [...table.entries()].filter(([, r]) => test(r.data));

/** The requests the device sent to Deck since `from` that change something. */
const writes = (h: Harness, from: number) => h.deck.calls.slice(from).filter((call) => !call.startsWith('GET'));
/** The OCS reorder that moves a card. */
const reorder = (card: number) => `PUT ocs:/apps/deck/api/v1.0/cards/${card}/reorder`;

/**
 * The board "Plans" with the columns "To do" (cards Draft, Other, Third), "Doing" (Plan, Queue),
 * "Later" (empty) and "Done" (a done column, empty), on the server and (pulled by a pass) on the
 * device.
 */
async function synced() {
  const h = await harness({ deck: true });
  const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
  const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
  const doing = h.deck.addStack(remote, { title: 'Doing', order: 1 });
  const later = h.deck.addStack(remote, { title: 'Later', order: 2 });
  const done = h.deck.addStack(remote, { title: 'Done', order: 3, isDoneColumn: true });
  const draft = h.deck.addCard(todo, { title: 'Draft', description: 'Text' });
  const other = h.deck.addCard(todo, { title: 'Other' });
  const third = h.deck.addCard(todo, { title: 'Third' });
  const plan = h.deck.addCard(doing, { title: 'Plan' });
  const queue = h.deck.addCard(doing, { title: 'Queue' });
  expect(await h.pass()).toEqual([]);
  const id = h.boardId('Plans');
  const tables = () => h.store.getState().tables;
  const cardId = (title: string) => rowsOf(tables().cards, (c: Card) => c.boardId === id && c.title === title)[0]?.[0];
  const columnId = (title: string) => rowsOf(tables().columns, (c: Column) => c.boardId === id && c.title === title)[0]?.[0];
  const syncOf = (card: string) => tables().cards.get(card)?.sync as CardSync | undefined;
  const refOf = (card: number): CardRef => ({ boardId: remote, stackId: h.deck.card(card)!.stackId, cardId: card });
  const cloudEdit = (card: number, fields: Partial<CardWriteFields>) => writeCardFields(h.deckCloud, refOf(card), fields);
  const cloudMove = (card: number, stackId: number, index: number) => h.deckCloud.moveCard(refOf(card), { stackId, order: index });
  const cloudCard = async (card: number) => (await h.deckCloud.readCard(refOf(card))).card;
  /** The titles of a column's cards on the server, in order. */
  const cloudTitles = async (stack: number) => (await h.deckCloud.listStacks(remote)).find((s) => s.id === stack)?.cards.map((c) => c.title);
  /** The titles of a column's cards on the device, in its order. */
  const localTitles = (column: string) => (h.store.getState().index.cardsByColumn.get(column) ?? []).map((c) => c.title);
  /** A card row's place, as the device shows it and as last synced. */
  const placeOf = (card: string) => {
    const row = tables().cards.get(card)!;
    const base = (row.sync as CardSync).base!;
    return { columnId: row.data.columnId, baseColumnId: base.columnId };
  };
  const owner = { kind: 'board' as const, id };
  const conflictOf = (key: string, kind: Conflict['kind']) => conflicts(h).find((c) => c.id === conflictId(owner, key, kind));
  const clean = () => [...tables().cards.values()].filter((row) => row.data.boardId === id).every((row) => !cardDirty(row));
  return {
    h, id, remote, todo, doing, later, done, draft, other, third, plan, queue, tables, cardId, columnId, syncOf, refOf, cloudEdit, cloudMove,
    cloudCard, cloudTitles, localTitles, placeOf, owner, conflictOf, clean,
  };
}

describe('card moves', () => {
  it('moves a card to another column at an index', async () => {
    const { h, remote, todo, doing, draft, cardId, columnId, syncOf, cloudTitles, localTitles, clean } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => moveCard(tx, card, columnId('Doing'), 1));
    expect(localTitles(columnId('Doing'))).toEqual(['Plan', 'Draft', 'Queue']);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    // One reorder: Deck renumbers the column, the others follow by themselves.
    expect(writes(h, from)).toEqual([reorder(draft)]);
    expect(await cloudTitles(doing)).toEqual(['Plan', 'Draft', 'Queue']);
    expect(await cloudTitles(todo)).toEqual(['Other', 'Third']);
    expect(localTitles(columnId('Doing'))).toEqual(['Plan', 'Draft', 'Queue']);
    expect(syncOf(card)?.remote?.column).toBe(doing);
    expect(syncOf(card)?.base?.columnId).toBe(columnId('Doing'));
    expect(clean()).toBe(true);

    // Sent once: the board is read once more (its token changed), then not again.
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
    const quiet = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(h.deck.calls.slice(quiet)).toEqual(['GET /boards?details=true']);
    expect(h.deck.card(draft)?.stackId).toBe(doing);
    expect(remote).toBeDefined();
  });

  it('local order wins among the cloud\'s order (#38)', async () => {
    const { h, todo, doing, draft, third, plan, cardId, columnId, cloudMove, cloudTitles, localTitles, clean } = await synced();
    // The cloud puts Third first; here Draft goes last.
    await cloudMove(third, todo, 0);
    h.edit((tx) => moveCard(tx, cardId('Draft'), columnId('To do'), 2));
    expect(localTitles(columnId('To do'))).toEqual(['Other', 'Third', 'Draft']);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([reorder(draft)]);
    // The cloud's order for the others, Draft where it is here.
    expect(await cloudTitles(todo)).toEqual(['Third', 'Other', 'Draft']);
    expect(localTitles(columnId('To do'))).toEqual(['Third', 'Other', 'Draft']);
    expect(clean()).toBe(true);

    // The cloud made the same column move: the local index still applies.
    await cloudMove(plan, todo, 0);
    h.edit((tx) => moveCard(tx, cardId('Plan'), columnId('To do'), 3));
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([reorder(plan)]);
    expect(await cloudTitles(todo)).toEqual(['Third', 'Other', 'Draft', 'Plan']);
    expect(localTitles(columnId('To do'))).toEqual(['Third', 'Other', 'Draft', 'Plan']);
    expect(await cloudTitles(doing)).toEqual(['Queue']);
    expect(clean()).toBe(true);
  });

  it('a card created between others keeps its place: posted at the end, then moved there (#38)', async () => {
    const { h, remote, todo, cardId, columnId, cloudTitles, localTitles, clean } = await synced();
    const column = columnId('To do');
    // As the board screen adds a card under Draft: created at the end, then moved, in two transactions.
    let created = '';
    h.edit((tx) => { created = createCard(tx, column, 'New', {}, '2026-12-25T10:00:00.000Z'); });
    h.edit((tx) => moveCard(tx, created, column, 1));
    expect(localTitles(column)).toEqual(['Draft', 'New', 'Other', 'Third']);
    const from = h.deck.calls.length;
    // One pass posts it and moves it there.
    expect(await h.pass()).toEqual([]);
    expect(localTitles(column)).toEqual(['Draft', 'New', 'Other', 'Third']);
    expect(await cloudTitles(todo)).toEqual(['Draft', 'New', 'Other', 'Third']);
    const posted = (await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)!.cards.find((c) => c.title === 'New')!.id;
    expect(writes(h, from)).toEqual([`POST /boards/${remote}/stacks/${todo}/cards`, reorder(posted)]);
    for (let i = 0; i < 2; i++) expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST /boards/${remote}/stacks/${todo}/cards`, reorder(posted)]);
    expect(localTitles(column)).toEqual(['Draft', 'New', 'Other', 'Third']);
    expect(cardId('New')).toBe(created);
    expect(clean()).toBe(true);
  });

  it('cards appended at the end take the cloud\'s place, without a move', async () => {
    const { h, todo, cardId, columnId, cloudTitles, localTitles, clean } = await synced();
    const column = columnId('To do');
    h.edit((tx) => { createCard(tx, column, 'First new', {}, '2026-12-25T10:00:00.000Z'); });
    h.edit((tx) => { createCard(tx, column, 'Second new', {}, '2026-12-25T10:00:00.000Z'); });
    const from = h.deck.calls.length;
    for (let i = 0; i < 2; i++) expect(await h.pass()).toEqual([]);
    expect(writes(h, from).every((call) => call.startsWith('POST'))).toBe(true);
    expect(await cloudTitles(todo)).toEqual(['Draft', 'Other', 'Third', 'First new', 'Second new']);
    expect(localTitles(column)).toEqual(['Draft', 'Other', 'Third', 'First new', 'Second new']);
    expect(cardId('Second new')).toBeDefined();
    expect(clean()).toBe(true);
  });

  it('two cards appended here keep their order when the first lands on the second\'s order and their ids sort the other way', async () => {
    const { h, id, todo, columnId, cloudTitles, localTitles, clean } = await synced();
    const column = columnId('To do');
    // A delete waits (deletes go after creates), so the cloud numbers the first create past the
    // order the second has here. Base36 ids can sort against creation order (a counter gaining a digit).
    h.edit((tx) => deleteCard(tx, rowsOf(tx.state().tables.cards, (c: Card) => c.boardId === id && c.title === 'Third')[0][0]));
    const card = (cardId: string, title: string, order: number): Card => ({
      id: cardId, boardId: id, columnId: column, title, description: '', order, due: null, done: null, archived: false, labelIds: [],
      createdAt: '2026-12-25T10:00:00.000Z',
    });
    h.edit((tx) => tx.put('cards', 'mk2-z-a', card('mk2-z-a', 'First new', 2)));
    h.edit((tx) => tx.put('cards', 'mk2-10-b', card('mk2-10-b', 'Second new', 3)));
    expect(localTitles(column)).toEqual(['Draft', 'Other', 'First new', 'Second new']);
    const from = h.deck.calls.length;
    for (let i = 0; i < 2; i++) expect(await h.pass()).toEqual([]);
    expect(writes(h, from).filter((call) => call.includes('reorder'))).toEqual([]);
    expect(await cloudTitles(todo)).toEqual(['Draft', 'Other', 'First new', 'Second new']);
    expect(localTitles(column)).toEqual(['Draft', 'Other', 'First new', 'Second new']);
    expect(clean()).toBe(true);
  });

  it('moved to different columns on each side: Move to / Keep in (#37)', async () => {
    const { h, todo, doing, later, draft, other, tables, cardId, columnId, syncOf, cloudMove, cloudTitles, placeOf, owner, conflictOf, clean } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => moveCard(tx, card, columnId('Doing'), 2));
    await cloudMove(draft, later, 0);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const conflict = conflictOf(card, 'moveClash');
    expect(conflict).toEqual(expect.objectContaining({
      owner, object: { type: 'card', key: card, title: 'Draft', where: 'Plans › Doing' }, kind: 'moveClash',
      options: [{ id: 'mine', label: 'Move to Doing' }, { id: 'cloud', label: 'Keep in Later' }],
    }));
    expect(syncOf(card)?.held).toBe(conflict!.id);
    // It stays where it is here; its server copy is the cloud's, in Later.
    expect(placeOf(card)).toEqual({ columnId: columnId('Doing'), baseColumnId: columnId('Later') });

    // Held, nothing is sent and the board isn't read every pass.
    expect(await h.pass()).toEqual([]);
    const quiet = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(h.deck.calls.slice(quiet)).toEqual(['GET /boards?details=true']);

    // Move to Doing: the next pass moves it from where the cloud put it.
    await h.center.resolve(conflict!.id, option('mine'));
    expect(syncOf(card)?.held).toBeUndefined();
    const mine = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, mine)).toEqual([reorder(draft)]);
    expect(await cloudTitles(doing)).toEqual(['Plan', 'Queue', 'Draft']);
    expect(await cloudTitles(later)).toEqual([]);

    // Keep in Later: the card goes where the cloud has it; nothing is sent.
    const otherRow = cardId('Other');
    h.edit((tx) => moveCard(tx, otherRow, columnId('Doing'), 0));
    await cloudMove(other, later, 0);
    expect(await h.pass()).toEqual([]);
    await h.center.resolve(conflictOf(otherRow, 'moveClash')!.id, option('cloud'));
    expect(tables().cards.get(otherRow)?.data.columnId).toBe(columnId('Later'));
    expect(syncOf(otherRow)?.held).toBeUndefined();
    const kept = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, kept)).toEqual([]);
    expect(await cloudTitles(later)).toEqual(['Other']);
    expect(await cloudTitles(todo)).toEqual(['Third']);
    expect(conflicts(h)).toEqual([]);
    expect(clean()).toBe(true);
  });

  it('a clash waiting on its move choice folds a newer cloud edit: no copy before the choice, no stale write after', async () => {
    const { h, id, todo, doing, later, draft, tables, cardId, columnId, syncOf, cloudEdit, cloudMove, cloudCard, cloudTitles, conflictOf, clean } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => {
      moveCard(tx, card, columnId('Doing'), 2);
      updateCard(tx, card, { description: 'Mine text' });
    });
    await cloudMove(draft, later, 0);
    await cloudEdit(draft, { description: 'Cloud text' });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(h.notices).toEqual([]);
    const copies = () => rowsOf(tables().cards, (c: Card) => c.title === 'Draft (copy)');
    expect(copies()).toHaveLength(0);
    const conflict = conflictOf(card, 'moveClash')!;
    expect(syncOf(card)?.held).toBe(conflict.id);
    expect(syncOf(card)?.folded).toEqual([expect.objectContaining({ field: 'description', base: 'Text', mine: 'Mine text', cloud: 'Cloud text' })]);
    expect(tables().cards.get(card)?.data.description).toBe('Mine text');

    // The cloud edits it again and moves it on before the choice: folded again, still no copy or write.
    await cloudEdit(draft, { description: 'Cloud newer', title: 'Renamed' });
    await cloudMove(draft, todo, 0);
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
    expect(h.notices).toEqual([]);
    expect(copies()).toHaveLength(0);
    expect(syncOf(card)?.held).toBe(conflict.id);
    expect(syncOf(card)?.folded).toEqual([expect.objectContaining({ field: 'description', base: 'Text', mine: 'Mine text', cloud: 'Cloud newer' })]);
    // The cloud's change to a field not edited here is merged in.
    expect(tables().cards.get(card)?.data).toEqual(expect.objectContaining({ title: 'Renamed', description: 'Mine text' }));
    expect(conflictOf(card, 'moveClash')?.options).toEqual([{ id: 'mine', label: 'Move to Doing' }, { id: 'cloud', label: 'Keep in To do' }]);

    // Move to Doing: the clash is decided as any merge: my version is a copy in Doing.
    await h.center.resolve(conflict.id, option('mine'));
    const message = '"Renamed" changed here and in the cloud in ways that can’t be merged. Yours is now "Renamed (copy)".';
    expect(h.notices).toEqual([{ listId: id, message }]);
    const copy = rowsOf(tables().cards, (c: Card) => c.title === 'Renamed (copy)');
    expect(copy).toHaveLength(1);
    expect(copy[0][1].data).toEqual(expect.objectContaining({ columnId: columnId('Doing'), description: 'Mine text' }));
    expect(tables().cards.get(card)?.data.description).toBe('Cloud newer');
    expect(syncOf(card)?.folded).toBeUndefined();
    expect(conflicts(h)).toEqual([]);

    const sent = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, sent).filter((call) => call.startsWith('PUT /'))).toEqual([]);
    expect(await cloudCard(draft)).toEqual(expect.objectContaining({ title: 'Renamed', description: 'Cloud newer' }));
    expect(await cloudTitles(doing)).toEqual(['Plan', 'Queue', 'Renamed', 'Renamed (copy)']);
    expect(await cloudTitles(todo)).toEqual(['Other', 'Third']);
    expect(await cloudTitles(later)).toEqual([]);
    expect(h.notices).toHaveLength(1);
    expect(clean()).toBe(true);
  });

  it('folded fields whose move choice was lost are decided where the card is, never sent over the cloud\'s', async () => {
    const { h, id, doing, later, draft, tables, cardId, columnId, syncOf, cloudEdit, cloudMove, cloudCard, cloudTitles, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => {
      moveCard(tx, card, columnId('Doing'), 2);
      updateCard(tx, card, { description: 'Mine text' });
    });
    await cloudMove(draft, later, 0);
    await cloudEdit(draft, { description: 'Cloud text' });
    expect(await h.pass()).toEqual([]);
    await h.center.drop(conflictOf(card, 'moveClash')!.id);

    expect(await h.pass()).toEqual([]);
    expect(syncOf(card)?.folded).toBeUndefined();
    expect(h.notices).toEqual([{ listId: id, message: '"Draft" changed here and in the cloud in ways that can’t be merged. Yours is now "Draft (copy)".' }]);
    expect(await cloudCard(draft)).toEqual(expect.objectContaining({ description: 'Cloud text' }));
    expect(await cloudTitles(doing)).toEqual(['Plan', 'Queue', 'Draft', 'Draft (copy)']);
    expect(rowsOf(tables().cards, (c: Card) => c.title === 'Draft (copy)')[0][1].data.description).toBe('Mine text');
    expect(conflicts(h)).toEqual([]);
  });

  it('one scalar clash keeps the move choice; the choice then asks in fields (#37, #33)', async () => {
    const { h, doing, later, draft, tables, cardId, columnId, syncOf, cloudEdit, cloudMove, cloudCard, cloudTitles, conflictOf, clean } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => {
      moveCard(tx, card, columnId('Doing'), 2);
      updateCard(tx, card, { due: '2026-12-30' });
    });
    await cloudMove(draft, later, 0);
    await cloudEdit(draft, { duedate: '2026-12-31' });
    expect(await h.pass()).toEqual([]);
    const clash = conflictOf(card, 'moveClash')!;
    expect(syncOf(card)?.held).toBe(clash.id);
    expect(conflictOf(card, 'fields')).toBeUndefined();

    // A newer cloud edit is read: the move choice stays, nothing asks in fields yet.
    await cloudEdit(draft, { title: 'Renamed' });
    expect(await h.pass()).toEqual([]);
    expect(syncOf(card)?.held).toBe(clash.id);
    expect(conflictOf(card, 'moveClash')).toBeDefined();
    expect(conflictOf(card, 'fields')).toBeUndefined();
    expect(conflicts(h)).toHaveLength(1);

    // Keep in Later: the card stays there and its due date asks.
    await h.center.resolve(clash.id, option('cloud'));
    expect(tables().cards.get(card)?.data.columnId).toBe(columnId('Later'));
    const fields = conflictOf(card, 'fields');
    expect(fields).toEqual(expect.objectContaining({
      kind: 'fields', object: expect.objectContaining({ where: 'Plans › Later' }),
      fields: [expect.objectContaining({ field: 'duedate', base: null, mine: '2026-12-30', cloud: '2026-12-31' })],
    }));
    expect(syncOf(card)?.held).toBe(fields!.id);
    const held = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, held)).toEqual([]);

    await h.center.resolve(fields!.id, { kind: 'fields', choices: { duedate: 'mine' } });
    expect(await h.pass()).toEqual([]);
    expect(await cloudCard(draft)).toEqual(expect.objectContaining({ title: 'Renamed', duedate: '2026-12-30' }));
    expect(await cloudTitles(later)).toEqual(['Renamed']);
    expect(await cloudTitles(doing)).toEqual(['Plan', 'Queue']);
    expect(conflicts(h)).toEqual([]);
    expect(clean()).toBe(true);
  });

  it('a move into a column the cloud deleted asks (#41); Recreate Column makes it and moves the card', async () => {
    const { h, remote, doing, draft, tables, cardId, columnId, syncOf, cloudTitles, owner, conflictOf, clean } = await synced();
    const card = cardId('Draft');
    const doingRow = columnId('Doing');
    h.edit((tx) => moveCard(tx, card, doingRow, 0));
    await h.deckCloud.deleteStack(remote, doing);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const conflict = conflictOf(card, 'containerGone');
    expect(conflict).toEqual(expect.objectContaining({
      owner, object: { type: 'card', key: card, title: 'Draft', where: 'Plans › Doing' }, kind: 'containerGone',
      options: [{ id: 'recreate', label: 'Recreate Column' }, { id: 'discard', label: 'Discard' }],
    }));
    expect(syncOf(card)?.held).toBe(conflict!.id);
    // The column stays for the card; the cards the cloud deleted with it go.
    expect(tables().columns.has(doingRow)).toBe(true);
    expect(cardId('Plan')).toBeUndefined();

    await h.center.resolve(conflict!.id, option('recreate'));
    const resolved = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    const made = (await h.deckCloud.listStacks(remote)).find((s) => s.title === 'Doing')!;
    expect(made.id).not.toBe(doing);
    expect(writes(h, resolved)).toEqual([`POST /boards/${remote}/stacks`, reorder(draft)]);
    expect(await cloudTitles(made.id)).toEqual(['Draft']);
    expect((tables().columns.get(doingRow)?.sync as { remote?: { id: number } }).remote?.id).toBe(made.id);
    expect(syncOf(card)?.remote?.column).toBe(made.id);
    expect(conflicts(h)).toEqual([]);
    expect(clean()).toBe(true);
  });

  it('Discard puts the card back; a card created in a column the cloud deleted asks too (#41)', async () => {
    const { h, remote, todo, later, tables, cardId, columnId, syncOf, cloudTitles, localTitles, conflictOf, clean } = await synced();
    const card = cardId('Other');
    const laterRow = columnId('Later');
    let created = '';
    h.edit((tx) => {
      moveCard(tx, card, laterRow, 0);
      created = createCard(tx, laterRow, 'New', {}, '2026-12-25T10:00:00.000Z');
    });
    await h.deckCloud.deleteStack(remote, later);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const moved = conflictOf(card, 'containerGone')!;
    const fresh = conflictOf(created, 'containerGone')!;
    expect(fresh).toEqual(expect.objectContaining({ options: [{ id: 'recreate', label: 'Recreate Column' }, { id: 'discard', label: 'Discard' }] }));
    expect(syncOf(card)?.held).toBe(moved.id);
    expect(syncOf(created)?.held).toBe(fresh.id);

    // Discard: the moved card goes back to its column, the new card goes.
    await h.center.resolve(moved.id, option('discard'));
    expect(tables().cards.get(card)?.data.columnId).toBe(columnId('To do'));
    expect(localTitles(columnId('To do'))).toEqual(['Draft', 'Other', 'Third']);
    await h.center.resolve(fresh.id, option('discard'));
    expect(tables().cards.has(created)).toBe(false);
    const resolved = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, resolved)).toEqual([]);
    // Nothing needs the deleted column any more: it goes too.
    expect(tables().columns.has(laterRow)).toBe(false);
    expect(await cloudTitles(todo)).toEqual(['Draft', 'Other', 'Third']);
    expect(conflicts(h)).toEqual([]);
    expect(clean()).toBe(true);
  });

  it('a card restored into a column the cloud deleted asks too (#41); Recreate Column sends both', async () => {
    const { h, remote, todo, draft, tables, cardId, columnId, syncOf, refOf, conflictOf, clean } = await synced();
    const card = cardId('Draft');
    const todoRow = columnId('To do');
    h.edit((tx) => updateCard(tx, card, { title: 'Edited' }));
    await h.deckCloud.deleteCard(refOf(draft));
    await h.deckCloud.deleteStack(remote, todo);
    expect(await h.pass()).toEqual([]);
    const missing = conflictOf(card, 'editedDeleted')!;
    await h.center.resolve(missing.id, option('restore'));

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const gone = conflictOf(card, 'containerGone')!;
    expect(gone).toEqual(expect.objectContaining({ options: [{ id: 'recreate', label: 'Recreate Column' }, { id: 'discard', label: 'Discard' }] }));
    expect(syncOf(card)?.held).toBe(gone.id);
    expect(tables().columns.has(todoRow)).toBe(true);

    await h.center.resolve(gone.id, option('recreate'));
    const resolved = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    const stack = (await h.deckCloud.listStacks(remote)).find((s) => s.title === 'To do')!;
    expect(writes(h, resolved).slice(0, 2)).toEqual([`POST /boards/${remote}/stacks`, `POST /boards/${remote}/stacks/${stack.id}/cards`]);
    expect(stack.cards.map((c) => c.title)).toEqual(['Edited']);
    expect(conflicts(h)).toEqual([]);
    expect(clean()).toBe(true);
  });

  it('a move into the done column takes the server\'s done time', async () => {
    const { h, done, draft, other, tables, cardId, columnId, cloudCard, cloudTitles, clean } = await synced();
    const card = cardId('Draft');
    const otherRow = cardId('Other');
    h.edit((tx) => {
      moveCard(tx, card, columnId('Done'), 0);
      // Completed here first: done on both sides keeps the server's time.
      setCardDone(tx, otherRow, '2026-12-20T08:00:00.000Z');
      moveCard(tx, otherRow, columnId('Done'), 1);
    });
    expect(tables().cards.get(card)?.data.done).toBeNull();
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    // Moving never sends done: no card PUT.
    expect(writes(h, from)).toEqual([reorder(draft), reorder(other)]);
    expect(await cloudTitles(done)).toEqual(['Draft', 'Other']);
    const serverDone = (await cloudCard(draft)).done;
    expect(serverDone).toEqual(expect.any(String));
    expect(Date.parse(tables().cards.get(card)!.data.done!)).toBe(Date.parse(serverDone!));
    const otherDone = (await cloudCard(other)).done;
    expect(Date.parse(otherDone!)).toBe(Date.parse('2026-12-25T10:00:00.000Z'));
    expect(Date.parse(tables().cards.get(otherRow)!.data.done!)).toBe(Date.parse(otherDone!));
    expect(clean()).toBe(true);
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('a card moved into a column created here waits for the column', async () => {
    const { h, id, remote, draft, tables, cardId, syncOf, cloudTitles, conflictOf } = await synced();
    const card = cardId('Draft');
    let fresh = '';
    h.edit((tx) => {
      fresh = createColumn(tx, id, 'New');
      moveCard(tx, card, fresh, 0);
    });
    h.deckFaults.before = (req) => (req.method === 'POST' && req.path === `/boards/${remote}/stacks` ? deckHttpError(503) : undefined);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST /boards/${remote}/stacks`]);
    expect(syncOf(card)?.base?.columnId).not.toBe(fresh);
    expect(tables().cards.get(card)?.data.columnId).toBe(fresh);
    expect(conflictOf(card, 'containerGone')).toBeUndefined();
    expect(conflicts(h)).toEqual([]);

    h.deckFaults.before = undefined;
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([`POST /boards/${remote}/stacks`, reorder(draft)]);
    const made = (tables().columns.get(fresh)?.sync as { remote?: { id: number } }).remote!.id;
    expect(await cloudTitles(made)).toEqual(['Draft']);
    expect(syncOf(card)?.base?.columnId).toBe(fresh);
  });

  it('a column delete waiting on a card moved out of it goes out once the move lands', async () => {
    const { h, id, remote, todo, draft, other, third, tables, cardId, columnId, cloudTitles } = await synced();
    const card = cardId('Draft');
    const todoRow = columnId('To do');
    let fresh = '';
    h.edit((tx) => {
      // The target has no name yet, so it isn't created and the move waits.
      fresh = createColumn(tx, id, ' ');
      moveCard(tx, card, fresh, 0);
      deleteColumn(tx, todoRow);
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect((await h.deckCloud.listStacks(remote)).map((s) => s.id)).toContain(todo);
    expect(tables().columns.get(todoRow)?.sync?.deleted).toBeTruthy();

    h.edit((tx) => renameColumn(tx, fresh, 'New'));
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([`POST /boards/${remote}/stacks`, reorder(draft), `DELETE /boards/${remote}/stacks/${todo}`]);
    expect((await h.deckCloud.listStacks(remote)).map((s) => s.id)).not.toContain(todo);
    const made = (tables().columns.get(fresh)?.sync as { remote?: { id: number } }).remote!.id;
    expect(await cloudTitles(made)).toEqual(['Draft']);
    expect(tables().columns.has(todoRow)).toBe(false);
    expect(tables().cards.has(card)).toBe(true);
    expect(h.deck.card(other)?.stackId).toBe(todo);
    expect(h.deck.card(third)?.stackId).toBe(todo);
  });

  it('a card moved into a column and deleted with it is deleted where the cloud has it', async () => {
    const { h, remote, todo, doing, draft, tables, cardId, columnId, cloudTitles, conflictOf } = await synced();
    const card = cardId('Draft');
    const doingRow = columnId('Doing');
    h.edit((tx) => {
      moveCard(tx, card, doingRow, 0);
      deleteColumn(tx, doingRow);
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(await h.pass()).toEqual([]);
    // The column's delete goes first (it may ask, #44); the card's own delete follows where the cloud has it, in "To do".
    expect(writes(h, from)).toEqual([`DELETE /boards/${remote}/stacks/${doing}`, `DELETE /boards/${remote}/stacks/${todo}/cards/${draft}`]);
    expect(h.deck.card(draft)?.deletedAt).not.toBe(0);
    expect((await h.deckCloud.listStacks(remote)).map((s) => s.id)).not.toContain(doing);
    expect(await cloudTitles(todo)).toEqual(['Other', 'Third']);
    expect(cardId('Draft')).toBeUndefined();
    expect(tables().cards.has(card)).toBe(false);
    expect(tables().columns.has(doingRow)).toBe(false);
    expect(conflictOf(card, 'deletedEdited')).toBeUndefined();
  });

  it('a refused delete of a card moved into a deleted column keeps the card for its readOnly conflict', async () => {
    const { h, id, remote, todo, doing, draft, tables, cardId, columnId } = await synced();
    const card = cardId('Draft');
    const doingRow = columnId('Doing');
    h.edit((tx) => {
      moveCard(tx, card, doingRow, 0);
      deleteColumn(tx, doingRow);
    });
    h.deckFaults.before = (req) => (req.method === 'DELETE' && req.path === `/boards/${remote}/stacks/${todo}/cards/${draft}` ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]); // the column's delete
    expect(await h.pass()).toEqual([]); // the card's own delete, refused
    h.deckFaults.before = undefined;
    // The column's delete went; the card's server copy is in "To do", so its row waits for the user.
    expect((await h.deckCloud.listStacks(remote)).map((s) => s.id)).not.toContain(doing);
    expect(tables().cards.get(card)?.sync?.refused).toBeDefined();
    const readOnly = conflicts(h).find((c) => c.id === conflictId({ kind: 'boards' }, id, 'readOnly'));
    expect(readOnly).toBeDefined();

    await h.center.resolve(readOnly!.id, option('discard'));
    expect(await h.pass()).toEqual([]);
    expect(tables().cards.get(card)?.data.columnId).toBe(columnId('To do'));
    expect(rowsOf(tables().cards, (c: Card) => c.boardId === id && c.title === 'Draft')).toHaveLength(1);
    expect(h.deck.card(draft)?.deletedAt).toBe(0);
    expect(conflicts(h)).toEqual([]);
  });

  it('Keep Column keeps a card moved into the column and deleted with it (#44)', async () => {
    const { h, remote, todo, doing, draft, tables, cardId, columnId, conflictOf, cloudTitles } = await synced();
    const card = cardId('Draft');
    const doingRow = columnId('Doing');
    h.edit((tx) => {
      moveCard(tx, card, doingRow, 0);
      deleteColumn(tx, doingRow);
    });
    await h.deckCloud.createCard(remote, doing, { title: 'Added elsewhere', order: 5 });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    // The column's delete asks first; the card's own delete waits for its answer.
    expect(writes(h, from)).toEqual([]);
    const conflict = conflictOf(doingRow, 'containerDeleteChanged');
    expect(conflict).toBeDefined();
    expect(h.deck.card(draft)?.deletedAt).toBe(0);

    await h.center.resolve(conflict!.id, option('keep'));
    expect(tables().cards.get(card)?.sync?.deleted).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(await h.pass()).toEqual([]);
    expect(h.deck.card(draft)?.deletedAt).toBe(0);
    expect(h.deck.card(draft)?.stackId).toBe(doing);
    expect(await cloudTitles(todo)).toEqual(['Other', 'Third']);
    expect(await cloudTitles(doing)).toEqual(expect.arrayContaining(['Draft', 'Plan', 'Queue', 'Added elsewhere']));
    expect(tables().cards.get(card)?.data.columnId).toBe(doingRow);
    expect(conflicts(h)).toEqual([]);
  });

  it('archiving a board waits for its pending card edit', async () => {
    const { h, id, remote, todo, draft, cardId } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => {
      updateCard(tx, card, { title: 'Edited' });
      updateBoard(tx, id, { archived: true });
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`PUT /boards/${remote}/stacks/${todo}/cards/${draft}`]);
    expect(h.deck.card(draft)?.title).toBe('Edited');
    expect(h.deck.board(remote)?.archived).toBe(false);

    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.archived).toBe(true);
  });

  it('a card created just before Archive goes before the archive', async () => {
    const { h, id, remote, todo, columnId } = await synced();
    h.edit((tx) => {
      createCard(tx, columnId('To do'), 'New', {}, '2026-12-25T10:00:00.000Z');
      updateBoard(tx, id, { archived: true });
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST /boards/${remote}/stacks/${todo}/cards`]);
    expect(h.deck.board(remote)?.archived).toBe(false);

    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.archived).toBe(true);
    expect((await h.deckCloud.listStacks(remote)).find((s) => s.id === todo)?.cards.map((c) => c.title)).toEqual(['Draft', 'Other', 'Third', 'New']);
  });

  it('a board delete goes out at once, pending card edits or not', async () => {
    const { h, id, remote, cardId, columnId } = await synced();
    h.edit((tx) => {
      updateCard(tx, cardId('Draft'), { title: 'Edited' });
      createCard(tx, columnId('To do'), 'New', {}, '2026-12-25T10:00:00.000Z');
      deleteBoard(tx, id);
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`DELETE /boards/${remote}`]);
  });

  it('a card deleted while it waits on its move choice stays deleted whatever the choice', async () => {
    const { h, remote, later, draft, other, tables, cardId, columnId, syncOf, cloudEdit, cloudMove, conflictOf } = await synced();
    const complex = cardId('Draft');
    const scalar = cardId('Other');
    h.edit((tx) => {
      moveCard(tx, complex, columnId('Doing'), 2);
      updateCard(tx, complex, { description: 'Mine text' });
      moveCard(tx, scalar, columnId('Doing'), 3);
      updateCard(tx, scalar, { due: '2026-12-30' });
    });
    await cloudMove(draft, later, 0);
    await cloudEdit(draft, { description: 'Cloud text' });
    await cloudMove(other, later, 1);
    await cloudEdit(other, { duedate: '2026-12-31' });
    expect(await h.pass()).toEqual([]);
    const complexClash = conflictOf(complex, 'moveClash')!;
    const scalarClash = conflictOf(scalar, 'moveClash')!;
    expect(syncOf(complex)?.folded).toHaveLength(1);
    expect(syncOf(scalar)?.folded).toHaveLength(1);
    h.edit((tx) => {
      deleteCard(tx, complex);
      deleteCard(tx, scalar);
    });

    await h.center.resolve(complexClash.id, option('mine'));
    await h.center.resolve(scalarClash.id, option('cloud'));
    expect(h.notices).toEqual([]);
    expect(rowsOf(tables().cards, (c: Card) => c.title.endsWith('(copy)'))).toEqual([]);
    expect(conflictOf(scalar, 'fields')).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    for (const card of [complex, scalar]) {
      expect(syncOf(card)?.folded).toBeUndefined();
      expect(syncOf(card)?.held).toBeUndefined();
    }

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from).sort()).toEqual([
      `DELETE /boards/${remote}/stacks/${later}/cards/${draft}`, `DELETE /boards/${remote}/stacks/${later}/cards/${other}`,
    ].sort());
    expect((await h.deckCloud.listStacks(remote)).flatMap((s) => s.cards.map((c) => c.title))).toEqual(['Third', 'Plan', 'Queue']);
    expect(h.notices).toEqual([]);
  });

  it('lost edit rights roll a card waiting on its move choice back to the cloud\'s', async () => {
    const { h, remote, later, draft, tables, cardId, columnId, syncOf, cloudEdit, cloudMove, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => {
      moveCard(tx, card, columnId('Doing'), 0);
      updateCard(tx, card, { description: 'Mine text' });
    });
    await cloudMove(draft, later, 0);
    await cloudEdit(draft, { description: 'Cloud text' });
    expect(await h.pass()).toEqual([]);
    expect(syncOf(card)?.folded).toHaveLength(1);
    expect(conflictOf(card, 'moveClash')).toBeDefined();

    h.deck.setRights(remote, { canEdit: false, canManage: false });
    expect(await h.pass()).toEqual([]);
    expect(tables().cards.get(card)?.data).toEqual(expect.objectContaining({ columnId: columnId('Later'), description: 'Cloud text' }));
    expect(syncOf(card)?.folded).toBeUndefined();
    expect(syncOf(card)?.held).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });
});
