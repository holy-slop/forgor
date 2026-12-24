import { mergeText, parseTodo, type Task } from '../../../model';
import { DeckBoardController } from '../../deck';
import { errorCategory, OFFLINE_TEXT } from '../../errorText';
import { MemoryTodoStore } from '../../memoryStore';
import { MemoryDeckServer } from '../../deck/memoryServer';
import { conflictId, type ConflictOwner } from '../../sync/conflicts';
import { createDemo, DEMO_DECK, DEMO_LIST, DEMO_TASKS, GROCERIES, MemoryListCollections, type DemoRuntime } from '..';
import { overlappingEdit } from '../faults';

const NOW = new Date(2026, 11, 15, 12, 0);

let demo: DemoRuntime;

afterEach(() => {
  demo?.dispose();
});

/** The demo as Root mounts it: started, with the board controllers the screens would make. */
async function setup() {
  demo = createDemo({ now: NOW, clock: () => NOW });
  demo.start();
  await demo.sync.run({ join: true });
  const failures: string[] = [];
  const [listed] = demo.boards.getSnapshot().boards;
  const board = new DeckBoardController(demo.deck, listed, {
    conflicts: demo.store.conflicts, onWriteFailure: (message) => failures.push(message),
  });
  demo.controllers.set(listed.id, board);
  await board.refresh();
  const list = demo.store.controllerFor(DEMO_LIST.url);
  const task = (uid: string) => list.getSnapshot().ui.tasks[uid];
  const edit = (uid: string, patch: Partial<Task>) =>
    list.dispatch({ type: 'setTasks', tasks: { ...list.getSnapshot().ui.tasks, [uid]: { ...task(uid), ...patch } } });
  const kinds = () => demo.store.conflicts.getSnapshot().conflicts.map((c) => `${c.owner.kind}:${c.kind}:${c.object.key}`);
  return { board, list, task, edit, failures, kinds };
}

describe('memory servers offline', () => {
  const offline = async (request: Promise<unknown>) => {
    const err = await request.then(() => undefined, (e: unknown) => e);
    expect(err).toEqual(new TypeError('Network request failed'));
    expect(errorCategory(err)).toBe('offline');
  };

  it('the CalDAV store, the lists and the Deck server throw what fetch throws', async () => {
    const network = { online: false };
    const todos = new MemoryTodoStore('memory://demo/tasks/');
    todos.network = network;
    const lists = new MemoryListCollections([DEMO_LIST]);
    lists.network = network;
    const deck = new MemoryDeckServer({ network });
    await offline(todos.listTodos('memory://demo/tasks/'));
    await offline(lists.listTaskLists());
    await offline(deck.transport({ api: 'rest', method: 'GET', path: '/boards' }));
    network.online = true;
    await expect(todos.listTodos('memory://demo/tasks/')).resolves.toEqual([]);
    await expect(lists.listTaskLists()).resolves.toHaveLength(1);
    await expect(deck.transport({ api: 'rest', method: 'GET', path: '/boards' })).resolves.toEqual([]);
  });
});

describe('overlappingEdit', () => {
  it.each([
    ['Plan trip', 'Plan summer trip', 'words'],
    ['Plan trip', 'Plan trip today', 'words'],
    ['Plan trip', 'Book', 'words'],
    ['Plan trip', 'Plan  trip', 'words'],
    ['Milk\nEggs\nBread', 'Milk\nTwo eggs\nBread', 'lines'],
    ['Milk\nEggs\nBread', 'Milk\nEggs\nBread\nButter', 'lines'],
  ] as const)('changes what %j → %j changed, so the merge asks', async (base, mine, unit) => {
    const cloud = overlappingEdit(base, mine, unit);
    expect(cloud).not.toBe(base);
    expect(mergeText(base, mine, cloud, unit).merged).toBeUndefined();
  });

  it('an unchanged text gets an edit that merges', () => {
    const cloud = overlappingEdit('Milk\nEggs', 'Milk\nEggs', 'lines');
    expect(cloud).not.toBe('Milk\nEggs');
    expect(mergeText('Milk\nEggs', 'Milk\nEggs', cloud, 'lines').merged).toBe(cloud);
  });
});

describe('DemoFaults', () => {
  it('offline: writes stay pending without error text, and the account says it is offline', async () => {
    const { board, list, edit, failures } = await setup();
    demo.faults.setOnline(false);
    expect(demo.store.getSnapshot().offline).toBe(true);
    edit(DEMO_TASKS.planTrip, { title: 'Plan summer trip' });
    board.updateCard(DEMO_DECK.cards.photographer, { title: 'Book two photographers' });
    await list.flush();
    await board.flush();
    // Sync passes while offline (returning to Home, pull to refresh) read the board: still quiet.
    await demo.sync.run();
    await demo.sync.run({ full: true });
    const snap = list.getSnapshot();
    expect(snap.pending).toBe(1);
    expect(snap.refused).toEqual([]);
    // The list screen shows an offline failure as the status line, not as an error banner.
    expect([undefined, OFFLINE_TEXT]).toContain(snap.error);
    expect(board.getSnapshot()).toMatchObject({ pending: 1, refused: [], error: undefined });
    expect(failures).toEqual([]);
    // Home's line: the reminder and the card.
    expect(demo.store.getSnapshot()).toMatchObject({ offline: true, waitingCount: 2 });

    demo.faults.setOnline(true);
    await demo.sync.run({ join: true });
    expect(list.getSnapshot().pending).toBe(0);
    expect(board.getSnapshot().pending).toBe(0);
    expect(demo.store.getSnapshot().offline).toBe(false);
    expect(demo.deck.server.card(DEMO_DECK.cards.photographer)?.title).toBe('Book two photographers');
  });

  it('Simulate Cloud Edits, then online: the scripted set yields each kind of conflict', async () => {
    const { board, list, edit, kinds } = await setup();
    demo.faults.setOnline(false);
    edit(DEMO_TASKS.planTrip, { title: 'Plan summer trip' });
    edit(DEMO_TASKS.groceries, { notes: 'Milk\nEggs\nBread\nButter' });
    list.dispatch({ type: 'delete', uid: DEMO_TASKS.callDentist });
    const description = board.card(DEMO_DECK.cards.announcement)!.description.replace('- What changed', '- What is new');
    board.updateCard(DEMO_DECK.cards.announcement, { description });
    board.moveCardToStackEnd(DEMO_DECK.cards.tshirts, DEMO_DECK.stacks.doing);
    await list.flush();
    await board.flush();

    const summary = await demo.faults.simulateCloudEdits();
    expect(summary).toBe('Changed 3 reminders and 2 cards in the cloud.');
    // Nothing reached the device yet.
    expect(kinds()).toEqual([]);

    demo.faults.setOnline(true);
    await demo.sync.run({ join: true });
    await demo.sync.run();
    expect(kinds().sort()).toEqual([
      `board:fields:${DEMO_DECK.cards.announcement}`,
      `board:moveClash:${DEMO_DECK.cards.tshirts}`,
      `list:deletedEdited:${DEMO_TASKS.callDentist}`,
      `list:editedDeleted:${DEMO_TASKS.groceries}`,
      `list:fields:${DEMO_TASKS.planTrip}`,
    ]);
    // Each conflicted reminder and card counts once (held and pending), not again as a conflict.
    expect(list.getSnapshot().pending).toBe(3);
    expect(board.getSnapshot()).toMatchObject({ pending: 2, held: [DEMO_DECK.cards.announcement, DEMO_DECK.cards.tshirts] });
    expect(demo.store.getSnapshot().waitingCount).toBe(5);
    expect(demo.store.pendingCount()).toBe(5);
  });

  it('a second edited card is archived and a second moved card loses its column in the cloud', async () => {
    const { board, kinds } = await setup();
    demo.faults.setOnline(false);
    const { cards, stacks } = DEMO_DECK;
    board.updateCard(cards.announcement, { description: 'Mine' });
    board.updateCard(cards.photographer, { title: 'Book two photographers' });
    board.moveCardToStackEnd(cards.tshirts, stacks.doing);
    board.moveCardToStackEnd(cards.pricing, stacks.todo);
    await board.flush();

    await expect(demo.faults.simulateCloudEdits()).resolves.toBe('Changed 1 reminder, 3 cards and 1 column in the cloud.');
    expect(demo.deck.server.card(cards.photographer)?.archived).toBe(true);
    expect(demo.deck.server.card(cards.tshirts)?.stackId).toBe(stacks.done);
    expect(await demo.deck.listStacks(DEMO_DECK.board).catch(() => [])).toEqual([]); // still offline

    demo.faults.setOnline(true);
    await demo.sync.run({ join: true });
    expect(kinds()).toEqual(expect.arrayContaining([
      `board:fields:${cards.announcement}`,
      `board:editedDeleted:${cards.photographer}`,
      `board:moveClash:${cards.tshirts}`,
    ]));
    expect(kinds().some((k) => k.startsWith('board:containerGone:'))).toBe(true);
  });

  it.each([
    ['its schedule', { due: '2026-12-20' }, 'schedule'],
    ['its notes', { notes: 'Pack light' }, 'notes'],
    ['its URL', { url: 'https://example.org/mine' }, 'url'],
  ] as const)('the first pending reminder is changed in the cloud where the user changed it (%s): the merge asks', async (_, patch, field) => {
    const { list, edit } = await setup();
    demo.faults.setOnline(false);
    edit(DEMO_TASKS.planTrip, patch);
    await list.flush();
    await demo.faults.simulateCloudEdits();
    demo.faults.setOnline(true);
    await demo.sync.run({ join: true });
    const [conflict] = demo.store.conflicts.getSnapshot().conflicts;
    expect(conflict).toMatchObject({ kind: 'fields', object: { key: DEMO_TASKS.planTrip } });
    expect(conflict.fields?.map((f) => f.field)).toEqual([field]);
  });

  it('an open conflict with no pending change behind it counts as waiting once', async () => {
    await setup();
    const conflict = (owner: ConflictOwner, key: string) => ({
      id: conflictId(owner, key, 'editedDeleted'), owner, kind: 'editedDeleted' as const,
      object: { type: 'task' as const, key, title: 'Gone', where: 'Reminders' },
      options: [{ id: 'restore', label: 'Restore' }, { id: 'accept', label: 'Accept' }],
    });
    expect(demo.store.getSnapshot().waitingCount).toBe(0);
    await demo.store.conflicts.record(conflict({ kind: 'list', url: DEMO_LIST.url }, 'not-pending'));
    expect(demo.store.getSnapshot().waitingCount).toBe(1);
    await demo.store.conflicts.record(conflict({ kind: 'board', id: 999 }, 'card:1'));
    expect(demo.store.getSnapshot().waitingCount).toBe(2);
    expect(demo.store.pendingCount()).toBe(2);
  });

  it('Simulate Cloud Edits with nothing pending edits a reminder and a card, which merge', async () => {
    const { board, task, kinds } = await setup();
    const before = task(DEMO_TASKS.planTrip);
    await expect(demo.faults.simulateCloudEdits()).resolves.toBe('Changed 1 reminder and 1 card in the cloud.');
    await demo.sync.run({ join: true });
    await board.refresh();
    expect(kinds()).toEqual([]);
    expect(task(DEMO_TASKS.planTrip)).not.toEqual(before);
    expect(board.card(DEMO_DECK.cards.announcement)?.description)
      .toBe(demo.deck.server.card(DEMO_DECK.cards.announcement)?.description);
  });

  it('Fail Next Move: the next move between lists fails once; the retry moves it', async () => {
    const { list } = await setup();
    demo.faults.failNextMove();
    const failed = await demo.store.moveTask(DEMO_LIST.url, DEMO_TASKS.payRent, GROCERIES.url);
    expect(failed.placement).toBe('none');
    expect(failed.failed?.message).toBeTruthy();
    expect(list.getSnapshot().ui.tasks[DEMO_TASKS.payRent]).toBeDefined();
    const retried = await demo.store.moveTask(DEMO_LIST.url, DEMO_TASKS.payRent, GROCERIES.url);
    expect(retried.placement).toBe('done');
    expect(demo.todos.icsOf(DEMO_TASKS.payRent, GROCERIES.url)).toBeDefined();
  });

  it('Hide a List while editing: the first list leaves the inventory with the typed title kept; a full refresh brings it back', async () => {
    await setup();
    const { url } = demo.store.getSnapshot().lists[0];
    const list = demo.store.controllerFor(url);
    const [uid] = Object.keys(list.getSnapshot().ui.tasks);
    const retire = jest.fn();
    list.watchInput(() => ({ [uid]: 'Typed while hidden' }), retire);
    await demo.faults.hideList();
    expect(demo.store.isBrowseable(url)).toBe(false);
    expect(list.getSnapshot().readOnly).toBe(true);
    expect(retire).toHaveBeenCalled();
    expect(list.getSnapshot().kept.map((k) => k.title)).toEqual(['Typed while hidden']);

    await demo.sync.run();
    expect(demo.store.isBrowseable(url)).toBe(false);
    await demo.sync.run({ full: true });
    expect(demo.store.isBrowseable(url)).toBe(true);
    expect(list.getSnapshot().readOnly).toBe(false);
  });

  it('hides the named list', async () => {
    await setup();
    await demo.faults.hideList(GROCERIES.url);
    expect(demo.store.isBrowseable(GROCERIES.url)).toBe(false);
    expect(demo.store.isBrowseable(DEMO_LIST.url)).toBe(true);
  });

  it('dispose stops the scheduler: going online afterwards runs no pass', async () => {
    await setup();
    demo.faults.setOnline(false);
    demo.dispose();
    const calls = demo.todos.calls.length;
    demo.faults.setOnline(true);
    await Promise.resolve();
    expect(demo.todos.calls.length).toBe(calls);
  });

  it('cloud edits go through the codec: the properties they leave alone survive', async () => {
    const { list, edit } = await setup();
    demo.faults.setOnline(false);
    edit(DEMO_TASKS.payRent, { title: 'Pay the rent' });
    await list.flush();
    const before = parseTodo(demo.todos.icsOf(DEMO_TASKS.payRent)!)!.task;
    await demo.faults.simulateCloudEdits();
    const after = parseTodo(demo.todos.icsOf(DEMO_TASKS.payRent)!)!.task;
    expect(after.title).not.toBe(before.title);
    expect({ ...after, title: before.title, modifiedAt: before.modifiedAt }).toEqual(before);
  });
});
