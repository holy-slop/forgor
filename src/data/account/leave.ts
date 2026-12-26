import { sameColor, type Board, type Card, type Column, type Comment, type Label, type TaskList } from '../../model';
import { cardDirty, columnDirty, commentDirty, draftKeys, labelDirty } from '../engine/boards';
import { rowsIn } from '../engine/rows';
import { listDirty, taskDirty, type BoardSync, type CommentSync, type ListSync } from '../engine/types';
import type { LocalStore } from '../store/localStore';
import type { Row, TableName, Tables, Tx } from '../store/types';
import { ownerKey, type Conflict } from '../sync/conflicts';
import { keptRow } from './formerRemote';

/**
 * Signing out of a backend (or disconnecting the demo server), once nothing syncs it any more:
 * its lists and boards are removed from the device or kept as device items (`formerRemote`).
 */

/** What signing out of the backend affects, for the warning: its lists and boards, and their unsent changes. */
export interface Pending {
  lists: number;
  boards: number;
  unsent: number;
}

/** A board's columns, tags, cards and comments (tombstones included; comments waiting on #50 too). */
function boardContents(tables: Tables, boardId: string): [TableName, [string, Row<unknown>][]][] {
  const cards = [...tables.cards].filter(([, row]) => row.data.boardId === boardId);
  const cardIds = new Set(cards.map(([id]) => id));
  return [
    ['columns', [...tables.columns].filter(([, row]) => row.data.boardId === boardId)],
    ['labels', [...tables.labels].filter(([, row]) => row.data.boardId === boardId)],
    ['cards', cards],
    ['comments', [...tables.comments].filter(([, row]) => cardIds.has(row.data.cardId) || (row.sync as CommentSync | undefined)?.board === boardId)],
  ];
}

const ofBackend = <T>(rows: ReadonlyMap<string, Row<T>>, backend: string) => [...rows].filter(([, row]) => row.sync?.backend === backend);

/**
 * A list or board on its way to this device (`relocating`; moved back after its delete was sent
 * too): the user chose This iPhone for it, or its server copy may be gone, so signing out never
 * removes it. It stays on the device whatever the choice, and isn't counted.
 */
const moving = (row: Row<unknown>) => !!row.sync?.relocating && !row.sync.deleted;

/** The board's title or colour differs from its base, or the server doesn't have it as it is here yet. */
function boardDirty(row: Row<Board>): boolean {
  const sync = row.sync as BoardSync | undefined;
  if (!sync?.remote || !sync.base || sync.deleted) return true;
  return row.data.title !== sync.base.title || !sameColor(row.data.color, sync.base.color);
}

/**
 * The backend's lists and boards on the device (deleted ones aside) and every change of theirs not
 * sent yet: the lists' and boards' own, their reminders', columns', tags', cards' and comments',
 * and card drafts with text not saved. A list or board deleted here counts as one change. Lists
 * and boards on their way to this device don't count: signing out keeps them (`moving`).
 */
export function pendingOf(store: LocalStore, backend: string): Pending {
  const tables = store.getState().tables;
  const pending: Pending = { lists: 0, boards: 0, unsent: 0 };
  for (const [id, row] of ofBackend(tables.lists, backend)) {
    if (moving(row)) continue;
    if (row.sync!.deleted) {
      pending.unsent++;
      continue;
    }
    pending.lists++;
    if (listDirty(row as Row<TaskList>)) pending.unsent++;
    const href = (row.sync as ListSync).remote?.href;
    for (const [, task] of rowsIn(store, tables, id)) if (taskDirty(task, href)) pending.unsent++;
  }
  for (const [id, row] of ofBackend(tables.boards, backend)) {
    if (moving(row)) continue;
    if (row.sync!.deleted) {
      pending.unsent++;
      continue;
    }
    pending.boards++;
    if (boardDirty(row)) pending.unsent++;
    for (const [table, rows] of boardContents(tables, id)) {
      for (const [rowId, content] of rows) {
        if (dirty(table, content)) pending.unsent++;
        if (table !== 'cards') continue;
        for (const key of draftKeys(rowId)) {
          const draft = tables.drafts.get(key)?.data;
          if (draft?.text.trim() && draft.text !== draft.original) pending.unsent++;
        }
      }
    }
  }
  return pending;
}

function dirty(table: TableName, row: Row<unknown>): boolean {
  switch (table) {
    case 'columns': return columnDirty(row as Row<Column>);
    case 'labels': return labelDirty(row as Row<Label>);
    case 'cards': return cardDirty(row as Row<Card>);
    case 'comments': return (row.data as Comment).mine !== false && commentDirty(row as Row<Comment>);
    default: return false;
  }
}

/** The backend's list and board ids, tombstones included. */
export function containersOf(tables: Tables, backend: string): { lists: string[]; boards: string[] } {
  return { lists: ofBackend(tables.lists, backend).map(([id]) => id), boards: ofBackend(tables.boards, backend).map(([id]) => id) };
}

/**
 * Keep on This iPhone, for every list and board of the backend: each becomes a device item with
 * every local change (a list writable, a board unarchived and manageable, as Keep on This iPhone
 * makes them), and each row the server had moves its sync to `formerRemote` (for `account`), so
 * signing back in to the same account re-links it (#54). Unsent deletes are done: tombstones go,
 * and a list or board deleted here goes with its contents. Rows of the backend in device lists or
 * boards (on their way there) become device rows the same way. A list or board on its way to
 * this device keeps its move in `formerRemote`, so re-linking resumes it. Returns the list and
 * board ids that went (deleted here).
 */
export function keepAll(tx: Tx, store: LocalStore, backend: string, account: string): { lists: string[]; boards: string[] } {
  return leaveAll(tx, store, backend, account);
}

/**
 * Remove from This iPhone, for every list and board of the backend: they go with their contents
 * and their cards' drafts. Rows of the backend in device lists or boards stay there as device
 * rows. A list or board on its way to this device stays too, as a device item (as its move would
 * end, without the server delete): the user chose This iPhone for it. Returns the removed list
 * and board ids.
 */
export function removeAll(tx: Tx, store: LocalStore, backend: string): { lists: string[]; boards: string[] } {
  return leaveAll(tx, store, backend, undefined, true);
}

function leaveAll(tx: Tx, store: LocalStore, backend: string, account: string | undefined, remove = false): { lists: string[]; boards: string[] } {
  const tables = tx.state().tables;
  const gone = { lists: [] as string[], boards: [] as string[] };
  const done = new Set<string>();
  /** The row goes (with its container, or a tombstone), or stays as a device row. */
  const settle = (table: TableName, id: string, row: Row<unknown>, goes: boolean, data?: unknown) => {
    done.add(`${table}/${id}`);
    if (goes || row.sync?.deleted) tx.purge(table, id);
    else tx.putRow(table, id, keptRow(row, account, data) as never);
  };
  for (const [id, row] of ofBackend(tables.lists, backend)) {
    const goes = (remove && !moving(row)) || !!row.sync!.deleted;
    if (goes) gone.lists.push(id);
    for (const [taskId, task] of rowsIn(store, tables, id)) settle('tasks', taskId, task, goes);
    settle('lists', id, row, goes, { ...row.data, readOnly: false });
  }
  for (const [id, row] of ofBackend(tables.boards, backend)) {
    const goes = (remove && !moving(row)) || !!row.sync!.deleted;
    if (goes) gone.boards.push(id);
    // Cards before comments: a comment whose card went has nowhere to show, and goes too.
    for (const [table, rows] of boardContents(tables, id)) {
      for (const [rowId, content] of rows) {
        if (table === 'cards' && goes) for (const key of draftKeys(rowId)) if (tables.drafts.has(key)) tx.purge('drafts', key);
        const orphan = table === 'comments' && !tx.raw('cards', (content.data as Comment).cardId);
        settle(table, rowId, content, goes || orphan);
      }
    }
    settle('boards', id, row, goes, { ...row.data, archived: false, canEdit: true, canManage: true });
  }
  // The backend's rows elsewhere (on their way to a device list or board): device rows now, a delete done.
  for (const table of ['tasks', 'columns', 'labels', 'cards', 'comments'] as const) {
    for (const [id, row] of ofBackend(tables[table] as ReadonlyMap<string, Row<unknown>>, backend)) {
      if (!done.has(`${table}/${id}`)) settle(table, id, row, false);
    }
  }
  return gone;
}

/** The conflicts of these lists and boards: their own and their contents'. */
export function conflictsOf(conflicts: readonly Conflict[], containers: { lists: readonly string[]; boards: readonly string[] }): string[] {
  const lists = new Set(containers.lists);
  const boards = new Set(containers.boards);
  const owners = new Set([...containers.lists.map((id) => ownerKey({ kind: 'list', id })), ...containers.boards.map((id) => ownerKey({ kind: 'board', id }))]);
  return conflicts.filter((c) => owners.has(ownerKey(c.owner))
    || (c.owner.kind === 'collections' && lists.has(c.object.key))
    || (c.owner.kind === 'boards' && boards.has(c.object.key))).map((c) => c.id);
}
