import type { TaskRecord } from '../../model';
import { rowsIn } from '../engine/rows';
import type { BoardSync, ListSync, TaskSync } from '../engine/types';
import type { LocalStore } from '../store/localStore';
import type { FormerRemote, Row, SyncMeta, TableName, Tables, Tx } from '../store/types';

/**
 * Rows kept on this device at sign-out remember where they were synced (`formerRemote`), so that
 * signing back in to the same account re-links them instead of pulling a second copy
 * (docs/conflicts.md #54). A different account never re-links.
 */

/** A Nextcloud account's key: its server and login name. Never logged. */
export const accountKey = (account: { server: string; loginName: string }): string => `${account.server}|${account.loginName}`;

/** The demo server's account key. */
export const DEMO_ACCOUNT = 'demo';

type Synced = SyncMeta & { remote?: unknown; base?: unknown };

/**
 * The row as a device row (Keep on This iPhone at sign-out): its sync goes; with `account`, a
 * row the server had (`remote`) keeps its remote ref and base as `formerRemote`. Data and origin stay.
 */
export function keptRow<T>(row: Row<T>, account: string | undefined, data: T = row.data): Row<T> {
  const next: Row<T> = { data };
  if (row.origin !== undefined) next.origin = row.origin;
  const sync = row.sync as Synced | undefined;
  if (account !== undefined && sync?.remote !== undefined) {
    next.formerRemote = { backend: sync.backend, account, remote: sync.remote };
    if (sync.base !== undefined) next.formerRemote.base = sync.base;
  }
  return next;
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
 * its sync again (the remembered remote ref and base, so it reconciles three ways); without one
 * (added since, or kept from another account) it is a create. `formerRemote` goes either way.
 */
function relinked<T>(row: Row<T>, backend: string, account: string): Row<T> {
  const former = formerOf(row, backend, account);
  const next: Row<T> = { data: row.data };
  if (row.origin !== undefined) next.origin = row.origin;
  if (former) {
    const sync: Synced = { backend, remote: former.remote };
    if (former.base !== undefined) sync.base = former.base;
    next.sync = sync;
  }
  return next;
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
    if (!remote.etag || !base) continue;
    const tombstone = tx.newId();
    const sync: TaskSync = { backend, remote: { list: remote.list, href: remote.href, etag: remote.etag }, base, deleted: { reason: 'user' } };
    tx.putRow('tasks', tombstone, { data: { id: tombstone, listId: home, task: base }, sync, origin: row.origin } as Row<TaskRecord>);
  }
  for (const listId of relinkedLists.values()) {
    for (const [id, row] of rowsIn(store, tx.state().tables, listId)) {
      const sync = row.sync as TaskSync | undefined;
      if (sync?.backend === backend && sync.remote && !listed.has(sync.remote.list)) tx.putRow('tasks', id, keptRow(row, undefined));
    }
  }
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
  const tables = tx.state().tables;
  const cards = [...tables.cards].filter(([, card]) => card.data.boardId === id);
  const cardIds = new Set(cards.map(([cardId]) => cardId));
  relinkRows(tx, 'columns', [...tables.columns].filter(([, column]) => column.data.boardId === id), backend, account);
  relinkRows(tx, 'labels', [...tables.labels].filter(([, label]) => label.data.boardId === id), backend, account);
  relinkRows(tx, 'cards', cards, backend, account);
  relinkRows(tx, 'comments', [...tables.comments].filter(([, comment]) => cardIds.has(comment.data.cardId)), backend, account);
}
