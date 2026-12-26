import { listColor, listSlug, type ListCollections, type TaskListInfo } from '../caldav/collections';
import { compareLists, nextOrder } from '../listOrder';
import { HttpError } from '../errors';
import { DEMO_LIST } from './sampleTasks';

export class MemoryListCollections implements ListCollections {
  private readonly lists = new Map<string, TaskListInfo>();
  /**
   * The device's network as the demo server switches it (the Demo menu's network switch, back with
   * part 5): offline, every call fails as `fetch` does.
   */
  network?: { online: boolean };
  /** Lists the listing leaves out (the demo's Hide a List: as if unshared elsewhere); they stay writable. */
  readonly hidden = new Set<string>();

  /**
   * The demo server's task lists, behind `createDemoAdapter` and the adapter and engine tests.
   * `onCreate`: a list was created (wire it to the task store's `addList`, so it learns the URL).
   * `onDelete`: a list was deleted (wire it to the task store's `removeList`: as on a real server,
   * its tasks go with it).
   */
  constructor(
    seed: readonly TaskListInfo[] = [DEMO_LIST], private readonly onCreate?: (url: string) => void, private readonly onDelete?: (url: string) => void,
  ) {
    for (const item of seed) this.lists.set(item.url, { ...item, order: item.order ?? 0 });
  }

  private reach() {
    if (this.network && !this.network.online) throw new TypeError('Network request failed');
  }

  async listTaskLists() {
    this.reach();
    return Array.from(this.lists.values(), item => ({ ...item }))
      .filter(item => !this.hidden.has(item.url))
      .sort(compareLists);
  }

  async createList(input: Parameters<ListCollections['createList']>[0], slug?: string) {
    this.reach();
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
    this.reach();
    const list = { ...this.writable(url) };
    if (patch.displayName !== undefined) list.displayName = list.serverDisplayName = patch.displayName;
    if (patch.color !== undefined) list.color = listColor(patch.color);
    if ('icon' in patch) list.icon = patch.icon || undefined;
    if (patch.order !== undefined) list.order = patch.order;
    this.lists.set(url, list);
    return { ...list };
  }

  async deleteList(url: string) {
    this.reach();
    this.writable(url);
    this.lists.delete(url);
    this.onDelete?.(url);
  }
}
