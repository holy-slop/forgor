import {
  effectiveParent, sameFields, sameListFields, type Card, type FieldConflict, type ListFields, type Task, type TaskList, type TaskMap, type TaskRecord,
} from '../../model';
import type { RemoteBoard, RemoteList, TaskAddress } from '../backends/types';
import { AuthError, OfflineError } from '../errors';
import type { Conflict, ConflictCenter } from '../sync/conflicts';
import type { LocalStore } from '../store/localStore';
import type { Row, SyncMeta, TableName, Tables, Tx } from '../store/types';

/**
 * A list row's sync metadata. `remote` without a `token` or a `base` is a create not confirmed yet:
 * its claimed address, `attempted` once a MKCALENDAR may have gone out there. `contentToken` is
 * the listing token the last full read of its tasks was made at (absent: never read). `base` is
 * the list as last synced. `force`: Delete Anyway was chosen (#29), so the delete goes out unchecked.
 */
export interface ListSync extends SyncMeta {
  remote?: { href: string; token?: string; contentToken?: string; attempted?: boolean };
  base?: ListFields & { readOnly: boolean };
  force?: true;
}

/**
 * A task row's sync metadata. `remote` without an `etag` is the claimed address of a create not
 * confirmed yet; `moving` the address in another list of a MOVE that may have gone out (`copy`: a
 * create there from the row's text, whose source is deleted once it landed). `uncertain`: payloads
 * of writes whose answer was lost. `folded`: fields the merge of a `moveClash` (#22) found changed
 * on both sides, decided as a merge once the move is chosen (a copy, or a `fields` conflict; the
 * row isn't sent before; `moves.ts`).
 */
export interface TaskSync extends SyncMeta {
  remote?: TaskAddress & { etag?: string; moving?: TaskAddress & { copy?: true } };
  base?: Task;
  uncertain?: Task[];
  folded?: FieldConflict[];
}

/** A task's sync as part 3 may have stored it: `seed` (an orphan's parent text) is unused now and goes at the row's next write. */
export type StoredTaskSync = TaskSync & { seed?: unknown };

/**
 * A board row's sync metadata. No `remote`: a create not confirmed yet (`sent` once its POST may
 * have gone out, decision 8). `token` is the board's listed lastModified, `contentToken` the one
 * its contents were last read at (absent: never read). `base` is the board as last synced.
 * `force`: Archive or Delete Anyway was chosen (#47), so the removal goes out unchecked.
 */
export interface BoardSync extends SyncMeta {
  remote?: { id: number; token?: string; contentToken?: string };
  base?: { title: string; color: string };
  force?: true;
}

/**
 * A column row's sync metadata: its stack id, and the column as last synced. No `remote`: a create
 * not confirmed yet (`sent` once its POST may have gone out, decision 8, with the `title` it was
 * sent with; a stamp stored before that field has none). `force`: Delete Anyway was chosen (#44),
 * so the delete goes out unchecked.
 */
export interface ColumnSync extends SyncMeta {
  sent?: NonNullable<SyncMeta['sent']> & { title?: string };
  remote?: { id: number };
  base?: { title: string; order: number };
  force?: true;
}

/** A tag row's sync metadata: its label id, and the tag as last synced. */
export interface LabelSync extends SyncMeta {
  remote?: { id: number };
  base?: { title: string; color: string };
}

/** The card fields a card row syncs (tags as local label ids). */
export type CardBase = Pick<Card, 'title' | 'description' | 'due' | 'done' | 'labelIds' | 'columnId' | 'order' | 'archived'>;

/**
 * A card row's sync metadata: its card id and the stack it was last seen in, and the card as last
 * synced (tags as local ids). No `remote`: a create not confirmed yet (`sent` once its POST may
 * have gone out, decision 8, with the `title` and the stack, `column`, it was sent with; a stamp
 * stored before those fields has neither). `force`: Delete Anyway was chosen (#40), so the delete goes out
 * unchecked. Unarchive and Apply (#39) is a base that says archived under a row that doesn't.
 * `folded`: fields the merge of a `moveClash` (#37) found changed on both sides, decided as a
 * merge once the move is chosen (a copy, or a `fields` conflict; `cardMoves.ts`).
 * `comments`: the card's comment count its comments were last listed at (absent: never listed).
 */
export interface CardSync extends SyncMeta {
  sent?: NonNullable<SyncMeta['sent']> & { title?: string; column?: number };
  remote?: { id: number; column: number; lastModified?: number };
  base?: CardBase;
  force?: true;
  folded?: FieldConflict[];
  comments?: number;
}

/**
 * A comment row's sync metadata: its comment id, and the text as last synced. No `remote`: a new
 * comment (`sent` once its POST may have gone out: never sent again on its own). `board`: the
 * local id of the board of a comment whose card left the device before it was created (its create
 * was discarded): it waits on #50, and the board's sweeps reach it through this.
 */
export interface CommentSync extends SyncMeta {
  remote?: { id: number };
  base?: { message: string };
  board?: string;
}

/** The list exists on its backend: it was listed or its create was answered. */
export function listConfirmed(sync: SyncMeta | undefined): boolean {
  const s = sync as ListSync | undefined;
  return !!s?.remote && (s.remote.token !== undefined || s.base !== undefined);
}

/** The list's synced fields as the row has them. */
export function listFields(list: TaskList): ListFields {
  const fields: ListFields = { name: list.name, color: list.color, order: list.order };
  if (list.icon !== undefined) fields.icon = list.icon;
  return fields;
}

/**
 * Something of the list itself waits to be sent: it has no confirmed remote (a row without sync in
 * the engine's hands is one to create), it is a tombstone, or a field differs from its base.
 */
export function listDirty(row: Row<TaskList>): boolean {
  const sync = row.sync as ListSync | undefined;
  if (!sync || !listConfirmed(sync) || sync.deleted || !sync.base) return true;
  return !sameListFields(listFields(row.data), sync.base);
}

/**
 * `listDirty`, except that a read-only list's order is no change: it is never sent (#27, local
 * wins). `readOnly` defaults to the list's base.
 */
export function listChanged(row: Row<TaskList>, readOnly = !!(row.sync as ListSync | undefined)?.base?.readOnly): boolean {
  const order = (row.sync as ListSync | undefined)?.base?.order;
  return listDirty(readOnly && order !== undefined ? { ...row, data: { ...row.data, order } } : row);
}

/** The server stamps creation and modification times on every write: they are no local edit. */
const unstamped = (task: Task): Task => ({ ...task, createdAt: undefined, modifiedAt: undefined });

/** The same task fields, ignoring the server's stamps. */
export function sameTask(a: Task, b: Task): boolean {
  return sameFields(unstamped(a), unstamped(b));
}

/**
 * Something of the task waits to be sent to the list at `listHref` (the href of the list its row
 * is in now): it has no etag (a create; a row without sync too), it is a tombstone, a field
 * differs from its base (stamps aside), or it is in another list than its server copy (a move).
 */
export function taskDirty(row: Row<TaskRecord>, listHref: string | undefined): boolean {
  const sync = row.sync as TaskSync | undefined;
  if (!sync?.remote?.etag || sync.deleted || !sync.base) return true;
  if (!sameTask(sync.base, row.data.task)) return true;
  return sync.remote.list !== listHref;
}

/**
 * A task row of this backend: its sync names it, or it has none (a create) and its list is one of
 * this backend's. A row without sync in a device list (one kept on this iPhone) is not.
 */
export function mine(ctx: Pick<EngineContext, 'backendId' | 'store'>, row: Row<TaskRecord>, tables: Tables = ctx.store.getState().tables): boolean {
  if (row.sync) return row.sync.backend === ctx.backendId;
  return tables.lists.get(row.data.listId)?.sync?.backend === ctx.backendId;
}

/**
 * The list still syncs with this backend at `href` (not kept on this iPhone, recreated elsewhere
 * or deleted since): checked before each request of a list's tasks, as a resolution may change it
 * while a pass runs.
 */
export function syncsAt(ctx: Pick<EngineContext, 'backendId' | 'store'>, listId: string, href: string): boolean {
  const sync = ctx.store.getState().tables.lists.get(listId)?.sync as ListSync | undefined;
  return !!sync && sync.backend === ctx.backendId && !sync.deleted && sync.remote?.href === href;
}

/** The task under `parentUid` (none: top level). */
export function withParent(task: Task, parentUid: string | undefined): Task {
  const next = { ...task, parentUid };
  if (parentUid === undefined) delete next.parentUid;
  return next;
}

/** How many parents the task has in the list (by `effectiveParent`; 0 at the top level). */
export function depthOf(tasks: TaskMap, uid: string): number {
  let depth = 0;
  const seen = new Set([uid]);
  for (let p = tasks[uid] && effectiveParent(tasks, tasks[uid]); p && !seen.has(p); p = effectiveParent(tasks, tasks[p])) {
    seen.add(p);
    depth++;
  }
  return depth;
}

/**
 * A `fields` conflict a newer cloud copy made moot: the cloud now has mine on every clashing
 * field (`now`, as the row and its base have them), and the cloud side changed since it was
 * recorded (`recorded`). The conflict went away rather than being resolved by an edit, so
 * decision 12 doesn't apply; typing the cloud's value never ends it. `same` compares two values
 * of a field (by default as JSON).
 */
export function moot(
  recorded: readonly FieldConflict[], now: readonly FieldConflict[],
  same: (field: string, a: unknown, b: unknown) => boolean = (_field, a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null),
): boolean {
  return now.length > 0 && now.every((f) => same(f.field, f.mine, f.cloud)) && now.some((f, i) => !same(f.field, f.cloud, recorded[i]?.cloud));
}

/** A transient failure that a row met this often turns into a refusal (decision 10). */
export const MAX_ATTEMPTS = 5;

/** One more transient failure on the row: the fifth makes it refused. */
export function countAttempt<S extends SyncMeta>(sync: S, message: string): S {
  const attempts = (sync.attempts ?? 0) + 1;
  return attempts >= MAX_ATTEMPTS ? { ...sync, attempts, refused: { message, attempts } } : { ...sync, attempts };
}

/** The server refused the row's change: it waits for the user (Try Again or Discard). */
export function refuse<S extends SyncMeta>(sync: S, message: string): S {
  const attempts = (sync.attempts ?? 0) + 1;
  return { ...sync, attempts, refused: { message, attempts } };
}

/** The row's sync without the given keys (absent, not undefined, so stored records stay clean). */
export function without<S extends object, K extends keyof S>(sync: S, ...keys: K[]): Omit<S, K> {
  const next = { ...sync };
  for (const key of keys) delete next[key];
  return next;
}

/** What ends a backend's pass: offline and sign-in failures (the scheduler backs off or renews). */
export function endsPass(outcome: string): outcome is 'offline' | 'auth' {
  return outcome === 'offline' || outcome === 'auth';
}

/** The error a write's offline or auth outcome ends the pass with, as the scheduler reads it. */
export function passError(outcome: 'offline' | 'auth'): Error {
  return outcome === 'auth' ? new AuthError() : new OfflineError();
}

/** The device store could not save what a request needs stored first: the step ends, to be retried. */
export class StorageFailure extends Error {
  constructor() {
    super('Changes could not be saved on this device');
    this.name = 'StorageFailure';
  }
}

/** One pass of one backend, as its steps fill it in. */
export interface Pass {
  readonly full: boolean;
  /**
   * The lists this pass listed (local id -> its listing entry), lists created in this pass
   * included. Set once the listing succeeded; later steps read and push only these lists.
   */
  listed?: Map<string, RemoteList>;
  /**
   * The boards this pass listed (local id -> its listing entry), boards created in this pass
   * included. Set once the board listing succeeded; later steps read and push only these boards.
   */
  boards?: Map<string, RemoteBoard>;
  /** Lists and boards missing from this pass's listings that are kept for their pending work (#28, #47). */
  gone: Set<string>;
  /**
   * Lists and boards whose fields conflict could not be recorded. A list sends nothing this pass
   * (neither its fields nor its tasks); a board skips only its field update (its contents, archive
   * and delete still go).
   */
  unheld: Set<string>;
  /** Cards (local ids) whose comments are read every pass while watched (an open card; `SyncEngine.watch`). */
  readonly watched: ReadonlySet<string>;
  /**
   * Lists and boards moving to the device that may move this pass (`relocate.ts`): set when the pass
   * begins, without a list that a task still moves out of then (its MOVE moves the list's token
   * after the pull, so the list moves in a later pass, pulled again).
   */
  relocations?: ReadonlySet<string>;
  /**
   * Lists and boards moving to the device whose contents this pass read in full (`relocate.ts`):
   * a list's tasks, a board's columns, tags, cards and every card's comments.
   */
  pulled?: Set<string>;
}

/** A conflict as its owner records it (the center stamps `detectedAt`). */
export type ConflictRecord = Omit<Conflict, 'detectedAt'>;

/**
 * What a hold's check found in the row as it is once the conflict is stored: `false`, the hold no
 * longer applies; `true`, it applies as recorded; a conflict, it applies as that one says now.
 */
export type HoldCheck = boolean | ConflictRecord;

/** What every step and resolver of one engine shares. */
export interface EngineContext {
  readonly store: LocalStore;
  /** The adapter's id: rows with this `sync.backend` are this engine's. */
  readonly backendId: string;
  /** The adapter's label ('Nextcloud', 'Demo Server'), for choices that name the backend (#55). */
  readonly backendLabel: string;
  /**
   * The account the adapter connects to (`'<server>|<loginName>'`, or the demo server's
   * `'demo:<instance>'`): device rows kept from it at sign-out (`formerRemote`) re-link to the
   * listed containers they came from (#54).
   * Unknown: nothing re-links.
   */
  readonly account?: string;
  readonly center: ConflictCenter;
  readonly now: () => Date;
  /** Categories only: never names, titles, URLs or raw messages. */
  log(message: string): void;
  /** A notice for the user about a list or board (by its local id). */
  notice(containerId: string, message: string): void;
  /** The list and its rows are gone from the device (its local metadata can go). */
  listRemoved(listId: string): void;
  /** The board and its rows are gone from the device (its local metadata can go). */
  boardRemoved(boardId: string): void;
  /**
   * The local ids of the lists (by href) and boards (by server id) that were deleted elsewhere while this engine
   * runs. One that comes back gets its id again: a screen may still show it.
   */
  readonly former: { lists: Map<string, string>; boards: Map<number, string> };
  /** A sync-source transaction (never wakes the scheduler's edit trigger). */
  write<T>(fn: (tx: Tx) => T): T;
  /** Resolves once everything written so far is stored; else throws `StorageFailure`. */
  stored(): Promise<void>;
  /**
   * Records the conflict, or replaces the recorded one with its id in place (object, fields,
   * options and detail: an absent one is cleared; it stays the same conflict for a resolve).
   */
  record(conflict: ConflictRecord): Promise<void>;
  /**
   * Holds a row on a conflict: records the conflict first, then in one transaction runs `check`
   * against the row as it is then (it applies what the hold changes) and sets `held`. A check that
   * finds the hold no longer applies drops the conflict (and a `held` naming it); one that returns
   * a changed conflict records that one. A conflict the row was held on before goes. False when
   * nothing is held: the conflict couldn't be stored (logged), or the check said no.
   */
  hold(table: TableName, id: string, conflict: ConflictRecord, check: (tx: Tx) => HoldCheck): Promise<boolean>;
  /** Work waits after a failure another try may get past (`SyncEngine.stalled`). */
  stall(): void;
}
