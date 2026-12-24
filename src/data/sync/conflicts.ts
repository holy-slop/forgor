import type { FieldConflict } from '../../model/merge';
import { CorruptRecordError, type SyncStore } from './store';

export type ConflictOwner =
  | { kind: 'list'; url: string }
  | { kind: 'collections' }
  | { kind: 'board'; id: number }
  | { kind: 'transfer'; id: string };

export interface ConflictOption {
  id: string;
  label: string;
}

export interface Conflict {
  /** Stable: owner + object + kind. */
  id: string;
  owner: ConflictOwner;
  object: {
    type: 'task' | 'list' | 'card' | 'stack' | 'label' | 'board' | 'comment';
    key: string;
    title: string;
    where: string;
  };
  kind:
    | 'fields'
    | 'editedDeleted'
    | 'deletedEdited'
    | 'orphan'
    | 'moveClash'
    | 'containerGone'
    | 'containerDeleteChanged'
    | 'labelGone'
    | 'readOnly';
  /** kind 'fields' */
  fields?: FieldConflict[];
  /** The other kinds: two or three named choices, the first one is "mine". */
  options?: ConflictOption[];
  /** E.g. new children, texts available to Copy. */
  detail?: { affected?: string[]; texts?: string[] };
  detectedAt: string;
}

export type Resolution =
  | { kind: 'fields'; choices: Record<string, 'mine' | 'cloud' | { text: string }> }
  | { kind: 'option'; option: string };

export type ConflictResolver = (conflict: Conflict, resolution: Resolution) => Promise<void>;

const PREFIX = 'conflict/';
const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));

export function ownerKey(owner: ConflictOwner): string {
  switch (owner.kind) {
    case 'list':
      return `list:${owner.url}`;
    case 'collections':
      return 'collections';
    case 'board':
      return `board:${owner.id}`;
    case 'transfer':
      return `transfer:${owner.id}`;
  }
}

export function conflictId(owner: ConflictOwner, objectKey: string, kind: Conflict['kind']): string {
  return `${ownerKey(owner)}|${objectKey}|${kind}`;
}

function compare(a: Conflict, b: Conflict): number {
  if (a.detectedAt !== b.detectedAt) return a.detectedAt < b.detectedAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Persisted list of unresolved sync conflicts (spec: "Conflict model and ConflictCenter"). Owners
 * record conflicts and register a resolver; the conflict editor reads the snapshot and calls `resolve`.
 */
export class ConflictCenter {
  private records = new Map<string, Conflict>();
  /** Bumped on every record(), so resolve can tell whether its record was replaced meanwhile. */
  private revisions = new Map<string, number>();
  private revision = 0;
  private resolvers = new Map<string, ConflictResolver>();
  private listeners = new Set<() => void>();
  private snapshot: { conflicts: readonly Conflict[] } = { conflicts: [] };
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: SyncStore,
    private readonly now: () => Date = () => new Date()
  ) {}

  async hydrate(): Promise<void> {
    const rows = await this.scanTolerant(PREFIX);
    for (const row of rows) {
      const conflict = row.value;
      if (!conflict || typeof conflict.id !== 'string') continue;
      this.records.set(conflict.id, conflict);
      this.revisions.set(conflict.id, ++this.revision);
    }
    this.publish();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): { conflicts: readonly Conflict[] } {
    return this.snapshot;
  }

  register(ownerKeyValue: string, resolver: ConflictResolver): () => void {
    this.resolvers.set(ownerKeyValue, resolver);
    return () => {
      if (this.resolvers.get(ownerKeyValue) === resolver) this.resolvers.delete(ownerKeyValue);
    };
  }

  has(id: string): boolean {
    return this.records.has(id);
  }

  async record(conflict: Omit<Conflict, 'detectedAt'>): Promise<void> {
    await this.serial(async () => {
      const existing = this.records.get(conflict.id);
      const next: Conflict = { ...conflict, detectedAt: existing?.detectedAt ?? this.now().toISOString() };
      await this.store.batch([{ key: PREFIX + next.id, value: next }]);
      this.records.set(next.id, next);
      this.revisions.set(next.id, ++this.revision);
      this.publish();
    });
  }

  async resolve(id: string, resolution: Resolution): Promise<void> {
    const conflict = this.records.get(id);
    if (!conflict) throw new Error(`Unknown conflict: ${id}`);
    const resolver = this.resolvers.get(ownerKey(conflict.owner));
    if (!resolver) throw new Error(`No resolver registered for ${ownerKey(conflict.owner)}`);
    const seen = this.revisions.get(id);
    await resolver(conflict, resolution);
    await this.serial(async () => {
      // A resolver may record a fresh conflict under the same id; that one stays.
      if (!this.records.has(id) || this.revisions.get(id) !== seen) return;
      await this.store.batch([], [PREFIX + id]);
      this.records.delete(id);
      this.revisions.delete(id);
      this.publish();
    });
  }

  async dropOwner(owner: ConflictOwner): Promise<void> {
    await this.serial(async () => {
      const key = ownerKey(owner);
      const ids = [...this.records.values()].filter((c) => ownerKey(c.owner) === key).map((c) => c.id);
      if (ids.length === 0) return;
      await this.store.batch([], ids.map((id) => PREFIX + id));
      for (const id of ids) {
        this.records.delete(id);
        this.revisions.delete(id);
      }
      this.publish();
    });
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writes.then(task, task);
    this.writes = run.catch(() => undefined);
    return run;
  }

  private publish(): void {
    this.snapshot = { conflicts: [...this.records.values()].sort(compare) };
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * `scan` fails as a whole when one record is corrupt. Narrow the prefix one character at a time
   * (printable ASCII plus the corrupt key's own next character) so the readable records survive and
   * only the corrupt one is skipped.
   */
  private async scanTolerant(prefix: string): Promise<{ key: string; value: Conflict }[]> {
    try {
      return await this.store.scan<Conflict>(prefix);
    } catch (error) {
      if (!(error instanceof CorruptRecordError)) throw error;
      const bad = error.key;
      if (bad.length <= prefix.length || !bad.startsWith(prefix)) return [];
      const chars = new Set(ASCII);
      chars.add(bad[prefix.length]);
      const result: { key: string; value: Conflict }[] = [];
      for (const c of chars) result.push(...(await this.scanTolerant(prefix + c)));
      try {
        const exact = await this.store.get<Conflict>(prefix);
        if (exact !== undefined) result.push({ key: prefix, value: exact });
      } catch {
        // the exact record is the corrupt one
      }
      return result;
    }
  }
}
