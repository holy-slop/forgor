import { makeWorkspace } from './fixtures';
import { selectBoards, selectDueCards, selectListTasks, selectLists } from '../selectors';

describe('selectors', () => {
  it('selectDueCards skips archived cards and archived boards and carries the board title', async () => {
    const { workspace, ids } = await makeWorkspace({
      boards: [
        { title: 'Open', columns: [{ title: 'Todo', cards: [
          { title: 'due', due: '2026-02-01' },
          { title: 'nodue' },
          { title: 'gone', due: '2026-02-02', archived: true },
        ] }] },
        { title: 'Old', columns: [{ title: 'Later', cards: [{ title: 'hidden', due: '2026-02-03' }] }] },
      ],
    });
    workspace.store.transact((tx) => {
      const b = tx.get('boards', ids.Old)!;
      tx.put('boards', ids.Old, { ...b.data, archived: true });
    });
    const due = selectDueCards(workspace.store.getState());
    expect(due).toEqual([
      {
        kind: 'deckCard', boardId: ids.Open, boardTitle: 'Open', cardId: ids.due, columnId: ids.Todo,
        title: 'due', due: '2026-02-01', done: null,
      },
    ]);
    expect(selectBoards(workspace.store.getState()).map((b) => b.title)).toEqual(['Open']);
  });

  it('selectDueCards gives them by board, column and place in the column, whatever was changed last', async () => {
    const due = '2026-02-01';
    const { workspace, ids } = await makeWorkspace({
      boards: [
        { title: 'Zoo', columns: [{ title: 'Z', cards: [{ title: 'z', due }] }] },
        { title: 'Art', columns: [{ title: 'Later', cards: [{ title: 'later', due }] }, { title: 'Now', cards: [{ title: 'one', due }, { title: 'two', due }] }] },
      ],
    });
    workspace.store.transact((tx) => {
      const put = (table: 'columns' | 'cards', id: string, order: number) => {
        const row = tx.raw(table, id)!;
        tx.put(table, id, { ...row.data, order } as never);
      };
      put('columns', ids.Later, 5);
      put('columns', ids.Now, 1);
      put('cards', ids.one, 7);
      put('cards', ids.two, 3);
    });
    expect(selectDueCards(workspace.store.getState()).map((c) => c.title)).toEqual(['two', 'one', 'later', 'z']);
  });

  it('selectListTasks keeps identity when only boards change', async () => {
    const { workspace } = await makeWorkspace({ lists: [{ name: 'A', tasks: [{ title: 'x' }] }] });
    const s1 = workspace.store.getState();
    const tasks = selectListTasks(s1);
    const lists = selectLists(s1);
    expect(tasks).toHaveLength(1);
    expect(lists[0]).toMatchObject({ name: 'A', readOnly: false });
    workspace.createBoard({ title: 'B', color: '#fff' });
    const s2 = workspace.store.getState();
    expect(selectListTasks(s2)).toBe(tasks);
    expect(selectLists(s2)).toBe(lists);
  });

  it('selectLists breaks ties on order and name by id', async () => {
    const { workspace } = await makeWorkspace();
    workspace.store.transact((tx) => {
      for (const id of ['z', 'a', 'm']) {
        tx.put('lists', id, { id, name: 'Same', color: '#fff', order: 0, readOnly: false });
      }
    });
    expect(selectLists(workspace.store.getState()).map((l) => l.id)).toEqual(['a', 'm', 'z']);
  });

  it('selectBoards and selectDueCards keep identity when only lists change', async () => {
    const { workspace } = await makeWorkspace({
      boards: [{ title: 'B', columns: [{ title: 'C', cards: [{ title: 'k', due: '2026-02-01' }] }] }],
    });
    const s1 = workspace.store.getState();
    const boards = selectBoards(s1);
    const due = selectDueCards(s1);
    workspace.createList({ name: 'L', color: '#fff' });
    const s2 = workspace.store.getState();
    expect(selectBoards(s2)).toBe(boards);
    expect(selectDueCards(s2)).toBe(due);
  });

  it('selectDueCards returns a new array when a dated card changes', async () => {
    const { workspace, ids } = await makeWorkspace({
      boards: [{ title: 'B', columns: [{ title: 'C', cards: [{ title: 'k', due: '2026-02-01' }] }] }],
    });
    const before = selectDueCards(workspace.store.getState());
    workspace.store.transact((tx) => {
      const row = tx.get('cards', ids.k)!;
      tx.put('cards', ids.k, { ...row.data, due: '2026-03-01' });
    });
    const after = selectDueCards(workspace.store.getState());
    expect(after).not.toBe(before);
    expect(after[0].due).toBe('2026-03-01');
  });
});
