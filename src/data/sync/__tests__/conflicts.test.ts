import { ConflictCenter, conflictId, ownerKey, type Conflict, type ConflictOwner, type Resolution } from '../conflicts';
import { MemorySyncStore } from '../store';

const listOwner: ConflictOwner = { kind: 'list', id: 'l1' };
const boardOwner: ConflictOwner = { kind: 'board', id: '7' };

function make(owner: ConflictOwner, objectKey: string, kind: Conflict['kind'] = 'editedDeleted'): Omit<Conflict, 'detectedAt'> {
  return {
    id: conflictId(owner, objectKey, kind),
    owner,
    object: { type: 'task', key: objectKey, title: objectKey, where: 'Reminders' },
    kind,
    options: [{ id: 'mine', label: 'Keep mine' }, { id: 'cloud', label: 'Accept deletion' }],
  };
}

function setup(start = '2026-01-01T00:00:00.000Z') {
  const store = new MemorySyncStore();
  let t = Date.parse(start);
  const now = () => new Date((t += 1000));
  return { store, now, center: new ConflictCenter(store, now) };
}

describe('ids', () => {
  it('builds owner keys and ids', () => {
    expect(ownerKey(listOwner)).toBe('list:l1');
    expect(ownerKey({ kind: 'collections' })).toBe('collections');
    expect(ownerKey(boardOwner)).toBe('board:7');
    expect(ownerKey({ kind: 'transfer', id: 'abc' })).toBe('transfer:abc');
    expect(conflictId(boardOwner, 'c1', 'moveClash')).toBe('board:7|c1|moveClash');
  });
});

describe('ConflictCenter', () => {
  it('persists a record and a new instance reloads it after hydrate', async () => {
    const { store, now, center } = setup();
    await center.record(make(listOwner, 'a'));
    expect(await store.get(`conflict/${conflictId(listOwner, 'a', 'editedDeleted')}`)).toBeDefined();
    const other = new ConflictCenter(store, now);
    expect(other.getSnapshot().conflicts).toHaveLength(0);
    await other.hydrate();
    expect(other.getSnapshot().conflicts.map((c) => c.id)).toEqual([conflictId(listOwner, 'a', 'editedDeleted')]);
    expect(other.has(conflictId(listOwner, 'a', 'editedDeleted'))).toBe(true);
  });

  it('hold defers the listeners until the last release, which tells them once; the snapshot moves on', async () => {
    const { center } = setup();
    const told = jest.fn();
    center.subscribe(told);
    const release = center.hold();
    await center.record(make(listOwner, 'a'));
    await center.record(make(listOwner, 'b'));
    expect(center.getSnapshot().conflicts).toHaveLength(2);
    expect(told).not.toHaveBeenCalled();
    release();
    expect(told).toHaveBeenCalledTimes(1);
    release();
    center.hold()();
    expect(told).toHaveBeenCalledTimes(1);
    await center.drop(conflictId(listOwner, 'a', 'editedDeleted'));
    expect(told).toHaveBeenCalledTimes(2);
  });

  it('keeps detectedAt on re-record and replaces the content', async () => {
    const { center } = setup();
    await center.record(make(listOwner, 'a'));
    const first = center.getSnapshot().conflicts[0];
    await center.record({ ...make(listOwner, 'a'), detail: { texts: ['x'] } });
    const second = center.getSnapshot().conflicts[0];
    expect(second.detectedAt).toBe(first.detectedAt);
    expect(second.detail).toEqual({ texts: ['x'] });
    expect(center.getSnapshot().conflicts).toHaveLength(1);
  });

  it('sorts by detectedAt then id and keeps the snapshot stable between changes', async () => {
    const { center } = setup();
    await center.record(make(listOwner, 'b'));
    await center.record(make(listOwner, 'a'));
    const snap = center.getSnapshot();
    expect(snap.conflicts.map((c) => c.object.key)).toEqual(['b', 'a']);
    expect(center.getSnapshot()).toBe(snap);
  });

  it('breaks detectedAt ties by id', async () => {
    const store = new MemorySyncStore();
    const center = new ConflictCenter(store, () => new Date('2026-01-01T00:00:00.000Z'));
    await center.record(make(listOwner, 'b'));
    await center.record(make(listOwner, 'a'));
    expect(center.getSnapshot().conflicts.map((c) => c.object.key)).toEqual(['a', 'b']);
  });

  it('routes resolve to the owner resolver and removes the record', async () => {
    const { store, center } = setup();
    const calls: string[] = [];
    center.register(ownerKey(listOwner), async (c, r) => void calls.push(`list:${c.id}:${JSON.stringify(r)}`));
    center.register(ownerKey(boardOwner), async (c) => void calls.push(`board:${c.id}`));
    await center.record(make(listOwner, 'a'));
    await center.record(make(boardOwner, 'c'));
    const id = conflictId(listOwner, 'a', 'editedDeleted');
    await center.resolve(id, { kind: 'option', option: 'mine' });
    expect(calls).toEqual([`list:${id}:{"kind":"option","option":"mine"}`]);
    expect(center.has(id)).toBe(false);
    expect(await store.get(`conflict/${id}`)).toBeUndefined();
    expect(center.getSnapshot().conflicts).toHaveLength(1);
  });

  it('keeps the record when the resolver throws', async () => {
    const { store, center } = setup();
    center.register(ownerKey(listOwner), async () => {
      throw new Error('boom');
    });
    await center.record(make(listOwner, 'a'));
    const id = conflictId(listOwner, 'a', 'editedDeleted');
    await expect(center.resolve(id, { kind: 'option', option: 'mine' })).rejects.toThrow('boom');
    expect(center.has(id)).toBe(true);
    expect(await store.get(`conflict/${id}`)).toBeDefined();
  });

  it('a stored text choice is not a valid resolution', async () => {
    const { store, now } = setup();
    // A title clash held by an earlier version: it still carries the unit and hunks of the text merge.
    const id = conflictId(listOwner, 't', 'fields');
    const stored = {
      ...make(listOwner, 't', 'fields'), options: undefined, detectedAt: 't',
      fields: [{
        field: 'title', label: 'Title', type: 'text', unit: 'words', base: 'a b c', mine: 'a X c', cloud: 'a Y c',
        hunks: [{ kind: 'ok', text: 'a ' }, { kind: 'conflict', base: 'b', mine: 'X', cloud: 'Y' }, { kind: 'ok', text: ' c' }],
      }],
    };
    await store.batch([{ key: `conflict/${id}`, value: stored }]);
    const center = new ConflictCenter(store, now);
    await center.hydrate();
    const calls: unknown[] = [];
    center.register(ownerKey(listOwner), async (_c, r) => void calls.push(r));

    const text = { kind: 'fields', choices: { title: { text: 'a X Y c' } } } as unknown as Resolution;
    await expect(center.resolve(id, text)).rejects.toThrow(/not a valid resolution/);
    expect(calls).toEqual([]);
    expect(center.has(id)).toBe(true);
    expect(await store.get(`conflict/${id}`)).toBeDefined();

    await center.resolve(id, { kind: 'fields', choices: { title: 'mine' } });
    expect(calls).toEqual([{ kind: 'fields', choices: { title: 'mine' } }]);
    expect(center.has(id)).toBe(false);
  });

  it('throws without a registered resolver and keeps the record', async () => {
    const { center } = setup();
    await center.record(make(listOwner, 'a'));
    const id = conflictId(listOwner, 'a', 'editedDeleted');
    await expect(center.resolve(id, { kind: 'option', option: 'mine' })).rejects.toThrow();
    expect(center.has(id)).toBe(true);
  });

  it('throws for an unknown id', async () => {
    const { center } = setup();
    await expect(center.resolve('nope', { kind: 'option', option: 'mine' })).rejects.toThrow();
  });

  it('unregister removes the resolver', async () => {
    const { center } = setup();
    const off = center.register(ownerKey(listOwner), async () => {});
    off();
    await center.record(make(listOwner, 'a'));
    await expect(center.resolve(conflictId(listOwner, 'a', 'editedDeleted'), { kind: 'option', option: 'mine' })).rejects.toThrow();
  });

  it('does not delete a conflict the resolver re-recorded under the same id', async () => {
    const { store, center } = setup();
    const id = conflictId(listOwner, 'a', 'editedDeleted');
    center.register(ownerKey(listOwner), async () => {
      await center.record({ ...make(listOwner, 'a'), detail: { texts: ['again'] } });
    });
    await center.record(make(listOwner, 'a'));
    await center.resolve(id, { kind: 'option', option: 'mine' });
    expect(center.has(id)).toBe(true);
    expect(center.getSnapshot().conflicts[0].detail).toEqual({ texts: ['again'] });
    expect(await store.get(`conflict/${id}`)).toBeDefined();
  });

  it('update changes a record in place: same detectedAt, and a resolve in progress still removes it', async () => {
    const { store, center } = setup();
    const id = conflictId(listOwner, 'a', 'editedDeleted');
    await center.record(make(listOwner, 'a'));
    const detectedAt = center.getSnapshot().conflicts[0].detectedAt;
    center.register(ownerKey(listOwner), async () => {
      // E.g. the live "mine" side changed while the owner applied the resolution.
      await center.update(id, { detail: { texts: ['live'] } });
      expect(center.getSnapshot().conflicts[0]).toMatchObject({ detectedAt, detail: { texts: ['live'] } });
      expect((await store.get<Conflict>(`conflict/${id}`))?.detail).toEqual({ texts: ['live'] });
    });
    await center.resolve(id, { kind: 'option', option: 'mine' });
    expect(center.has(id)).toBe(false);
    expect(await store.get(`conflict/${id}`)).toBeUndefined();
  });

  it('update of an unknown or resolved id does nothing', async () => {
    const { store, center } = setup();
    const id = conflictId(listOwner, 'a', 'editedDeleted');
    await center.update(id, { detail: { texts: ['late'] } });
    expect(center.has(id)).toBe(false);
    expect(await store.get(`conflict/${id}`)).toBeUndefined();
  });

  it('dropOwner removes only that owner records', async () => {
    const { store, center } = setup();
    await center.record(make(listOwner, 'a'));
    await center.record(make(listOwner, 'b', 'moveClash'));
    await center.record(make(boardOwner, 'c'));
    await center.dropOwner(listOwner);
    expect(center.getSnapshot().conflicts.map((c) => c.object.key)).toEqual(['c']);
    expect((await store.scan('conflict/')).map((r) => r.key)).toEqual([`conflict/${conflictId(boardOwner, 'c', 'editedDeleted')}`]);
  });

  it('drop removes one record (an unknown id is a no-op)', async () => {
    const { store, center } = setup();
    await center.record(make(listOwner, 'a'));
    await center.record(make(listOwner, 'b'));
    await center.drop(conflictId(listOwner, 'a', 'editedDeleted'));
    await center.drop('nope');
    expect(center.getSnapshot().conflicts.map((c) => c.object.key)).toEqual(['b']);
    expect(center.has(conflictId(listOwner, 'a', 'editedDeleted'))).toBe(false);
    expect((await store.scan('conflict/')).map((r) => r.key)).toEqual([`conflict/${conflictId(listOwner, 'b', 'editedDeleted')}`]);
  });

  it('dropIf removes, before storing, only the records its check lets go when their turn comes', async () => {
    const { store, center } = setup();
    const a = conflictId(listOwner, 'a', 'editedDeleted');
    const b = conflictId(listOwner, 'b', 'editedDeleted');
    await center.record(make(listOwner, 'a'));
    await center.record(make(listOwner, 'b'));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const batch = store.batch.bind(store);
    jest.spyOn(store, 'batch').mockImplementationOnce(async (puts, deletes) => {
      await gate;
      return batch(puts, deletes);
    });
    const held = new Set([b]);
    const dropping = center.dropIf([a, b, 'nope'], (id) => !held.has(id));
    await Promise.resolve();
    await Promise.resolve();
    // While the removal is being stored, the record is already gone: a hold checking now holds nothing.
    expect(center.has(a)).toBe(false);
    expect(center.has(b)).toBe(true);
    release();
    await dropping;
    expect(center.getSnapshot().conflicts.map((c) => c.id)).toEqual([b]);
    expect((await store.scan('conflict/')).map((r) => r.key)).toEqual([`conflict/${b}`]);
  });

  it('dropIf puts the records back when storing fails', async () => {
    const { store, center } = setup();
    const a = conflictId(listOwner, 'a', 'editedDeleted');
    await center.record(make(listOwner, 'a'));
    jest.spyOn(store, 'batch').mockRejectedValueOnce(new Error('disk full'));
    await expect(center.dropIf([a], () => true)).rejects.toThrow('disk full');
    expect(center.has(a)).toBe(true);
    expect(center.getSnapshot().conflicts.map((c) => c.id)).toEqual([a]);
  });

  it('fires listeners once per change, persisting first', async () => {
    const { store, center } = setup();
    center.register(ownerKey(listOwner), async () => {});
    let calls = 0;
    let storedAtNotify: unknown = 'unset';
    const id = conflictId(listOwner, 'a', 'editedDeleted');
    const off = center.subscribe(() => {
      calls += 1;
      if (calls === 1) void store.get(`conflict/${id}`).then((v) => (storedAtNotify = v));
    });
    await center.record(make(listOwner, 'a'));
    expect(calls).toBe(1);
    await Promise.resolve();
    expect(storedAtNotify).toBeDefined();
    await center.resolve(id, { kind: 'option', option: 'mine' });
    expect(calls).toBe(2);
    await center.dropOwner(listOwner);
    expect(calls).toBe(2);
    off();
    await center.record(make(listOwner, 'z'));
    expect(calls).toBe(2);
  });

  it('hydrate deletes the rows of kinds no longer recorded (orphan, labelGone); a failed delete is no error', async () => {
    const { store, now } = setup();
    const retired = (key: string, kind: string) => ({
      key: `conflict/${key}`, value: { ...make(listOwner, key), kind, id: key, detectedAt: 't' },
    });
    await store.batch([retired('list:l1|o|orphan', 'orphan'), retired('board:7|card:1|labelGone', 'labelGone')]);
    const center = new ConflictCenter(store, now);
    await center.hydrate();
    expect(center.getSnapshot().conflicts).toEqual([]);
    expect(await store.scan('conflict/')).toEqual([]);

    await store.batch([retired('list:l1|o|orphan', 'orphan')]);
    store.batch = () => Promise.reject(new Error('disk full'));
    const again = new ConflictCenter(store, now);
    await expect(again.hydrate()).resolves.toBeUndefined();
    expect(again.getSnapshot()).toMatchObject({ conflicts: [], loaded: true });
  });

  it('hydrate skips corrupt and malformed rows, keeps the rest, and dropOwner never throws on them', async () => {
    const { store, now, center } = setup();
    await center.record(make(listOwner, 'a'));
    await center.record(make(boardOwner, 'z'));
    const good = conflictId(listOwner, 'a', 'editedDeleted');
    await store.batch([
      { key: 'conflict/junk', value: { id: 'junk' } },
      { key: 'conflict/x', value: { ...make(listOwner, 'q'), detectedAt: 'now' } }, // id differs from key
      { key: 'conflict/list:u|nokind|moveClash', value: { ...make(listOwner, 'nokind'), id: 'list:u|nokind|moveClash', owner: { kind: 'wat' }, detectedAt: 't' } },
      { key: 'conflict/list:u|\u00e9|moveClash', value: { ...make(listOwner, '\u00e9', 'moveClash'), id: 'list:u|\u00e9|moveClash', detectedAt: 't' } },
      // A list owner of the online-first layer (by URL): unusable now that lists have local ids.
      { key: 'conflict/list:https://x/|old|moveClash', value: { ...make(listOwner, 'old', 'moveClash'), id: 'list:https://x/|old|moveClash', owner: { kind: 'list', url: 'https://x/' }, detectedAt: 't' } },
    ]);
    (store as unknown as { rows: Map<string, string> }).rows.set('conflict/' + good + 'x', '{nope');
    const other = new ConflictCenter(store, now);
    await other.hydrate();
    expect(other.getSnapshot().conflicts.map((c) => c.id).sort()).toEqual(
      [good, conflictId(boardOwner, 'z', 'editedDeleted'), 'list:u|\u00e9|moveClash'].sort()
    );
    await expect(other.dropOwner(listOwner)).resolves.toBeUndefined();
    expect(await store.get('conflict/junk')).toBeDefined();
    expect(await store.get('conflict/list:https://x/|old|moveClash')).toBeDefined();
  });

  it('a resolve that runs while its owner moves removes the moved record (D5: a board created here got its id)', async () => {
    const { store, center } = setup();
    const from: ConflictOwner = { kind: 'board', id: 'b-5' };
    const to: ConflictOwner = { kind: 'board', id: '9' };
    await center.record(make(from, 'c1'));
    const old = conflictId(from, 'c1', 'editedDeleted');
    const moved = conflictId(to, 'c1', 'editedDeleted');
    let finish!: () => void;
    center.register(ownerKey(from), () => new Promise<void>((resolve) => { finish = resolve; }));
    const resolving = center.resolve(old, { kind: 'option', option: 'mine' });
    await center.moveOwner(from, (c) => ({ ...c, id: moved, owner: to }));
    expect(center.getSnapshot().conflicts.map((c) => c.id)).toEqual([moved]);
    finish();
    await resolving;
    expect(center.getSnapshot().conflicts).toEqual([]);
    expect(await store.get(`conflict/${moved}`)).toBeUndefined();
  });

  it('moveOwner runs its hook after the batch, before anyone sees the moved records', async () => {
    const { center } = setup();
    const from: ConflictOwner = { kind: 'board', id: 'b-5' };
    const to: ConflictOwner = { kind: 'board', id: '9' };
    await center.record(make(from, 'c1'));
    const order: string[] = [];
    center.subscribe(() => order.push('published'));
    await center.moveOwner(from, (c) => ({ ...c, id: conflictId(to, 'c1', 'editedDeleted'), owner: to }), undefined, () => order.push('stored'));
    expect(order).toEqual(['stored', 'published']);
  });

  it('hydrate does not overwrite a record made while it runs', async () => {
    const { store, now, center } = setup();
    await center.record(make(listOwner, 'a'));
    const other = new ConflictCenter(store, now);
    const hydrating = other.hydrate();
    const recording = other.record({ ...make(listOwner, 'a'), detail: { texts: ['new'] } });
    await Promise.all([hydrating, recording]);
    expect(other.getSnapshot().conflicts[0].detail).toEqual({ texts: ['new'] });
  });

  it('is loaded once hydrate ran, even when reading the records failed', async () => {
    const { store, now, center } = setup();
    expect(center.getSnapshot().loaded).toBe(false);
    await center.record(make(listOwner, 'a'));
    expect(center.getSnapshot().loaded).toBe(false);
    await center.hydrate();
    expect(center.getSnapshot().loaded).toBe(true);
    const broken = Object.assign(Object.create(store) as MemorySyncStore, { scan: () => Promise.reject(new Error('disk')) });
    const failing = new ConflictCenter(broken, now);
    const published: boolean[] = [];
    failing.subscribe(() => published.push(failing.getSnapshot().loaded));
    await expect(failing.hydrate()).rejects.toThrow('disk');
    expect(published).toEqual([true]);
  });
});
