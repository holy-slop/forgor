import { CorruptRecordError, type SyncStore } from '../../store';

/** Jest contract tests for every `SyncStore` implementation (memory and SQLite run the same suite). */
export function syncStoreContract(
  name: string,
  create: (namespace: string) => { store: SyncStore; raw: (key: string, text: string) => Promise<void>; other: (ns: string) => SyncStore }
) {
  describe(`${name} (SyncStore contract)`, () => {
    it('round trips a value and returns undefined for a missing key', async () => {
      const { store } = create('a');
      await store.batch([{ key: 'k', value: { n: 1, list: ['x'] } }]);
      expect(await store.get('k')).toEqual({ n: 1, list: ['x'] });
      expect(await store.get('missing')).toBeUndefined();
    });

    it('scans only the prefix, ordered by key', async () => {
      const { store } = create('a');
      await store.batch([
        { key: 'task/b', value: 2 },
        { key: 'task/a', value: 1 },
        { key: 'tasks', value: 9 },
        { key: 'kept/a', value: 3 },
      ]);
      expect(await store.scan('task/')).toEqual([
        { key: 'task/a', value: 1 },
        { key: 'task/b', value: 2 },
      ]);
    });

    it('applies deletes after puts within a batch', async () => {
      const { store } = create('a');
      await store.batch([{ key: 'x', value: 1 }, { key: 'y', value: 2 }]);
      await store.batch([{ key: 'x', value: 5 }], ['x', 'y']);
      expect(await store.scan('')).toEqual([]);
    });

    it('leaves nothing of a batch that throws midway', async () => {
      const { store } = create('a');
      await store.batch([{ key: 'keep', value: 1 }]);
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      await expect(
        store.batch([{ key: 'keep', value: 2 }, { key: 'new', value: 3 }, { key: 'bad', value: circular }], ['keep'])
      ).rejects.toThrow();
      expect(await store.scan('')).toEqual([{ key: 'keep', value: 1 }]);
    });

    it('clear keeps other namespaces, also one sharing a prefix', async () => {
      const { store, other } = create('a');
      const ab = other('ab');
      await store.batch([{ key: 'x', value: 1 }]);
      await ab.batch([{ key: 'x', value: 2 }]);
      await store.clear();
      expect(await store.scan('')).toEqual([]);
      expect(await ab.get('x')).toBe(2);
    });

    it('reads another version as undefined and skips it in scans', async () => {
      const { store, raw } = create('a');
      await raw('old', JSON.stringify({ v: 2, value: 1 }));
      await store.batch([{ key: 'ok', value: 1 }]);
      expect(await store.get('old')).toBeUndefined();
      expect(await store.scan('')).toEqual([{ key: 'ok', value: 1 }]);
    });

    it('throws CorruptRecordError with the un-namespaced key for malformed JSON', async () => {
      const { store, raw } = create('a');
      await raw('bad', '{nope');
      await expect(store.get('bad')).rejects.toMatchObject({ name: 'CorruptRecordError', key: 'bad' });
      await expect(store.scan('')).rejects.toBeInstanceOf(CorruptRecordError);
    });

    it('rejects a put of undefined and leaves the batch unapplied', async () => {
      const { store } = create('a');
      await expect(store.batch([{ key: 'a', value: 1 }, { key: 'b', value: undefined }])).rejects.toThrow(TypeError);
      expect(await store.scan('')).toEqual([]);
    });

    it('includes keys with astral characters', async () => {
      const { store } = create('a');
      await store.batch([{ key: 'task/\u{1F600}', value: 1 }, { key: 'task/\uffff', value: 2 }, { key: 'tasks', value: 3 }]);
      expect((await store.scan('task/')).map((r) => r.value).sort()).toEqual([1, 2]);
      expect((await store.scan('')).length).toBe(3);
    });
  });
}
