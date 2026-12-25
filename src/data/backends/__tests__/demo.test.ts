import { MemoryListCollections, createDemoStore, DEMO_LISTS } from '../../demo';
import { createDemoAdapter } from '../demo';

describe('createDemoAdapter', () => {
  it('demo adapter round-trips a list and a task through the memory servers', async () => {
    const todos = createDemoStore();
    const lists = new MemoryListCollections(DEMO_LISTS, (url) => todos.addList(url));
    const adapter = createDemoAdapter({ lists, todos });
    expect(adapter).toEqual(expect.objectContaining({ id: 'demo', label: 'Demo Server' }));
    expect(adapter.boards).toBeUndefined();
    const backend = adapter.lists!;

    const listed = await backend.listContainers();
    expect(listed.map((l) => l.fields.name).sort()).toEqual(['Groceries', 'Home', 'Reminders', 'Work']);
    expect((await backend.readContents(listed[0].ref)).length).toBeGreaterThan(0);

    const ref = backend.claimList('Errands');
    const created = await backend.createList(ref, { name: 'Errands', color: '#FF2D55', icon: 'bag' }, { attempted: false, claim: async () => {} });
    expect(created).toEqual({ ok: true, value: expect.objectContaining({ ref, fields: expect.objectContaining({ name: 'Errands', icon: 'bag' }) }) });

    const address = backend.claimTask(ref, 'errand-1');
    const task = { uid: 'errand-1', title: 'Post office', tags: [], completed: false, sortOrder: 1 };
    const put = await backend.createTask(address, task);
    if (!put.ok) throw new Error(put.outcome);
    const [read] = await backend.readContents(ref);
    expect(read.ref).toEqual(put.value.ref);
    expect(read.task).toEqual(expect.objectContaining({ uid: 'errand-1', title: 'Post office' }));

    const done = await backend.updateTask(read.ref, read.origin, read.task, { ...read.task, completed: true });
    if (!done.ok) throw new Error(done.outcome);
    expect(done.value.task.completed).toBe(true);
    expect(await backend.removeTask(done.value.ref)).toEqual({ ok: true, value: undefined });
    expect(await backend.readContents(ref)).toEqual([]);

    expect(await backend.updateList(ref, { name: 'Chores' })).toEqual({ ok: true, value: expect.objectContaining({ fields: expect.objectContaining({ name: 'Chores' }) }) });
    expect(await backend.removeList(ref)).toEqual({ ok: true, value: undefined });
    expect((await backend.listContainers()).map((l) => l.fields.name)).not.toContain('Chores');
  });
});
