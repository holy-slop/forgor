import type { TableName } from './types';

/**
 * Where the `LocalStore` keeps a row in the device's records: one record per row, keyed
 * `<table>/<id>`. Simulate Cloud Edits reads the rows through these too, so the layout is written
 * down once. Persisted: the format never changes.
 */

/** The record key of a row: `<table>/<id>` (with an empty id: the table's prefix). */
export const rowKey = (table: TableName, id: string): string => `${table}/${id}`;

/** A row's table and id from its record key (`rowKey`'s inverse). */
export function parseRowKey(key: string): { table: TableName; id: string } {
  const slash = key.indexOf('/');
  return { table: key.slice(0, slash) as TableName, id: key.slice(slash + 1) };
}
