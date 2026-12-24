import { listSlug, slugOf, type TaskListInfo, type TaskListsApi } from './caldav/collections';
import { CollectionConflictWrites, desiredConflicts, OWNER } from './collectionConflicts';
import { fieldOf, hasLocal, mergeFields, same, viewOf, type CollectionRecord, type ListField, type ListFields } from './collectionRecords';
import { CollectionSender } from './collectionSender';
import { CollectionStorage } from './collectionStorage';
import { errorCategory } from './errorText';
import { compareLists, nextOrder } from './listOrder';
import type { WriteSession } from './session';
import { ownerKey, type Conflict, type ConflictCenter, type Resolution } from './sync/conflicts';
import type { SyncStore } from './sync/store';
import type { Timers } from './sync/writeBehind';

export type { CollectionRecord, ListField, ListFields } from './collectionRecords';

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

/** Placeholder home while no list's URL is known; the create's answer gives the real URL. */
const PENDING_HOME = 'forgor-pending://lists/';

/**
 * The task lists themselves, offline (docs/architecture.md, "Architecture and data flow",
 * docs/conflicts.md #26–#31). UI-agnostic, `useSyncExternalStore` protocol.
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
 *
 * Parts: `collectionRecords` (the record shape, its view and the field merge),
 * `collectionStorage` (the records on the device), `collectionSender` (the run that sends the
 * queued changes) and `collectionConflicts` (the conflicts each list should have, and their writes).
 */
export class CollectionController {
  private readonly records = new Map<string, CollectionRecord>();
  private readonly listeners = new Set<() => void>();
  private snapshot: CollectionSnapshot = { lists: [], pending: 0 };
  private readonly failures = new Map<string, unknown>();
  private running: Promise<void> | null = null;
  private again: Promise<void> | null = null;
  /** Lists created here that got another URL (their slug was taken): old URL -> new URL. */
  private readonly moved = new Map<string, string>();
  /** URLs of lists forgotten in this session (`forgotten`). */
  private readonly forgot = new Set<string>();
  private readonly storage: CollectionStorage;
  private readonly conflictWrites: CollectionConflictWrites;
  private readonly sender: CollectionSender;

  constructor(private readonly options: CollectionOptions) {
    const log = (message: string) => this.log(message);
    this.storage = new CollectionStorage(this.records, options.records, options.timers, {
      changed: () => this.publish(),
      recovered: () => void this.flush(),
      log,
    });
    this.conflictWrites = new CollectionConflictWrites(options.conflicts, log);
    this.sender = new CollectionSender(
      { records: this.records, failures: this.failures, moved: this.moved },
      this.storage,
      options,
      {
        publish: () => this.publish(),
        syncConflicts: (url) => this.syncConflicts(url),
        forget: (url) => this.forget(url),
        tasks: () => this.host,
      },
    );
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
      const view = viewOf(rec);
      if (view) lists.push(view);
    }
    lists.sort(compareLists);
    this.snapshot = { lists, pending, error: this.storage.error };
    for (const l of [...this.listeners]) l();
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
    return rec && (viewOf(rec) ?? rec.base)?.displayName;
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
          void this.sender.created(rec, made);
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
      if (mergeFields(rec, cloud)) this.changed(rec.url);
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

  // -- conflicts --------------------------------------------------------------------------------

  private workOf(url: string, rec: CollectionRecord): boolean {
    return this.host.work(url).pending > 0 || hasLocal(rec);
  }

  /** Records, updates or drops the list's conflicts to match what it should have now. */
  private syncConflicts(url: string) {
    this.conflictWrites.sync(url, desiredConflicts(url, this.records.get(url), () => this.host.work(url)));
  }

  /** Resolves when every conflict write made so far has finished. */
  settled(): Promise<void> {
    return this.conflictWrites.settled();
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
    this.storage.forget(url);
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

  /**
   * The lists' changes wait after a failure another try may get past (offline, server trouble): the
   * sync scheduler's backoff retries. Refused changes and a paused sign-in are not stalled.
   */
  stalled(): boolean {
    return this.sender.retryWanted && !this.running && this.snapshot.pending > 0;
  }

  /** Sends creates, field patches, then deletes. Never rejects; calls during a run get one follow-up run. */
  flush(): Promise<void> {
    if (!this.running) {
      this.running = this.sender.run().finally(() => {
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

  // -- persistence ------------------------------------------------------------------------------

  /** Restores the records once (later calls share the run). Never rejects. */
  hydrate(): Promise<void> {
    return this.storage.hydrate();
  }

  /** The list's record changed: it is written with the next batch. */
  private changed(url: string) {
    this.storage.changed(url);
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
    this.storage.dispose();
  }
}
