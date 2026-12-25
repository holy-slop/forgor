import type { BackendAdapter, BoardContents, BoardsBackend, RemoteBoard } from '../backends/types';
import { outcomeOf } from '../backends/outcome';
import { errorCategory } from '../errorText';
import type { LocalStore } from '../store/localStore';
import type { Row, TableName, Tx } from '../store/types';
import { ownerKey, type Conflict, type ConflictCenter, type Resolution } from '../sync/conflicts';
import type { SyncTarget } from '../sync/scheduler';
import { holdContent, resolveContent, reviewContent, type BoardRun, type ContentHold } from './boardHolds';
import { BOARDS, cardDirty, columnDirty, contentsOf, dropHeld, labelDirty, resolveBoard, reviewReadOnly, syncBoards } from './boards';
import { pushColumnDeletes, pushColumns, reconcileColumns } from './columns';
import { resolveTask, reviewHolds } from './holds';
import { COLLECTIONS, resolveList, syncLists } from './lists';
import { pushLabelDeletes, pushLabels, reconcileLabels } from './labels';
import { syncTasks } from './tasks';
import {
  endsPass, StorageFailure, without, type BoardSync, type ConflictRecord, type EngineContext, type HoldCheck, type Pass,
} from './types';

export interface EngineOptions {
  store: LocalStore;
  adapter: BackendAdapter;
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
 * Syncs the `LocalStore` with one backend (docs/superpowers/specs/2026-12-25-local-first-design.md,
 * "SyncEngine"). A pass runs one step per part the adapter has, in order: `lists` (the listing,
 * then the lists' own creates, field changes and deletes; `lists.ts`) and `tasks` (the listed
 * lists' tasks read and reconciled, then the moves between them (`moves.ts`), then their creates,
 * updates and deletes; `tasks.ts`) for a lists part; `boards` (the board listing, then the boards'
 * own creates, field changes, archives and deletes; `boards.ts`) and `cards` (the listed boards'
 * contents: each board read when its token moved or it has rows to send, its columns and tags
 * reconciled and pushed; `columns.ts`, `labels.ts`, `boardHolds.ts`) for a boards part. The store is the source of truth: every write here is a
 * sync-source transaction, and a request goes out only once what describes it is stored.
 *
 * Outcomes: offline and sign-in failures end the pass (reported to the scheduler); a transient
 * failure counts an attempt on its row and stalls the engine (the backoff retries), the fifth
 * refuses it; a refusal waits for the user through a conflict. Conflicts are recorded before any
 * hold is stored; a hold whose conflict is missing is released at the start of the next pass.
 */
export class SyncEngine implements SyncTarget {
  private readonly ctx: EngineContext;
  private stuck = false;
  private disposed = false;
  private attached = false;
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
      center,
      now: options.now ?? (() => new Date()),
      log: (message) => options.log?.(message),
      notice: (containerId, message) => options.onNotice?.(containerId, message),
      listRemoved: (listId) => options.onListRemoved?.(listId),
      boardRemoved: (boardId) => options.onBoardRemoved?.(boardId),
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
  private steps(): Step[] {
    const steps: Step[] = [];
    const lists = this.options.adapter.lists;
    if (lists) {
      steps.push({ name: 'lists', run: (pass) => syncLists(this.ctx, lists, pass) });
      steps.push({ name: 'tasks', run: (pass) => syncTasks(this.ctx, lists, pass) });
    }
    const boards = this.options.adapter.boards;
    if (boards) {
      steps.push({ name: 'boards', run: (pass) => syncBoards(this.ctx, boards, pass) });
      steps.push({ name: 'cards', run: (pass) => syncCards(this.ctx, boards, pass) });
    }
    return steps;
  }

  async run(options: { full: boolean; edit: boolean }, report: (step: string, error: unknown) => void): Promise<void> {
    if (this.disposed) return;
    this.stuck = false;
    const pass: Pass = { full: options.full, edit: options.edit, gone: new Set(), unheld: new Set() };
    try {
      this.releaseOrphanHolds();
    } catch (error) {
      this.ctx.log(`sync: releasing holds failed: ${errorCategory(error)}`);
    }
    for (const step of this.steps()) {
      if (this.disposed) return;
      try {
        await step.run(pass);
      } catch (error) {
        report(step.name, error);
        const outcome = outcomeOf(error);
        if (outcome === 'offline' || outcome === 'auth') break;
        if (outcome === 'transient') this.stuck = true;
      }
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
      found = check(tx);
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
    await resolveList(this.ctx, conflict, resolution);
    if (this.attached) this.syncResolvers();
  }

  private async resolveBoards(conflict: Conflict, resolution: Resolution): Promise<void> {
    await resolveBoard(this.ctx, conflict, resolution);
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
      this.ctx.center.register(ownerKey({ kind: 'board', id }), (conflict, resolution) => resolveContent(this.ctx, conflict, resolution)));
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

  /** Holds of this backend's rows whose conflict is not recorded (a crash between the two, or a drop) end. */
  private releaseOrphanHolds(): void {
    const { center, store, backendId } = this.ctx;
    if (!center.getSnapshot().loaded) return; // the conflicts aren't known yet
    const tables = store.getState().tables;
    const orphans = HELD_TABLES.flatMap((table) =>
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

/** Every part of a conflict `ConflictCenter.update` changes in place: an absent one is cleared. */
function replacementOf(conflict: ConflictRecord): Pick<Conflict, 'object' | 'fields' | 'options' | 'detail'> {
  return { object: conflict.object, fields: conflict.fields, options: conflict.options, detail: conflict.detail };
}

// -- the cards step --------------------------------------------------------------------------------

/**
 * The cards step of a pass, after the boards step: every listed board of this backend (confirmed,
 * not being archived or deleted, not gone) whose listing token differs from the one its contents
 * were read at, or that has rows to send, is read; its columns and tags are reconciled with the
 * read (`columns.ts`, `labels.ts`), the conflicts found recorded (`boardHolds.ts`), then its column
 * and tag changes pushed: creates, renames and order first, deletes last. A failed read changes
 * nothing (read again next pass); offline and sign-in failures end the pass.
 */
async function syncCards(ctx: EngineContext, backend: BoardsBackend, pass: Pass): Promise<void> {
  if (!pass.boards) return; // no listing this pass: nothing is known about the boards
  try {
    for (const [boardId, listed] of pass.boards) {
      if (!contentSynced(ctx, boardId, pass) || !dueRead(ctx, boardId, listed)) continue;
      const run = await readBoard(ctx, backend, boardId, listed);
      if (!run) continue;
      try {
        await pushContents(ctx, backend, run);
      } catch (error) {
        if (!(error instanceof StorageFailure)) throw error;
        ctx.log('sync: board changes not stored');
        ctx.stall();
      }
    }
  } finally {
    for (const [boardId] of pass.boards) if (contentSynced(ctx, boardId, pass)) await reviewContent(ctx, boardId);
    await reviewReadOnly(ctx, pass);
  }
}

/** The board's contents sync with this backend: confirmed, not being archived or deleted, not gone. */
function contentSynced(ctx: EngineContext, boardId: string, pass: Pass): boolean {
  const row = ctx.store.getState().tables.boards.get(boardId);
  const sync = row?.sync as BoardSync | undefined;
  return !!row && sync?.backend === ctx.backendId && !!sync.remote && !sync.deleted && !row.data.archived && !pass.gone.has(boardId);
}

/**
 * A board is read when its listing token differs from the one its contents were last read at (or
 * either is missing: never read, or a server without tokens), or when it has column, tag or card
 * rows to send (not held or refused: those wait for the user).
 */
function dueRead(ctx: EngineContext, boardId: string, listed: RemoteBoard): boolean {
  const tables = ctx.store.getState().tables;
  const read = (tables.boards.get(boardId)?.sync as BoardSync | undefined)?.remote?.contentToken;
  if (listed.token === undefined || read === undefined || read !== listed.token) return true;
  const contents = contentsOf(tables, boardId);
  const waiting = (row: Row<unknown>) => !!row.sync?.held || !!row.sync?.refused || (!!row.sync && row.sync.backend !== ctx.backendId);
  return contents.columns.some(([, row]) => !waiting(row) && columnDirty(row))
    || contents.labels.some(([, row]) => !waiting(row) && labelDirty(row))
    || contents.cards.some(([, row]) => !waiting(row) && cardDirty(row));
}

/**
 * Reads the board's contents and reconciles its columns and tags with them in one transaction
 * (the token it was listed at becomes its `contentToken` there), then records the holds that
 * found, each against the row as it is once its conflict is stored. Undefined: nothing to push
 * (the read failed, or the board is gone: the next listing settles it, #47).
 */
async function readBoard(ctx: EngineContext, backend: BoardsBackend, boardId: string, listed: RemoteBoard): Promise<BoardRun | undefined> {
  let contents: BoardContents | 'gone';
  try {
    contents = await backend.readContents(listed.ref);
  } catch (error) {
    const outcome = outcomeOf(error);
    ctx.log(`sync: board read failed: ${errorCategory(error)}`);
    if (endsPass(outcome)) throw error;
    if (outcome !== 'gone') ctx.stall();
    return undefined;
  }
  if (contents === 'gone') return undefined;
  const run: BoardRun = { boardId, ref: listed.ref, contents, waiting: new Set() };
  const holds: ContentHold[] = [];
  const held = new Set<string>();
  ctx.write((tx) => {
    holds.push(...reconcileColumns(ctx, tx, run, held), ...reconcileLabels(ctx, tx, run, held));
    const sync = tx.raw('boards', boardId)?.sync as BoardSync | undefined;
    if (sync?.remote && listed.token !== undefined && sync.remote.contentToken !== listed.token) {
      tx.setSync('boards', boardId, { ...sync, remote: { ...sync.remote, contentToken: listed.token } } as BoardSync);
    }
  });
  await dropHeld(ctx, held);
  for (const hold of holds) await holdContent(ctx, run, hold);
  return run;
}

/**
 * The board's column and tag changes, when its rights allow them (#48 discarded the others):
 * creates, renames and order, then the deletes (cards moving out of a column go before, Task 4).
 * A failure stops the board's push until the next pass.
 */
async function pushContents(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<void> {
  const board = ctx.store.getState().tables.boards.get(run.boardId);
  if (!board?.data.canEdit || !board.data.canManage) return;
  if (!(await pushColumns(ctx, backend, run)) || !(await pushLabels(ctx, backend, run))) return;
  if (!(await pushColumnDeletes(ctx, backend, run))) return;
  await pushLabelDeletes(ctx, backend, run);
}
