import type { FieldConflict } from '../../model/merge';
import type { SyncStore } from './store';
import { isObject, isPlainObject } from './guards';

export type ConflictOwner =
  /** A list's reminders, by the list's local id. */
  | { kind: 'list'; id: string }
  | { kind: 'collections' }
  /** A board's contents (columns, tags, cards, comments), by the board's local id. */
  | { kind: 'board'; id: string }
  /** Board-level conflicts: a board's own fields, gone, removal and refused create or change (engine/boards.ts). */
  | { kind: 'boards' }
  | { kind: 'transfer'; id: string };

/**
 * Why a `readOnly` conflict exists (the editor's copy): the server refused to create the list or
 * board, the list became read-only, the server refused its writes, or its records can't be read.
 */
export const CONFLICT_REASONS = ['createRefused', 'becameReadOnly', 'refused', 'unreadable', 'relocating'] as const;
export type ConflictReason = (typeof CONFLICT_REASONS)[number];

export const CONFLICT_OBJECTS = ['task', 'list', 'card', 'stack', 'label', 'board', 'comment'] as const;

/** Every kind there is. Each needs its options in the editor on both systems, and an example in the demo's seed. */
export const CONFLICT_KINDS = [
  'fields',
  'editedDeleted',
  'deletedEdited',
  'moveClash',
  'containerGone',
  'containerDeleteChanged',
  'readOnly',
] as const;

export interface ConflictOption {
  id: string;
  label: string;
}

export interface Conflict {
  /** Stable: owner + object + kind. */
  id: string;
  owner: ConflictOwner;
  object: {
    type: (typeof CONFLICT_OBJECTS)[number];
    key: string;
    title: string;
    where: string;
  };
  kind: (typeof CONFLICT_KINDS)[number];
  /** kind 'fields' */
  fields?: FieldConflict[];
  /** The other kinds: two or three named choices, the first one is "mine". */
  options?: ConflictOption[];
  /**
   * E.g. new children, texts available to Copy. `keys`: the affected objects' keys, in the same
   * order. `reason`: why a `readOnly` conflict exists, where its owner has several causes.
   * `holdsOther`: a list wasn't deleted or moved as it holds more than reminders (#56; its reason is
   * `refused`, as earlier versions have no text for a new one); `shared`: that list is someone else's.
   * `unchecked`: the removal or move that wasn't sent, as the check before it kept failing.
   * `losses`: what a board's move to the device would delete that the user wasn't told (#55, `losses.ts`; everyone it is shared with, if anyone is new); with `changed` the cloud also changed it after its pull.
   */
  detail?: { affected?: string[]; keys?: string[]; texts?: string[]; reason?: ConflictReason; holdsOther?: 'delete' | 'move'; shared?: true; unchecked?: 'delete' | 'archive' | 'move'; losses?: string[]; changed?: true };
  detectedAt: string;
}

/** A `fields` conflict takes one side per field; the other kinds take one of their options. */
export type Resolution =
  | { kind: 'fields'; choices: Record<string, 'mine' | 'cloud'> }
  | { kind: 'option'; option: string };

/** A resolution of a known shape: a `fields` choice is 'mine' or 'cloud' (a text choice is gone). */
function isResolution(v: unknown): v is Resolution {
  if (!isObject(v)) return false;
  if (v.kind === 'option') return typeof v.option === 'string';
  if (v.kind !== 'fields' || !isPlainObject(v.choices)) return false;
  return Object.values(v.choices).every((choice) => choice === 'mine' || choice === 'cloud');
}

export interface ConflictSnapshot {
  conflicts: readonly Conflict[];
  /** The stored conflicts were read (`hydrate`); until then the list may still grow by old ones. */
  loaded: boolean;
}

/**
 * A resolution its owner can't apply now, with a reason for the user (the conflict editor shows
 * the message as it is, e.g. "This list is read-only."). Other errors show as `errorText` says.
 */
export class ResolutionRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResolutionRefused';
  }
}

export type ConflictResolver = (conflict: Conflict, resolution: Resolution) => Promise<void>;

const PREFIX = 'conflict/';
const OBJECT_TYPES: readonly string[] = CONFLICT_OBJECTS;
const KINDS: readonly string[] = CONFLICT_KINDS;

/** Kinds earlier versions recorded that now merge by themselves (#17 orphan, #36 labelGone): their rows go. */
const RETIRED_KINDS = ['orphan', 'labelGone'];

function isOwner(v: unknown): v is ConflictOwner {
  if (!isObject(v)) return false;
  switch (v.kind) {
    case 'list':
      return typeof v.id === 'string';
    case 'collections':
    case 'boards':
      return true;
    case 'board':
    case 'transfer':
      return typeof v.id === 'string';
    default:
      return false;
  }
}

/** Shape check for a stored record; anything else is skipped like a corrupt row. */
function isConflict(v: unknown): v is Conflict {
  if (!isObject(v) || typeof v.id !== 'string' || typeof v.detectedAt !== 'string') return false;
  if (!isOwner(v.owner) || !KINDS.includes(v.kind as string)) return false;
  const o = v.object;
  if (!isObject(o) || !OBJECT_TYPES.includes(o.type as string)) return false;
  if (typeof o.key !== 'string' || typeof o.title !== 'string' || typeof o.where !== 'string') return false;
  if (v.fields !== undefined && !Array.isArray(v.fields)) return false;
  if (v.options !== undefined && !Array.isArray(v.options)) return false;
  if (v.detail !== undefined && !isObject(v.detail)) return false;
  return true;
}

export function ownerKey(owner: ConflictOwner): string {
  switch (owner.kind) {
    case 'list':
      return `list:${owner.id}`;
    case 'collections':
      return 'collections';
    case 'boards':
      return 'boards';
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
 * Persisted list of unresolved sync conflicts (docs/architecture.md, "Conflicts"). Owners
 * record conflicts and register a resolver; the conflict editor reads the snapshot and calls `resolve`.
 */
export class ConflictCenter {
  private records = new Map<string, Conflict>();
  /** Bumped on every record(), so resolve can tell whether its record was replaced meanwhile. */
  private revisions = new Map<string, number>();
  private revision = 0;
  /** Old id -> new id of the conflicts `moveOwner` moved (a resolve begun before finds them). */
  private renamed = new Map<string, string>();
  private resolvers = new Map<string, ConflictResolver>();
  private listeners = new Set<() => void>();
  /** `loaded`: `hydrate` ran (even if reading failed), so the conflicts listed are all there are. */
  private snapshot: ConflictSnapshot = { conflicts: [], loaded: false };
  private loaded = false;
  private writes: Promise<unknown> = Promise.resolve();
  /** Open `hold`s, and whether a change was left untold meanwhile. */
  private holds = 0;
  private untold = false;

  constructor(
    private readonly store: SyncStore,
    private readonly now: () => Date = () => new Date()
  ) {}

  /**
   * Loads the stored records. Corrupt or malformed rows are skipped and stay in the store; rows of
   * a retired kind are deleted (a failed delete is retried at the next hydrate). The snapshot is
   * `loaded` afterwards, also when reading failed (the editor then counts from here).
   */
  async hydrate(): Promise<void> {
    await this.serial(async () => {
      try {
        const rows = await this.store.scan<unknown>(PREFIX, { onCorrupt: () => undefined });
        const records = new Map<string, Conflict>();
        const revisions = new Map<string, number>();
        const retired: string[] = [];
        for (const row of rows) {
          if (isObject(row.value) && RETIRED_KINDS.includes(row.value.kind as string)) retired.push(row.key);
          if (!isConflict(row.value) || row.value.id !== row.key.slice(PREFIX.length)) continue;
          records.set(row.value.id, row.value);
          revisions.set(row.value.id, ++this.revision);
        }
        this.records = records;
        this.revisions = revisions;
        if (retired.length) await this.store.batch([], retired).catch(() => undefined);
      } finally {
        this.loaded = true;
        this.publish();
      }
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Holds back the listeners until the returned release runs: the snapshot still moves on (its
   * owners read it), and the last release tells the listeners once if it changed meanwhile.
   * Calling a release again does nothing.
   */
  hold(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.holds > 0 || !this.untold) return;
      this.untold = false;
      this.tell();
    };
  }

  getSnapshot(): ConflictSnapshot {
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

  /**
   * Changes a recorded conflict in place, e.g. its live "mine" side after an edit of the held item.
   * It stays the same conflict: `detectedAt` is kept, and a resolve in progress still removes it
   * (unlike `record`, which replaces it). An unknown or already resolved id is left alone.
   */
  async update(id: string, patch: Partial<Pick<Conflict, 'object' | 'fields' | 'options' | 'detail'>>): Promise<void> {
    await this.serial(async () => {
      const existing = this.records.get(id);
      if (!existing) return;
      const next: Conflict = { ...existing, ...patch };
      await this.store.batch([{ key: PREFIX + id, value: next }]);
      this.records.set(id, next);
      this.publish();
    });
  }

  /** Applies `resolution` through the owner's resolver; one of an unknown shape is refused first. */
  async resolve(id: string, resolution: Resolution): Promise<void> {
    const conflict = this.records.get(id);
    if (!conflict) throw new Error(`Unknown conflict: ${id}`);
    if (!isResolution(resolution)) throw new Error(`The choice for ${id} is not a valid resolution`);
    const resolver = this.resolvers.get(ownerKey(conflict.owner));
    if (!resolver) throw new Error(`No resolver registered for ${ownerKey(conflict.owner)}`);
    const seen = this.revisions.get(id);
    await resolver(conflict, resolution);
    await this.serial(async () => {
      // Its owner may have moved meanwhile (`moveOwner`): the record is the moved one now.
      const now = this.records.has(id) ? id : this.renamed.get(id) ?? id;
      // A resolver may record a fresh conflict under the same id; that one stays.
      if (!this.records.has(now) || this.revisions.get(now) !== seen) return;
      await this.store.batch([], [PREFIX + now]);
      this.records.delete(now);
      this.revisions.delete(now);
      this.publish();
    });
  }

  /** Removes one record without resolving it (its owner no longer has the conflict). Unknown ids are ignored. */
  async drop(id: string): Promise<void> {
    await this.serial(async () => {
      if (!this.records.has(id)) return;
      await this.store.batch([], [PREFIX + id]);
      this.records.delete(id);
      this.revisions.delete(id);
      this.publish();
    });
  }

  /**
   * Removes the records of `ids` that `unheld` still says may go, checked when its turn comes and
   * removed at once, before they are stored as removed: a hold that checks `has` in a synchronous
   * transaction then either landed first (so `unheld` sees it and the record stays) or finds the
   * record gone (so it holds nothing). If storing fails, the records come back and the error
   * goes to the caller, as with `drop`. Unknown ids are ignored.
   */
  async dropIf(ids: Iterable<string>, unheld: (id: string) => boolean): Promise<void> {
    await this.serial(async () => {
      const gone = [...new Set(ids)].flatMap((id) => {
        const conflict = this.records.get(id);
        return conflict && unheld(id) ? [{ id, conflict, revision: this.revisions.get(id) }] : [];
      });
      if (!gone.length) return;
      for (const { id } of gone) {
        this.records.delete(id);
        this.revisions.delete(id);
      }
      try {
        await this.store.batch([], gone.map(({ id }) => PREFIX + id));
      } catch (error) {
        for (const { id, conflict, revision } of gone) {
          this.records.set(id, conflict);
          if (revision !== undefined) this.revisions.set(id, revision);
        }
        throw error;
      }
      this.publish();
    });
  }

  /** Removes every record of the owner, in one batch with `extra` (the owner's own records going along). */
  async dropOwner(owner: ConflictOwner, extra: { puts: { key: string; value: unknown }[]; deletes: string[] } = { puts: [], deletes: [] }): Promise<void> {
    await this.serial(async () => {
      const key = ownerKey(owner);
      const ids = [...this.records.values()].filter((c) => ownerKey(c.owner) === key).map((c) => c.id);
      if (ids.length === 0 && extra.puts.length === 0 && extra.deletes.length === 0) return;
      await this.store.batch(extra.puts, [...extra.deletes, ...ids.map((id) => PREFIX + id)]);
      if (ids.length === 0) return;
      for (const id of ids) {
        this.records.delete(id);
        this.revisions.delete(id);
      }
      this.publish();
    });
  }

  /**
   * Moves `from`'s conflicts to another owner (a board created here got its server id): `move` gives
   * each one as it is from then on, its new id included. Stored in one batch with `extra` (the
   * owner's own records moving along), so a held row never names a conflict that isn't stored.
   * `stored` runs once the batch is stored, before anyone sees the moved records (the owner's rows
   * name the new ids from then on). A resolve begun before the move removes the moved record.
   */
  async moveOwner(
    from: ConflictOwner,
    move: (conflict: Conflict) => Conflict,
    extra: { puts: { key: string; value: unknown }[]; deletes: string[] } = { puts: [], deletes: [] },
    stored?: () => void,
  ): Promise<void> {
    await this.serial(async () => {
      const key = ownerKey(from);
      const moving = [...this.records.values()].filter((c) => ownerKey(c.owner) === key);
      const moved = moving.map((c) => ({ from: c, to: move(c) }));
      const kept = new Set(moved.map((m) => m.to.id));
      await this.store.batch(
        [...extra.puts, ...moved.map((m) => ({ key: PREFIX + m.to.id, value: m.to }))],
        [...extra.deletes, ...moving.filter((c) => !kept.has(c.id)).map((c) => PREFIX + c.id)],
      );
      stored?.();
      const revisions = new Map(moving.map((c) => [c.id, this.revisions.get(c.id)]));
      for (const c of moving) {
        this.records.delete(c.id);
        this.revisions.delete(c.id);
      }
      for (const m of moved) {
        this.records.set(m.to.id, m.to);
        // The same conflict: a resolve in progress still removes it.
        this.revisions.set(m.to.id, revisions.get(m.from.id) ?? ++this.revision);
        if (m.to.id !== m.from.id) this.renamed.set(m.from.id, m.to.id);
      }
      if (moving.length) this.publish();
    });
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writes.then(task, task);
    this.writes = run.catch(() => undefined);
    return run;
  }

  private publish(): void {
    this.snapshot = { conflicts: [...this.records.values()].sort(compare), loaded: this.loaded };
    if (this.holds > 0) this.untold = true;
    else this.tell();
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
