import { createTodoIcs, parseTodo, type Task } from '../../../model';
import { AccountStore, type AccountStoreOptions } from '../../accountStore';
import type { TaskListInfo } from '../../caldav';
import type { DueItemsSource } from '../../dueItems';
import { MemoryKeyValueStore } from '../../local';
import { MemoryTodoStore } from '../../memoryStore';
import { instrument, listEntry } from './caldav';

/** The account fixture shared by the account store and move tests: lists A (Home), B (Work), RO (Shared). */

export const SEEDED = new Date('2026-12-15T11:00:00Z');
export const NOW = new Date('2026-12-15T12:00:00Z');
export const HOME = 'memory://test/';
export const A = `${HOME}home/`;
export const B = `${HOME}work/`;
export const RO = `${HOME}shared/`;
export const OFFLINE = () => new TypeError('Network request failed');
export const MARKER = 'SENSITIVE-MARKER';

export function task(uid: string, title: string, sortOrder: number, extra: Partial<Task> = {}): Task {
  return { uid, title, tags: [], completed: false, sortOrder, ...extra };
}

export function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** Records which list each REPORT was for; REPORTs and single MOVEs can be held. */
export class RecordingStore extends MemoryTodoStore {
  readonly reports: string[] = [];
  reportGate?: Promise<void>;
  holdMove?: { name: string; until: Promise<void> };
  /** The answer carries the data of the moment it was sent, even when it is held. */
  override async listTodos(listUrl: string) {
    this.reports.push(listUrl);
    const data = await super.listTodos(listUrl);
    await this.reportGate;
    return data;
  }
  override async moveTodo(obj: { url: string; etag: string }, targetListUrl: string) {
    if (this.holdMove && obj.url.endsWith(`/${this.holdMove.name}`)) await this.holdMove.until;
    return super.moveTodo(obj, targetListUrl);
  }
}

export function setup({
  withCtags = true,
  dueItems,
  log,
  options,
}: {
  withCtags?: boolean;
  dueItems?: DueItemsSource;
  log?: (m: string) => void;
  /** More store options (e.g. `records`, `conflicts`, `connectivity`). */
  options?: Partial<AccountStoreOptions>;
} = {}) {
  const todos = instrument(new RecordingStore(A, [B, RO]));
  todos.seed('trip', createTodoIcs(task('trip', 'Plan trip', 1024, { tags: ['travel'] }), SEEDED));
  todos.seed('hotel', createTodoIcs(task('hotel', 'Book hotel', 1024, { parentUid: 'trip' }), SEEDED));
  todos.seed('prices', createTodoIcs(task('prices', 'Compare prices', 1024, { parentUid: 'hotel' }), SEEDED));
  todos.seed('bags', createTodoIcs(task('bags', 'Pack bags', 2048, { parentUid: 'trip', completed: true }), SEEDED));
  todos.seed('milk', createTodoIcs(task('milk', 'Milk', 2048, { due: '2026-12-15' }), SEEDED));
  todos.seed('report', createTodoIcs(task('report', 'Report', 1024), SEEDED), B);
  todos.seed('mail', createTodoIcs(task('mail', 'Mail', 4096), SEEDED), B);
  todos.seed('shared', createTodoIcs(task('shared', 'Shared', 1024), SEEDED), RO);

  let infos: TaskListInfo[] = [
    listEntry(B, 'Work', { order: 2 }),
    listEntry(A, 'Home', { order: 1 }),
    listEntry(RO, 'Shared', { readOnly: true, order: 3 }),
  ];
  let listsFailure: unknown;
  let listsGate: Promise<void> | undefined;
  const lists = {
    calls: 0,
    /** Lists deleted through `deleteList`, in order. */
    deleted: [] as string[],
    async listTaskLists() {
      lists.calls++;
      await listsGate;
      if (listsFailure) throw listsFailure;
      return infos.map((l) => (withCtags ? { ...l, ctag: todos.ctag(l.url) } : l));
    },
    async deleteList(url: string) {
      if (listsFailure) throw listsFailure;
      lists.deleted.push(url);
      infos = infos.filter((l) => l.url !== url);
    },
  };
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos, lists, dueItems, now: () => NOW, log, ...options });
  return {
    todos,
    lists,
    local,
    store,
    setLists: (next: TaskListInfo[]) => (infos = next),
    failLists: (err: unknown) => (listsFailure = err),
    holdLists: (until: Promise<void> | undefined) => (listsGate = until),
  };
}

export const titlesOf = (store: AccountStore) =>
  store.getSnapshot().tasks.map((t) => `${t.listUrl === A ? 'A' : t.listUrl === B ? 'B' : 'R'}:${t.task.title}`);
export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The persisted tree of a list: "title" per task, indented by depth, in sibling order. */
export async function serverTree(todos: MemoryTodoStore, listUrl: string): Promise<string[]> {
  const tasks = (await todos.listTodos(listUrl)).map((o) => parseTodo(o.ics)!.task);
  const out: string[] = [];
  const walk = (parent: string | undefined, depth: number) => {
    const kids = tasks
      .filter((t) => (parent === undefined ? !t.parentUid || !tasks.some((p) => p.uid === t.parentUid) : t.parentUid === parent))
      .sort((x, y) => x.sortOrder - y.sortOrder || (x.uid < y.uid ? -1 : 1));
    for (const t of kids) {
      out.push(`${'  '.repeat(depth)}${t.title}${parent === undefined && t.parentUid ? ' (dangling parent)' : ''}`);
      walk(t.uid, depth + 1);
    }
  };
  walk(undefined, 0);
  return out;
}

export const TRIP_IN_B = ['Report', 'Mail', 'Plan trip', '  Book hotel', '    Compare prices', '  Pack bags'];