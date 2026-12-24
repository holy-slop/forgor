import { hasLocal, keyOf, PREFIX, valid, type CollectionRecord } from './collectionRecords';
import { errorCategory } from './errorText';
import type { SyncStore } from './sync/store';
import { WriteBehind, type Timers, type WriteBatch } from './sync/writeBehind';

const PERSIST_FAILED = "Changes couldn't be saved on this device.";
const UNREADABLE = "Saved list changes couldn't be read.";

export interface CollectionStorageHost {
  /** The storage state changed: publish the snapshot. */
  changed(): void;
  /** The device store recovered after failed writes: send what waited. */
  recovered(): void;
  log(message: string): void;
}

/**
 * The list records (`coll/<encoded url>`) on the device: restores them into `records` once
 * (`hydrate`) and writes each marked one behind (`changed`), retrying failed writes with backoff.
 * A record that can't be read is never overwritten until the list is changed here; when the
 * records can't be scanned at all nothing is written.
 */
export class CollectionStorage {
  /** URLs whose stored record couldn't be read: never overwritten until changed here. */
  private readonly unreadable = new Set<string>();
  private readonly queue: WriteBehind;
  private hydration: Promise<void> | null = null;
  private restoring = false;
  private off = false;
  private persistError: string | undefined;
  private storageError: string | undefined;

  constructor(
    private readonly records: Map<string, CollectionRecord>,
    private readonly store: SyncStore,
    timers: Timers | undefined,
    private readonly host: CollectionStorageHost,
  ) {
    this.queue = new WriteBehind(store, {
      build: (tokens) => this.buildBatch(tokens),
      timers,
      onFailure: (err) => {
        if (err !== undefined) host.log(`persist failed: ${errorCategory(err)}`);
        this.persistError = err === undefined ? undefined : PERSIST_FAILED;
        host.changed();
        if (err === undefined) host.recovered();
      },
    });
  }

  /** The records couldn't be scanned: nothing is written (nothing unread is overwritten). */
  get persistOff(): boolean {
    return this.off;
  }

  /** Device storage trouble (display text). */
  get error(): string | undefined {
    return this.storageError ?? this.persistError;
  }

  /** Restores the records once (later calls share the run). Never rejects. */
  hydrate(): Promise<void> {
    this.hydration ??= this.restore();
    return this.hydration;
  }

  private async restore(): Promise<void> {
    let rows: { key: string; value: unknown }[];
    const corrupt: string[] = [];
    try {
      rows = await this.store.scan<unknown>(PREFIX, { onCorrupt: (key) => corrupt.push(key) });
    } catch (err) {
      this.off = true;
      this.storageError = UNREADABLE;
      this.host.log(`hydrate failed: ${errorCategory(err)}`);
      this.host.changed();
      return;
    }
    this.restoring = true;
    try {
      for (const { key, value } of rows) {
        if (!valid(value) || keyOf(value.url) !== key) {
          corrupt.push(key);
          continue;
        }
        if (!this.records.has(value.url)) this.records.set(value.url, value);
      }
      for (const key of corrupt) {
        try {
          this.unreadable.add(decodeURIComponent(key.slice(PREFIX.length)));
        } catch {
          // A key that isn't one of ours: left alone.
        }
      }
      if (corrupt.length) this.host.log(`hydrate: ${corrupt.length} unreadable list records`);
    } finally {
      this.restoring = false;
    }
    this.host.changed();
  }

  /** The list's record changed: it is written with the next batch. */
  changed(url: string) {
    if (this.restoring || this.off) return;
    this.queue.mark(url);
  }

  /** The list was forgotten: its unreadable record (if any) is no longer kept. */
  forget(url: string) {
    this.unreadable.delete(url);
  }

  /** Waits until every recorded change is stored, one attempt at a time; false when one failed. */
  async stored(): Promise<boolean> {
    while (!this.queue.idle) if (!(await this.queue.settle())) return false;
    return true;
  }

  private buildBatch(tokens: readonly string[]): WriteBatch {
    const puts: { key: string; value: unknown }[] = [];
    const deletes: string[] = [];
    for (const url of tokens) {
      const rec = this.records.get(url);
      // An unreadable record is overwritten only by a change made here (the user acted on the list).
      if (this.unreadable.has(url) && !(rec && (rec.op || hasLocal(rec)))) continue;
      this.unreadable.delete(url);
      if (rec) puts.push({ key: keyOf(url), value: rec });
      else deletes.push(keyOf(url));
    }
    return { puts, deletes };
  }

  /** Stops the retry timer (the controller is not used afterwards). */
  dispose() {
    this.queue.dispose();
  }
}
