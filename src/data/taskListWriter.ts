import { defaultNewUid, effectiveParent, parseTodo, sameFields, updateTodoIcs, type Task, type TaskMap } from '../model';
import { PreconditionFailedError, withSlash, type TodoObject, type TodoStore } from './caldav';
import { AuthError, ConflictError, HttpError, toAppError } from './errors';
import { errorCategory, errorText, isTransient } from './errorText';
import { runInSession } from './session';
import { MERGE_ROUNDS, serverAncestors, skippedNotice } from './taskConflicts';
import { entryFrom, type TaskListState } from './taskListState';
import { ConflictNotStoredError, NotStoredError, type TaskListStorage } from './taskListStorage';
import { PERSIST_FAILED, type ControllerOptions } from './taskListTypes';

/** Offline, sign-in, server errors and throttling are retried later; other 4xx (but 412) are refusals. */
function isRefusal(err: unknown): boolean {
  const e = toAppError(err);
  if (!(e instanceof HttpError) || e instanceof AuthError || e instanceof ConflictError) return false;
  return e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
}

function depthOf(tasks: TaskMap, uid: string): number {
  let depth = 0;
  let cursor = effectiveParent(tasks, tasks[uid]);
  while (cursor) {
    depth++;
    cursor = effectiveParent(tasks, tasks[cursor]);
  }
  return depth;
}

export interface TaskListWriterHost {
  /** Reads the list once no other read runs (`TaskListReader.readAlone`). */
  readAlone(): Promise<boolean>;
  /** The 412 merge (`TaskListConflicts.merge`): true when its result is to be written now. */
  merge(uid: string, base: Task | undefined, obj: TodoObject | null): Promise<boolean>;
}

/**
 * The single sequential worker that reconciles a list's dirty tasks with the server (the class
 * comment of taskListController.ts describes the protocol):
 *   local only      -> PUT If-None-Match:* (skipped while the title is still empty)
 *   server only     -> DELETE If-Match
 *   both, differing -> PUT If-Match with only the changed properties (updateTodoIcs)
 * Parents are sent before their subtasks, deletes last. A stale list is read first. Every request
 * waits until the recorded changes are stored, and a PUT's payload is stored as uncertain before
 * it is sent. A 412 first checks the uncertain candidates (a PUT whose answer was lost), then goes
 * to the merge (`host.merge`). Failures are classified here: transient ones stop the worker,
 * permanent 4xx are refusals.
 */
export class TaskListWriter {
  private working: Promise<void> | null = null;
  /** The worker's last run stopped on a failure another try may get past (`stalled`). */
  private retryWanted = false;
  /** The device store recovered while the worker ran: resume the writes once it has finished. */
  private resumeAfterWork = false;
  /**
   * Errors thrown by a refused PUT/DELETE, with the local revision the refused payload was built
   * from (classified where the mutation is sent).
   */
  private readonly refusalErrors = new WeakMap<object, number>();

  constructor(
    private readonly state: TaskListState,
    private readonly store: TodoStore,
    private readonly storage: TaskListStorage,
    private readonly options: Pick<ControllerOptions, 'session' | 'onError'>,
    private readonly host: TaskListWriterHost,
  ) {}

  /** See `TaskListController.stalled`. */
  stalled(): boolean {
    return this.retryWanted && !this.working && this.state.dirty.size > 0 && !this.state.retired;
  }

  /** A running worker already owns its retry. Only restart idle work left by other errors. */
  resumeWrites() {
    if (!this.working && this.state.dirty.size) void this.flush();
  }

  /** The device store recovered. A worker that is still running (e.g. stopping on that failure) is resumed when it has finished. */
  recovered() {
    if (this.working) this.resumeAfterWork = true;
    else this.resumeWrites();
  }

  /** Resolves when every dirty task has been written (or failed). */
  flush(): Promise<void> {
    if (!this.working) {
      this.retryWanted = false;
      this.working = this.work().finally(() => {
        this.working = null;
        this.state.set({});
        if (this.resumeAfterWork) {
          this.resumeAfterWork = false;
          this.resumeWrites();
        }
      });
    }
    return this.working;
  }

  private nextDirty(deferred: Set<string>): string | undefined {
    const s = this.state;
    if (s.readOnly || s.blocked || s.retired || !s.exists()) return;
    const tasks = s.snapshot.ui.tasks;
    // Creates/updates parents-first, then deletes.
    // A refused or deferred create holds back its subtasks (they would point at a missing parent).
    const held = (uid: string) => deferred.has(uid) || s.held(uid) || s.holds.isUnstored(uid);
    const ready = [...s.dirty].filter((uid) => !held(uid) && !s.underHeldCreate(uid, held));
    const live = ready.filter((uid) => tasks[uid]);
    if (live.length > 0) {
      return live.sort((a, b) => depthOf(tasks, a) - depthOf(tasks, b))[0];
    }
    // Deletes parents-first too (by the server's parents), so a held delete holds its subtasks' deletes.
    return ready.sort((a, b) => serverAncestors(s.server, a).length - serverAncestors(s.server, b).length)[0];
  }

  private async work(): Promise<void> {
    const s = this.state;
    if (this.storage.records) await this.storage.hydrate();
    const deferred = new Set<string>();
    for (let uid = this.nextDirty(deferred); uid !== undefined; uid = this.nextDirty(deferred)) {
      if (s.stale) {
        // Read (and check the structure) first; a failed read sends nothing and stays stale.
        try {
          await this.host.readAlone();
        } catch {
          return;
        }
        continue; // the read may have held tasks: choose again
      }
      s.dirty.delete(uid);
      s.writing = uid;
      s.discardedWrite = false;
      s.attempts.set(uid, s.attemptsOf(uid) + 1); // voids a pending Revert
      const retrying = s.retryable.delete(uid);
      s.set({});
      try {
        await runInSession(this.options.session, () => this.reconcile(uid));
        if (s.readOnly && s.dirty.has(uid)) {
          if (retrying) s.retryable.add(uid); // never attempted
          return;
        }
        s.uncertain.delete(uid);
        s.filenames.delete(uid);
        s.seeds.prune(); // e.g. a restored parent was created
        if (!s.dirty.has(uid)) s.holds.done(uid); // sent
        if (!s.dirty.has(uid)) s.forgetFailure(uid);
        s.set(s.errorState());
      } catch (err) {
        if (s.discardedWrite) continue;
        if (err instanceof NotStoredError) {
          // Nothing was sent. The edit waits; `persistError` says why, and recovery resumes it. A
          // conflict that couldn't be stored has no such recovery: the banner asks for a retry.
          s.dirty.add(uid);
          if (retrying) s.retryable.add(uid);
          if (err instanceof ConflictNotStoredError) {
            this.retryWanted = true; // nothing recovers it but another try
            // Like any write failure: a dismissed one stays hidden while it repeats (sync passes).
            const hidden = s.dismissed.has(uid) && s.failures.get(uid) === PERSIST_FAILED;
            s.failures.set(uid, PERSIST_FAILED);
            if (!hidden) {
              s.dismissed.delete(uid);
              s.writeError = { uid, message: PERSIST_FAILED };
            }
            s.set(s.errorState());
          }
          return;
        }
        s.dirty.add(uid); // retry with the next flush (refresh, next edit)
        s.log(`write failed: ${errorCategory(err)}`);
        this.options.onError?.(err);
        const refused = typeof err === 'object' && err ? this.refusalErrors.get(err) : undefined;
        if (refused !== undefined) {
          // Edited after the payload was built: the newer revision is a new write, sent normally.
          if (s.revisionOf(uid) !== refused) continue;
          // The refused payload is the current revision: hold it (even if an edit marked it dirty
          // while the worker waited for sign-in or a readback).
          const local = s.snapshot.ui.tasks[uid];
          const title = local?.title || s.server.get(uid)?.task.title || 'A task';
          s.failures.set(uid, `Couldn't ${local ? 'save' : 'delete'} "${title}": the server refused it.`);
          s.refusals.add(uid);
          s.supersede(uid);
          s.set(s.errorState());
          continue;
        }
        // Any other failure replaces a refusal of this uid (its outcome changed). The write may
        // have been out for a while: read before the next send.
        s.markStale();
        s.refusals.delete(uid);
        s.retryable.delete(uid);
        const createConflict = err instanceof PreconditionFailedError && !s.server.has(uid);
        const error = createConflict ? 'Could not save this task. Try again.' : errorText(err);
        // A failure the user dismissed stays hidden while it repeats; a new one is shown.
        const hidden = s.dismissed.has(uid) && s.failures.get(uid) === error;
        s.failures.set(uid, error);
        if (!hidden) {
          s.dismissed.delete(uid);
          s.writeError = { uid, message: error };
        }
        s.set(s.errorState());
        if (createConflict) {
          deferred.add(uid);
          continue;
        }
        // Offline, 5xx, throttled, timed out: the sync scheduler's backoff tries again (a paused
        // sign-in waits for the sign-in).
        const category = errorCategory(err);
        this.retryWanted = isTransient(err) && category !== 'auth' && category !== 'cancelled';
        return;
      } finally {
        s.editDuringWrite = undefined;
        s.writing = undefined;
        this.storage.changed(uid); // no longer pending as a write in flight
        // A request sent before revocation may still have committed.
        if (s.discardedWrite && !s.dirty.has(uid)) {
          const tasks = { ...s.snapshot.ui.tasks };
          const saved = s.server.get(uid);
          if (saved) tasks[uid] = saved.task;
          else delete tasks[uid];
          s.set({ ui: { ...s.snapshot.ui, tasks } });
        } else s.set({});
      }
    }
  }

  private async reconcile(uid: string, retry = true, vacancyRetries = 2, merges = MERGE_ROUNDS): Promise<void> {
    const s = this.state;
    if (s.discardedWrite) return;
    // Discovery may have revoked access while this worker waited for sign-in.
    if (s.readOnly) {
      s.dirty.add(uid);
      return;
    }
    if (s.acknowledged.has(uid)) {
      // Confirmed, or merged with a newer server copy (then written below): go on.
      const outcome = await this.readAcknowledged(uid);
      if (outcome === 'stop' || s.discardedWrite) return;
      if (s.readOnly) {
        s.dirty.add(uid);
        return;
      }
    }
    if (!this.storage.idle) {
      // Write ordering: what is sent below (decided synchronously after this) is stored first.
      await this.storage.stored();
      if (s.discardedWrite) return;
      if (s.readOnly) {
        s.dirty.add(uid);
        return;
      }
    }
    const local = s.snapshot.ui.tasks[uid];
    // The revision this mutation's payload is built from (after every wait above).
    const revision = s.revisionOf(uid);
    const srv = s.server.get(uid);
    const filename = s.filenames.get(uid) ?? uid;

    if (!local) {
      if (!srv) {
        if (s.uncertain.has(uid)) {
          const url = new URL(`${encodeURIComponent(filename)}.ics`, withSlash(s.listUrl)).href;
          await this.checkWrite(uid, url, true, retry, vacancyRetries, merges);
        }
        return;
      }
      // #24: a Clear never removes a task that got an open subtask (it would orphan it).
      if (s.deletedReasons.get(uid) === 'clear' && this.hasOpenChild(uid)) {
        const notice = skippedNotice(srv.task.title, 'has a new open subtask on the server');
        s.applyPlan(uid, { base: srv, local: srv.task, next: 'settled', notice });
        return;
      }
      try {
        await this.store.deleteTodo(srv);
        s.server.delete(uid);
        s.deletedReasons.delete(uid);
        s.markWritten(uid);
      } catch (err) {
        if (!(err instanceof PreconditionFailedError)) {
          this.classifyMutation(err, revision);
          throw err;
        }
        const fresh = await this.store.getTodo(srv.url);
        if (s.discardedWrite) return;
        // First: an earlier PUT whose answer was lost made this version. Delete it.
        if (this.adoptCandidate(uid, fresh)) return this.again(uid, srv.url, vacancyRetries, merges);
        s.uncertain.delete(uid);
        if (await this.host.merge(uid, srv.task, fresh)) return this.again(uid, srv.url, vacancyRetries, merges);
      }
      return;
    }

    // Blank new rows are never created; a server task without SUMMARY can still be edited.
    if (!srv && !local.title.trim()) return;
    const now = s.now();
    const update = srv && updateTodoIcs(srv.ics, srv.task, local, now);
    if (srv && update && !update.changed.length) {
      // The user may have undone an edit whose response was lost.
      if (s.uncertain.has(uid)) await this.checkWrite(uid, srv.url, false, retry, vacancyRetries, merges);
      return;
    }
    const ics = update?.ics ?? s.seeds.createIcs(uid, local, now);
    if (this.storage.storing) {
      // The payload is stored as uncertain before it is sent (a crash before the answer).
      s.inFlight.set(uid, parseTodo(ics)!.task);
      this.storage.changed(uid);
      try {
        await this.storage.stored();
      } catch (err) {
        s.inFlight.delete(uid);
        this.storage.changed(uid);
        throw err;
      }
      if (s.discardedWrite || s.readOnly) {
        s.inFlight.delete(uid);
        this.storage.changed(uid);
        if (!s.discardedWrite) s.dirty.add(uid);
        return;
      }
    }
    let result: { url: string; etag?: string };
    try {
      result = srv
        ? { url: srv.url, ...await this.store.updateTodo(srv, ics) }
        : await this.store.createTodo(s.listUrl, filename, ics);
    } catch (err) {
      if (err instanceof PreconditionFailedError && (retry || !srv)) {
        return this.checkWrite(uid, err.url, !srv, retry, vacancyRetries, merges);
      }
      this.classifyMutation(err, revision);
      if (!s.discardedWrite && errorCategory(err) === 'offline') {
        const candidates = s.uncertain.get(uid) ?? [];
        candidates.push(parseTodo(ics)!.task);
        s.uncertain.set(uid, candidates);
      }
      throw err;
    } finally {
      if (s.inFlight.delete(uid)) this.storage.changed(uid);
    }

    // A readback is a separate request. Its failure is never a lost PUT.
    s.uncertain.delete(uid);
    const task = parseTodo(ics)!.task;
    if (result.etag) {
      s.server.set(uid, { url: result.url, etag: result.etag, task, ics });
    } else {
      s.acknowledged.set(uid, { url: result.url, task });
      if ((await this.readAcknowledged(uid)) === 'merged') return this.again(uid, result.url, vacancyRetries, merges);
      return;
    }
    s.markWritten(uid);
  }

  /** Marks an error thrown by a PUT/DELETE as a refusal when it is a permanent 4xx. */
  private classifyMutation(err: unknown, revision: number) {
    if (isRefusal(err) && typeof err === 'object' && err) this.refusalErrors.set(err, revision);
  }

  private hasOpenChild(uid: string): boolean {
    return Object.values(this.state.snapshot.ui.tasks).some((t) => t.parentUid === uid && !t.completed);
  }

  /**
   * Keep the acknowledged payload across GET failures. Never reuse the pre-PUT ETag. A server copy
   * that differs from what was sent was changed after the PUT: it is merged with the sent task as
   * the base (`merged`: write the result now).
   */
  private async readAcknowledged(uid: string): Promise<'confirmed' | 'merged' | 'stop'> {
    const s = this.state;
    const sent = s.acknowledged.get(uid)!;
    const obj = await this.store.getTodo(sent.url);
    const fresh = obj && entryFrom(obj);
    s.acknowledged.delete(uid);
    if (!fresh || fresh.task.uid !== uid || !sameFields(sent.task, fresh.task)) {
      if (s.discardedWrite) {
        s.takeServer(uid, obj); // the pending edits were discarded: show what the server has
        return 'stop';
      }
      return (await this.host.merge(uid, sent.task, obj)) ? 'merged' : 'stop';
    }
    s.server.set(uid, { ...fresh, task: sent.task });
    s.markWritten(uid);
    return 'confirmed';
  }

  private async checkWrite(
    uid: string, url: string, creating: boolean, retry: boolean, vacancyRetries = 2, merges = MERGE_ROUNDS,
  ) {
    const s = this.state;
    const obj = await this.store.getTodo(url);
    if (s.discardedWrite) return;
    if (creating && !obj && !s.uncertain.has(uid)) {
      if (!s.snapshot.ui.tasks[uid]) return;
      if (!vacancyRetries) throw new PreconditionFailedError(url);
      return this.reconcile(uid, retry, vacancyRetries - 1, merges);
    }
    const fresh = obj && entryFrom(obj);
    if (creating && fresh && fresh.task.uid !== uid) {
      s.uncertain.delete(uid);
      if (!s.snapshot.ui.tasks[uid]) return;
      s.filenames.set(uid, defaultNewUid());
      if (!retry) throw new PreconditionFailedError(url);
      return this.reconcile(uid, false, vacancyRetries, merges);
    }
    if (!fresh && creating && !s.snapshot.ui.tasks[uid]) return;
    // First: is the server copy one of our writes whose answer was lost?
    if (this.adoptCandidate(uid, obj)) {
      if (retry) await this.reconcile(uid, false, undefined, merges);
      return;
    }
    // No: merge with it. The base is the server base; a create has none, so its last candidate
    // (what an earlier lost create may have put there) stands in.
    const base = creating ? s.uncertain.get(uid)?.at(-1) : s.server.get(uid)?.task;
    s.uncertain.delete(uid);
    if (await this.host.merge(uid, base, obj)) return this.again(uid, url, vacancyRetries, merges);
  }

  /** The server's copy is one of the task's writes whose answer was lost: it becomes the base. */
  private adoptCandidate(uid: string, obj: TodoObject | null): boolean {
    const s = this.state;
    const fresh = obj && entryFrom(obj);
    if (!fresh || fresh.task.uid !== uid) return false;
    const sent = s.uncertain.get(uid)?.find((task) => sameFields(task, fresh.task));
    if (!sent) return false;
    s.server.set(uid, { ...fresh, task: sent });
    s.markWritten(uid);
    s.uncertain.delete(uid);
    return true;
  }

  /** Writes again after a merge, at most `MERGE_ROUNDS` times for one write. */
  private again(uid: string, url: string, vacancyRetries: number, merges: number): Promise<void> {
    if (merges <= 0) return Promise.reject(new PreconditionFailedError(url));
    return this.reconcile(uid, true, vacancyRetries, merges - 1);
  }
}
