import { createTodoIcs } from '../../model';
import { MemoryTodoStore } from '../memoryStore';
import { DEMO_LIST, DEMO_LISTS, demoTasks, seedExtras } from './sampleTasks';

/**
 * A fresh memory CalDAV store with the sample lists and tasks, seeded through the real VTODO codec:
 * the demo server's lists when it has no saved state (`server.ts` saves and restores it).
 */
export function createDemoStore(now = new Date()): MemoryTodoStore {
  const store = new MemoryTodoStore(DEMO_LIST.url, DEMO_LISTS.slice(1).map(l => l.url));
  for (const task of demoTasks(now)) store.seed(task.uid, createTodoIcs(task, task.completedAt ? new Date(task.completedAt) : now));
  seedExtras(now, store.seed.bind(store));
  return store;
}
