import { createDeckClient } from '../client';

it('keeps active Deck results and maps card metadata', async () => {
  const account = { server: 'https://cloud.test', loginName: '', appPassword: '' };
  const labels = [{ id: 8, title: 'Label', color: 'FFFFFF' }];
  const card = {
    id: 4, title: 'Card', owner: { uid: 'user' }, ETag: 'v1', commentsCount: 2, lastModified: 123, labels,
  };
  const mock = jest.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json([{ id: 1, title: 'Board', labels }, { id: 2, archived: true }]))
    .mockResolvedValueOnce(Response.json([{ id: 3, title: 'Stack', cards: [card, { ...card, archived: true }] }]));
  try {
    expect(await createDeckClient(account).listBoards()).toEqual([{ id: 1, title: 'Board', color: '', archived: false, labels, canManage: true }]);
    const stacks = await createDeckClient(account).listStacks(1);
    expect(stacks[0].cards).toEqual([{
      id: 4, title: 'Card', stackId: 3, ownerUid: 'user', etag: 'v1', commentsCount: 2,
      lastModified: 123, labels, archived: false, order: 0, description: '', done: null, duedate: null,
    }]);
  } finally {
    mock.mockRestore();
  }
});

it('requests board details and distinguishes empty labels from missing labels', async () => {
  const account = { server: 'https://cloud.test', loginName: '', appPassword: '' };
  const board = { id: 1, title: 'Board' };
  const mock = jest.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json([{ ...board, labels: [] }]))
    .mockResolvedValueOnce(Response.json([board]));
  try {
    expect(await createDeckClient(account).listBoards()).toMatchObject([{ labels: [] }]);
    expect(mock.mock.calls[0][0]).toContain('/boards?details=true');
    await expect(createDeckClient(account).listBoards()).rejects.toThrow(/labels/);
  } finally {
    mock.mockRestore();
  }
});
