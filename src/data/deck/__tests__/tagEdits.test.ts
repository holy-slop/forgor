import { MemorySyncStore } from '../../sync/store';
import type { Timers } from '../../sync/writeBehind';
import { ConflictCenter } from '../../sync/conflicts';
import { DeckBoardController } from '../boardController';
import { MemoryDeckStore } from '../memoryStore';
import { liveListing, PendingTagEdits } from '../tagEdits';
import type { DeckBoard } from '../types';
import { gatedDeckServer } from './helpers/gates';

/** Tag edits made everywhere without a live board listing, planned again over the next one. */

/** A store whose writes can be made to fail. */
class TestStore extends MemorySyncStore {
  failing = false;
  override async batch(puts: { key: string; value: unknown }[], deletes: string[] = []) {
    if (this.failing) throw new Error('disk full');
    return super.batch(puts, deletes);
  }
}

/** Retry timers that never fire by themselves. */
const timers: Timers = { set: () => () => {} };

async function world(labels = [{ title: 'work', color: 'FF0000' }]) {
  const server = gatedDeckServer();
  const B = server.addBoard({ title: 'Board', color: '0082C9', labels });
  const todo = server.addStack(B, { title: 'To do', order: 0 });
  const deck = new MemoryDeckStore(server);
  const boardRecords = new TestStore();
  const conflicts = new ConflictCenter(new MemorySyncStore());
  const controllers = new Map<number, DeckBoardController>();
  const controllerFor = (b: DeckBoard) => {
    if (!controllers.has(b.id)) controllers.set(b.id, new DeckBoardController(deck, b, { records: boardRecords, conflicts, timers }));
    return controllers.get(b.id)!;
  };
  const records = new MemorySyncStore();
  const edits = new PendingTagEdits(records);
  const listing = () => liveListing(() => deck.listBoards());
  const titles = () => server.board(B)!.labels.map((l) => l.title).sort();
  return { server, B, todo, deck, boardRecords, conflicts, controllerFor, records, edits, listing, titles };
}

it('keeps the record while the replayed changes are not stored on the device', async () => {
  const w = await world();
  await w.edits.add({ from: 'work', to: 'Job' }, { planned: false });
  w.boardRecords.failing = true;
  expect(await w.edits.replay(await w.listing(), w.controllerFor)).toBe(0);
  expect(w.edits.count).toBe(1);
  expect(await w.records.scan('tagedit/')).toHaveLength(1);
  // Nothing went out unstored.
  expect(w.titles()).toEqual(['work']);
});

it('a replay over a listing taken before a merge rename committed plans nothing more (no spurious conflict)', async () => {
  const w = await world([{ title: 'work', color: 'FF0000' }, { title: 'Job', color: '00FF00' }]);
  await w.edits.add({ from: 'work', to: 'Job' }, { planned: true });
  // The listing is asked for; meanwhile the rename (a merge into "Job") is sent and lands.
  const stale = await w.listing();
  const [board] = stale.boards;
  const controller = w.controllerFor(board);
  await controller.hydrate();
  const work = board.labels.find((l) => l.title === 'work')!;
  controller.queueOps([{ kind: 'updateLabel', labelId: work.id, base: work, patch: { title: 'Job' } }]);
  await controller.flush();
  expect(w.titles()).toEqual(['Job']);

  expect(await w.edits.replay(stale, w.controllerFor)).toBe(0);
  expect(controller.getSnapshot()).toMatchObject({ pending: 0, refused: [] });
  expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
  expect(w.edits.count).toBe(0);
});
