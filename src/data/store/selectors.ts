import type { Board, Card, Column, TaskList } from '../../model';
import type { ListTask } from '../../model/queryItems';
import { live } from './indexes';
import type { Row, StoreState } from './types';

/** Remembers the last result for the exact inputs it was computed from. */
function memo<Deps extends readonly unknown[], R>(compute: (...deps: Deps) => R) {
  let last: { deps: Deps; value: R } | undefined;
  return (...deps: Deps): R => {
    if (last && last.deps.every((d, i) => d === deps[i])) return last.value;
    const value = compute(...deps);
    last = { deps, value };
    return value;
  };
}

function compareById(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function liveData<T>(rows: ReadonlyMap<string, Row<T>>): T[] {
  const out: T[] = [];
  for (const row of rows.values()) if (live(row)) out.push(row.data);
  return out;
}

const lists = memo((rows: ReadonlyMap<string, Row<TaskList>>): readonly TaskList[] =>
  liveData(rows).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name) || compareById(a, b)));

/** By order, then name, then id. */
export function selectLists(state: StoreState): readonly TaskList[] {
  return lists(state.tables.lists);
}

const listTasks = memo((byList: StoreState['index']['tasksByList']): readonly ListTask[] => {
  const out: ListTask[] = [];
  for (const [listId, map] of byList) for (const task of Object.values(map)) out.push({ listId: listId, task });
  return out;
});

export function selectListTasks(state: StoreState): readonly ListTask[] {
  return listTasks(state.index.tasksByList);
}

const boards = memo((rows: ReadonlyMap<string, Row<Board>>): readonly Board[] =>
  liveData(rows).filter((b) => !b.archived).sort((a, b) => a.title.localeCompare(b.title) || compareById(a, b)));

/** Not archived, by title. */
export function selectBoards(state: StoreState): readonly Board[] {
  return boards(state.tables.boards);
}

export interface DueCard {
  kind: 'deckCard';
  boardId: string;
  boardTitle: string;
  cardId: string;
  columnId: string;
  title: string;
  due: string;
  done: string | null;
}

const dueCards = memo(
  (
    open: readonly Board[],
    columns: StoreState['tables']['columns'],
    cards: StoreState['tables']['cards'],
  ): readonly DueCard[] => {
    const titles = new Map(open.map((b) => [b.id, b.title]));
    const found: Card[] = [];
    for (const row of cards.values()) {
      const c = row.data;
      if (live(row) && !c.archived && c.due && titles.has(c.boardId)) found.push(c);
    }
    const boardAt = new Map(open.map((b, i) => [b.id, i]));
    const byPlace = (a: { order: number; id: string }, b: { order: number; id: string }) => a.order - b.order || compareById(a, b);
    const columnOf = (c: Card): Pick<Column, 'id' | 'order'> => columns.get(c.columnId)?.data ?? { id: c.columnId, order: Infinity };
    return found
      .sort((a, b) => boardAt.get(a.boardId)! - boardAt.get(b.boardId)!
        || (a.columnId === b.columnId ? 0 : byPlace(columnOf(a), columnOf(b))) || byPlace(a, b))
      .map((c) => ({
        kind: 'deckCard', boardId: c.boardId, boardTitle: titles.get(c.boardId)!, cardId: c.id, columnId: c.columnId,
        title: c.title, due: c.due!, done: c.done,
      }));
  },
);

/** Cards with a due date on open boards, not archived: by board (`selectBoards`), column and place in the column. */
export function selectDueCards(state: StoreState): readonly DueCard[] {
  return dueCards(selectBoards(state), state.tables.columns, state.tables.cards);
}
