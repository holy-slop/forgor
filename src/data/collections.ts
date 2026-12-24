import { sameColor } from '../model/color';
import { scalar3, type FieldConflict } from '../model/merge';
import { listSlug, slugOf, type TaskListInfo, type TaskListsApi } from './caldav/collections';
import { AuthError, HttpError, toAppError } from './errors';
import { errorCategory, isTransient } from './errorText';
import { compareLists, nextOrder } from './listOrder';
import { runInSession, type WriteSession } from './session';
import {
  conflictId, ownerKey, type Conflict, type ConflictCenter, type ConflictOption, type ConflictReason, type Resolution,
} from './sync/conflicts';
import type { SyncStore } from './sync/store';
import { WriteBehind, type Timers, type WriteBatch } from './sync/writeBehind';

/**
 * The task lists themselves, offline (spec "Lists (collections)", catalogue #26–#31). UI-agnostic,
 * `useSyncExternalStore` protocol.
 *
 * Each list has a record (`coll/<encoded url>`): its `base` (the last discovery or write), the
 * `local` fields changed here and not sent yet, and a queued `create` or `delete`. The snapshot is
 * the local view: bases with local fields over them, lists created here included, lists deleted
 * here left out. `flush()` sends creates, then field patches, then deletes, one list at a time, each
 * only once its record is stored.
 *
 * - **Fields.** `applyDiscovery` merges each changed field three-way (`scalar3`): name, colour and
 *   icon changed on both sides to different values are held on a `fields` conflict (#26); order
 *   never conflicts, the local one wins (#27).
 * - **Create.** The slug is chosen locally (`listSlug`), so tasks of a new list know its URL at
 *   once; list controllers hold their writes until `exists(url)`. A taken slug (405/409) gets a new
 *   one and the URL is remapped (`onRemap`); an earlier attempt whose answer was lost is adopted.
 *   A refused create is held (the list turns read-only) on a `readOnly` conflict: Try Again or
 *   Discard.
 * - **Delete.** The record keeps the ctag its tasks were last fully loaded at (`noteLoaded`), frozen
 *   when the delete is queued. Before the DELETE the cloud list is checked: any other ctag (or none
 *   known) asks `tasks.cloudChanged`, and new or changed tasks Forgor didn't know hold it on
 *   `containerDeleteChanged` (#29). While `tasks.blocked(url)` the delete waits unsent (the
 *   account store blocks it while queued moves still leave the list).
 * - **Gone or read-only.** A list missing from discovery with pending work (`tasks.work`) is held
 *   on `containerGone` (#28), without work it is forgotten. A read-only list with pending work is
 *   held on `readOnly` (#30); so is a list whose task writes the server refused, or whose saved
 *   changes couldn't be read (`review`).
 *
 * Conflicts are derived from the records and the lists' work, so they are recorded again whenever
 * missing (e.g. after a crash) and dropped once they no longer apply. A failed request leaves the
 * work queued: offline and sign-in failures stop the run, a refusal undoes that change and is
 * reported through `failure(url)`.
 */

export type ListField = 'displayName' | 'color' | 'icon' | 'order';

/** Local field values; a present key is a change not sent yet. No icon is `''`. */
export interface ListFields {
  displayName?: string;
  color?: string;
  icon?: string;
  order?: number;
}

/** The persisted state of one list (`coll/<encoded url>`). */
export interface CollectionRecord {
  url: string;
  base?: TaskListInfo;
  local?: ListFields;
  op?: 'create' | 'delete';
  /** Queued create: the slug to make it at. */
  slug?: string;
  /** Queued create: a MKCALENDAR was sent (its answer may have been lost). */
  attempted?: boolean;
  /** Fields held on a `fields` conflict, with the values it was found with. */
  held?: Partial<Record<ListField, { base: unknown; cloud: unknown }>>;
  /** Queued delete held on `containerDeleteChanged`. */
  deleteHeld?: boolean;
  /** Delete Anyway: no check before the DELETE. */
  forceDelete?: boolean;
  /** Missing from the last discovery while it had pending work (`containerGone`). */
  gone?: boolean;
  /** Queued create the server refused: not sent again until Try Again (`readOnly` conflict). */
  createRefused?: boolean;
  /** The ctag the list's tasks were last fully loaded at (unknown: never, or the last read failed). */
  loadedCtag?: string;
}

/** One list's task work, as the list controllers report it. */
export interface ListWork {
  /** Unsent task work (writes, kept titles, unreadable records). */
  pending: number;
  /** Texts to Copy: titles of unsent tasks and kept titles. */
  texts: string[];
  /** Task writes the server refused. */
  refused: number;
  /** Saved task records that couldn't be read. */
  unreadable: number;
}

/** The list controllers' side of list-level conflicts (the account store). */
export interface CollectionTasksHost {
  work(url: string): ListWork;
  /** The list is gone for good: drop its controller, its records and its conflicts. */
  forget(url: string): void | Promise<void>;
  /** Discard its work that can't be sent (read-only, refused, unreadable). */
  discard(url: string): void | Promise<void>;
  /** Send its refused task writes again. */
  retry(url: string): void;
  /** It will be created again: its tasks become creates (sent once `exists`). */
  recreate(url: string): void;
  /** The cloud list (whose ctag changed) has tasks Forgor didn't know: added or changed since its last read. */
  cloudChanged(url: string, cloud: TaskListInfo): Promise<boolean>;
  /** The list's queued delete waits (not sent, not failed): e.g. queued moves leave the list first. */
  blocked(url: string): boolean;
}

export interface CollectionOptions {
  api: TaskListsApi;
  records: SyncStore;
  conflicts: ConflictCenter;
  session?: WriteSession;
  now?: () => Date;
  /** A list created here got another URL (its slug was taken): move its tasks there. */
  onRemap?: (oldUrl: string, newUrl: string) => void | Promise<void>;
  tasks?: Partial<CollectionTasksHost>;
  /** Every failed request (the account store classifies them). */
  onError?: (err: unknown) => void;
  /** A local change to send: created, changed or deleted here (the sync scheduler's `noteEdit`). */
  onEdit?: () => void;
  /** Never receives names, URLs or raw error messages. */
  log?: (message: string) => void;
  timers?: Timers;
}

export interface CollectionSnapshot {
  lists: readonly TaskListInfo[];
  /** Lists with unsent changes (create, delete or fields). */
  pending: number;
  /** Device storage trouble (display text). */
  error?: string;
}

const PREFIX = 'coll/';
const OWNER = { kind: 'collections' } as const;
const LABELS: Record<ListField, string> = { displayName: 'Name', color: 'Colour', icon: 'Icon', order: 'Order' };
/** Placeholder home while no list's URL is known; the create's answer gives the real URL. */
const PENDING_HOME = 'forgor-pending://lists/';
const PERSIST_FAILED = "Changes couldn't be saved on this device.";
const UNREADABLE = "Saved list changes couldn't be read.";
const TAKEN_RETRIES = 3;

const keyOf = (url: string) => PREFIX + encodeURIComponent(url);
const isRecordValue = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function valid(v: unknown): v is CollectionRecord {
  if (!isRecordValue(v) || typeof v.url !== 'string') return false;
  if (v.base !== undefined && (!isRecordValue(v.base) || typeof v.base.url !== 'string' || typeof v.base.displayName !== 'string')) return false;
  if (v.local !== undefined && !isRecordValue(v.local)) return false;
  if (v.held !== undefined && !isRecordValue(v.held)) return false;
  return v.op === undefined || v.op === 'create' || v.op === 'delete';
}

function fieldOf(info: TaskListInfo | undefined, field: ListField): unknown {
  if (field === 'displayName') return info?.displayName;
  if (field === 'order') return info?.order;
  return info?.[field] ?? '';
}

function same(field: ListField, a: unknown, b: unknown): boolean {
  if (field === 'color') return sameColor(a as string | undefined, b as string | undefined) || (!a && !b);
  return a === b;
}

/** A permanent refusal (4xx but sign-in, 404, 408, 412 and 429). */
function isRefusal(err: unknown): boolean {
  const e = toAppError(err);
  return e instanceof HttpError && !(e instanceof AuthError) && e.status >= 400 && e.status < 500 &&
    ![404, 408, 412, 429].includes(e.status);
}

/** Offline, sign-in or server trouble: the whole run stops and the work waits (the scheduler retries). */
const stopsRun = isTransient;

const statusOf = (err: unknown) => {
  const e = toAppError(err);
  return e instanceof HttpError ? e.status : undefined;
};

function hasLocal(rec: CollectionRecord): boolean {
  return !!rec.local && Object.keys(rec.local).length > 0;
}

export class CollectionController {
  private readonly records = new Map<string, CollectionRecord>();
  /** URLs whose stored record couldn't be read: never overwritten until changed here. */
  private readonly unreadable = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private snapshot: CollectionSnapshot = { lists: [], pending: 0 };
  private readonly queue: WriteBehind;
  private hydration: Promise<void> | null = null;
  private restoring = false;
  /** The records couldn't be scanned: nothing is written (nothing unread is overwritten). */
  private persistOff = false;
  private persistError: string | undefined;
  private storageError: string | undefined;
  private readonly failures = new Map<string, unknown>();
  private running: Promise<void> | null = null;
  private again: Promise<void> | null = null;
  /** Conflict writes, in order (failures are logged; the conflict is recorded again later). */
  private writes: Promise<void> = Promise.resolve();
  /** What was last stored per conflict id (signature), so unchanged conflicts aren't rewritten. */
  private readonly recorded = new Map<string, string>();
  /** Lists created here that got another URL (their slug was taken): old URL -> new URL. */
  private readonly moved = new Map<string, string>();
  /** URLs of lists forgotten in this session (`forgotten`). */
  private readonly forgot = new Set<string>();
  /** Creates whose tasks are moving to the URL they got (`onRemap` running). */
  private readonly adopting = new Set<CollectionRecord>();

  constructor(private readonly options: CollectionOptions) {
    this.queue = new WriteBehind(options.records, {
      build: (tokens) => this.buildBatch(tokens),
      timers: options.timers,
      onFailure: (err) => {
        if (err !== undefined) this.log(`persist failed: ${errorCategory(err)}`);
        this.persistError = err === undefined ? undefined : PERSIST_FAILED;
        this.publish();
        if (err === undefined) void this.flush();
      },
    });
    options.conflicts.register(ownerKey(OWNER), (conflict, resolution) => this.resolve(conflict, resolution));
  }

  // -- store protocol ----------------------------------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): CollectionSnapshot => this.snapshot;

  private publish() {
    const lists: TaskListInfo[] = [];
    let pending = 0;
    for (const rec of this.records.values()) {
      if (rec.op || hasLocal(rec)) pending++;
      const view = this.view(rec);
      if (view) lists.push(view);
    }
    lists.sort(compareLists);
    this.snapshot = { lists, pending, error: this.storageError ?? this.persistError };
    for (const l of [...this.listeners]) l();
  }

  /** The list as shown: its base with the local fields over it (undefined: not shown). */
  private view(rec: CollectionRecord): TaskListInfo | undefined {
    if (rec.gone || rec.op === 'delete') return undefined;
    if (!rec.base && rec.op !== 'create') return undefined;
    const local = rec.local ?? {};
    const info: TaskListInfo = rec.base
      ? { ...rec.base }
      : { url: rec.url, displayName: local.displayName ?? '', serverDisplayName: local.displayName, readOnly: !!rec.createRefused };
    if (local.displayName !== undefined) info.displayName = local.displayName;
    if (local.color !== undefined) info.color = local.color || undefined;
    if (local.icon !== undefined) info.icon = local.icon || undefined;
    if (local.order !== undefined) info.order = local.order;
    return info;
  }

  private log(message: string) {
    this.options.log?.(message);
  }

  private get host(): CollectionTasksHost {
    const tasks = this.options.tasks ?? {};
    return {
      work: tasks.work ?? (() => ({ pending: 0, texts: [], refused: 0, unreadable: 0 })),
      forget: tasks.forget ?? (() => {}),
      discard: tasks.discard ?? (() => {}),
      retry: tasks.retry ?? (() => {}),
      recreate: tasks.recreate ?? (() => {}),
      cloudChanged: tasks.cloudChanged ?? (async () => false),
      blocked: tasks.blocked ?? (() => false),
    };
  }

  // -- queries ----------------------------------------------------------------------------------

  /**
   * The list's URL now: a list created here may have got another one (its slug was taken). A list
   * known at the URL itself (e.g. the other client's list that took the slug) wins.
   */
  current(url: string): string {
    return this.records.has(url) ? url : this.moved.get(url) ?? url;
  }

  /** A list is known at this URL (shown, gone, or waiting to be created or deleted). */
  has(url: string): boolean {
    return this.records.has(url);
  }

  /** The list at this URL was forgotten here (deleted or discarded) and no list is known there now. */
  forgotten(url: string): boolean {
    return this.forgot.has(url) && !this.records.has(url);
  }

  /** The list's own change (create, fields, delete) waits to be sent: it counts in `pending`. */
  hasChange(url: string): boolean {
    const rec = this.records.get(this.current(url));
    return !!rec && (!!rec.op || hasLocal(rec));
  }

  /** The list has a server copy (false while its create is queued). Unknown lists exist. */
  exists(url: string): boolean {
    return this.records.get(this.current(url))?.op !== 'create';
  }

  /** The list waits to be deleted (its delete is queued, held or blocked). */
  deleting(url: string): boolean {
    return this.records.get(this.current(url))?.op === 'delete';
  }

  /** Every list with a record (shown, gone, or waiting to be created or deleted). */
  urls(): string[] {
    return [...this.records.keys()];
  }

  /** The list's name as last known (also of a list that is gone). */
  name(url: string): string | undefined {
    const rec = this.records.get(this.current(url));
    return rec && (this.view(rec) ?? rec.base)?.displayName;
  }

  /** The last refusal of a change of this list (cleared by its next success or local change). */
  failure(url: string): unknown {
    return this.failures.get(this.current(url));
  }

  /**
   * The list's tasks were fully read at `ctag` (undefined: the read failed or was incomplete). Kept
   * with the record for the check before a DELETE; frozen once the delete is queued.
   */
  noteLoaded(requested: string, ctag: string | undefined): void {
    const url = this.current(requested);
    const rec = this.records.get(url);
    if (!rec || rec.op || rec.loadedCtag === ctag) return;
    if (ctag === undefined) delete rec.loadedCtag;
    else rec.loadedCtag = ctag;
    this.changed(url);
  }

  /** Try Again: clears the list's refusal; a held create goes out with the next flush. */
  retry(requested: string): void {
    const url = this.current(requested);
    this.failures.delete(url);
    const rec = this.records.get(url);
    if (!rec?.createRefused) return;
    delete rec.createRefused;
    this.changed(url);
    this.syncConflicts(url);
    this.publish();
  }

  // -- local changes ----------------------------------------------------------------------------

  /** Creates a list here (sent by `flush`); returns its URL. */
  create(input: { displayName: string; color: string; icon?: string }): string {
    const slug = listSlug(input.displayName);
    const url = this.home() + encodeURIComponent(slug) + '/';
    const order = nextOrder(this.snapshot.lists);
    const local: ListFields = { displayName: input.displayName, color: input.color, order };
    if (input.icon) local.icon = input.icon;
    this.records.set(url, { url, op: 'create', slug, local });
    this.changed(url);
    this.publish();
    this.options.onEdit?.();
    return url;
  }

  update(requested: string, patch: Partial<{ displayName: string; color: string; icon: string; order: number }>): void {
    const url = this.current(requested);
    const rec = this.records.get(url);
    if (!rec || rec.op === 'delete' || rec.gone) return;
    const local: ListFields = { ...rec.local };
    for (const field of Object.keys(patch) as ListField[]) {
      const value = field === 'icon' ? patch.icon ?? '' : patch[field];
      if (value === undefined) continue;
      (local as Record<string, unknown>)[field] = value;
      // Back to the server's value: nothing to send (a held field stays: its conflict decides).
      if (!rec.held?.[field] && rec.base && same(field, value, fieldOf(rec.base, field))) {
        delete (local as Record<string, unknown>)[field];
      }
    }
    rec.local = local;
    this.failures.delete(url);
    this.changed(url);
    this.syncConflicts(url);
    this.publish();
    this.options.onEdit?.();
  }

  /** Deletes the list (sent by `flush` after the cloud check; a list never sent is just dropped). */
  remove(requested: string): void {
    const url = this.current(requested);
    const rec = this.records.get(url);
    if (!rec) return;
    this.failures.delete(url);
    if (rec.op === 'create' || !rec.base) {
      void this.forget(url);
      return;
    }
    rec.op = 'delete';
    delete rec.local;
    delete rec.held;
    this.changed(url);
    this.syncConflicts(url);
    this.publish();
    this.options.onEdit?.();
  }

  /** Keeps a list whose delete is queued (it shows again; nothing is sent). */
  keep(requested: string): void {
    const url = this.current(requested);
    const rec = this.records.get(url);
    if (rec?.op !== 'delete') return;
    delete rec.op;
    delete rec.deleteHeld;
    delete rec.forceDelete;
    this.changed(url);
    this.syncConflicts(url);
    this.publish();
  }

  /** A list's task work changed (refusals, unreadable records, kept titles): re-check its conflicts. */
  review(url: string): void {
    const rec = this.records.get(url);
    if (!rec) return;
    if (rec.gone && !this.workOf(url, rec)) {
      void this.forget(url);
      return;
    }
    this.syncConflicts(url);
  }

  // -- discovery --------------------------------------------------------------------------------

  /** The lists as discovery returned them: merges their fields and detects gone and read-only lists. */
  applyDiscovery(lists: readonly TaskListInfo[]): void {
    const listed = new Map(lists.map((l) => [l.url, l]));
    const adopted = new Set<string>();
    for (const rec of [...this.records.values()]) {
      const cloud = listed.get(rec.url);
      if (rec.op === 'create') {
        // Its MKCALENDAR went out but the answer was lost: the list is there, at the slug it was
        // sent with (after a taken slug, the list at the record's URL is another client's).
        const made = rec.attempted ? lists.find((l) => slugOf(l.url) === rec.slug) : undefined;
        if (made) {
          adopted.add(made.url);
          void this.created(rec, made);
        }
        continue;
      }
      if (!cloud) {
        if (rec.op === 'delete' || !rec.base) {
          void this.forget(rec.url); // deleted on both sides
          continue;
        }
        if (!rec.gone) {
          rec.gone = true;
          this.changed(rec.url);
        }
        this.review(rec.url);
        continue;
      }
      if (rec.gone) {
        // Back again: its work can be sent.
        delete rec.gone;
        this.changed(rec.url);
      }
      // A queued delete keeps the base it was made against (its ctag is checked before the DELETE).
      if (rec.op === 'delete') {
        this.syncConflicts(rec.url);
        continue;
      }
      this.merge(rec, cloud);
      if (JSON.stringify(rec.base) !== JSON.stringify(cloud)) {
        rec.base = { ...cloud };
        this.changed(rec.url);
      }
      this.syncConflicts(rec.url);
    }
    for (const [url, cloud] of listed) {
      if (this.records.has(url) || adopted.has(url)) continue;
      this.records.set(url, { url, base: { ...cloud } });
      this.changed(url);
    }
    this.publish();
  }

  /** Three-way merge of the local fields with the cloud's (base: the record's base). */
  private merge(rec: CollectionRecord, cloud: TaskListInfo) {
    if (!rec.local) return;
    const before = JSON.stringify([rec.local, rec.held]);
    for (const field of Object.keys(rec.local) as ListField[]) {
      if (rec.held?.[field]) continue; // its conflict decides
      const base = fieldOf(rec.base, field);
      const mine = rec.local[field];
      const theirs = fieldOf(cloud, field);
      if (field === 'order') {
        if (same(field, mine, theirs)) delete rec.local.order; // #27: local wins otherwise
        continue;
      }
      const { value, conflict } = scalar3<unknown>(base, mine, theirs, (a, b) => same(field, a, b));
      if (conflict) {
        rec.held = { ...rec.held, [field]: { base, cloud: theirs } };
      } else if (same(field, value, theirs)) {
        delete rec.local[field];
      }
    }
    if (JSON.stringify([rec.local, rec.held]) !== before) this.changed(rec.url);
  }

  // -- conflicts --------------------------------------------------------------------------------

  private workOf(url: string, rec: CollectionRecord): boolean {
    return this.host.work(url).pending > 0 || hasLocal(rec);
  }

  /** The conflicts the list should have now. */
  private desired(url: string): Omit<Conflict, 'detectedAt'>[] {
    const rec = this.records.get(url);
    if (!rec) return [];
    const title = (this.view(rec) ?? rec.base)?.displayName ?? '';
    const make = (kind: Conflict['kind'], extra: Partial<Conflict>): Omit<Conflict, 'detectedAt'> => ({
      id: conflictId(OWNER, url, kind), owner: OWNER, object: { type: 'list', key: url, title, where: 'Lists' }, kind, ...extra,
    });
    const out: Omit<Conflict, 'detectedAt'>[] = [];
    const held = Object.entries(rec.held ?? {}) as [ListField, { base: unknown; cloud: unknown }][];
    if (held.length) {
      const fields: FieldConflict[] = held.map(([field, { base, cloud }]) => ({
        field, label: LABELS[field], type: 'scalar', base, mine: rec.local?.[field], cloud,
      }));
      out.push(make('fields', { fields }));
    }
    if (rec.deleteHeld) {
      out.push(make('containerDeleteChanged', {
        options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep List' }],
      }));
    }
    const work = this.host.work(url);
    const discard = { id: 'discard', label: 'Discard' };
    const retry = { id: 'retry', label: 'Try Again' };
    if (rec.createRefused) {
      // The list's name and its tasks' titles, to Copy before a Discard.
      const name = rec.local?.displayName?.trim();
      out.push(make('readOnly', {
        options: [retry, discard], detail: { texts: [...(name ? [name] : []), ...work.texts], reason: 'createRefused' },
      }));
    }
    if (rec.op) return out;
    const texts = work.texts.length ? { detail: { texts: work.texts } } : {};
    if (rec.gone) {
      if (work.pending > 0 || hasLocal(rec)) {
        out.push(make('containerGone', {
          options: [{ id: 'recreate', label: 'Recreate List' }, { id: 'discard', label: 'Discard' }], ...texts,
        }));
      }
      return out;
    }
    // `reason`: which of these it is, for the editor's copy.
    const readOnly = (options: ConflictOption[], reason: ConflictReason) =>
      make('readOnly', { options, detail: { ...(work.texts.length ? { texts: work.texts } : {}), reason } });
    if (rec.base?.readOnly && work.pending > 0) out.push(readOnly([discard], 'becameReadOnly'));
    else if (work.refused > 0) out.push(readOnly([retry, discard], 'refused'));
    else if (work.unreadable > 0) out.push(readOnly([discard], 'unreadable'));
    return out;
  }

  /** Records, updates or drops the list's conflicts to match `desired`. */
  private syncConflicts(url: string) {
    const center = this.options.conflicts;
    const wanted = this.desired(url);
    for (const kind of ['fields', 'containerGone', 'containerDeleteChanged', 'readOnly'] as const) {
      const id = conflictId(OWNER, url, kind);
      const want = wanted.find((c) => c.kind === kind);
      const signature = want && JSON.stringify(want);
      if (signature === this.recorded.get(id) && center.has(id) === !!want) continue;
      this.recorded.delete(id);
      this.queueConflict(async () => {
        if (!want) {
          await center.drop(id);
          return;
        }
        const current = center.getSnapshot().conflicts.find((c) => c.id === id);
        // A live "mine" keeps the conflict (and a resolve in progress still removes it); other
        // changes replace it.
        const sameShape = current && current.kind === 'fields' &&
          JSON.stringify(current.fields?.map((f) => f.field)) === JSON.stringify(want.fields?.map((f) => f.field));
        if (sameShape) await center.update(id, { object: want.object, fields: want.fields });
        else await center.record(want);
        this.recorded.set(id, signature!);
      });
    }
  }

  private queueConflict(write: () => Promise<void>) {
    this.writes = this.writes.then(write).catch((err) => this.log(`conflict write failed: ${errorCategory(err)}`));
  }

  /** Resolves when every conflict write made so far has finished. */
  settled(): Promise<void> {
    return this.writes;
  }

  private async resolve(conflict: Conflict, resolution: Resolution): Promise<void> {
    const url = conflict.object.key;
    const rec = this.records.get(url);
    if (!rec) return;
    const option = resolution.kind === 'option' ? resolution.option : undefined;
    switch (conflict.kind) {
      case 'fields': {
        if (resolution.kind !== 'fields') return;
        for (const [field, choice] of Object.entries(resolution.choices) as [ListField, unknown][]) {
          if (!rec.held?.[field]) continue;
          delete rec.held[field];
          if (choice === 'cloud') delete rec.local?.[field];
          else if (typeof choice === 'object' && choice && 'text' in choice) {
            rec.local = { ...rec.local, [field]: (choice as { text: string }).text };
          }
        }
        if (rec.held && !Object.keys(rec.held).length) delete rec.held;
        this.changed(url);
        break;
      }
      case 'containerGone':
        if (option === 'discard') {
          await this.forget(url);
          return;
        }
        if (option === 'recreate' && rec.base) {
          const base = rec.base;
          rec.local = {
            displayName: base.serverDisplayName ?? base.displayName, color: base.color ?? '', order: base.order,
            ...(base.icon ? { icon: base.icon } : {}), ...rec.local,
          };
          if (rec.local.order === undefined) delete rec.local.order;
          delete rec.base;
          delete rec.gone;
          delete rec.held;
          rec.op = 'create';
          rec.slug = slugOf(url);
          rec.attempted = false;
          this.changed(url);
          this.host.recreate(url);
        }
        break;
      case 'containerDeleteChanged':
        delete rec.deleteHeld;
        if (option === 'delete') rec.forceDelete = true;
        else if (option === 'keep') {
          delete rec.op;
          delete rec.forceDelete;
        }
        this.changed(url);
        break;
      case 'readOnly':
        if (rec.createRefused) {
          // The server refused to create the list: Discard drops it with its tasks.
          if (option === 'discard') {
            await this.forget(url);
            return;
          }
          if (option === 'retry') this.retry(url);
        } else if (option === 'discard') await this.host.discard(url);
        else if (option === 'retry') this.host.retry(url);
        break;
    }
    this.syncConflicts(url);
    this.publish();
    void this.flush();
  }

  /** The list is gone for good: its record, conflicts and task state go. Never rejects. */
  private async forget(url: string) {
    this.records.delete(url);
    this.forgot.add(url);
    this.unreadable.delete(url);
    this.failures.delete(url);
    this.changed(url);
    this.syncConflicts(url);
    this.publish();
    try {
      await this.host.forget(url);
    } catch (err) {
      this.log(`forgetting a list failed: ${errorCategory(err)}`);
    }
  }

  // -- sending ----------------------------------------------------------------------------------

  /** Sends creates, field patches, then deletes. Never rejects; calls during a run get one follow-up run. */
  flush(): Promise<void> {
    if (!this.running) {
      this.running = this.run().finally(() => {
        this.running = null;
        this.publish();
      });
      return this.running;
    }
    this.again ??= this.running.then(() => {
      this.again = null;
      return this.flush();
    });
    return this.again;
  }

  private async run(): Promise<void> {
    await this.hydrate();
    if (this.persistOff) return;
    const recs = () => [...this.records.values()];
    for (const rec of recs().filter((r) => r.op === 'create' && !r.createRefused)) {
      if (this.records.get(rec.url) === rec && !(await this.sendCreate(rec))) return;
    }
    for (const rec of recs().filter((r) => r.base && !r.op && !r.gone && !r.base.readOnly)) {
      if (this.records.get(rec.url) === rec && !(await this.sendPatch(rec))) return;
    }
    for (const rec of recs().filter((r) => r.op === 'delete' && !r.deleteHeld && !this.host.blocked(r.url))) {
      if (this.records.get(rec.url) === rec && !(await this.sendDelete(rec))) return;
    }
  }

  /** Waits until every recorded change is stored, one attempt at a time; false when one failed. */
  private async stored(): Promise<boolean> {
    while (!this.queue.idle) if (!(await this.queue.settle())) return false;
    return true;
  }

  private reported(err: unknown) {
    this.log(`list write failed: ${errorCategory(err)}`);
    this.options.onError?.(err);
  }

  /** A failed request: false stops the run (offline, sign-in, server trouble). */
  private failed(url: string, err: unknown): boolean {
    this.reported(err);
    if (stopsRun(err)) return false;
    this.failures.set(url, toAppError(err));
    return true;
  }

  private async sendCreate(rec: CollectionRecord): Promise<boolean> {
    for (let tries = 0; tries <= TAKEN_RETRIES; tries++) {
      if (rec.op !== 'create' || rec.createRefused) return true;
      const earlier = rec.attempted === true;
      rec.attempted = true;
      this.changed(rec.url);
      if (!(await this.stored())) return false;
      const local = rec.local ?? {};
      const input = { displayName: local.displayName ?? '', color: local.color || undefined, order: local.order };
      try {
        const info = await runInSession(this.options.session, () => this.options.api.createList(input, rec.slug));
        await this.created(rec, info, input);
        return true;
      } catch (err) {
        const status = statusOf(err);
        if (status !== 405 && status !== 409) return this.createFailed(rec, err);
        // Taken: by this list (an earlier answer was lost) or by another one.
        let listed: TaskListInfo[];
        try {
          listed = await runInSession(this.options.session, () => this.options.api.listTaskLists());
        } catch (listErr) {
          return this.createFailed(rec, listErr);
        }
        const there = listed.find((l) => slugOf(l.url) === rec.slug);
        if (there && earlier) {
          await this.created(rec, there, input);
          return true;
        }
        rec.slug = listSlug(local.displayName ?? '');
        rec.attempted = false;
        this.changed(rec.url);
      }
    }
    return this.createFailed(rec, new HttpError('No free list address', 409));
  }

  /**
   * A refused create (or 507: no space for a new calendar) is held until Try Again (its list turns
   * read-only); other failures just wait.
   */
  private createFailed(rec: CollectionRecord, err: unknown): boolean {
    if (!isRefusal(err) && statusOf(err) !== 507) return this.failed(rec.url, err);
    this.reported(err);
    this.failures.set(rec.url, toAppError(err));
    if (this.records.get(rec.url) === rec) {
      rec.createRefused = true;
      this.changed(rec.url);
      this.syncConflicts(rec.url);
      this.publish();
    }
    return true;
  }

  /**
   * The list exists on the server now (`info`); `sent`: the fields it was created with. At another
   * URL its tasks move there first (`onRemap`): until then the old URL still has no server copy.
   */
  private async created(rec: CollectionRecord, info: TaskListInfo, sent: Partial<ListFields> = {}) {
    if (this.adopting.has(rec)) return;
    const oldUrl = rec.url;
    if (info.url !== oldUrl) {
      this.adopting.add(rec);
      this.log('list create: remapped to a new address');
      try {
        await this.options.onRemap?.(oldUrl, info.url);
      } catch (err) {
        this.log(`list remap failed: ${errorCategory(err)}`);
      } finally {
        this.adopting.delete(rec);
      }
      if (this.records.get(oldUrl) !== rec || rec.op !== 'create') return;
    }
    delete rec.op;
    delete rec.slug;
    delete rec.attempted;
    rec.base = { ...info };
    if (rec.local) {
      for (const field of ['displayName', 'color', 'order'] as const) {
        if (field in sent && same(field, rec.local[field], sent[field] ?? '')) delete rec.local[field];
      }
      for (const field of Object.keys(rec.local) as ListField[]) {
        if (field !== 'icon' && same(field, rec.local[field], fieldOf(info, field))) delete rec.local[field];
      }
    }
    this.failures.delete(oldUrl);
    if (info.url !== oldUrl) {
      this.records.delete(oldUrl);
      this.changed(oldUrl);
      rec.url = info.url;
      this.records.set(info.url, rec);
      for (const [old, target] of this.moved) if (target === oldUrl) this.moved.set(old, info.url);
      this.moved.set(oldUrl, info.url);
    }
    this.changed(rec.url);
    this.publish();
  }

  private async sendPatch(rec: CollectionRecord): Promise<boolean> {
    const url = rec.url;
    const ready = (Object.keys(rec.local ?? {}) as ListField[]).filter((f) => !rec.held?.[f]);
    const main = ready.filter((f) => f !== 'icon');
    if (main.length) {
      if (!(await this.stored())) return false;
      const patch: ListFields = {};
      for (const f of main) (patch as Record<string, unknown>)[f] = rec.local![f];
      try {
        const info = await runInSession(this.options.session, () => this.options.api.updateList(url, patch));
        this.patched(rec, info, patch);
      } catch (err) {
        if (!this.failed(url, err)) return false;
        if (isRefusal(err)) this.dropSent(rec, patch);
      }
    }
    if (ready.includes('icon') && this.records.get(url) === rec) {
      if (!(await this.stored())) return false;
      const patch: ListFields = { icon: rec.local!.icon };
      try {
        const info = await runInSession(this.options.session, () => this.options.api.updateList(url, { icon: patch.icon || undefined }));
        this.patched(rec, info, patch);
      } catch (err) {
        // Some servers refuse custom DAV properties: the icon stays a local fallback (Home's meta).
        if (stopsRun(err)) return this.failed(url, err);
        this.log(`list icon refused: ${errorCategory(err)}`);
        this.dropSent(rec, patch);
      }
    }
    return true;
  }

  private patched(rec: CollectionRecord, info: TaskListInfo, sent: ListFields) {
    if (this.records.get(rec.url) !== rec) return;
    rec.base = { ...info };
    this.dropSent(rec, sent);
    this.failures.delete(rec.url);
  }

  /** The sent fields are done (written or refused) unless they changed meanwhile. */
  private dropSent(rec: CollectionRecord, sent: ListFields) {
    if (!rec.local) return;
    for (const field of Object.keys(sent) as ListField[]) {
      if (same(field, rec.local[field], sent[field])) delete rec.local[field];
    }
    this.changed(rec.url);
    this.publish();
  }

  private async sendDelete(rec: CollectionRecord): Promise<boolean> {
    const url = rec.url;
    if (!rec.forceDelete) {
      try {
        const listed = await runInSession(this.options.session, () => this.options.api.listTaskLists());
        const cloud = listed.find((l) => l.url === url);
        if (!cloud) {
          await this.forget(url);
          return true;
        }
        // The ctag its tasks were fully read at: nothing changed in the cloud since.
        const unchanged = cloud.ctag !== undefined && cloud.ctag === rec.loadedCtag;
        if (!unchanged && (await this.host.cloudChanged(url, cloud))) {
          if (rec.op !== 'delete') return true;
          rec.deleteHeld = true;
          this.changed(url);
          this.syncConflicts(url);
          this.publish();
          return true;
        }
      } catch (err) {
        return this.failed(url, err);
      }
    }
    if (rec.op !== 'delete' || rec.deleteHeld) return true;
    if (!(await this.stored())) return false;
    try {
      await runInSession(this.options.session, () => this.options.api.deleteList(url));
    } catch (err) {
      if (statusOf(err) !== 404) {
        if (!this.failed(url, err)) return false;
        if (isRefusal(err)) {
          // Refused: the list stays.
          delete rec.op;
          delete rec.forceDelete;
          this.changed(url);
          this.publish();
        }
        return true;
      }
    }
    await this.forget(url);
    return true;
  }

  // -- persistence ------------------------------------------------------------------------------

  /** Restores the records once (later calls share the run). Never rejects. */
  hydrate(): Promise<void> {
    this.hydration ??= this.restore();
    return this.hydration;
  }

  private async restore(): Promise<void> {
    let rows: { key: string; value: unknown }[];
    const corrupt: string[] = [];
    try {
      rows = await this.options.records.scan<unknown>(PREFIX, { onCorrupt: (key) => corrupt.push(key) });
    } catch (err) {
      this.persistOff = true;
      this.storageError = UNREADABLE;
      this.log(`hydrate failed: ${errorCategory(err)}`);
      this.publish();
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
      if (corrupt.length) this.log(`hydrate: ${corrupt.length} unreadable list records`);
    } finally {
      this.restoring = false;
    }
    this.publish();
  }

  /** The list's record changed: it is written with the next batch. */
  private changed(url: string) {
    if (this.restoring || this.persistOff) return;
    this.queue.mark(url);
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

  /** The calendar home: the parent of any known list's URL. */
  private home(): string {
    for (const rec of this.records.values()) {
      const url = rec.base?.url ?? (rec.url.startsWith(PENDING_HOME) ? undefined : rec.url);
      const match = url && /^(.*\/)[^/]+\/$/.exec(url);
      if (match) return match[1];
    }
    return PENDING_HOME;
  }

  /** Stops the retry timer (the controller is not used afterwards). */
  dispose() {
    this.queue.dispose();
  }
}
