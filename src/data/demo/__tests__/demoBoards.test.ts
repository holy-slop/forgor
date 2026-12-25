import { createDemo, DEMO_DECK, type DemoRuntime } from '..';

/** The demo runs boards as the account does: cached on a full sync, controllers from the runtime's factory. */

const NOW = new Date(2026, 11, 15, 12, 0);

let demo: DemoRuntime;

afterEach(() => demo?.dispose());

async function started() {
  demo = createDemo({ now: NOW, clock: () => NOW });
  demo.start();
  await demo.sync.run({ join: true });
}

it('a board never opened shows offline from the cache the launch pass made, with no error', async () => {
  await started();
  demo.faults.setOnline(false);
  const controller = demo.boardController(DEMO_DECK.board);
  await controller.refresh().catch(() => undefined);
  expect(controller.getSnapshot()).toMatchObject({ loadedOnce: true, loading: false });
  expect(controller.getSnapshot().error).toBeUndefined();
  expect(controller.card(DEMO_DECK.cards.announcement)?.title).toBe('Draft the announcement');
});

it('board controllers come from the runtime: one per board, counted, and stored with the records', async () => {
  await started();
  const controller = demo.boardController(DEMO_DECK.board);
  expect(demo.boardController(DEMO_DECK.board)).toBe(controller);
  expect(demo.controllers.get(DEMO_DECK.board)).toBe(controller);
  await controller.hydrate(); // shows from the cache
  demo.faults.setOnline(false);
  controller.updateCard(DEMO_DECK.cards.photographer, { title: 'Book two photographers' });
  await controller.flush();
  expect(demo.pendingCount()).toBe(1);
  demo.faults.setOnline(true);
  await demo.sync.run({ join: true });
  expect(demo.pendingCount()).toBe(0);
  expect(demo.deck.server.card(DEMO_DECK.cards.photographer)?.title).toBe('Book two photographers');
});
