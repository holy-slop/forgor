import type { ListTask } from '../queryItems';
import { foldText, searchTasks, tagIndex } from '../search';
import type { Task } from '../types';
import { mk } from './helpers';

const L1 = 'https://cloud.test/remote.php/dav/calendars/u/home/';
const L2 = 'https://cloud.test/remote.php/dav/calendars/u/work/';

const at = (listUrl: string, task: Task): ListTask => ({ listUrl, task });

describe('tags index', () => {
  it('maps each tag to its number of open tasks, case-insensitively, sorted', () => {
    const tasks = [
      at(L1, mk('a', { tags: ['Home', 'errand'] })),
      at(L2, mk('b', { tags: ['home', 'home'] })),
      at(L1, mk('c', { tags: ['Old', 'éclair'], completed: true })),
      at(L1, mk('d', { tags: ['zeta'] })),
    ];
    expect(tagIndex(tasks)).toEqual([
      { tag: 'éclair', count: 0 },
      { tag: 'errand', count: 1 },
      { tag: 'Home', count: 2 },
      { tag: 'Old', count: 0 },
      { tag: 'zeta', count: 1 },
    ]);
  });
});

describe('search', () => {
  const tasks = [
    at(L1, mk('a', { title: 'Café crème' })),
    at(L1, mk('b', { title: 'Shopping', notes: 'Buy CAFÉ beans', completed: true, completedAt: '2026-12-01T10:00:00Z' })),
    at(L2, mk('c', { title: 'Call', tags: ['Home'] })),
    at(L2, mk('d', { title: 'Docs', url: 'https://example.com/Straße' })),
    at(L2, mk('e', { title: 'Other' })),
  ];

  it('is case- and diacritic-insensitive over title and notes; open first, completed after', () => {
    const result = searchTasks(tasks, 'cafe');
    expect(result.open.map((i) => i.task.title)).toEqual(['Café crème']);
    expect(result.completed.map((i) => i.task.title)).toEqual(['Shopping']);
    expect(result.count).toBe(2);
  });

  it('matches tags and URLs; every word must match', () => {
    expect(searchTasks(tasks, 'home').open.map((i) => i.task.title)).toEqual(['Call']);
    expect(searchTasks(tasks, '#hom').open.map((i) => i.task.title)).toEqual(['Call']);
    expect(searchTasks(tasks, '#call').open).toEqual([]); // "#" searches tags only
    expect(searchTasks(tasks, 'strasse').open.map((i) => i.task.title)).toEqual(['Docs']);
    expect(searchTasks(tasks, 'cafe creme').open.map((i) => i.task.title)).toEqual(['Café crème']);
    expect(searchTasks(tasks, 'cafe other').count).toBe(0);
  });

  it('an empty query finds nothing', () => {
    expect(searchTasks(tasks, '   ')).toEqual({ open: [], completed: [], count: 0 });
  });

  it('foldText strips case and diacritics', () => {
    expect(foldText('Ærøskøbing Ćevapi ŁÓDŹ Straße')).toBe('aeroskobing cevapi lodz strasse');
  });
});
