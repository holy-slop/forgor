import { listColor, listSlug, type ListCollections, type TaskListInfo } from '../caldav/collections';
import { compareLists, nextOrder } from '../listOrder';
import { HttpError } from '../errors';
import { isObject } from '../sync/guards';
import { DEMO_LIST } from './sampleTasks';

/** `MemoryListCollections.snapshot`: plain JSON. */
export interface ListCollectionsState {
  lists: TaskListInfo[];
}

export class MemoryListCollections implements ListCollections {
  private readonly lists = new Map<string, TaskListInfo>();
  /**
   * The device's network as the demo server switches it (Home's Demo submenu, Go Offline /
   * Go Online): offline, every call fails as `fetch` does.
   */
  network?: { online: boolean };
  /** Lists the listing leaves out (the demo's Hide a List: as if unshared elsewhere); they stay writable. */
  readonly hidden = new Set<string>();
  /** Called after a list was created, changed or deleted (also elsewhere): the demo server saves then. */
  changed?: () => void;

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
    return this.add(input, slug);
  }

  /** Creates the list without a request (also one created elsewhere); 405 when the address is taken. */
  add(input: Parameters<ListCollections['createList']>[0], slug?: string): TaskListInfo {
    const url = 'memory://demo/' + encodeURIComponent(slug ?? listSlug(input.displayName)) + '/';
    if (this.lists.has(url)) throw new HttpError('Collection exists', 405);
    const list = { ...input, url, readOnly: false, serverDisplayName: input.displayName,
      color: input.color && listColor(input.color), icon: input.icon || undefined,
      order: input.order ?? nextOrder([...this.lists.values()]), components: ['VTODO'] };
    this.lists.set(url, list);
    this.onCreate?.(url);
    this.changed?.();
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
    this.changed?.();
    return { ...list };
  }

  /** Its objects are in the todo store: `createDemoAdapter` asks that too. */
  async holdsOther(url: string) {
    this.reach();
    if (!this.lists.has(url)) throw new HttpError('List missing', 404);
    return false;
  }

  async deleteList(url: string) {
    this.reach();
    this.writable(url);
    this.remove(url);
  }

  /** Simulates a list deleted elsewhere (read-only or not): its tasks go with it (`onDelete`). */
  remove(url: string): void {
    if (!this.lists.delete(url)) return;
    this.onDelete?.(url);
    this.changed?.();
  }

  /** The list's share changed elsewhere: read-only lists refuse changes and deletes (403). */
  setReadOnly(url: string, readOnly: boolean): void {
    const list = this.lists.get(url);
    if (!list) return;
    this.lists.set(url, { ...list, readOnly });
    this.changed?.();
  }

  /** Every list, the hidden ones too, without a request (listing order). */
  all(): TaskListInfo[] {
    return Array.from(this.lists.values(), (item) => ({ ...item })).sort(compareLists);
  }

  /** The lists as plain JSON, for `restore` (`hidden` is a fault, not the server's state). */
  snapshot(): ListCollectionsState {
    return { lists: this.all() };
  }

  /** Replaces the lists with a `snapshot`'s. Throws on a state of another shape, changing nothing. */
  restore(state: ListCollectionsState): void {
    const ok = isObject(state) && Array.isArray(state.lists) &&
      state.lists.every((l) => isObject(l) && typeof l.url === 'string' && typeof l.displayName === 'string');
    if (!ok) throw new TypeError('Not a list collections state');
    this.lists.clear();
    for (const item of state.lists) this.lists.set(item.url, { ...item });
  }
}
