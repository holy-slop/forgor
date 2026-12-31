import type { BackendAdapter } from '../backends/types';
import { outcomeOf } from '../backends/outcome';
import { NoAnswerError, toAppError, UnansweredError } from '../errors';
import { errorCategory } from '../errorText';
import type { LocalStore } from '../store/localStore';
import type { Row, TableName, Tx } from '../store/types';
import { ownerKey, type Conflict, type ConflictCenter, type Resolution } from '../sync/conflicts';
import type { SyncTarget } from '../sync/scheduler';
import { watchAnswers, type WatchedAdapter } from './answers';
import { resolveBoard } from './boardConflicts';
import { resolveContent } from './boardHolds';
import { syncBoards } from './boards';
import { resolveCardMove } from './cardMoves';
import { resolveCard } from './cards';
import { refuseInterrupted, resolveComment } from './comments';
import { BOARDS, COLLECTIONS } from './containers';
import { syncCards } from './contents';
import { resolveTask, reviewHolds } from './holds';
import { resolveList, syncLists } from './lists';
import { isRelocation, relocateBoards, relocateLists, resolveRelocation, settleRelocations } from './relocate';
import { syncTasks } from './tasks';
import { StorageFailure, without, type ConflictRecord, type EngineContext, type HoldCheck, type Pass } from './types';

export interface EngineOptions {
  store: LocalStore;
  adapter: BackendAdapter;
  /** The account the adapter connects to, for re-linking rows kept at sign-out (#54). */
  account?: string;
  center: ConflictCenter;
  now?: () => Date;
  /** Categories only: never names, titles, URLs or raw messages. */
  log?: (message: string) => void;
  /** A notice for the user about a list or board (by its local id). */
  onNotice?: (containerId: string, message: string) => void;
  /** The workspace forgets the list's LocalMeta. */
  onListRemoved?: (listId: string) => void;
  /** The workspace forgets the board's LocalMeta. */
  onBoardRemoved?: (boardId: string) => void;
}

/** One step of a pass: a part of the backend synced on its own (a failing step doesn't stop the next). */
interface Step {
  name: string;
  run(pass: Pass): Promise<void>;
}

/** Tables whose rows carry `held` (a conflict id). */
const HELD_TABLES: TableName[] = ['lists', 'tasks', 'boards', 'columns', 'cards', 'labels', 'comments'];

/**
 * Syncs the `LocalStore` with one backend (docs/architecture.md, "Engine and adapters"). A pass
 * runs one step per part the adapter has, in order: `lists` (the listing,
 * then the lists' own creates, field changes and deletes; `lists.ts`), `tasks` (the listed lists'
 * tasks read and reconciled, then the moves between them (`moves.ts`), then their creates, updates
 * and deletes; `tasks.ts`) and `relocateLists` (lists moving to the device; `relocate.ts`) for a lists
 * part; `boards` (the board listing, then the boards' own creates, field changes, archives and
 * deletes; `boards.ts`), `cards` (the listed boards' contents: each board read when its token moved
 * or it has rows to send, its columns, tags and cards reconciled and pushed, then its cards'
 * comments; `contents.ts`, `cards.ts`, `comments.ts`) and `relocateBoards` (boards moving to the device)
 * for a boards part. The first pass after start refuses comments whose POST a previous run left
 * out (it may have landed). The store is the source of truth:
 * every write here is a sync-source transaction, and a request goes out only once what describes
 * it is stored.
 *
 * Outcomes: offline and sign-in failures end the pass (reported to the scheduler); a transient
 * failure counts an attempt on its row and stalls the engine (the backoff retries), the fifth
 * refuses it. A request without any answer is offline until the server answered another one of the pass,
 * then transient (`answers.ts`); a refusal waits for the user through a conflict. Conflicts are recorded before any
 * hold is stored; a hold whose conflict is missing is released at the start of the next pass.
 */
export class SyncEngine implements SyncTarget {
  private readonly ctx: EngineContext;
  private stuck = false;
  private disposed = false;
  private attached = false;
  /** A pass ran since this engine started (the first one settles what a previous run left out). */
  private started = false;
  /** Watched cards (local ids) and how many watchers each has. */
  private readonly watching = new Map<string, number>();
  private readonly unregister: (() => void)[] = [];
  /** Registered `list:<id>` resolvers by list id. */
  private readonly listResolvers = new Map<string, () => void>();
  /** Registered `board:<id>` resolvers by board id. */
  private readonly boardResolvers = new Map<string, () => void>();

  constructor(private readonly options: EngineOptions) {
    const { store, adapter, center } = options;
    this.ctx = {
      store,
      backendId: adapter.id,
      backendLabel: adapter.label,
      account: options.account,
      center,
      now: options.now ?? (() => new Date()),
      log: (message) => options.log?.(message),
      notice: (containerId, message) => options.onNotice?.(containerId, message),
      listRemoved: (listId) => options.onListRemoved?.(listId),
      boardRemoved: (boardId) => options.onBoardRemoved?.(boardId),
      former: { lists: new Map(), boards: new Map() },
      write: (fn) => store.transact(fn, { source: 'sync' }),
      stored: async () => {
        if (!(await store.stored())) throw new StorageFailure();
      },
      record: (conflict) => (center.has(conflict.id) ? center.update(conflict.id, replacementOf(conflict)) : center.record(conflict)),
      hold: (table, id, conflict, check) => this.hold(table, id, conflict, check),
      stall: () => {
        this.stuck = true;
      },
    };
  }

  /** The steps of a pass, for the parts this adapter has. */
  private steps({ lists, boards }: WatchedAdapter): Step[] {
    const steps: Step[] = [];
    if (lists) {
      steps.push({ name: 'lists', run: (pass) => syncLists(this.ctx, lists, pass) });
      steps.push({ name: 'tasks', run: (pass) => syncTasks(this.ctx, lists, pass) });
      steps.push({ name: 'relocateLists', run: (pass) => relocateLists(this.ctx, lists, pass) });
    }
    if (boards) {
      steps.push({ name: 'boards', run: (pass) => syncBoards(this.ctx, boards, pass) });
      steps.push({ name: 'cards', run: (pass) => syncCards(this.ctx, boards, pass) });
      steps.push({ name: 'relocateBoards', run: (pass) => relocateBoards(this.ctx, boards, pass) });
    }
    return steps;
  }

  /** One pass. `options.edit` (a pass after user edits) is the scheduler's: a pass runs the same either way. */
  async run(options: { full: boolean; edit: boolean }, report: (step: string, error: unknown) => void): Promise<void> {
    if (this.disposed) return;
    this.stuck = false;
    const pass: Pass = { full: options.full, gone: new Set(), unheld: new Set(), watched: new Set(this.watching.keys()), pulled: new Set() };
    try {
      this.releaseOrphanHolds();
    } catch (error) {
      this.ctx.log(`sync: releasing holds failed: ${errorCategory(error)}`);
    }
    try {
      pass.relocations = await settleRelocations(this.ctx); // a list or board deleted while it was moving to the device
    } catch (error) {
      this.ctx.log(`sync: settling relocations failed: ${errorCategory(error)}`);
    }
    if (!this.started) {
      this.started = true;
      try {
        if (this.options.adapter.boards) refuseInterrupted(this.ctx); // a comment stamped by an earlier run may have been posted
      } catch (error) {
        this.ctx.log(`sync: interrupted comments not refused: ${errorCategory(error)}`);
      }
    }
    const adapter = watchAnswers(this.options.adapter);
    /** Steps that ended without an answer, before there was any: what follows shows whether the device is offline. */
    const unanswered: { name: string; error: unknown }[] = [];
    for (const step of this.steps(adapter)) {
      if (this.disposed) return;
      try {
        await step.run(pass);
      } catch (error) {
        if (toAppError(error) instanceof NoAnswerError) {
          unanswered.push({ name: step.name, error });
          continue;
        }
        report(step.name, error);
        const outcome = outcomeOf(error);
        if (outcome === 'offline' || outcome === 'auth') break;
        if (outcome === 'transient') this.stuck = true;
      }
    }
    for (const { name, error } of unanswered) {
      if (adapter.answered()) this.stuck = true;
      report(name, adapter.answered() ? new UnansweredError() : error);
    }
    if (this.disposed) return;
    await reviewHolds(this.ctx); // held rows' live "mine" (decision 12), also after an offline pass
    if (this.attached) this.syncResolvers();
  }

  /** `EngineContext.hold`: the conflict recorded first, then the hold checked and set in one transaction. */
  private async hold(table: TableName, id: string, conflict: ConflictRecord, check: (tx: Tx) => HoldCheck): Promise<boolean> {
    const { center } = this.ctx;
    try {
      await this.ctx.record(conflict);
    } catch (error) {
      this.ctx.log(`sync: conflict not stored: ${errorCategory(error)}`);
      return false;
    }
    let found: HoldCheck = false;
    let before: string | undefined;
    this.ctx.write((tx) => {
      before = tx.raw(table, id)?.sync?.held;
      // Never a hold on a conflict dropped since it was recorded (a pass's sweep, `reviewOwners`).
      found = center.has(conflict.id) ? check(tx) : false;
      const row = tx.raw(table, id);
      if (!row) return;
      if (found === false) {
        if (row.sync?.held === conflict.id) tx.setSync(table, id, without(row.sync, 'held'));
        return;
      }
      const sync = row.sync ?? { backend: this.ctx.backendId };
      if (sync.held !== conflict.id) tx.setSync(table, id, { ...sync, held: conflict.id });
    });
    const outcome = found as HoldCheck;
    const settle = async (step: () => Promise<void>) => {
      try {
        await step();
      } catch (error) {
        this.ctx.log(`sync: conflict not stored: ${errorCategory(error)}`);
      }
    };
    if (outcome === false) {
      await settle(() => center.drop(conflict.id));
      return false;
    }
    // Each on its own: a changed conflict that can't be stored again still lets the old one go.
    if (typeof outcome === 'object') await settle(() => this.ctx.record(outcome));
    const previous = before as string | undefined;
    if (previous && previous !== conflict.id) await settle(() => center.drop(previous));
    return true;
  }

  stalled(): boolean {
    return this.stuck;
  }

  /** The card's comments are read every pass until the returned function is called (an open card). */
  watch(cardId: string): () => void {
    this.watching.set(cardId, (this.watching.get(cardId) ?? 0) + 1);
    let watching = true;
    return () => {
      if (!watching) return;
      watching = false;
      const count = (this.watching.get(cardId) ?? 1) - 1;
      if (count > 0) this.watching.set(cardId, count);
      else this.watching.delete(cardId);
    };
  }

  /**
   * Registers this engine's resolvers: 'collections' and every `list:<id>` of its backend; with a
   * boards part, 'boards' and every `board:<id>`.
   */
  attach(): () => void {
    if (!this.attached) {
      this.attached = true;
      this.unregister.push(this.ctx.center.register(ownerKey(COLLECTIONS), (conflict, resolution) => this.resolveCollections(conflict, resolution)));
      if (this.options.adapter.boards) {
        this.unregister.push(this.ctx.center.register(ownerKey(BOARDS), (conflict, resolution) => this.resolveBoards(conflict, resolution)));
      }
      this.syncResolvers();
    }
    return () => this.detach();
  }

  dispose(): void {
    this.disposed = true;
    this.detach();
  }

  private detach(): void {
    this.attached = false;
    for (const off of this.unregister.splice(0)) off();
    for (const resolvers of [this.listResolvers, this.boardResolvers]) {
      for (const off of resolvers.values()) off();
      resolvers.clear();
    }
  }

  private async resolveCollections(conflict: Conflict, resolution: Resolution): Promise<void> {
    if (isRelocation(conflict)) await resolveRelocation(this.ctx, 'lists', conflict, resolution);
    else await resolveList(this.ctx, conflict, resolution);
    if (this.attached) this.syncResolvers();
  }

  private async resolveBoards(conflict: Conflict, resolution: Resolution): Promise<void> {
    if (isRelocation(conflict)) await resolveRelocation(this.ctx, 'boards', conflict, resolution);
    else await resolveBoard(this.ctx, conflict, resolution);
    if (this.attached) this.syncResolvers();
  }

  /**
   * One `list:<id>` resolver per list of this backend and, with a boards part, one `board:<id>`
   * per board: new ones get one, removed ones lose theirs.
   */
  private syncResolvers(): void {
    const { tables } = this.ctx.store.getState();
    this.syncOwners(this.listResolvers, tables.lists, (id) =>
      this.ctx.center.register(ownerKey({ kind: 'list', id }), (conflict, resolution) => resolveTask(this.ctx, conflict, resolution)));
    if (!this.options.adapter.boards) return;
    this.syncOwners(this.boardResolvers, tables.boards, (id) =>
      this.ctx.center.register(ownerKey({ kind: 'board', id }), (conflict, resolution) => resolveContents(this.ctx, conflict, resolution)));
  }

  private syncOwners(resolvers: Map<string, () => void>, rows: ReadonlyMap<string, Row<unknown>>, register: (id: string) => () => void): void {
    const ids = new Set<string>();
    for (const [id, row] of rows) if (row.sync?.backend === this.ctx.backendId) ids.add(id);
    for (const [id, off] of resolvers) {
      if (ids.has(id)) continue;
      off();
      resolvers.delete(id);
    }
    for (const id of ids) if (!resolvers.has(id)) resolvers.set(id, register(id));
  }

  /**
   * Holds of this backend's rows whose conflict is not recorded (a crash between the two, or a
   * drop) end: in the tables of the parts the adapter has (lists and tasks, boards and their contents).
   */
  private releaseOrphanHolds(): void {
    const { center, store, backendId } = this.ctx;
    if (!center.getSnapshot().loaded) return; // the conflicts aren't known yet
    const tables = store.getState().tables;
    const { lists, boards } = this.options.adapter;
    const parts = HELD_TABLES.filter((table) => (table === 'lists' || table === 'tasks' ? !!lists : !!boards));
    const orphans = parts.flatMap((table) =>
      [...tables[table]].filter(([, row]) => row.sync?.backend === backendId && row.sync.held && !center.has(row.sync.held)).map(([id]) => ({ table, id })),
    );
    if (!orphans.length) return;
    this.ctx.write((tx) => {
      for (const { table, id } of orphans) {
        const sync = tx.raw(table, id)?.sync;
        if (sync?.held && !center.has(sync.held)) tx.setSync(table, id, without(sync, 'held'));
      }
    });
  }
}

/** A `board:<id>` conflict's resolver: a card's move (#37, #41), a card's other cases, a comment's, or a column's or tag's. */
function resolveContents(ctx: EngineContext, conflict: Conflict, resolution: Resolution): Promise<void> {
  if (conflict.object.type === 'comment') return resolveComment(ctx, conflict, resolution);
  if (conflict.object.type !== 'card') return resolveContent(ctx, conflict, resolution);
  const move = conflict.kind === 'moveClash' || conflict.kind === 'containerGone';
  return move ? resolveCardMove(ctx, conflict, resolution) : resolveCard(ctx, conflict, resolution);
}

/** Every part of a conflict `ConflictCenter.update` changes in place: an absent one is cleared. */
function replacementOf(conflict: ConflictRecord): Pick<Conflict, 'object' | 'fields' | 'options' | 'detail'> {
  return { object: conflict.object, fields: conflict.fields, options: conflict.options, detail: conflict.detail };
}
