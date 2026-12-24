import { listSlug, slugOf, type TaskListInfo } from './caldav/collections';
import { fieldOf, same, type CollectionRecord, type ListField, type ListFields } from './collectionRecords';
import type { CollectionOptions, CollectionTasksHost } from './collections';
import type { CollectionStorage } from './collectionStorage';
import { AuthError, HttpError, toAppError } from './errors';
import { errorCategory, isTransient } from './errorText';
import { runInSession } from './session';

const TAKEN_RETRIES = 3;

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

/** The state a `CollectionSender` works on: the `CollectionController`'s. */
export interface CollectionSendState {
  readonly records: Map<string, CollectionRecord>;
  /** The last refusal of a change of each list. */
  readonly failures: Map<string, unknown>;
  /** Lists created here that got another URL (their slug was taken): old URL -> new URL. */
  readonly moved: Map<string, string>;
}

export interface CollectionSenderHost {
  publish(): void;
  /** Records, updates or drops the list's conflicts to match its record. */
  syncConflicts(url: string): void;
  /** The list is gone for good: its record, conflicts and task state go. Never rejects. */
  forget(url: string): Promise<void>;
  /** The list controllers' side (`CollectionOptions.tasks` with defaults). */
  tasks(): CollectionTasksHost;
}

/**
 * Sends the lists' queued changes (one run: creates, then field patches, then deletes, one list
 * at a time, each only once its record is stored; collections.ts describes the rules). A failed
 * request leaves the work queued: offline and sign-in failures stop the run, a refusal undoes
 * that change and is kept in `failures`.
 */
export class CollectionSender {
  /** Creates whose tasks are moving to the URL they got (`onRemap` running). */
  private readonly adopting = new Set<CollectionRecord>();
  /** The last run stopped on a failure another try may get past (`CollectionController.stalled`). */
  retryWanted = false;

  constructor(
    private readonly state: CollectionSendState,
    private readonly storage: CollectionStorage,
    private readonly options: CollectionOptions,
    private readonly host: CollectionSenderHost,
  ) {}

  private log(message: string) {
    this.options.log?.(message);
  }

  /** One run over every list's queued change. */
  async run(): Promise<void> {
    this.retryWanted = false;
    await this.storage.hydrate();
    if (this.storage.persistOff) return;
    const { records } = this.state;
    const recs = () => [...records.values()];
    for (const rec of recs().filter((r) => r.op === 'create' && !r.createRefused)) {
      if (records.get(rec.url) === rec && !(await this.sendCreate(rec))) return;
    }
    for (const rec of recs().filter((r) => r.base && !r.op && !r.gone && !r.base.readOnly)) {
      if (records.get(rec.url) === rec && !(await this.sendPatch(rec))) return;
    }
    for (const rec of recs().filter((r) => r.op === 'delete' && !r.deleteHeld && !this.host.tasks().blocked(r.url))) {
      if (records.get(rec.url) === rec && !(await this.sendDelete(rec))) return;
    }
  }

  private reported(err: unknown) {
    this.log(`list write failed: ${errorCategory(err)}`);
    this.options.onError?.(err);
  }

  /** A failed request: false stops the run (offline, sign-in, server trouble). */
  private failed(url: string, err: unknown): boolean {
    this.reported(err);
    if (stopsRun(err)) {
      const category = errorCategory(err);
      this.retryWanted = category !== 'auth' && category !== 'cancelled';
      return false;
    }
    this.state.failures.set(url, toAppError(err));
    return true;
  }

  private async sendCreate(rec: CollectionRecord): Promise<boolean> {
    for (let tries = 0; tries <= TAKEN_RETRIES; tries++) {
      if (rec.op !== 'create' || rec.createRefused) return true;
      const earlier = rec.attempted === true;
      rec.attempted = true;
      this.storage.changed(rec.url);
      if (!(await this.storage.stored())) return false;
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
        this.storage.changed(rec.url);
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
    this.state.failures.set(rec.url, toAppError(err));
    if (this.state.records.get(rec.url) === rec) {
      rec.createRefused = true;
      this.storage.changed(rec.url);
      this.host.syncConflicts(rec.url);
      this.host.publish();
    }
    return true;
  }

  /**
   * The list exists on the server now (`info`); `sent`: the fields it was created with. At another
   * URL its tasks move there first (`onRemap`): until then the old URL still has no server copy.
   */
  async created(rec: CollectionRecord, info: TaskListInfo, sent: Partial<ListFields> = {}) {
    const { records, moved } = this.state;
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
      if (records.get(oldUrl) !== rec || rec.op !== 'create') return;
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
    this.state.failures.delete(oldUrl);
    if (info.url !== oldUrl) {
      records.delete(oldUrl);
      this.storage.changed(oldUrl);
      rec.url = info.url;
      records.set(info.url, rec);
      for (const [old, target] of moved) if (target === oldUrl) moved.set(old, info.url);
      moved.set(oldUrl, info.url);
    }
    this.storage.changed(rec.url);
    this.host.publish();
  }

  private async sendPatch(rec: CollectionRecord): Promise<boolean> {
    const url = rec.url;
    const ready = (Object.keys(rec.local ?? {}) as ListField[]).filter((f) => !rec.held?.[f]);
    const main = ready.filter((f) => f !== 'icon');
    if (main.length) {
      if (!(await this.storage.stored())) return false;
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
    if (ready.includes('icon') && this.state.records.get(url) === rec) {
      if (!(await this.storage.stored())) return false;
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
    if (this.state.records.get(rec.url) !== rec) return;
    rec.base = { ...info };
    this.dropSent(rec, sent);
    this.state.failures.delete(rec.url);
  }

  /** The sent fields are done (written or refused) unless they changed meanwhile. */
  private dropSent(rec: CollectionRecord, sent: ListFields) {
    if (!rec.local) return;
    for (const field of Object.keys(sent) as ListField[]) {
      if (same(field, rec.local[field], sent[field])) delete rec.local[field];
    }
    this.storage.changed(rec.url);
    this.host.publish();
  }

  private async sendDelete(rec: CollectionRecord): Promise<boolean> {
    const url = rec.url;
    if (!rec.forceDelete) {
      try {
        const listed = await runInSession(this.options.session, () => this.options.api.listTaskLists());
        const cloud = listed.find((l) => l.url === url);
        if (!cloud) {
          await this.host.forget(url);
          return true;
        }
        // The ctag its tasks were fully read at: nothing changed in the cloud since.
        const unchanged = cloud.ctag !== undefined && cloud.ctag === rec.loadedCtag;
        if (!unchanged && (await this.host.tasks().cloudChanged(url, cloud))) {
          if (rec.op !== 'delete') return true;
          rec.deleteHeld = true;
          this.storage.changed(url);
          this.host.syncConflicts(url);
          this.host.publish();
          return true;
        }
      } catch (err) {
        return this.failed(url, err);
      }
    }
    if (rec.op !== 'delete' || rec.deleteHeld) return true;
    if (!(await this.storage.stored())) return false;
    try {
      await runInSession(this.options.session, () => this.options.api.deleteList(url));
    } catch (err) {
      if (statusOf(err) !== 404) {
        if (!this.failed(url, err)) return false;
        if (isRefusal(err)) {
          // Refused: the list stays.
          delete rec.op;
          delete rec.forceDelete;
          this.storage.changed(url);
          this.host.publish();
        }
        return true;
      }
    }
    await this.host.forget(url);
    return true;
  }
}
