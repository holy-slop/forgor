import { createTodoIcs } from '../../model';
import { MemoryTodoStore } from '../memoryStore';
import { DEMO_LIST, demoTasks } from './sampleTasks';

/**
 * A fresh in-memory store for one demo session, seeded through the real VTODO codec. Nothing is
 * sent anywhere and nothing is persisted.
 */
export function createDemoStore(now = new Date()): MemoryTodoStore {
  const store = new MemoryTodoStore(DEMO_LIST.url);
  for (const task of demoTasks(now)) store.seed(task.uid, createTodoIcs(task, now));
  return store;
}
