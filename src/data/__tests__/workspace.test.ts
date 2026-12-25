import { makeWorkspace } from '../store/__tests__/fixtures';

describe('Workspace', () => {
  it('makeWorkspace seeds lists, tasks, boards, columns, cards and labels', async () => {
    const { workspace, ids } = await makeWorkspace({
      lists: [{ name: 'Home', tasks: [{ title: 'milk' }] }],
      boards: [{
        title: 'Plan',
        columns: [{ title: 'Todo', cards: [{ title: 'c1' }] }],
        labels: [{ title: 'Urgent', color: 'ff0000' }],
      }],
    });
    const s = workspace.store.getState();
    expect(s.tables.lists.get(ids.Home)!.data.name).toBe('Home');
    expect(workspace.task(ids.Home, 'milk')!.title).toBe('milk');
    expect(s.tables.boards.get(ids.Plan)!.data.title).toBe('Plan');
    expect(s.tables.columns.get(ids.Todo)!.data.boardId).toBe(ids.Plan);
    expect(s.tables.cards.get(ids.c1)!.data.columnId).toBe(ids.Todo);
    expect(s.tables.labels.get(ids.Urgent)!.data.boardId).toBe(ids.Plan);
    expect(ids.Home).toBe('id1');
  });

  it('deleteList cascades to groups and preferences', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'A', tasks: [{ title: 'x' }] }, { name: 'B' }] });
    const { meta } = workspace;
    await meta.setGroups([{ id: 'g', name: 'G', listIds: [ids.A, ids.B] }]);
    await meta.setListPrefs(ids.A, { sort: 'due', showCompleted: true });
    await workspace.deleteList(ids.A);
    expect((await meta.getGroups())[0].listIds).toEqual([ids.B]);
    expect(await meta.getListPrefs(ids.A)).toBeNull();
    expect(workspace.store.getState().tables.lists.has(ids.A)).toBe(false);
    expect(workspace.store.getState().index.tasksByList.has(ids.A)).toBe(false);
  });

  it('deleteBoard removes the board and its preferences', async () => {
    const { workspace, ids } = await makeWorkspace({ boards: [{ title: 'P', columns: [{ title: 'C', cards: [{ title: 'k' }] }] }] });
    await workspace.meta.setBoardPrefs(ids.P, { view: 'columns' });
    await workspace.deleteBoard(ids.P);
    expect(await workspace.meta.getBoardPrefs(ids.P)).toBeNull();
    expect(workspace.store.getState().tables.cards.has(ids.k)).toBe(false);
  });

  it('deleteBoard leaves groups alone (they hold list ids only)', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'A' }], boards: [{ title: 'P' }] });
    const groups = [{ id: 'g', name: 'G', listIds: [ids.A, ids.P] }];
    await workspace.meta.setGroups(groups);
    await workspace.deleteBoard(ids.P);
    expect(await workspace.meta.getGroups()).toEqual(groups);
  });

  it('editTag merges into an existing label', async () => {
    const { workspace, ids } = await makeWorkspace({
      lists: [{ name: 'L', tasks: [{ title: 't', tags: ['urgent!'] }, { title: 'u', tags: ['other'] }] }],
      boards: [{
        title: 'B',
        columns: [{ title: 'C', cards: [{ title: 'both' }, { title: 'one' }, { title: 'none' }] }],
        labels: [{ title: 'Urgent', color: '111111' }, { title: 'urgent!', color: '222222' }],
      }],
    });
    workspace.store.transact((tx) => {
      for (const [card, labelIds] of [['both', [ids.Urgent, ids['urgent!']]], ['one', [ids['urgent!']]]] as const) {
        const row = tx.get('cards', ids[card])!;
        tx.put('cards', ids[card], { ...row.data, labelIds: [...labelIds] });
      }
    });
    const result = workspace.editTag('urgent!', 'Urgent');
    expect(result).toEqual({ changed: 3 });
    const s = workspace.store.getState();
    expect(s.index.labelsByBoard.get(ids.B)!.map((l) => l.title)).toEqual(['Urgent']);
    expect(s.tables.cards.get(ids.both)!.data.labelIds).toEqual([ids.Urgent]);
    expect(s.tables.cards.get(ids.one)!.data.labelIds).toEqual([ids.Urgent]);
    expect(workspace.task(ids.L, 't')!.tags).toEqual(['Urgent']);
    expect(workspace.task(ids.L, 'u')!.tags).toEqual(['other']);
  });

  it('editTag with null removes the tag from reminders and the label from boards', async () => {
    const { workspace, ids } = await makeWorkspace({
      lists: [{ name: 'L', tasks: [{ title: 't', tags: ['x', 'y'] }] }],
      boards: [{ title: 'B', columns: [{ title: 'C', cards: [{ title: 'k' }] }], labels: [{ title: 'X', color: '111111' }] }],
    });
    workspace.store.transact((tx) => {
      const row = tx.get('cards', ids.k)!;
      tx.put('cards', ids.k, { ...row.data, labelIds: [ids.X] });
    });
    expect(workspace.editTag('x', null)).toEqual({ changed: 2 });
    const s = workspace.store.getState();
    expect(s.index.labelsByBoard.get(ids.B)).toBeUndefined();
    expect(s.tables.cards.get(ids.k)!.data.labelIds).toEqual([]);
    expect(workspace.task(ids.L, 't')!.tags).toEqual(['y']);
    await workspace.persisted();
  });

  it('moveTask returns the new uid when it collides', async () => {
    const { workspace, ids } = await makeWorkspace({
      lists: [{ name: 'A', tasks: [{ title: 'same', uid: 'u' }] }, { name: 'B', tasks: [{ title: 'other', uid: 'u' }] }],
    });
    const moved = workspace.moveTask(ids.A, 'u', ids.B);
    expect(moved.uid).not.toBe('u');
    expect(workspace.task(ids.B, moved.uid)!.title).toBe('same');
    expect(workspace.task(ids.B, 'u')!.title).toBe('other');
    expect(workspace.task(ids.A, 'u')).toBeUndefined();
  });

  it('keeps one session per id until dispose', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'A' }], boards: [{ title: 'P' }] });
    expect(workspace.listSession(ids.A)).toBe(workspace.listSession(ids.A));
    expect(workspace.boardSession(ids.P)).toBe(workspace.boardSession(ids.P));
    workspace.dispose();
  });

  it('existingListSession gives the session while the list exists and never makes one for a deleted list', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'A' }, { name: 'B' }] });
    const made = jest.spyOn(workspace, 'listSession');
    const a = workspace.existingListSession(ids.A);
    expect(a).toBe(workspace.listSession(ids.A));
    await workspace.deleteList(ids.A);
    made.mockClear();
    expect(workspace.existingListSession(ids.A)).toBeUndefined();
    expect(workspace.existingListSession('missing')).toBeUndefined();
    expect(made).not.toHaveBeenCalled();
    expect(workspace.existingListSession(ids.B)?.listId).toBe(ids.B);
    workspace.dispose();
  });

  it('existingBoardSession gives the session while the board exists and never makes one for a deleted board', async () => {
    const { workspace, ids } = await makeWorkspace({ boards: [{ title: 'P' }, { title: 'Q' }] });
    const made = jest.spyOn(workspace, 'boardSession');
    // Made on first use for a board on the device, then the same one.
    const p = workspace.existingBoardSession(ids.P);
    expect(p).toBe(workspace.boardSession(ids.P));
    await workspace.deleteBoard(ids.P);
    made.mockClear();
    expect(workspace.existingBoardSession(ids.P)).toBeUndefined();
    expect(workspace.existingBoardSession('missing')).toBeUndefined();
    expect(made).not.toHaveBeenCalled();
    expect(workspace.existingBoardSession(ids.Q)?.boardId).toBe(ids.Q);
    workspace.dispose();
  });
});
