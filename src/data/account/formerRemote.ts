import type { TaskList, TaskRecord } from '../../model';
import { normalizeServer } from '../account';
import { contentsOf } from '../engine/contentRows';
import { rowsIn } from '../engine/rows';
import { listChanged, taskDirty, without, type BoardSync, type ListSync, type TaskSync } from '../engine/types';
import type { LocalStore } from '../store/localStore';
import type { FormerRemote, Row, SyncMeta, TableName, Tables, Tx } from '../store/types';

/**
 * Rows kept on this device at sign-out remember where they were synced (`formerRemote`), so that
 * signing back in to the same account re-links them instead of pulling a second copy
 * (docs/conflicts.md #54). A different account never re-links.
 */

/**
 * A Nextcloud account's key: its server (scheme and host lowercased, no trailing slash, so the same
 * server spelled differently matches) and its login name as it is. Never logged.
 */
export const accountKey = (account: { server: string; loginName: string }): string => {
  const server = normalizeServer(account.server).replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, (origin) => origin.toLowerCase());
  return `${server}|${account.loginName}`;
};

type Synced = SyncMeta & { remote?: unknown; base?: unknown };

/**
 * The row as a device row (Keep on This iPhone at sign-out): its sync goes; with `account`, a
 * row the server had (`remote`), or may have (a create's `sent` stamp or `uncertain` payloads),
 * keeps its remote ref, base and those markers as `formerRemote`, and a list or board its move to
 * this device (`relocating`). Data and origin stay.
 */
export function keptRow<T>(row: Row<T>, account: string | undefined, data: T = row.data): Row<T> {
  const next: Row<T> = { data };
  if (row.origin !== undefined) next.origin = row.origin;
  const sync = row.sync as Synced | undefined;
  if (account !== undefined && sync && (sync.remote !== undefined || sync.sent || sync.uncertain?.length)) {
    const former: FormerRemote = { backend: sync.backend, account };
    if (sync.remote !== undefined) former.remote = sync.remote;
    if (sync.base !== undefined) former.base = sync.base;
    if (sync.sent) former.sent = sync.sent;
    if (sync.uncertain?.length) former.uncertain = sync.uncertain;
    if (sync.relocating) former.relocating = without(sync.relocating, 'failedReads'); // a count of this session's reads only
    next.formerRemote = former;
  } else if (account !== undefined && row.formerRemote) {
    next.formerRemote = row.formerRemote; // moved back to its backend, not re-linked yet (`placedKept`): still kept
  }
  return next;
}

/**
 * A list or board kept at sign-out that the user moved back to `backend` before a listing re-linked
 * it: a bare create there still carrying that backend's `formerRemote` (`store/location.ts`).
 */
export function placedKept(row: Row<unknown> | undefined, backend: string): boolean {
  const sync = row?.sync as Synced | undefined;
  if (!sync || sync.backend !== backend || sync.remote !== undefined || sync.sent || sync.deleted || sync.relocating) return false;
  return row!.formerRemote?.backend === backend;
}

/**
 * The placed list or board (`placedKept`) back as the kept device row it was, `formerRemote` and
 * all: the listing re-links it as any kept item (#54). Without `relinks` it stays a create on
 * `backend` instead, forgetting its server copy, its contents too (`unlink`): the server no
 * longer lists that copy, or it is another account's, or the copy can't take its changes.
 */
export function settlePlaced(tx: Tx, table: 'lists' | 'boards', id: string, backend: string, relinks: () => boolean, unlink: () => void): void {
  const row = tx.raw(table, id);
  if (!row) return;
  tx.putRow(table, id, { data: row.data, ...(row.origin !== undefined ? { origin: row.origin } : {}), formerRemote: row.formerRemote } as never);
  if (relinks()) return;
  unlink();
  const kept = tx.raw(table, id)!;
  tx.putRow(table, id, { data: kept.data, sync: { backend }, ...(kept.origin !== undefined ? { origin: kept.origin } : {}) } as never);
}

/** The device row's `formerRemote` when it was synced with this backend and account. */
export function formerOf(row: Row<unknown> | undefined, backend: string, account: string | undefined): FormerRemote | undefined {
  const former = row && !row.sync ? row.formerRemote : undefined;
  return account !== undefined && former?.backend === backend && former.account === account ? former : undefined;
}

/** The kept list that was synced at `href` with this backend and account. */
export function keptList(tables: Tables, backend: string, account: string | undefined, href: string): string | undefined {
  if (account === undefined) return undefined;
  for (const [id, row] of tables.lists) {
    if ((formerOf(row, backend, account)?.remote as ListSync['remote'])?.href === href) return id;
  }
  return undefined;
}

/** The kept board that was synced as board `remoteId` with this backend and account. */
export function keptBoard(tables: Tables, backend: string, account: string | undefined, remoteId: number): string | undefined {
  if (account === undefined) return undefined;
  for (const [id, row] of tables.boards) {
    if ((formerOf(row, backend, account)?.remote as BoardSync['remote'])?.id === remoteId) return id;
  }
  return undefined;
}

/**
 * A device row of a re-linked container: its `formerRemote` from this backend and account becomes
 * its sync again (the remembered remote ref and base, so it reconciles three ways, a create's
 * `sent` stamp or `uncertain` payloads, so one that may have landed is adopted, and a list's or
 * board's move to this device, so it resumes); without one (added since, or kept from another
 * account) it is a create. `formerRemote` goes either way.
 */
export function relinked<T>(row: Row<T>, backend: string, account: string): Row<T> {
  const former = formerOf(row, backend, account);
  const next: Row<T> = { data: row.data };
  if (row.origin !== undefined) next.origin = row.origin;
  if (former) {
    const sync: Synced = { backend };
    if (former.remote !== undefined) sync.remote = former.remote;
    if (former.base !== undefined) sync.base = former.base;
    if (former.sent) sync.sent = former.sent;
    if (former.uncertain) sync.uncertain = former.uncertain;
    if (former.relocating) sync.relocating = former.relocating;
    next.sync = sync;
  }
  return next;
}

/** The rows as plain device rows: their `formerRemote` goes, so they never re-link. */
function unlinkRows(tx: Tx, table: TableName, rows: Iterable<[string, Row<unknown>]>): void {
  for (const [id, row] of rows) if (!row.sync && row.formerRemote) tx.putRow(table, id, keptRow(row, undefined) as never);
}

/** The container itself re-linked: like `relinked`, without the token its contents were read at (they are read again now). */
function relinkedContainer<T>(row: Row<T>, backend: string, account: string): Row<T> {
  const next = relinked(row, backend, account);
  const sync = next.sync as Synced | undefined;
  if (sync?.remote && typeof sync.remote === 'object') {
    const { contentToken: _read, ...remote } = sync.remote as { contentToken?: string };
    sync.remote = remote;
  }
  return next;
}

function relinkRows(tx: Tx, table: TableName, rows: Iterable<[string, Row<unknown>]>, backend: string, account: string): void {
  for (const [id, row] of rows) {
    if (row.sync) continue; // a row of a backend already: not this re-link's
    tx.putRow(table, id, relinked(row, backend, account) as never);
  }
}

/**
 * #54: the kept list syncs with `backend` again at its old address: its `formerRemote` becomes its
 * sync (the remembered base; the listing then merges its fields three ways), and its reminders'
 * theirs (each merges three ways when its list is read). A reminder added since is a create.
 */
export function relinkList(tx: Tx, store: LocalStore, id: string, backend: string, account: string): void {
  const row = tx.raw('lists', id);
  if (!row || row.sync) return;
  tx.putRow('lists', id, relinkedContainer(row, backend, account));
  relinkRows(tx, 'tasks', rowsIn(store, tx.state().tables, id), backend, account);
}

/**
 * Whether the kept list can re-link to its server copy as listed: always, unless the listing says
 * read-only and the list has local changes (a field or reminder that differs from its remembered
 * base, or has none: made while signed out). Those would be refused, so it stays on the device.
 * Its order is no such change: a read-only list never sends it (#27, local wins).
 */
export function listRelinks(store: LocalStore, tables: Tables, id: string, backend: string, account: string, readOnly: boolean): boolean {
  if (!readOnly) return true;
  const list = tables.lists.get(id);
  if (!list) return false;
  const view = relinked(list, backend, account) as Row<TaskList>;
  if (listChanged(view, true)) return false;
  const href = (view.sync as ListSync | undefined)?.remote?.href;
  for (const [, task] of rowsIn(store, tables, id)) if (taskDirty(relinked(task, backend, account), href)) return false;
  return true;
}

/** The kept list stays a device list for good: it and its reminders forget their server copies. */
export function unlinkList(tx: Tx, store: LocalStore, id: string): void {
  const row = tx.raw('lists', id);
  if (!row || row.sync) return;
  unlinkRows(tx, 'tasks', rowsIn(store, tx.state().tables, id));
  unlinkRows(tx, 'lists', [[id, row]]);
}

/**
 * After a listing re-linked lists (`relinkedLists`: list href -> local id):
 * - a kept reminder of one of them that the user moved to a list not synced with this backend
 *   leaves its old list on the server: a tombstone of its server copy goes in the re-linked list,
 *   so the delete goes out under the existence rules (#15 when the cloud changed it); it stays
 *   where it is, a device row;
 * - a re-linked reminder moved in from a list the listing doesn't have (gone from the server
 *   meanwhile) is a create where it is.
 */
export function settleRelinked(
  tx: Tx, store: LocalStore, backend: string, account: string, relinkedLists: ReadonlyMap<string, string>, listed: ReadonlySet<string>,
): void {
  const tables = tx.state().tables;
  for (const [id, row] of tables.tasks) {
    const former = formerOf(row, backend, account);
    const remote = former?.remote as TaskSync['remote'];
    const home = remote && relinkedLists.get(remote.list);
    if (!former || !remote || !home || tables.lists.get(row.data.listId)?.sync?.backend === backend) continue;
    tx.putRow('tasks', id, keptRow(row, undefined));
    const base = former.base as TaskSync['base'];
    const uncertain = former.uncertain as TaskSync['uncertain'];
    let sync: TaskSync;
    if (remote.etag && base) {
      sync = { backend, remote: { list: remote.list, href: remote.href, etag: remote.etag }, base, deleted: { reason: 'user' } };
    } else if (!remote.etag && uncertain?.length) {
      // A create that may have landed at its claimed address: the delete adopts it there first.
      sync = { backend, remote: { list: remote.list, href: remote.href }, uncertain, deleted: { reason: 'user' } };
      if (base) sync.base = base;
    } else continue; // never on the server
    const tombstone = tx.newId();
    const task = base ?? row.data.task;
    tx.putRow('tasks', tombstone, { data: { id: tombstone, listId: home, task }, sync, origin: row.origin } as Row<TaskRecord>);
  }
  for (const listId of relinkedLists.values()) {
    for (const [id, row] of rowsIn(store, tx.state().tables, listId)) {
      const sync = row.sync as TaskSync | undefined;
      if (sync?.backend === backend && sync.remote && !listed.has(sync.remote.list)) tx.putRow('tasks', id, keptRow(row, undefined));
    }
  }
}

/** The kept board stays a device board for good: it and its contents forget their server copies. */
export function unlinkBoard(tx: Tx, id: string): void {
  const row = tx.raw('boards', id);
  if (!row || row.sync) return;
  // Only device rows change: a comment kept for #50 (marked with the board) has its sync.
  const contents = contentsOf(tx.state().tables, id);
  unlinkRows(tx, 'comments', contents.comments);
  unlinkRows(tx, 'cards', contents.cards);
  unlinkRows(tx, 'columns', contents.columns);
  unlinkRows(tx, 'labels', contents.labels);
  unlinkRows(tx, 'boards', [[id, row]]);
}

/**
 * #54: the kept board syncs with `backend` again as its old board: its `formerRemote` becomes its
 * sync, and its columns', tags', cards' and comments' theirs (each reconciles three ways when the
 * board is read). Rows added since are creates.
 */
export function relinkBoard(tx: Tx, id: string, backend: string, account: string): void {
  const row = tx.raw('boards', id);
  if (!row || row.sync) return;
  tx.putRow('boards', id, relinkedContainer(row, backend, account));
  // Only device rows change: a comment kept for #50 (marked with the board) has its sync.
  const contents = contentsOf(tx.state().tables, id);
  relinkRows(tx, 'columns', contents.columns, backend, account);
  relinkRows(tx, 'labels', contents.labels, backend, account);
  relinkRows(tx, 'cards', contents.cards, backend, account);
  relinkRows(tx, 'comments', contents.comments, backend, account);
}
