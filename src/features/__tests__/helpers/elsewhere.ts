import type { Workspace } from '../../../data/workspace';

/** Deletes a list or board with everything in it, as a sync does. Returns what brings it back, as it was. */
export function deleteElsewhere(workspace: Workspace, id: string) {
  const { lists, tasks, boards, columns, cards, labels } = workspace.store.getState().tables;
  const inBoard = [...columns.values()].flatMap(row => row.data.boardId === id ? [row.data.id] : []);
  const rows = [
    ...[...lists].filter(([key]) => key === id).map(([key, row]) => ['lists', key, row] as const),
    ...[...tasks].filter(([, row]) => row.data.listId === id).map(([key, row]) => ['tasks', key, row] as const),
    ...[...boards].filter(([key]) => key === id).map(([key, row]) => ['boards', key, row] as const),
    ...[...columns].filter(([key]) => inBoard.includes(key)).map(([key, row]) => ['columns', key, row] as const),
    ...[...labels].filter(([, row]) => row.data.boardId === id).map(([key, row]) => ['labels', key, row] as const),
    ...[...cards].filter(([, row]) => inBoard.includes(row.data.columnId)).map(([key, row]) => ['cards', key, row] as const),
  ];
  workspace.store.transact(tx => { for (const [table, key] of [...rows].reverse()) tx.purge(table, key); }, { source: 'sync' });
  return () => workspace.store.transact(tx => {
    for (const [table, key, row] of rows) (tx.putRow as (t: string, k: string, r: unknown) => void)(table, key, row);
  }, { source: 'sync' });
}
