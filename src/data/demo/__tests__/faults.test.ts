import { mergeText } from '../../../model';
import { errorCategory } from '../../errorText';
import { MemoryTodoStore } from '../../memoryStore';
import { MemoryDeckServer } from '../../deck/memoryServer';
import { DEMO_LIST, MemoryListCollections } from '..';
import { overlappingEdit } from '../faults';

describe('memory servers offline', () => {
  const offline = async (request: Promise<unknown>) => {
    const err = await request.then(() => undefined, (e: unknown) => e);
    expect(err).toEqual(new TypeError('Network request failed'));
    expect(errorCategory(err)).toBe('offline');
  };

  it('the CalDAV store, the lists and the Deck server throw what fetch throws', async () => {
    const network = { online: false };
    const todos = new MemoryTodoStore('memory://demo/tasks/');
    todos.network = network;
    const lists = new MemoryListCollections([DEMO_LIST]);
    lists.network = network;
    const deck = new MemoryDeckServer({ network });
    await offline(todos.listTodos('memory://demo/tasks/'));
    await offline(lists.listTaskLists());
    await offline(deck.transport({ api: 'rest', method: 'GET', path: '/boards' }));
    network.online = true;
    await expect(todos.listTodos('memory://demo/tasks/')).resolves.toEqual([]);
    await expect(lists.listTaskLists()).resolves.toHaveLength(1);
    await expect(deck.transport({ api: 'rest', method: 'GET', path: '/boards' })).resolves.toEqual([]);
  });
});

describe('overlappingEdit', () => {
  it.each([
    ['Plan trip', 'Plan summer trip', 'words'],
    ['Plan trip', 'Plan trip today', 'words'],
    ['Plan trip', 'Book', 'words'],
    ['Plan trip', 'Plan  trip', 'words'],
    ['Milk\nEggs\nBread', 'Milk\nTwo eggs\nBread', 'lines'],
    ['Milk\nEggs\nBread', 'Milk\nEggs\nBread\nButter', 'lines'],
  ] as const)('changes what %j → %j changed, so the merge asks', async (base, mine, unit) => {
    const cloud = overlappingEdit(base, mine, unit);
    expect(cloud).not.toBe(base);
    expect(mergeText(base, mine, cloud, unit).merged).toBeUndefined();
  });

  it('an unchanged text gets an edit that merges', () => {
    const cloud = overlappingEdit('Milk\nEggs', 'Milk\nEggs', 'lines');
    expect(cloud).not.toBe('Milk\nEggs');
    expect(mergeText('Milk\nEggs', 'Milk\nEggs', cloud, 'lines').merged).toBe(cloud);
  });
});
