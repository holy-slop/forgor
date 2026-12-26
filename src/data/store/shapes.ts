import type { TableName } from './types';

type Data = Record<string, unknown>;

const isString = (value: unknown): value is string => typeof value === 'string';
const strings = (data: Data, ...fields: string[]) => fields.every((field) => isString(data[field]));

/**
 * What a saved row's `data` needs before the store may load it: the fields the indexes, the
 * selectors and the screens read without checking. A row that fails is treated like an unreadable
 * record (skipped, reported, never overwritten).
 */
const SHAPES: { [K in TableName]: (data: Data) => boolean } = {
  lists: (d) => strings(d, 'id', 'name'),
  tasks: (d) => {
    const task = d.task as Data | null | undefined;
    return strings(d, 'listId') && typeof task === 'object' && task !== null && isString(task.uid);
  },
  boards: (d) => strings(d, 'id', 'title'),
  columns: (d) => strings(d, 'id', 'boardId'),
  cards: (d) => strings(d, 'id', 'boardId', 'columnId') && Array.isArray(d.labelIds),
  labels: (d) => strings(d, 'id', 'boardId', 'title'),
  comments: (d) => strings(d, 'id', 'cardId'),
  drafts: (d) => strings(d, 'key', 'text'),
};

/** The row's owner, which must be on the device for the row to load (else it would be an orphan). */
const PARENTS: Partial<Record<TableName, { table: TableName; field: string }>> = {
  tasks: { table: 'lists', field: 'listId' },
  columns: { table: 'boards', field: 'boardId' },
  cards: { table: 'boards', field: 'boardId' },
  labels: { table: 'boards', field: 'boardId' },
};

/** `data` has what its table needs. */
export function hasShape(table: TableName, data: unknown): boolean {
  return typeof data === 'object' && data !== null && !Array.isArray(data) && SHAPES[table](data as Data);
}

/**
 * The table and id of the row this one belongs to, if its table has an owner. A comment belongs to
 * its card, or (its card left the device before it was created, `sync.board`) to the board it
 * waits on for #50.
 */
export function parentOf(table: TableName, data: unknown, sync?: unknown): { table: TableName; id: string } | undefined {
  if (table === 'comments') {
    const board = (sync as { board?: unknown } | undefined)?.board;
    return isString(board) ? { table: 'boards', id: board } : { table: 'cards', id: (data as Data).cardId as string };
  }
  const parent = PARENTS[table];
  return parent && { table: parent.table, id: (data as Data)[parent.field] as string };
}
