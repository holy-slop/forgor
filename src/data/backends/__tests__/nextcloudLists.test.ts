import { createTodoIcs, parseTodo, type Task } from '../../../model';
import { PreconditionFailedError, type TaskListInfo } from '../../caldav';
import { MemoryListCollections } from '../../demo/collections';
import { HttpError } from '../../errors';
import { MemoryTodoStore } from '../../memoryStore';
import { instrument, listEntry, todoIcs } from '../../__tests__/helpers/caldav';
import { createListsBackend } from '../nextcloud/lists';
import type { ListFields, ListRef, TaskRef } from '../types';

const HOME = 'memory://demo/';
const LIST = 'memory://demo/tasks/';
const OTHER = 'memory://demo/other/';
const NOW = new Date('2026-12-25T10:00:00Z');

type Patch = Parameters<MemoryListCollections['updateList']>[1];

/** The memory list server with a call log ("MKCALENDAR <slug>", "PROPPATCH <fields>", ...) and a hook before each call. */
class LoggedLists extends MemoryListCollections {
  readonly calls: string[] = [];
  before?: (call: string) => void | Promise<void>;

  private async log(call: string) {
    this.calls.push(call);
    await this.before?.(call);
  }

  override async listTaskLists() {
    await this.log('PROPFIND');
    return super.listTaskLists();
  }

  override async createList(input: Parameters<MemoryListCollections['createList']>[0], slug?: string) {
    await this.log(`MKCALENDAR ${slug}`);
    return super.createList(input, slug);
  }

  override async updateList(url: string, patch: Patch) {
    await this.log(`PROPPATCH ${Object.keys(patch).join(',')}`);
    return super.updateList(url, patch);
  }

  override async deleteList(url: string) {
    await this.log('DELETE');
    return super.deleteList(url);
  }
}

function setup(seed: TaskListInfo[] = [listEntry(LIST, 'Tasks', { color: '#007AFF', order: 0 })]) {
  const todos = instrument(new MemoryTodoStore(LIST));
  const lists = new LoggedLists(seed, (url) => todos.addList(url));
  const backend = createListsBackend({ lists, todos, home: async () => HOME });
  return { todos, lists, backend };
}

const slug = (ref: ListRef) => ref.href.slice(HOME.length, -1);
const fields: ListFields = { name: 'Groceries', color: '#34c759', order: 2 };
const noClaim = { attempted: false, claim: async () => {} };
const task = (patch: Partial<Task> = {}): Task => ({ uid: 'new-1', title: 'New', tags: [], completed: false, sortOrder: 1, ...patch });

describe('Nextcloud lists backend: containers', () => {
  it('listContainers maps TaskListInfo to RemoteList and applies includeList', async () => {
    const infos: TaskListInfo[] = [
      listEntry(LIST, 'Shown', { serverDisplayName: 'Tasks', color: '#007AFF', order: 3, ctag: 'c1', icon: 'cart' }),
      listEntry('memory://demo/bare/', 'bare'),
      listEntry('memory://demo/skipped/', 'Skipped'),
    ];
    const lists = new LoggedLists();
    lists.listTaskLists = async () => infos;
    const backend = createListsBackend({
      lists, todos: new MemoryTodoStore(LIST), includeList: (info) => info.displayName !== 'Skipped',
    });
    expect(await backend.listContainers()).toEqual([
      { ref: { href: LIST }, fields: { name: 'Tasks', color: '#007AFF', icon: 'cart', order: 3 }, readOnly: false, token: 'c1' },
      { ref: { href: 'memory://demo/bare/' }, fields: { name: 'bare', color: '', icon: undefined, order: undefined }, readOnly: false, token: undefined },
    ]);
    expect(backend.supports).toEqual({ listIcons: true, subtasks: true, recurrence: true });
  });

  it('claimList picks a fresh address under the home, known after a listing', async () => {
    const { backend, lists } = setup();
    expect(() => backend.claimList('Groceries')).toThrow();
    await backend.listContainers();
    lists.calls.length = 0;
    const a = backend.claimList('Groceries');
    const b = backend.claimList('Groceries');
    expect(a.href).toMatch(/^memory:\/\/demo\/groceries-[a-z0-9]+\/$/);
    expect(b.href).not.toBe(a.href);
    expect(lists.calls).toEqual([]);
  });

  it('createList at a free address', async () => {
    const { backend, lists } = setup();
    await backend.listContainers();
    const ref = backend.claimList('Groceries');
    lists.calls.length = 0;
    const claim = jest.fn(async () => {});
    const result = await backend.createList(ref, fields, { attempted: false, claim });
    expect(result).toEqual({
      ok: true,
      value: { ref, fields: { name: 'Groceries', color: '#34C759', icon: undefined, order: 2 }, readOnly: false, token: undefined },
    });
    expect(lists.calls).toEqual([`MKCALENDAR ${slug(ref)}`]);
    expect(claim).not.toHaveBeenCalled();
  });

  it('createList sends the icon in its own PROPPATCH; a refused icon still creates the list', async () => {
    const { backend, lists } = setup();
    await backend.listContainers();
    const ref = backend.claimList('Groceries');
    lists.calls.length = 0;
    const done = await backend.createList(ref, { ...fields, icon: 'cart' }, noClaim);
    expect(lists.calls).toEqual([`MKCALENDAR ${slug(ref)}`, 'PROPPATCH icon']);
    expect(done.ok && done.value.fields.icon).toBe('cart');

    const second = backend.claimList('Work');
    lists.before = (call) => {
      if (call === 'PROPPATCH icon') throw new HttpError('DAV property failed (HTTP 403)', 403);
    };
    const refused = await backend.createList(second, { name: 'Work', color: '', icon: 'briefcase' }, noClaim);
    expect(refused).toEqual({ ok: true, value: expect.objectContaining({ ref: second }) });
    expect(refused.ok && refused.value.fields.icon).toBeUndefined();
  });

  it('createList adopts a taken address that was attempted', async () => {
    const { backend, lists } = setup();
    await backend.listContainers();
    const ref = backend.claimList('Groceries');
    await lists.createList({ displayName: 'Groceries', color: '#34C759', order: 2 }, slug(ref)); // the lost first try
    lists.calls.length = 0;
    const claim = jest.fn(async () => {});
    const result = await backend.createList(ref, fields, { attempted: true, claim });
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ ref, fields: expect.objectContaining({ name: 'Groceries' }) }) });
    expect(lists.calls).toEqual([`MKCALENDAR ${slug(ref)}`, 'PROPFIND']);
    expect(claim).not.toHaveBeenCalled();
  });

  it('createList claims a new address once taken by another list; claim is awaited before the next MKCALENDAR', async () => {
    const { backend, lists } = setup();
    await backend.listContainers();
    const ref = backend.claimList('Groceries');
    await lists.createList({ displayName: 'Someone else', color: '#FF0000' }, slug(ref));
    lists.calls.length = 0;
    const events: string[] = [];
    lists.before = (call) => {
      events.push(call);
    };
    const claimed: ListRef[] = [];
    const claim = async (next: ListRef) => {
      events.push(`claim ${slug(next)}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      claimed.push(next);
      events.push('claimed');
    };
    const result = await backend.createList(ref, fields, { attempted: false, claim });
    expect(claimed).toHaveLength(1);
    expect(claimed[0].href).not.toBe(ref.href);
    expect(events).toEqual([`MKCALENDAR ${slug(ref)}`, `claim ${slug(claimed[0])}`, 'claimed', `MKCALENDAR ${slug(claimed[0])}`]);
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ ref: claimed[0] }) });

    // Attempted, but what holds the address is not a list the listing shows: not ours either.
    const hidden = backend.claimList('Work');
    await lists.createList({ displayName: 'Hidden', color: '#FF0000' }, slug(hidden));
    lists.hidden.add(hidden.href);
    const next: ListRef[] = [];
    const moved = await backend.createList(hidden, { name: 'Work', color: '' }, { attempted: true, claim: async (r) => void next.push(r) });
    expect(next).toHaveLength(1);
    expect(moved).toEqual({ ok: true, value: expect.objectContaining({ ref: next[0] }) });
  });

  it('createList before any listing: a taken address gets a new one beside it, no listing needed', async () => {
    const { backend, lists } = setup();
    const ref = { href: `${HOME}groceries-old/` }; // claimed in an earlier session (e.g. Recreate List right after launch)
    await lists.createList({ displayName: 'Someone else', color: '#FF0000' }, slug(ref));
    lists.calls.length = 0;
    const claimed: ListRef[] = [];
    const result = await backend.createList(ref, fields, { attempted: false, claim: async (next) => void claimed.push(next) });
    expect(claimed).toHaveLength(1);
    expect(claimed[0].href).toMatch(/^memory:\/\/demo\/groceries-[a-z0-9]+\/$/);
    expect(claimed[0].href).not.toBe(ref.href);
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ ref: claimed[0] }) });
    expect(lists.calls).toEqual([`MKCALENDAR ${slug(ref)}`, `MKCALENDAR ${slug(claimed[0])}`]);
  });

  it('createList gives up after 3 new addresses with refused "No free list address"', async () => {
    const { backend, lists } = setup();
    await backend.listContainers();
    lists.before = (call) => {
      if (call.startsWith('MKCALENDAR')) throw new HttpError('Collection exists', 405);
    };
    const claim = jest.fn(async () => {});
    const result = await backend.createList(backend.claimList('Groceries'), fields, { attempted: false, claim });
    expect(result).toEqual({ ok: false, outcome: 'refused', message: 'No free list address' });
    expect(claim).toHaveBeenCalledTimes(3);
    expect(lists.calls.filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(4);
  });

  it.each([
    [403, 'refused'],
    [507, 'refused'],
    [503, 'transient'],
  ])('%i on create is %s', async (status, outcome) => {
    const { backend, lists } = setup();
    await backend.listContainers();
    lists.before = (call) => {
      if (call.startsWith('MKCALENDAR')) throw new HttpError(`MKCALENDAR failed (HTTP ${status})`, status);
    };
    const result = await backend.createList(backend.claimList('Groceries'), fields, noClaim);
    expect(result).toEqual({ ok: false, outcome, message: `The server refused the request (HTTP ${status}).` });
  });

  it('createList offline is offline', async () => {
    const { backend, lists } = setup();
    await backend.listContainers();
    lists.network = { online: false };
    expect(await backend.createList(backend.claimList('Groceries'), fields, noClaim))
      .toEqual(expect.objectContaining({ ok: false, outcome: 'offline' }));
  });

  it('updateList sends the icon in its own PROPPATCH and reports iconRefused when only that is refused', async () => {
    const { backend, lists } = setup();
    const ref = { href: LIST };
    lists.before = (call) => {
      if (call === 'PROPPATCH icon') throw new HttpError('DAV property failed (HTTP 403)', 403);
    };
    const both = await backend.updateList(ref, { name: 'Renamed', icon: 'cart' });
    expect(lists.calls).toEqual(['PROPPATCH displayName', 'PROPPATCH icon']);
    expect(both).toEqual({
      ok: true,
      value: { ref, fields: { name: 'Renamed', color: '#007AFF', icon: undefined, order: 0 }, readOnly: false, token: undefined, iconRefused: true },
    });

    lists.calls.length = 0;
    const iconOnly = await backend.updateList(ref, { icon: 'cart' });
    expect(lists.calls).toEqual(['PROPPATCH icon', 'PROPFIND']);
    expect(iconOnly).toEqual({ ok: true, value: expect.objectContaining({ ref, iconRefused: true }) });

    lists.before = undefined;
    lists.calls.length = 0;
    const accepted = await backend.updateList(ref, { color: '#ff0000', icon: 'cart' });
    expect(lists.calls).toEqual(['PROPPATCH color', 'PROPPATCH icon']);
    expect(accepted.ok && accepted.value.fields).toEqual({ name: 'Renamed', color: '#FF0000', icon: 'cart', order: 0 });
    expect(accepted.ok && 'iconRefused' in accepted.value).toBe(false);

    lists.calls.length = 0;
    const cleared = await backend.updateList(ref, { icon: undefined });
    expect(lists.calls).toEqual(['PROPPATCH icon']);
    expect(cleared.ok && cleared.value.fields.icon).toBeUndefined();
  });

  it('updateList: a refused field change is refused, a missing list gone, and nothing more is sent', async () => {
    const { backend, lists } = setup([listEntry(LIST, 'Tasks', { readOnly: true })]);
    expect(await backend.updateList({ href: LIST }, { name: 'X', icon: 'cart' }))
      .toEqual({ ok: false, outcome: 'refused', message: 'The server refused the request (HTTP 403).' });
    expect(lists.calls).toEqual(['PROPPATCH displayName']);
    expect(await backend.updateList({ href: OTHER }, { icon: 'cart' })).toEqual(expect.objectContaining({ ok: false, outcome: 'gone' }));
  });

  it('removeList treats 404 as done', async () => {
    const { backend, lists } = setup([listEntry(LIST, 'Tasks'), listEntry(OTHER, 'Other', { readOnly: true })]);
    expect(await backend.removeList({ href: LIST })).toEqual({ ok: true, value: undefined });
    expect(await backend.removeList({ href: LIST })).toEqual({ ok: true, value: undefined });
    expect(await backend.removeList({ href: OTHER })).toEqual(expect.objectContaining({ ok: false, outcome: 'refused' }));
    expect(lists.calls).toEqual(['DELETE', 'DELETE']); // the missing list is found gone by the check before it
  });

  describe('removeList asks what else the list holds directly before the DELETE', () => {
    const check = async (seed: Partial<TaskListInfo>, answer: () => Promise<boolean>) => {
      const { backend, lists } = setup([listEntry(LIST, 'Tasks', seed)]);
      const asked = jest.spyOn(lists, 'holdsOther').mockImplementation(async () => {
        lists.calls.push('REPORT');
        return answer();
      });
      await backend.listContainers();
      lists.calls.length = 0;
      return { result: await backend.removeList({ href: LIST }), calls: lists.calls, asked, backend };
    };

    it.each([[undefined], [[]], [['VTODO']], [['VEVENT', 'VTODO']], [['VTODO', 'VJOURNAL']]])('components %j: asked', async (components) => {
      expect(await check({ components }, async () => true)).toMatchObject({
        result: { ok: false, outcome: 'refused', holdsOther: true, message: expect.stringContaining('events or journal entries') }, calls: ['REPORT'],
      });
      expect(await check({ components }, async () => false)).toMatchObject({ result: { ok: true }, calls: ['REPORT', 'DELETE'] });
    });

    it('another client can move an event into a list for reminders only (WebDAV MOVE checks no components): asked too', async () => {
      expect(await check({ components: ['VTODO'] }, async () => true)).toMatchObject({ result: { ok: false, holdsOther: true }, calls: ['REPORT'] });
    });

    it('a list shared with the user: a DELETE would only take it from them, and the answer says so', async () => {
      const { result, backend } = await check({ shared: true }, async () => true);
      expect(result).toMatchObject({ ok: false, holdsOther: true, shared: true, message: expect.stringContaining('shared with you') });
      expect(await backend.holdsOther({ href: LIST })).toBe('shared');
      expect((await check({}, async () => true)).result).not.toHaveProperty('shared');
    });

    it('no DELETE once it isn’t wanted any more, asked after the check', async () => {
      const { backend, lists } = setup([listEntry(LIST, 'Tasks')]);
      let wanted = true;
      jest.spyOn(lists, 'holdsOther').mockImplementation(async () => { wanted = false; return false; });
      lists.calls.length = 0;
      expect(await backend.removeList({ href: LIST }, () => wanted)).toMatchObject({ ok: false, unwanted: true });
      expect(lists.calls).toEqual([]);
    });

    it.each([
      [new HttpError('x', 500), 'transient'], [new HttpError('x', 403), 'transient'], [new HttpError('x', 412), 'transient'],
      [new Error('odd'), 'transient'], [new TypeError('Network request failed'), 'offline'], [new HttpError('x', 401), 'auth'],
    ])('a check that fails sends no DELETE (%s: %s)', async (error, outcome) => {
      const { result, calls } = await check({}, async () => { throw error; });
      expect(result).toMatchObject({ ok: false, outcome });
      expect(result).not.toHaveProperty('holdsOther');
      expect(calls).toEqual(['REPORT']);
    });
  });
});

describe('Nextcloud lists backend: reading tasks', () => {
  it('readContents parses each object and skips the ones without a master VTODO', async () => {
    const { backend, todos } = setup();
    const url = todos.seed('a', todoIcs({ UID: 'a', SUMMARY: 'A' }));
    todos.seed('exception', todoIcs({ UID: 'b', 'RECURRENCE-ID': '20261216T090000Z', SUMMARY: 'Only an exception' }));
    const contents = await backend.readContents({ href: LIST });
    expect(contents).toEqual([{
      ref: { list: LIST, href: url, etag: todos.objects.get(url)!.etag },
      task: parseTodo(todos.objects.get(url)!.ics)!.task,
      origin: { ics: todos.objects.get(url)!.ics },
    }]);
  });

  it('readTask reads one object, or gone', async () => {
    const { backend, todos } = setup();
    const url = todos.seed('a', todoIcs({ UID: 'a', SUMMARY: 'A' }));
    const read = await backend.readTask({ list: LIST, href: url });
    expect(read).toEqual(expect.objectContaining({ ref: { list: LIST, href: url, etag: todos.objects.get(url)!.etag } }));
    expect(await backend.readTask({ list: LIST, href: `${LIST}missing.ics` })).toBe('gone');
    todos.failNext = (call) => call === 'GET' && new TypeError('Network request failed');
    await expect(backend.readTask({ list: LIST, href: url })).rejects.toThrow();
  });
});

describe('Nextcloud lists backend: writing tasks', () => {
  it('claimTask(list, uid) is <list>/<uid>.ics; fresh gives a new random stem', () => {
    const { backend } = setup();
    expect(backend.claimTask({ href: LIST }, 'abc-1')).toEqual({ list: LIST, href: `${LIST}abc-1.ics` });
    expect(backend.claimTask({ href: 'memory://demo/tasks' }, 'abc-1')).toEqual({ list: 'memory://demo/tasks', href: `${LIST}abc-1.ics` });
    const a = backend.claimTask({ href: LIST }, 'abc-1', true);
    const b = backend.claimTask({ href: LIST }, 'abc-1', true);
    expect(a.href).toMatch(/^memory:\/\/demo\/tasks\/[a-z0-9-]+\.ics$/);
    expect(a.href).not.toBe(`${LIST}abc-1.ics`);
    expect(b.href).not.toBe(a.href);
    // A UID that is not a plain file name gets a random one too.
    expect(backend.claimTask({ href: LIST }, 'x@example.com/1').href).toMatch(/^memory:\/\/demo\/tasks\/[a-z0-9-]+\.ics$/);
  });

  it('createTask PUTs If-None-Match at the claimed file name, from origin via withUid + updateTodoIcs when given', async () => {
    const { backend, todos } = setup();
    const origin = todoIcs({ UID: 'old', SUMMARY: 'Old', PRIORITY: '1', 'X-OTHER;FOO=bar': 'keep', 'X-APPLE-SORT-ORDER': '1' });
    const address = backend.claimTask({ href: LIST }, 'new-1', true);
    const next = { ...parseTodo(origin)!.task, uid: 'new-1', title: 'New' };
    const result = await backend.createTask(address, next, { ics: origin });
    const stem = address.href.slice(LIST.length, -'.ics'.length);
    expect(todos.calls).toEqual([`PUT-new ${stem}`]);
    const stored = todos.objects.get(address.href)!;
    expect(stored.ics).toContain('X-OTHER;FOO=bar:keep');
    expect(stored.ics).toContain('PRIORITY:1');
    expect(stored.ics).toMatch(/^UID:new-1\r$/m);
    expect(stored.ics).toMatch(/^SUMMARY:New\r$/m);
    expect(stored.ics).not.toContain('old');
    expect(result).toEqual({
      ok: true,
      value: { ref: { ...address, etag: stored.etag }, task: parseTodo(stored.ics)!.task, origin: { ics: stored.ics } },
    });

    // Without an origin: a fresh resource.
    const fresh = backend.claimTask({ href: LIST }, 'new-2');
    const created = await backend.createTask(fresh, task({ uid: 'new-2', title: 'Second' }));
    expect(created.ok && created.value.task).toEqual(expect.objectContaining({ uid: 'new-2', title: 'Second' }));
    expect(todos.objects.get(fresh.href)!.ics).toContain('PRODID:-//Forgor//');
  });

  it('createTask without an ETag answer GETs the object: same fields ok, other fields stale, GET offline → offline', async () => {
    const { backend, todos } = setup();
    todos.returnEtags = false;
    const a = backend.claimTask({ href: LIST }, 'a');
    const ok = await backend.createTask(a, task({ uid: 'a' }));
    expect(todos.calls).toEqual(['PUT-new a', 'GET']);
    const stored = todos.objects.get(a.href)!;
    expect(ok).toEqual({ ok: true, value: { ref: { ...a, etag: stored.etag }, task: parseTodo(stored.ics)!.task, origin: { ics: stored.ics } } });

    const b = backend.claimTask({ href: LIST }, 'b');
    todos.failWhen = (call) => {
      if (call === 'GET') todos.tamper(b.href, (ics) => ics.replace('SUMMARY:New', 'SUMMARY:Edited elsewhere'));
      return false;
    };
    expect(await backend.createTask(b, task({ uid: 'b' }))).toEqual(expect.objectContaining({ ok: false, outcome: 'stale' }));

    const c = backend.claimTask({ href: LIST }, 'c');
    todos.failWhen = (call) => call === 'GET' && new TypeError('Network request failed');
    expect(await backend.createTask(c, task({ uid: 'c' }))).toEqual(expect.objectContaining({ ok: false, outcome: 'offline' }));

    const d = backend.claimTask({ href: LIST }, 'd');
    todos.failWhen = (call) => {
      if (call === 'GET') todos.tamperDelete(d.href);
      return false;
    };
    expect(await backend.createTask(d, task({ uid: 'd' }))).toEqual(expect.objectContaining({ ok: false, outcome: 'gone' }));
  });

  it('createTask 412: same UID at the URL → stale; another UID → taken; vacant after 412 → up to 2 more PUTs, then transient', async () => {
    const { backend, todos } = setup();
    todos.seed('mine', todoIcs({ UID: 'mine', SUMMARY: 'Landed earlier' }));
    expect(await backend.createTask(backend.claimTask({ href: LIST }, 'mine'), task({ uid: 'mine' })))
      .toEqual(expect.objectContaining({ ok: false, outcome: 'stale' }));
    expect(todos.calls).toEqual(['PUT-new mine', 'GET']);

    todos.seed('theirs', todoIcs({ UID: 'someone-else', SUMMARY: 'Other' }));
    expect(await backend.createTask(backend.claimTask({ href: LIST }, 'theirs'), task({ uid: 'theirs' })))
      .toEqual(expect.objectContaining({ ok: false, outcome: 'taken' }));

    // One collision that disappears: the second PUT lands.
    todos.calls.length = 0;
    todos.failNext = (call) => call === 'PUT-new once' && new PreconditionFailedError(`${LIST}once.ics`);
    const once = await backend.createTask(backend.claimTask({ href: LIST }, 'once'), task({ uid: 'once' }));
    expect(once.ok).toBe(true);
    expect(todos.calls).toEqual(['PUT-new once', 'GET', 'PUT-new once']);

    // Collisions that keep disappearing: three PUTs, then transient.
    todos.calls.length = 0;
    todos.failWhen = (call) => call === 'PUT-new vacant' && new PreconditionFailedError(`${LIST}vacant.ics`);
    const vacant = await backend.createTask(backend.claimTask({ href: LIST }, 'vacant'), task({ uid: 'vacant' }));
    expect(vacant).toEqual(expect.objectContaining({ ok: false, outcome: 'transient' }));
    expect(todos.calls).toEqual(['PUT-new vacant', 'GET', 'PUT-new vacant', 'GET', 'PUT-new vacant', 'GET']);
  });

  it('server 409 on create is refused with its message', async () => {
    const { backend, todos } = setup();
    todos.failNext = (call) => call.startsWith('PUT-new') && new HttpError('Creating the task failed (HTTP 409)', 409);
    expect(await backend.createTask(backend.claimTask({ href: LIST }, 'a'), task({ uid: 'a' })))
      .toEqual({ ok: false, outcome: 'refused', message: 'The server refused the request (HTTP 409).' });
  });

  function seeded(todos: MemoryTodoStore) {
    const ics = todoIcs({ UID: 'a', SUMMARY: 'A', PRIORITY: '1', 'X-OTHER;FOO=bar': 'keep' });
    const href = todos.seed('a', ics);
    const ref: TaskRef = { list: LIST, href, etag: todos.objects.get(href)!.etag };
    return { ics, href, ref, base: parseTodo(ics)!.task };
  }

  it('updateTask writes only the changed properties onto origin with If-Match; an unchanged task sends nothing and returns the same ref', async () => {
    const { backend, todos } = setup();
    const { ics, href, ref, base } = seeded(todos);
    const result = await backend.updateTask(ref, { ics }, base, { ...base, title: 'Renamed' });
    expect(todos.calls).toEqual(['PUT a.ics']);
    const stored = todos.objects.get(href)!;
    const lines = (text: string) => text.split('\r\n').filter((l) => l && !/^(LAST-MODIFIED|DTSTAMP):/.test(l));
    expect(lines(stored.ics)).toEqual(lines(ics.replace('SUMMARY:A', 'SUMMARY:Renamed')));
    expect(result).toEqual({
      ok: true,
      value: { ref: { ...ref, etag: stored.etag }, task: parseTodo(stored.ics)!.task, origin: { ics: stored.ics } },
    });

    todos.calls.length = 0;
    const same = await backend.updateTask(ref, { ics }, base, { ...base });
    expect(todos.calls).toEqual([]);
    expect(same).toEqual({ ok: true, value: { ref, task: base, origin: { ics } } });
  });

  it('updateTask without an ETag answer GETs the object', async () => {
    const { backend, todos } = setup();
    const { ics, href, ref, base } = seeded(todos);
    todos.returnEtags = false;
    const result = await backend.updateTask(ref, { ics }, base, { ...base, title: 'Renamed' });
    expect(todos.calls).toEqual(['PUT a.ics', 'GET']);
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ ref: { ...ref, etag: todos.objects.get(href)!.etag } }) });
  });

  it('updateTask 412 → stale, 404 → gone', async () => {
    const { backend, todos } = setup();
    const { ics, href, ref, base } = seeded(todos);
    todos.tamper(href, (text) => text.replace('SUMMARY:A', 'SUMMARY:Elsewhere'));
    expect(await backend.updateTask(ref, { ics }, base, { ...base, title: 'Mine' }))
      .toEqual(expect.objectContaining({ ok: false, outcome: 'stale' }));
    todos.failNext = (call) => call.startsWith('PUT') && new HttpError('Saving the task failed (HTTP 404)', 404);
    expect(await backend.updateTask(ref, { ics }, base, { ...base, title: 'Mine' }))
      .toEqual(expect.objectContaining({ ok: false, outcome: 'gone' }));
  });

  it('removeTask: 404 ok, 412 stale', async () => {
    const { backend, todos } = setup();
    const { href, ref } = seeded(todos);
    todos.failNext = (call) => call.startsWith('DELETE') && new HttpError('Deleting the task failed (HTTP 404)', 404);
    expect(await backend.removeTask(ref)).toEqual({ ok: true, value: undefined });
    todos.tamper(href, (text) => text.replace('SUMMARY:A', 'SUMMARY:Elsewhere'));
    expect(await backend.removeTask(ref)).toEqual(expect.objectContaining({ ok: false, outcome: 'stale' }));
    expect(await backend.removeTask({ ...ref, etag: todos.objects.get(href)!.etag })).toEqual({ ok: true, value: undefined });
    expect(todos.objects.has(href)).toBe(false);
  });

  it('moveTask: MOVE Overwrite F to the same file name; missing ETag → GET; 412 taken; 409 refused; 404 gone', async () => {
    const { backend, todos } = setup();
    todos.addList(OTHER);
    const { ics, ref } = seeded(todos);
    const moved = await backend.moveTask!(ref, { href: OTHER });
    expect(todos.calls).toEqual(['MOVE a.ics', 'GET']);
    expect(moved).toEqual({
      ok: true,
      value: { ref: { list: OTHER, href: `${OTHER}a.ics`, etag: ref.etag }, task: parseTodo(ics)!.task, origin: { ics } },
    });

    todos.returnEtags = false;
    todos.calls.length = 0;
    const back = await backend.moveTask!({ list: OTHER, href: `${OTHER}a.ics`, etag: ref.etag }, { href: LIST });
    expect(todos.calls).toEqual(['MOVE a.ics', 'GET']);
    expect(back).toEqual({ ok: true, value: expect.objectContaining({ ref: { list: LIST, href: `${LIST}a.ics`, etag: ref.etag } }) });
    todos.returnEtags = true;

    todos.seed('a', todoIcs({ UID: 'other-a', SUMMARY: 'Taken' }), OTHER);
    expect(await backend.moveTask!(ref, { href: OTHER })).toEqual(expect.objectContaining({ ok: false, outcome: 'taken' }));
    expect(await backend.moveTask!(ref, { href: 'memory://demo/nowhere/' }))
      .toEqual({ ok: false, outcome: 'refused', message: 'The server refused the request (HTTP 409).' });
    expect(await backend.moveTask!({ ...ref, href: `${LIST}missing.ics` }, { href: OTHER }))
      .toEqual(expect.objectContaining({ ok: false, outcome: 'gone' }));
  });

  it('createTask without origin uses createTodoIcs', async () => {
    const { backend, todos } = setup();
    const t = task({ uid: 'plain', title: 'Plain' });
    const address = backend.claimTask({ href: LIST }, 'plain');
    await backend.createTask(address, t);
    const expected = parseTodo(createTodoIcs(t, NOW))!.task;
    const got = parseTodo(todos.objects.get(address.href)!.ics)!.task;
    expect({ ...got, createdAt: undefined, modifiedAt: undefined }).toEqual({ ...expected, createdAt: undefined, modifiedAt: undefined });
  });
});
