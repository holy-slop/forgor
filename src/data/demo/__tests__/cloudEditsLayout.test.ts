import { LocalMeta, MemoryKeyValueStore } from '../../local';
import { updateTask } from '../../store/lists';
import { MemorySyncStore } from '../../sync/store';
import type { Timers } from '../../timers';
import { Workspace } from '../../workspace';
import { DEMO_TASKS } from '../sampleTasks';
import { createDemoServer } from '../server';

/**
 * Simulate Cloud Edits reads the device's rows where the `LocalStore` keeps them. Here the store's
 * row layout is another one (`<table>|<id>`): only code that asks `rowKeys` finds the rows.
 */
jest.mock('../../store/rowKeys', () => ({
  rowKey: (table: string, id: string) => `${table}|${id}`,
  parseRowKey: (key: string) => ({ table: key.slice(0, key.indexOf('|')), id: key.slice(key.indexOf('|') + 1) }),
}));

const NOW = new Date('2026-12-15T12:00:00Z');
const idle: Timers = { set: () => () => undefined };

test('Simulate Cloud Edits finds pending rows through the store\'s own table layout', async () => {
  const records = new MemorySyncStore();
  const server = await createDemoServer({ now: () => NOW, records, timers: idle });
  const device = new Workspace({ records, meta: new LocalMeta(new MemoryKeyValueStore()), now: () => NOW.toISOString(), timers: idle });
  await device.start();
  try {
    await device.connect(server.adapter);
    await device.sync({ full: true });
    const reminders = [...device.store.getState().tables.lists].find(([, row]) => row.data.name === 'Reminders')![0];
    server.faults.setOnline(false);
    device.store.transact((tx) => void updateTask(tx, reminders, DEMO_TASKS.payRent, { due: '2026-12-31' }));
    await device.persisted();
    // The rows are stored in the other layout, and nothing under `tasks/`.
    expect((await records.scan('tasks|')).length).toBeGreaterThan(0);
    expect(await records.scan('tasks/')).toEqual([]);
    // The pending date change is found: the cloud changes the date differently.
    expect(await server.faults.simulateCloudEdits()).toBe(1);
    server.faults.setOnline(true);
    await device.sync();
    expect(device.conflicts.getSnapshot().conflicts.map((c) => [c.object.type, c.kind])).toEqual([['task', 'fields']]);
  } finally {
    await device.disconnect();
    device.dispose();
  }
});
