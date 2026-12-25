import { makeWorkspace } from './fixtures';
import { selectBoards, selectDueCards, selectListInfos, selectListTasks, selectLists } from '../selectors';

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

  it('selectListTasks keeps identity when only boards change', async () => {
    const { workspace } = await makeWorkspace({ lists: [{ name: 'A', tasks: [{ title: 'x' }] }] });
    const s1 = workspace.store.getState();
    const tasks = selectListTasks(s1);
    const lists = selectLists(s1);
    const infos = selectListInfos(s1);
    expect(tasks).toHaveLength(1);
    expect(infos[0]).toMatchObject({ displayName: 'A', readOnly: false });
    workspace.createBoard({ title: 'B', color: '#fff' });
    const s2 = workspace.store.getState();
    expect(selectListTasks(s2)).toBe(tasks);
    expect(selectLists(s2)).toBe(lists);
    expect(selectListInfos(s2)).toBe(infos);
  });
});
