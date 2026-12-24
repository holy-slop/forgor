import { CollectionController, type CollectionTasksHost, type ListWork } from '../collections';
import type { TaskListInfo, TaskListsApi } from '../caldav';
import { compareLists } from '../listOrder';
import { HttpError } from '../errors';
import { ConflictCenter, conflictId } from '../sync/conflicts';
import { MemorySyncStore } from '../sync/store';
import type { Timers } from '../sync/writeBehind';

/**
 * C4: task lists themselves offline (docs/architecture.md, "Architecture and data flow",
 * docs/conflicts.md #26–#31). Collection fields merge three-way against the last discovery, creates
 * and deletes are queued, and the list-level conflicts (`containerGone`, `containerDeleteChanged`,
 * `readOnly`) are recorded in the `ConflictCenter` with the `collections` owner.
 */

const HOME = 'memory://test/';
const WORK = `${HOME}work/`;
const SHOP = `${HOME}shop/`;
const OWNER = { kind: 'collections' } as const;

const settle = async (turns = 30) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

function info(url: string, displayName: string, extra: Partial<TaskListInfo> = {}): TaskListInfo {
  return { url, displayName, serverDisplayName: displayName, readOnly: false, color: '#FF9500', order: 1, ...extra };
}

/** A calendar home in memory: every request is logged; `offline` fails before the request is sent. */
class FakeLists implements TaskListsApi {
  readonly lists = new Map<string, TaskListInfo>();
  readonly calls: string[] = [];
  offline = false;
  /** The next MKCALENDAR is made, but its answer is lost. */
  loseCreateAnswer = false;
  refuse?: { method: string; status: number };

  constructor(seed: TaskListInfo[] = []) {
    for (const l of seed) this.lists.set(l.url, { ...l });
  }

  private request(method: string, url = '') {
    if (this.offline) throw new TypeError('Network request failed');
    this.calls.push(url ? `${method} ${url}` : method);
    if (this.refuse?.method === method) {
      const { status } = this.refuse;
      this.refuse = undefined;
      throw new HttpError(`${method} refused`, status);
    }
  }

  async listTaskLists() {
    this.request('PROPFIND');
    return [...this.lists.values()].map((l) => ({ ...l })).sort(compareLists);
  }

  async createList(input: Pick<TaskListInfo, 'displayName' | 'color' | 'icon' | 'order'>, slug?: string) {
    const url = HOME + encodeURIComponent(slug ?? 'random') + '/';
    this.request('MKCALENDAR', url);
    if (this.lists.has(url)) throw new HttpError('exists', 405);
    const list = info(url, input.displayName, { color: input.color, icon: input.icon, order: input.order });
    this.lists.set(url, list);
    if (this.loseCreateAnswer) {
      this.loseCreateAnswer = false;
      throw new TypeError('Network request failed');
    }
    return { ...list };
  }

  async updateList(url: string, patch: Partial<Pick<TaskListInfo, 'displayName' | 'color' | 'icon' | 'order'>>) {
    this.request('PROPPATCH', url);
    const list = this.lists.get(url);
    if (!list) throw new HttpError('missing', 404);
    const next = { ...list, ...patch };
    if ('icon' in patch && !patch.icon) delete next.icon;
    if (patch.displayName !== undefined) next.serverDisplayName = patch.displayName;
    this.lists.set(url, next);
    return { ...next };
  }

  async deleteList(url: string) {
    this.request('DELETE', url);
    if (!this.lists.delete(url)) throw new HttpError('missing', 404);
  }

  /** A change made by another client. */
  edit(url: string, patch: Partial<TaskListInfo>) {
    this.lists.set(url, { ...this.lists.get(url)!, ...patch });
  }
}

interface Setup {
  api?: FakeLists;
  records?: MemorySyncStore;
  conflicts?: ConflictCenter;
  work?: Record<string, Partial<ListWork>>;
  cloudChanged?: boolean;
  timers?: Timers;
  onRemap?: (from: string, to: string) => void | Promise<void>;
}

/** Timers run by hand: `fire()` runs every timer set so far. */
function manualTimers() {
  const due: (() => void)[] = [];
  const timers: Timers = {
    set(fn) {
      due.push(fn);
      return () => {
        const i = due.indexOf(fn);
        if (i >= 0) due.splice(i, 1);
      };
    },
  };
  return { timers, fire: () => due.splice(0).forEach((fn) => fn()) };
}

function setup({ api = new FakeLists([info(WORK, 'Work', { order: 1 }), info(SHOP, 'Shop', { order: 2 })]), records = new MemorySyncStore(),
  conflicts = new ConflictCenter(new MemorySyncStore()), work = {}, cloudChanged = false, timers, onRemap }: Setup = {}) {
  const remaps: [string, string][] = [];
  const host = {
    work: jest.fn((url: string): ListWork => ({ pending: 0, texts: [], refused: 0, unreadable: 0, ...work[url] })),
    forget: jest.fn(),
    discard: jest.fn(),
    retry: jest.fn(),
    recreate: jest.fn(),
    cloudChanged: jest.fn(async () => cloudChanged),
    blocked: jest.fn((_url: string) => false),
  } satisfies CollectionTasksHost;
  const errors: unknown[] = [];
  const logs: string[] = [];
  const controller = new CollectionController({
    api, records, conflicts, tasks: host, timers,
    onRemap: (from, to) => {
      remaps.push([from, to]);
      return onRemap?.(from, to);
    },
    onError: (err) => errors.push(err),
    log: (message) => logs.push(message),
  });
  const discover = async () => controller.applyDiscovery(await api.listTaskLists());
  const conflict = (url: string, kind: Parameters<typeof conflictId>[2]) =>
    conflicts.getSnapshot().conflicts.find((c) => c.id === conflictId(OWNER, url, kind));
  return { api, records, conflicts, controller, host, remaps, errors, logs, discover, conflict, work };
}

/** A controller that ran discovery once. */
async function ready(options: Setup = {}) {
  const s = setup(options);
  await s.controller.hydrate();
  await s.discover();
  await settle();
  s.api.calls.length = 0;
  return s;
}

const names = (c: CollectionController) => c.getSnapshot().lists.map((l) => l.displayName);

describe('local view', () => {
  it('shows discovered lists with local fields over them; pending counts unsent work', async () => {
    const { controller } = await ready();
    expect(names(controller)).toEqual(['Work', 'Shop']);
    controller.update(SHOP, { displayName: 'Groceries', order: 0 });
    expect(names(controller)).toEqual(['Groceries', 'Work']);
    expect(controller.getSnapshot().pending).toBe(1);
  });
});

describe('create', () => {
  it('picks the slug locally, shows the list at once, and sends MKCALENDAR when flushed', async () => {
    const { api, controller } = await ready();
    const url = controller.create({ displayName: 'Trip Ideas', color: '#34C759', icon: 'star' });
    expect(url).toMatch(/^memory:\/\/test\/trip-ideas-[a-z0-9]+\/$/);
    expect(controller.exists(url)).toBe(false);
    expect(controller.getSnapshot().lists.find((l) => l.url === url)).toMatchObject({
      displayName: 'Trip Ideas', color: '#34C759', icon: 'star', order: 3, readOnly: false,
    });
    expect(controller.getSnapshot().pending).toBe(1);
    await controller.flush();
    expect(api.calls).toEqual([`MKCALENDAR ${url}`, `PROPPATCH ${url}`]); // the icon goes on its own
    expect(api.lists.get(url)).toMatchObject({ displayName: 'Trip Ideas', color: '#34C759', icon: 'star', order: 3 });
    expect(controller.exists(url)).toBe(true);
    expect(controller.getSnapshot().pending).toBe(0);
  });

  it('offline create, restart, flush: MKCALENDAR once', async () => {
    const first = await ready();
    first.api.offline = true;
    const url = first.controller.create({ displayName: 'Offline', color: '#34C759' });
    await first.controller.flush();
    expect(first.controller.getSnapshot().pending).toBe(1);
    expect(first.api.calls).toEqual([]);
    await settle();

    first.api.offline = false;
    const second = setup({ api: first.api, records: first.records });
    await second.controller.hydrate();
    expect(second.controller.getSnapshot().lists.map((l) => l.url)).toContain(url);
    expect(second.controller.exists(url)).toBe(false);
    await second.controller.flush();
    await second.controller.flush();
    expect(first.api.calls.filter((c) => c.startsWith('MKCALENDAR'))).toEqual([`MKCALENDAR ${url}`]);
    expect(second.controller.exists(url)).toBe(true);
  });

  it('a lost MKCALENDAR answer is adopted on the retry (no second list)', async () => {
    const { api, controller, remaps } = await ready();
    api.loseCreateAnswer = true;
    const url = controller.create({ displayName: 'Lost', color: '#34C759' });
    await controller.flush();
    expect(controller.exists(url)).toBe(false);
    await controller.flush();
    expect(controller.exists(url)).toBe(true);
    expect([...api.lists.keys()].filter((u) => u.includes('lost'))).toEqual([url]);
    expect(remaps).toEqual([]);
  });

  it('a taken slug (409) gets a new slug and the list URL is remapped', async () => {
    const { api, controller, remaps, records } = await ready();
    const url = controller.create({ displayName: 'Clash', color: '#34C759' });
    api.lists.set(url, info(url, 'Someone else')); // created meanwhile by another client
    api.refuse = { method: 'MKCALENDAR', status: 409 };
    await controller.flush();
    expect(remaps).toHaveLength(1);
    const [from, to] = remaps[0];
    expect(from).toBe(url);
    expect(to).toMatch(/^memory:\/\/test\/clash-[a-z0-9]+\/$/);
    expect(to).not.toBe(url);
    expect(api.lists.get(to)).toMatchObject({ displayName: 'Clash' });
    expect(controller.exists(to)).toBe(true);
    const urls = controller.getSnapshot().lists.map((l) => l.url);
    expect(urls).toContain(to);
    expect(urls).not.toContain(url); // the other client's list shows after the next discovery
    await settle();
    expect(await records.get(`coll/${encodeURIComponent(url)}`)).toBeUndefined();
    expect(await records.get(`coll/${encodeURIComponent(to)}`)).toBeDefined();
  });

  it('once the other client\'s list at the taken URL is discovered, that URL means that list again', async () => {
    const { api, controller, remaps, discover } = await ready();
    const url = controller.create({ displayName: 'Clash', color: '#34C759' });
    api.lists.set(url, info(url, 'Someone else'));
    api.refuse = { method: 'MKCALENDAR', status: 409 };
    await controller.flush();
    const to = remaps[0][1];
    expect(controller.current(url)).toBe(to); // until discovery shows a list there
    await discover();
    expect(controller.current(url)).toBe(url);
    expect(controller.name(url)).toBe('Someone else');
    expect(controller.exists(url)).toBe(true);
    controller.update(url, { displayName: 'Theirs, renamed' });
    await controller.flush();
    expect(api.lists.get(url)!.displayName).toBe('Theirs, renamed');
    expect(api.lists.get(to)!.displayName).toBe('Clash');
  });

  it('a delete waits while the host blocks it (queued moves leave the list first), then goes out', async () => {
    const { api, controller, host } = await ready();
    let blocked = true;
    host.blocked.mockImplementation((url) => blocked && url === WORK);
    controller.remove(WORK);
    expect(controller.deleting(WORK)).toBe(true);
    await controller.flush();
    expect(api.lists.has(WORK)).toBe(true);
    expect(controller.has(WORK)).toBe(true);
    blocked = false;
    await controller.flush();
    expect(api.lists.has(WORK)).toBe(false);
    expect(controller.deleting(WORK)).toBe(false);
  });

  it('keep(url) cancels a queued delete: the list shows again and nothing is sent', async () => {
    const { api, controller, host } = await ready();
    host.blocked.mockImplementation(() => true);
    controller.remove(WORK);
    expect(controller.getSnapshot().lists.map((l) => l.url)).not.toContain(WORK);
    controller.keep(WORK);
    expect(controller.deleting(WORK)).toBe(false);
    expect(controller.getSnapshot().lists.map((l) => l.url)).toContain(WORK);
    host.blocked.mockImplementation(() => false);
    await controller.flush();
    expect(api.lists.has(WORK)).toBe(true);
  });

  it('forgotten(url): a list forgotten here, unless a list is known there again', async () => {
    const { api, controller, discover } = await ready();
    expect(controller.forgotten(WORK)).toBe(false);
    controller.remove(WORK);
    await controller.flush();
    expect(controller.forgotten(WORK)).toBe(true);
    api.lists.set(WORK, info(WORK, 'Work again'));
    await discover();
    expect(controller.forgotten(WORK)).toBe(false);
  });

  it('after a taken slug, discovery never adopts the other list at the first URL', async () => {
    const { api, controller, remaps, discover } = await ready();
    const url = controller.create({ displayName: 'Clash', color: '#34C759' });
    api.lists.set(url, info(url, 'Someone else')); // created meanwhile by another client
    const create = api.createList.bind(api);
    jest.spyOn(api, 'createList')
      .mockRejectedValueOnce(new HttpError('exists', 405))
      .mockRejectedValueOnce(new HttpError('busy', 503))
      .mockImplementation(create);
    await controller.flush();
    expect(remaps).toEqual([]);
    await discover();
    expect(remaps).toEqual([]);
    expect(controller.exists(url)).toBe(false);
    expect(api.lists.get(url)!.displayName).toBe('Someone else');
    await controller.flush();
    expect(remaps).toHaveLength(1);
    expect(api.lists.get(remaps[0][1])).toMatchObject({ displayName: 'Clash' });
    expect(api.lists.get(url)!.displayName).toBe('Someone else');
  });

  it('a lost answer at a new slug is adopted by discovery (and remapped)', async () => {
    const { api, controller, remaps, discover } = await ready();
    const url = controller.create({ displayName: 'Clash', color: '#34C759' });
    api.lists.set(url, info(url, 'Someone else'));
    api.refuse = { method: 'MKCALENDAR', status: 409 };
    api.loseCreateAnswer = false;
    const create = api.createList.bind(api);
    jest.spyOn(api, 'createList').mockImplementationOnce(create).mockImplementationOnce(async (input, slug) => {
      await create(input, slug);
      throw new TypeError('Network request failed'); // made, answer lost
    });
    await controller.flush();
    expect(remaps).toEqual([]);
    await discover();
    await settle();
    expect(remaps).toHaveLength(1);
    const to = remaps[0][1];
    expect(controller.exists(url)).toBe(true);
    expect(controller.current(url)).toBe(to);
    expect(controller.getSnapshot().lists.filter((l) => l.displayName === 'Clash').map((l) => l.url)).toEqual([to]);
    expect([...api.lists.values()].filter((l) => l.displayName === 'Clash')).toHaveLength(1);
  });

  it('the old URL has no server copy until the remap has moved its tasks', async () => {
    let existed: boolean | undefined;
    const box: { controller?: CollectionController } = {};
    const s = await ready({ onRemap: (from) => { existed = box.controller!.exists(from); } });
    box.controller = s.controller;
    const url = s.controller.create({ displayName: 'Clash', color: '#34C759' });
    s.api.refuse = { method: 'MKCALENDAR', status: 409 };
    await s.controller.flush();
    expect(s.remaps).toHaveLength(1);
    expect(existed).toBe(false);
    expect(s.controller.exists(url)).toBe(true); // afterwards it leads to the new URL
  });

  it.each([403, 507])('a refused create (%s) is held: read-only, not sent again, a readOnly conflict with Try Again and Discard', async (status) => {
    const { api, controller, conflict, conflicts } = await ready();
    api.refuse = { method: 'MKCALENDAR', status };
    const url = controller.create({ displayName: 'Refused', color: '#34C759' });
    await controller.flush();
    await controller.flush();
    expect(api.calls.filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(1);
    expect(controller.getSnapshot().lists.find((l) => l.url === url)).toMatchObject({ displayName: 'Refused', readOnly: true });
    expect(controller.exists(url)).toBe(false);
    expect(controller.failure(url)).toMatchObject({ status });
    await settle();
    expect(conflict(url, 'readOnly')).toMatchObject({
      object: { type: 'list', key: url, title: 'Refused' },
      options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }],
      detail: { texts: ['Refused'], reason: 'createRefused' },
    });

    await conflicts.resolve(conflictId(OWNER, url, 'readOnly'), { kind: 'option', option: 'retry' });
    await controller.flush();
    expect(api.calls.filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(2);
    expect(controller.exists(url)).toBe(true);
    expect(controller.getSnapshot().lists.find((l) => l.url === url)?.readOnly).toBe(false);
    await settle();
    expect(conflict(url, 'readOnly')).toBeUndefined();
  });

  it('Discard on a refused create forgets the list and its tasks', async () => {
    const { api, controller, conflicts, host } = await ready();
    api.refuse = { method: 'MKCALENDAR', status: 403 };
    const url = controller.create({ displayName: 'Refused', color: '#34C759' });
    await controller.flush();
    await settle();
    await conflicts.resolve(conflictId(OWNER, url, 'readOnly'), { kind: 'option', option: 'discard' });
    expect(host.forget).toHaveBeenCalledWith(url);
    expect(controller.getSnapshot().lists.map((l) => l.url)).not.toContain(url);
    expect(controller.getSnapshot().pending).toBe(0);
  });

  it('retry(url) sends a held create again (the sheet\'s Try Again)', async () => {
    const { api, controller } = await ready();
    api.refuse = { method: 'MKCALENDAR', status: 403 };
    const url = controller.create({ displayName: 'Refused', color: '#34C759' });
    await controller.flush();
    controller.retry(url);
    expect(controller.failure(url)).toBeUndefined();
    await controller.flush();
    expect(controller.exists(url)).toBe(true);
  });

  it('a transient create failure (503) is not held: the next flush sends it again', async () => {
    const { api, controller } = await ready();
    api.refuse = { method: 'MKCALENDAR', status: 503 };
    const url = controller.create({ displayName: 'Later', color: '#34C759' });
    await controller.flush();
    expect(controller.failure(url)).toBeUndefined();
    expect(controller.getSnapshot().lists.find((l) => l.url === url)?.readOnly).toBe(false);
    await controller.flush();
    expect(api.calls.filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(2);
    expect(controller.exists(url)).toBe(true);
  });

  it('a failure another try may get past stalls the work (the sync backoff retries); a refusal or success does not', async () => {
    const { api, controller } = await ready();
    expect(controller.stalled()).toBe(false);
    api.refuse = { method: 'MKCALENDAR', status: 503 };
    const url = controller.create({ displayName: 'Later', color: '#34C759' });
    await controller.flush();
    expect(controller.stalled()).toBe(true);
    await controller.flush();
    expect(controller.exists(url)).toBe(true);
    expect(controller.stalled()).toBe(false);
    // A refused patch waits for the user, not for another try.
    api.refuse = { method: 'PROPPATCH', status: 403 };
    controller.update(WORK, { displayName: 'Job' });
    await controller.flush();
    expect(controller.stalled()).toBe(false);
    // Offline: the same as any transient failure.
    api.offline = true;
    controller.update(SHOP, { displayName: 'Store' });
    await controller.flush();
    expect(controller.stalled()).toBe(true);
  });

  it('#31: created here and in the cloud with the same name: both kept', async () => {
    const { api, controller, discover } = await ready();
    const mine = controller.create({ displayName: 'Groceries', color: '#34C759' });
    api.lists.set(`${HOME}groceries-cloud/`, info(`${HOME}groceries-cloud/`, 'Groceries', { order: 3 }));
    await controller.flush();
    await discover();
    const groceries = controller.getSnapshot().lists.filter((l) => l.displayName === 'Groceries');
    expect(groceries.map((l) => l.url).sort()).toEqual([`${HOME}groceries-cloud/`, mine].sort());
  });

  it('removing a list never sent drops it without a request and forgets its tasks', async () => {
    const { api, controller, host } = await ready();
    api.offline = true;
    const url = controller.create({ displayName: 'Oops', color: '#34C759' });
    controller.remove(url);
    api.offline = false;
    await controller.flush();
    expect(api.calls).toEqual([]);
    expect(controller.getSnapshot().pending).toBe(0);
    expect(host.forget).toHaveBeenCalledWith(url);
  });
});

describe('fields', () => {
  it('#26: renamed on both sides → a fields conflict; the name is held until resolved', async () => {
    const { api, controller, conflict, conflicts, discover } = await ready();
    api.offline = true;
    controller.update(WORK, { displayName: 'Job' });
    await controller.flush();
    api.offline = false;
    api.edit(WORK, { displayName: 'Office' });
    await discover();
    await settle();
    expect(conflict(WORK, 'fields')).toMatchObject({
      object: { type: 'list', key: WORK, title: 'Job' },
      kind: 'fields',
      fields: [{ field: 'displayName', label: 'Name', type: 'scalar', base: 'Work', mine: 'Job', cloud: 'Office' }],
    });
    await controller.flush();
    expect(api.calls.filter((c) => c.startsWith('PROPPATCH'))).toEqual([]);
    expect(api.lists.get(WORK)!.displayName).toBe('Office');

    // A later local edit updates "mine".
    controller.update(WORK, { displayName: 'Day Job' });
    await settle();
    expect(conflict(WORK, 'fields')!.fields![0].mine).toBe('Day Job');

    await conflicts.resolve(conflictId(OWNER, WORK, 'fields'), { kind: 'fields', choices: { displayName: 'mine' } });
    await controller.flush();
    expect(api.lists.get(WORK)!.displayName).toBe('Day Job');
    expect(conflict(WORK, 'fields')).toBeUndefined();
    expect(controller.getSnapshot().pending).toBe(0);
  });

  it('#26: resolving with the cloud value drops the local name', async () => {
    const { api, controller, conflicts, discover } = await ready();
    controller.update(WORK, { displayName: 'Job' });
    api.edit(WORK, { displayName: 'Office' });
    await discover();
    await settle();
    await conflicts.resolve(conflictId(OWNER, WORK, 'fields'), { kind: 'fields', choices: { displayName: 'cloud' } });
    await controller.flush();
    expect(names(controller)).toContain('Office');
    expect(api.calls.filter((c) => c.startsWith('PROPPATCH'))).toEqual([]);
    expect(controller.getSnapshot().pending).toBe(0);
  });

  it('#26: recoloured in the cloud, renamed here → merged without asking', async () => {
    const { api, controller, conflict, discover } = await ready();
    controller.update(WORK, { displayName: 'Job' });
    api.edit(WORK, { color: '#AF52DE' });
    await discover();
    await settle();
    expect(conflict(WORK, 'fields')).toBeUndefined();
    expect(controller.getSnapshot().lists.find((l) => l.url === WORK)).toMatchObject({ displayName: 'Job', color: '#AF52DE' });
    await controller.flush();
    expect(api.lists.get(WORK)).toMatchObject({ displayName: 'Job', color: '#AF52DE' });
  });

  it('#26: the same new value on both sides is no conflict and nothing is sent', async () => {
    const { api, controller, conflict, discover } = await ready();
    controller.update(WORK, { color: '#AF52DE' });
    api.edit(WORK, { color: '#af52de' });
    await discover();
    await controller.flush();
    expect(conflict(WORK, 'fields')).toBeUndefined();
    expect(api.calls.filter((c) => c.startsWith('PROPPATCH'))).toEqual([]);
  });

  it('#27: list order changed on both sides: local wins, no conflict', async () => {
    const { api, controller, conflict, discover } = await ready();
    controller.update(SHOP, { order: 0 });
    api.edit(SHOP, { order: 9 });
    await discover();
    await settle();
    expect(conflict(SHOP, 'fields')).toBeUndefined();
    expect(names(controller)).toEqual(['Shop', 'Work']);
    await controller.flush();
    expect(api.lists.get(SHOP)!.order).toBe(0);
  });

  it('a refused patch reverts the field and reports the failure', async () => {
    const { api, controller } = await ready();
    api.refuse = { method: 'PROPPATCH', status: 403 };
    controller.update(WORK, { displayName: 'Job' });
    await controller.flush();
    expect(names(controller)).toContain('Work');
    expect(controller.failure(WORK)).toMatchObject({ status: 403 });
    expect(controller.getSnapshot().pending).toBe(0);
  });

  it.each(['PROPPATCH', 'DELETE'])('507 on %s is passing trouble: the change waits, no failure', async (method) => {
    const { api, controller } = await ready();
    api.refuse = { method, status: 507 };
    if (method === 'PROPPATCH') controller.update(WORK, { displayName: 'Job' });
    else controller.remove(WORK);
    await controller.flush();
    expect(controller.failure(WORK)).toBeUndefined();
    expect(controller.getSnapshot().pending).toBe(1);
    await controller.flush();
    if (method === 'PROPPATCH') expect(api.lists.get(WORK)!.displayName).toBe('Job');
    else expect(api.lists.has(WORK)).toBe(false);
  });

  it('a refused icon (dead property) is dropped quietly', async () => {
    const { api, controller } = await ready();
    controller.update(WORK, { icon: 'star' });
    api.refuse = { method: 'PROPPATCH', status: 403 };
    await controller.flush();
    expect(controller.failure(WORK)).toBeUndefined();
    expect(controller.getSnapshot().pending).toBe(0);
  });
});

describe('gone, deleted and read-only lists', () => {
  it('#28: deleted in the cloud with pending work → containerGone; Discard forgets the list', async () => {
    const work = { [WORK]: { pending: 2, texts: ['Buy milk', 'Call Bob'] } };
    const { api, controller, conflict, conflicts, host, discover } = await ready({ work });
    api.lists.delete(WORK);
    await discover();
    await settle();
    expect(conflict(WORK, 'containerGone')).toMatchObject({
      object: { type: 'list', key: WORK, title: 'Work' },
      options: [{ id: 'recreate' }, { id: 'discard' }],
      detail: { texts: ['Buy milk', 'Call Bob'] },
    });
    expect(names(controller)).toEqual(['Shop']);
    expect(host.forget).not.toHaveBeenCalled();
    await conflicts.resolve(conflictId(OWNER, WORK, 'containerGone'), { kind: 'option', option: 'discard' });
    expect(host.forget).toHaveBeenCalledWith(WORK);
    expect(conflict(WORK, 'containerGone')).toBeUndefined();
  });

  it('#28: Recreate List makes it again at its URL and its tasks go as creates', async () => {
    const work = { [WORK]: { pending: 1, texts: ['Buy milk'] } };
    const { api, controller, conflicts, host, discover } = await ready({ work });
    api.lists.delete(WORK);
    await discover();
    await settle();
    api.offline = true;
    await conflicts.resolve(conflictId(OWNER, WORK, 'containerGone'), { kind: 'option', option: 'recreate' });
    await controller.flush();
    expect(host.recreate).toHaveBeenCalledWith(WORK);
    expect(names(controller)).toEqual(['Work', 'Shop']);
    expect(controller.exists(WORK)).toBe(false);
    api.offline = false;
    await controller.flush();
    expect(api.calls).toContain(`MKCALENDAR ${WORK}`);
    expect(api.lists.get(WORK)).toMatchObject({ displayName: 'Work', color: '#FF9500' });
    expect(controller.exists(WORK)).toBe(true);
  });

  it('#28: deleted in the cloud without pending work → forgotten without asking', async () => {
    const { api, controller, conflicts, host, discover } = await ready();
    api.lists.delete(WORK);
    await discover();
    await settle();
    expect(host.forget).toHaveBeenCalledWith(WORK);
    expect(conflicts.getSnapshot().conflicts).toEqual([]);
    expect(names(controller)).toEqual(['Shop']);
  });

  it('#29: deleted here while the cloud changed its tasks → containerDeleteChanged', async () => {
    const { api, controller, conflict, conflicts, host } = await ready({ cloudChanged: true });
    controller.remove(WORK);
    expect(names(controller)).toEqual(['Shop']);
    await controller.flush();
    await settle();
    expect(host.cloudChanged).toHaveBeenCalledWith(WORK, expect.objectContaining({ url: WORK }));
    expect(api.calls.filter((c) => c.startsWith('DELETE'))).toEqual([]);
    expect(conflict(WORK, 'containerDeleteChanged')).toMatchObject({
      options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep List' }],
    });
    await controller.flush();
    expect(api.calls.filter((c) => c.startsWith('DELETE'))).toEqual([]);

    await conflicts.resolve(conflictId(OWNER, WORK, 'containerDeleteChanged'), { kind: 'option', option: 'delete' });
    await controller.flush();
    expect(api.calls.filter((c) => c.startsWith('DELETE'))).toEqual([`DELETE ${WORK}`]);
    expect(host.forget).toHaveBeenCalledWith(WORK);
    expect(controller.getSnapshot().pending).toBe(0);
  });

  it('#29: Keep List brings it back', async () => {
    const { api, controller, conflicts } = await ready({ cloudChanged: true });
    controller.remove(WORK);
    await controller.flush();
    await settle();
    await conflicts.resolve(conflictId(OWNER, WORK, 'containerDeleteChanged'), { kind: 'option', option: 'keep' });
    await controller.flush();
    expect(names(controller)).toEqual(['Work', 'Shop']);
    expect(api.lists.has(WORK)).toBe(true);
    expect(controller.getSnapshot().pending).toBe(0);
  });

  it('a delete without cloud changes goes out and forgets the list', async () => {
    const { api, controller, host } = await ready();
    controller.remove(WORK);
    await controller.flush();
    expect(api.calls).toEqual(['PROPFIND', `DELETE ${WORK}`]);
    expect(host.forget).toHaveBeenCalledWith(WORK);
  });

  it('a queued delete keeps the ctag its tasks were loaded at: unchanged, no task check is needed', async () => {
    const api = new FakeLists([info(WORK, 'Work', { ctag: 'c1' }), info(SHOP, 'Shop', { order: 2 })]);
    const { controller, host, discover } = await ready({ api, cloudChanged: true });
    controller.noteLoaded(WORK, 'c1');
    controller.remove(WORK);
    controller.noteLoaded(WORK, 'c2'); // a read finishing after the delete was queued: ignored
    api.offline = true;
    await controller.flush();
    api.offline = false;
    await discover();
    await controller.flush();
    expect(host.cloudChanged).not.toHaveBeenCalled();
    expect(api.lists.has(WORK)).toBe(false);
  });

  it('a queued delete whose list changed in the cloud since asks the tasks, even after a discovery', async () => {
    const api = new FakeLists([info(WORK, 'Work', { ctag: 'c1' }), info(SHOP, 'Shop', { order: 2 })]);
    const { controller, host, discover, conflict } = await ready({ api, cloudChanged: true });
    controller.noteLoaded(WORK, 'c1');
    controller.remove(WORK);
    api.offline = true;
    await controller.flush();
    api.offline = false;
    api.edit(WORK, { ctag: 'c2' });
    await discover(); // the base it was deleted against stays
    await controller.flush();
    expect(host.cloudChanged).toHaveBeenCalledTimes(1);
    await settle();
    expect(conflict(WORK, 'containerDeleteChanged')).toBeDefined();
    expect(api.lists.has(WORK)).toBe(true);
  });

  it.each([['never loaded', undefined], ['last read incomplete', 'c1']])(
    'a discovery ctag whose tasks were not loaded (%s) still asks the tasks', async (_case, loaded) => {
      const api = new FakeLists([info(WORK, 'Work', { ctag: 'c1' }), info(SHOP, 'Shop', { order: 2 })]);
      const { controller, host } = await ready({ api, cloudChanged: false });
      if (loaded) controller.noteLoaded(WORK, loaded);
      controller.noteLoaded(WORK, undefined); // the read at the discovered ctag failed (or none ran)
      controller.remove(WORK);
      await controller.flush();
      expect(host.cloudChanged).toHaveBeenCalledTimes(1);
      expect(api.lists.has(WORK)).toBe(false);
    });

  it('the loaded ctag survives a restart', async () => {
    const api = new FakeLists([info(WORK, 'Work', { ctag: 'c1' }), info(SHOP, 'Shop', { order: 2 })]);
    const first = await ready({ api, cloudChanged: true });
    first.controller.noteLoaded(WORK, 'c1');
    first.controller.remove(WORK);
    await settle();
    const second = setup({ api, records: first.records, cloudChanged: true });
    await second.controller.hydrate();
    await second.controller.flush();
    expect(second.host.cloudChanged).not.toHaveBeenCalled();
    expect(api.lists.has(WORK)).toBe(false);
  });

  it('a failing forget is logged, not left unhandled', async () => {
    const { controller, host, logs } = await ready();
    host.forget.mockRejectedValue(new Error('disk'));
    const url = controller.create({ displayName: 'Never sent', color: '#34C759' });
    controller.remove(url);
    await settle();
    expect(logs).toContain('forgetting a list failed: error');
  });

  it('a refused delete brings the list back and reports the failure', async () => {
    const { api, controller } = await ready();
    api.refuse = { method: 'DELETE', status: 403 };
    controller.remove(WORK);
    await controller.flush();
    expect(names(controller)).toEqual(['Work', 'Shop']);
    expect(controller.failure(WORK)).toMatchObject({ status: 403 });
  });

  it('#30: a list that became read-only with pending work → readOnly with Discard; writable again drops it', async () => {
    const work = { [WORK]: { pending: 1, texts: ['Buy milk'] } };
    const { api, controller, conflict, conflicts, host, discover } = await ready({ work });
    api.edit(WORK, { readOnly: true });
    await discover();
    await settle();
    expect(conflict(WORK, 'readOnly')).toMatchObject({
      options: [{ id: 'discard' }], detail: { texts: ['Buy milk'], reason: 'becameReadOnly' },
    });
    expect(controller.getSnapshot().lists.find((l) => l.url === WORK)!.readOnly).toBe(true);

    api.edit(WORK, { readOnly: false });
    await discover();
    await settle();
    expect(conflict(WORK, 'readOnly')).toBeUndefined();

    api.edit(WORK, { readOnly: true });
    await discover();
    await settle();
    await conflicts.resolve(conflictId(OWNER, WORK, 'readOnly'), { kind: 'option', option: 'discard' });
    expect(host.discard).toHaveBeenCalledWith(WORK);
  });

  it('refused task writes and unreadable records are offered as readOnly too (Try Again, Discard)', async () => {
    const work: Record<string, Partial<ListWork>> = {};
    const { controller, conflict, conflicts, host } = await ready({ work });
    work[WORK] = { pending: 1, refused: 1, texts: ['Buy milk'] };
    work[SHOP] = { pending: 1, unreadable: 1 };
    controller.review(WORK);
    controller.review(SHOP);
    await settle();
    expect(conflict(WORK, 'readOnly')!.options!.map((o) => o.id)).toEqual(['retry', 'discard']);
    expect(conflict(SHOP, 'readOnly')!.options!.map((o) => o.id)).toEqual(['discard']);
    // Each says why, for the editor's copy.
    expect(conflict(WORK, 'readOnly')!.detail?.reason).toBe('refused');
    expect(conflict(SHOP, 'readOnly')!.detail?.reason).toBe('unreadable');
    await conflicts.resolve(conflictId(OWNER, WORK, 'readOnly'), { kind: 'option', option: 'retry' });
    expect(host.retry).toHaveBeenCalledWith(WORK);
    work[WORK] = {};
    controller.review(WORK);
    await settle();
    expect(conflict(WORK, 'readOnly')).toBeUndefined();
  });
});

describe('failures and persistence', () => {
  it('offline: flush resolves with the work kept and reports the failure', async () => {
    const { api, controller, errors } = await ready();
    api.offline = true;
    controller.update(WORK, { displayName: 'Job' });
    await controller.flush();
    expect(controller.getSnapshot().pending).toBe(1);
    expect(errors).toHaveLength(1);
    expect(controller.failure(WORK)).toBeUndefined(); // offline is waiting, not failing
  });

  it('a failing store never hangs flush; the work is sent once it is stored', async () => {
    const records = new MemorySyncStore();
    const clock = manualTimers();
    const { api, controller } = await ready({ records, timers: clock.timers });
    const batch = jest.spyOn(records, 'batch').mockRejectedValue(new Error('disk full'));
    controller.update(WORK, { displayName: 'Job' });
    await controller.flush();
    expect(api.calls).toEqual([]);
    expect(controller.getSnapshot().error).toBe("Changes couldn't be saved on this device.");
    batch.mockRestore();
    await settle();
    clock.fire(); // the write-behind retry
    await settle();
    await controller.flush();
    expect(api.lists.get(WORK)!.displayName).toBe('Job');
    expect(controller.getSnapshot().error).toBeUndefined();
  });

  it('a discovery that changes nothing writes nothing', async () => {
    const { controller, records, discover } = await ready();
    controller.update(WORK, { displayName: 'Job' });
    await settle();
    const batch = jest.spyOn(records, 'batch');
    await discover();
    await settle();
    expect(batch).not.toHaveBeenCalled();
  });

  it('pending edits and held conflicts survive a restart', async () => {
    const first = await ready();
    first.controller.update(WORK, { displayName: 'Job' });
    first.api.edit(WORK, { displayName: 'Office' });
    await first.discover();
    first.controller.update(SHOP, { color: '#34C759' });
    await settle();

    const second = setup({ api: first.api, records: first.records, conflicts: first.conflicts });
    await second.controller.hydrate();
    expect(names(second.controller)).toEqual(['Job', 'Shop']);
    expect(second.controller.getSnapshot().pending).toBe(2);
    await second.controller.flush();
    expect(first.api.lists.get(WORK)!.displayName).toBe('Office'); // still held
    expect(first.api.lists.get(SHOP)!.color).toBe('#34C759');
  });
});
