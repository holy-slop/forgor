import { listColor, listSlug, type ListCollections, type TaskListInfo } from '../caldav/collections';
import { compareLists, nextOrder } from '../listOrder';
import { HttpError } from '../errors';
import { DEMO_LIST } from './sampleTasks';

export class MemoryListCollections implements ListCollections {
  private readonly lists = new Map<string, TaskListInfo>();

  /** `onCreate`: a list was created (the demo's task store learns its URL). */
  constructor(seed: readonly TaskListInfo[] = [DEMO_LIST], private readonly onCreate?: (url: string) => void) {
    for (const item of seed) this.lists.set(item.url, { ...item, order: item.order ?? 0 });
  }

  async listTaskLists() {
    return Array.from(this.lists.values(), item => ({ ...item })).sort(compareLists);
  }

  async createList(input: Parameters<ListCollections['createList']>[0], slug?: string) {
    const url = 'memory://demo/' + encodeURIComponent(slug ?? listSlug(input.displayName)) + '/';
    if (this.lists.has(url)) throw new HttpError('Collection exists', 405);
    const list = { ...input, url, readOnly: false, serverDisplayName: input.displayName,
      color: input.color && listColor(input.color), icon: input.icon || undefined,
      order: input.order ?? nextOrder([...this.lists.values()]) };
    this.lists.set(url, list);
    this.onCreate?.(url);
    return { ...list };
  }

  private writable(url: string) {
    const list = this.lists.get(url);
    if (!list) throw new HttpError('List missing', 404);
    if (list.readOnly) throw new HttpError('Read-only list', 403);
    return list;
  }

  async updateList(url: string, patch: Parameters<ListCollections['updateList']>[1]) {
    const list = { ...this.writable(url) };
    if (patch.displayName !== undefined) list.displayName = list.serverDisplayName = patch.displayName;
    if (patch.color !== undefined) list.color = listColor(patch.color);
    if ('icon' in patch) list.icon = patch.icon || undefined;
    if (patch.order !== undefined) list.order = patch.order;
    this.lists.set(url, list);
    return { ...list };
  }

  async deleteList(url: string) {
    this.writable(url);
    this.lists.delete(url);
  }
}
