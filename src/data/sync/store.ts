/**
 * Persistent records for offline sync (docs/architecture.md, "Local storage"). A flat key/value
 * store of JSON values; every sync task persists through this interface. The SQLite implementation
 * lives in `src/platform/syncStore.ts`; demo mode, Jest and the Node scripts use `MemorySyncStore`.
 */
export interface SyncStore {
  get<T>(key: string): Promise<T | undefined>;
  /** Every record whose key starts with `prefix`, ordered by key. */
  scan<T>(prefix: string, options?: ScanOptions): Promise<{ key: string; value: T }[]>;
  /** Atomic: all puts then all deletes, or nothing. */
  batch(puts: { key: string; value: unknown }[], deletes?: string[]): Promise<void>;
  /** Remove every record of this store's namespace. */
  clear(): Promise<void>;
}

export interface ScanOptions {
  /** Given: a corrupt row is reported (un-namespaced key) and skipped. Absent: the scan throws `CorruptRecordError`. */
  onCorrupt?: (key: string) => void;
  /** A row stored by another record version is skipped either way; given, it is reported (un-namespaced key). */
  onOtherVersion?: (key: string) => void;
}

/** A stored record is not valid JSON of the expected envelope; the owner must not guess. */
export class CorruptRecordError extends Error {
  constructor(readonly key: string, cause?: unknown) {
    super(`Corrupt sync record: ${key}`, { cause });
    this.name = 'CorruptRecordError';
  }
}

const VERSION = 1;

/** The stored text for a value: JSON `{ v: 1, value }`. Throws if the value is undefined or not serialisable. */
export function encodeRecord(value: unknown): string {
  if (value === undefined) throw new TypeError('Cannot store undefined');
  return JSON.stringify({ v: VERSION, value });
}

/** The parsed envelope of stored text; `CorruptRecordError` if malformed. */
function parseEnvelope(key: string, text: string): { v: unknown; value?: unknown } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CorruptRecordError(key, error);
  }
  if (typeof parsed !== 'object' || parsed === null || !('v' in parsed)) throw new CorruptRecordError(key);
  return parsed as { v: unknown; value?: unknown };
}

/** The value of stored text, `undefined` for another version, `CorruptRecordError` if malformed. */
export function decodeRecord<T>(key: string, text: string): T | undefined {
  const envelope = parseEnvelope(key, text);
  return envelope.v === VERSION ? (envelope.value as T) : undefined;
}

/**
 * Decode one scanned row; with `onCorrupt` a corrupt row is reported and yields `undefined`, and
 * with `onOtherVersion` a row of another version is reported (it yields `undefined` either way).
 */
export function decodeScanned<T>(key: string, text: string, options?: ScanOptions): T | undefined {
  let envelope: { v: unknown; value?: unknown };
  try {
    envelope = parseEnvelope(key, text);
  } catch (error) {
    if (options?.onCorrupt && error instanceof CorruptRecordError) {
      options.onCorrupt(key);
      return undefined;
    }
    throw error;
  }
  if (envelope.v === VERSION) return envelope.value as T;
  options?.onOtherVersion?.(key);
  return undefined;
}

/** In-memory `SyncStore`. Values are copied through JSON on the way in and out. */
export class MemorySyncStore implements SyncStore {
  private rows = new Map<string, string>();

  async get<T>(key: string): Promise<T | undefined> {
    const text = this.rows.get(key);
    return text === undefined ? undefined : decodeRecord<T>(key, text);
  }

  async scan<T>(prefix: string, options?: ScanOptions): Promise<{ key: string; value: T }[]> {
    const result: { key: string; value: T }[] = [];
    for (const key of [...this.rows.keys()].filter((k) => k.startsWith(prefix)).sort()) {
      const value = decodeScanned<T>(key, this.rows.get(key)!, options);
      if (value !== undefined) result.push({ key, value });
    }
    return result;
  }

  async batch(puts: { key: string; value: unknown }[], deletes: string[] = []): Promise<void> {
    const encoded = puts.map((put) => [put.key, encodeRecord(put.value)] as const);
    const next = new Map(this.rows);
    for (const [key, text] of encoded) next.set(key, text);
    for (const key of deletes) next.delete(key);
    this.rows = next;
  }

  async clear(): Promise<void> {
    this.rows = new Map();
  }
}
