import { homeCounts } from '../../../model';
import { MemoryKeyValueStore } from '../../local';
import { AccountStore } from '../../accountStore';
import { createDemoStore, DEMO_LIST, DEMO_TASKS } from '..';

const NOW = new Date('2026-12-15T12:00:00Z');

/** What Root's demo session does: the account store over the demo's in-memory list. */
describe('demo mode on the account store', () => {
  it('loads the demo list; its controller is the one the list screen gets', async () => {
    const store = new AccountStore({
      local: new MemoryKeyValueStore(),
      todos: createDemoStore(NOW),
      lists: { listTaskLists: async () => [DEMO_LIST] },
      now: () => NOW,
    });
    await store.refresh();
    const snap = store.getSnapshot();
    expect(snap.lists).toEqual([DEMO_LIST]);
    expect(snap.tasks).toHaveLength(8);
    expect(snap.error).toBeUndefined();
    const controller = store.controllerFor(DEMO_LIST.url);
    expect(controller.getSnapshot().ui.tasks[DEMO_TASKS.planTrip].title).toBe('Plan trip');
    expect(homeCounts(snap.tasks, snap.dueItems, { now: NOW })).toMatchObject({ all: 7, completed: 1 });
  });
});
