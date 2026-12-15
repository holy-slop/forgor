import { createTodoIcs } from '../../model';
import { MemoryTodoStore } from '../memoryStore';
import { DEMO_LIST, DEMO_LISTS, demoTasks, seedExtras } from './sampleTasks';

/**
 * A fresh in-memory store for one demo session, seeded through the real VTODO codec. Nothing is
 * sent anywhere and nothing is persisted.
 */
export function createDemoStore(now = new Date()): MemoryTodoStore {
  const store = new MemoryTodoStore(DEMO_LIST.url, DEMO_LISTS.slice(1).map(l => l.url));
  for (const task of demoTasks(now)) store.seed(task.uid, createTodoIcs(task, task.completedAt ? new Date(task.completedAt) : now));
  seedExtras(now, store.seed.bind(store));
  return store;
}
