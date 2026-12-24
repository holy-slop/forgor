import type { CollectionController } from './collections';
import type { DueItem } from './dueItems';
import { errorCategory } from './errorText';
import type { ConflictCenter } from './sync/conflicts';
import type { SyncStore } from './sync/store';
import type { KeptTitle, TaskListController } from './taskListController';
import { keptPrefix, keptSeqKey, taskPrefix } from './taskRecords';

/**
 * The account's cold start and its own records in the `SyncStore` (spec "Persistence (SyncStore)",
 * cold start): the cached due items (`due`) and a marker per list whose tasks were read at least
 * once (`loaded/<encoded url>`), so that list shows as loaded, even when empty, before any request.
 * Also the record moves and removals for one list (its tasks, kept titles and marker).
 *
 * The list inventory itself is cached by the `CollectionController` (`coll/<encoded url>`, each
 * list's last discovered `TaskListInfo`); it replaces the spec's single `lists` record.
 */

/** The account store's side of the cold start. */
export interface ColdStartHost {
  conflicts: ConflictCenter;
  collections: CollectionController;
  /** Loads the queued moves (they lock their subtrees). Never rejects. */
  hydrateQueue(): Promise<void>;
  /** The list's controller and its hydration (created on first use). */
  list(url: string): { controller: TaskListController; hydrated: Promise<void> };
  /** The account store was disposed: the cold start stops. */
  disposed(): boolean;
  /** Every list controller so far, by URL. */
  lists(): [string, { controller: TaskListController; hydrated: Promise<void> }][];
  /** The cache is shown: due items (unless fresher ones came meanwhile) and whether lists were cached. */
  restored(due: DueItem[] | undefined, lists: boolean): void;
  log(message: string): void;
}

/**
 * Restores the account once, before any request (`hydrate`), in the required order: the conflicts;
 * the lists; the queued moves and each list's tasks; then each list's holds whose conflict is
 * missing end (only once the conflicts were read); then the cached due items.
 */
export class AccountCache {
  private hydration: Promise<void> | null = null;
  /** Hydration got to its last step: lists created from now on release their orphan holds themselves. */
  private restored = false;
  private conflictsLoaded = false;
  /** Due items came from a listing in this session: the cache must not replace them. */
  private dueFresh = false;
  /** Lists whose loaded marker is stored. */
  private readonly marks = new Set<string>();

  constructor(private readonly records: SyncStore | undefined, private readonly host: ColdStartHost) {}

  /** The conflicts were read at start: holds whose conflict is missing may be released. */
  get conflictsReady(): boolean {
    return this.conflictsLoaded;
  }

  /** Never rejects; later calls share the run. */
  hydrate(): Promise<void> {
    this.hydration ??= this.restore();
    return this.hydration;
  }

  private async restore(): Promise<void> {
    const { host, records } = this;
    try {
      await host.conflicts.hydrate();
      this.conflictsLoaded = true;
    } catch (err) {
      host.log(`loading conflicts failed: ${errorCategory(err)}`); // holds stay: nothing is sent unasked
    }
    if (host.disposed()) return;
    await host.collections.hydrate();
    if (host.disposed()) return;
    await host.hydrateQueue();
    const loaded = records ? await readLoaded(records).catch(() => new Set<string>()) : new Set<string>();
    if (host.disposed()) return;
    for (const url of loaded) this.marks.add(url);
    if (records) for (const url of host.collections.urls()) host.list(url);
    this.restored = true;
    const lists = host.lists();
    await Promise.all(lists.map(([, l]) => l.hydrated));
    if (host.disposed()) return;
    for (const [url, { controller }] of lists) {
      if (loaded.has(url)) controller.markLoaded();
      this.release(controller);
    }
    const due = records && !this.dueFresh ? await readDueItems(records).catch(() => undefined) : undefined;
    if (host.disposed()) return;
    host.restored(this.dueFresh ? undefined : due, host.collections.urls().length > 0);
  }

  private release(controller: TaskListController) {
    if (this.conflictsLoaded) controller.releaseOrphanHolds();
  }

  /** A list controller was created: one created after the cold start checks its holds itself. */
  created(controller: TaskListController, hydrated: Promise<void>) {
    if (this.restored) void hydrated.then(() => this.release(controller));
  }

  /** The list's tasks were read: after a restart it shows as loaded, even when empty. */
  async read(url: string): Promise<void> {
    const records = this.records;
    if (!records || this.marks.has(url)) return;
    this.marks.add(url);
    await markLoaded(records, url).catch((err) => {
      this.marks.delete(url);
      this.host.log(`storing a list's loaded marker failed: ${errorCategory(err)}`);
    });
  }

  /** Due items were listed: cached for an offline start. */
  async due(items: readonly DueItem[]): Promise<void> {
    this.dueFresh = true;
    if (!this.records) return;
    await writeDueItems(this.records, items).catch((err) => this.host.log(`storing due items failed: ${errorCategory(err)}`));
  }

  /** The list is gone: its task records, kept titles and marker go. */
  async forget(url: string): Promise<void> {
    this.marks.delete(url);
    if (this.records) await clearListRecords(this.records, url);
  }

  /** The list moved to another URL: its records follow. */
  async move(from: string, to: string): Promise<void> {
    if (this.marks.delete(from)) this.marks.add(to);
    if (this.records) await moveListRecords(this.records, from, to);
  }
}

const DUE_KEY = 'due';
const LOADED_PREFIX = 'loaded/';

const loadedKey = (url: string) => LOADED_PREFIX + encodeURIComponent(url);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function isDueItem(v: unknown): v is DueItem {
  return isRecord(v) && v.kind === 'deckCard' && typeof v.boardId === 'number' && typeof v.cardId === 'number' &&
    typeof v.stackId === 'number' && typeof v.title === 'string' && typeof v.boardTitle === 'string' &&
    typeof v.due === 'string' && (v.done === null || typeof v.done === 'string');
}

/** The due items cached by the last successful listing; undefined when none (or unreadable). */
async function readDueItems(records: SyncStore): Promise<DueItem[] | undefined> {
  const value = await records.get<unknown>(DUE_KEY);
  return Array.isArray(value) && value.every(isDueItem) ? value : undefined;
}

function writeDueItems(records: SyncStore, items: readonly DueItem[]): Promise<void> {
  return records.batch([{ key: DUE_KEY, value: items }]);
}

/** The lists whose tasks were read at least once. */
async function readLoaded(records: SyncStore): Promise<Set<string>> {
  const rows = await records.scan<unknown>(LOADED_PREFIX, { onCorrupt: () => undefined });
  const urls = new Set<string>();
  for (const { key } of rows) {
    try {
      urls.add(decodeURIComponent(key.slice(LOADED_PREFIX.length)));
    } catch {
      // A key that isn't one of ours: left alone.
    }
  }
  return urls;
}

function markLoaded(records: SyncStore, url: string): Promise<void> {
  return records.batch([{ key: loadedKey(url), value: true }]);
}

/** Removes a list's task records, kept titles and loaded marker (one batch). */
async function clearListRecords(records: SyncStore, url: string): Promise<void> {
  const keys: string[] = [keptSeqKey(url), loadedKey(url)];
  for (const prefix of [taskPrefix(url), keptPrefix(url)]) {
    const rows = await records.scan<unknown>(prefix, { onCorrupt: (key) => keys.push(key) });
    keys.push(...rows.map((r) => r.key));
  }
  await records.batch([], keys);
}

/** Moves a list's task records, kept titles and loaded marker to another list URL (one batch). */
async function moveListRecords(records: SyncStore, from: string, to: string): Promise<void> {
  const puts: { key: string; value: unknown }[] = [];
  const deletes: string[] = [];
  const tasks = await records.scan<unknown>(taskPrefix(from), { onCorrupt: () => undefined });
  for (const { key, value } of tasks) {
    puts.push({ key: taskPrefix(to) + key.slice(taskPrefix(from).length), value });
    deletes.push(key);
  }
  const kept = await records.scan<KeptTitle>(keptPrefix(from), { onCorrupt: () => undefined });
  for (const { key, value } of kept) {
    puts.push({ key: keptPrefix(to) + key.slice(keptPrefix(from).length), value: { ...value, listUrl: to } });
    deletes.push(key);
  }
  for (const key of [keptSeqKey, loadedKey]) {
    const value = await records.get<unknown>(key(from)).catch(() => undefined);
    if (value === undefined) continue;
    puts.push({ key: key(to), value });
    deletes.push(key(from));
  }
  await records.batch(puts, deletes);
}
