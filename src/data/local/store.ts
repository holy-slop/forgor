/** Where `LocalMeta` keeps its keys: the device's namespace of `forgor-local-meta.db` in the app (`platform/localMeta.ts`), memory in tests and scripts. */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export class MemoryKeyValueStore implements KeyValueStore {
  private readonly entries = new Map<string, string>();

  async get(key: string) { return this.entries.get(key) ?? null; }
  async set(key: string, value: string) { this.entries.set(key, value); }
  async remove(key: string) { this.entries.delete(key); }
}
