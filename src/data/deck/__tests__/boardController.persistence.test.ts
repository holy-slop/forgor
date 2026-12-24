import { OfflineError } from '../../errors';
import { MemorySyncStore } from '../../sync/store';
import type { Timers } from '../../sync/writeBehind';
import { DeckBoardController, type DeckBoardControllerOptions } from '../boardController';
import { boardKey, BoardRecordsUnreadable, idsKey, movedBoardRecords, opKey, opPrefix, type StoredOp } from '../boardRecords';
import { MemoryDeckServer } from '../memoryServer';
import { MemoryDeckStore } from '../memoryStore';
import * as transforms from '../transforms';
import type { DeckBoard, DeckStack } from '../types';
import { DeckGate } from './helpers/gates';

/**
 * D2: a board controller persists its queue (`deckop/<board>/<seq>`), its temporary id map
 * (`deckids/<board>`) and its confirmed snapshot (`board/<id>`), and a new controller on the same
 * records hydrates them (spec "Persistence (SyncStore)", "Deck: one serializable queue").
 */

const NOW = new Date('2026-12-15T12:00:00Z');

/** A store whose writes can be made to fail; it records every batch. */
class TestStore extends MemorySyncStore {
  failing = false;
  readonly batches: { puts: { key: string; value: unknown }[]; deletes: string[] }[] = [];
  override async batch(puts: { key: string; value: unknown }[], deletes: string[] = []) {
    if (this.failing) throw new Error('disk full');
    this.batches.push({ puts, deletes });
    return super.batch(puts, deletes);
  }
  get raw() {
    return (this as unknown as { rows: Map<string, string> }).rows;
  }
}

/** Retry timers run by hand. */
function manualTimers() {
  const pending: (() => void)[] = [];
  const timers: Timers = {
    set(fn) {
      pending.push(fn);
      return () => {
        const i = pending.indexOf(fn);
        if (i >= 0) pending.splice(i, 1);
      };
    },
  };
  return { timers, fire: () => pending.shift()?.() };
}

const settle = async (turns = 20) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

async function world() {
  let offline = false;
  const gate = new DeckGate();
  const server = new MemoryDeckServer({
    user: { uid: 'alice', displayName: 'Alice' },
    now: () => NOW,
    beforeRequest: async (req) => {
      if (offline) throw new OfflineError();
      await gate.beforeRequest(req);
    },
  });
  const B = server.addBoard({ title: 'Board', color: '0082C9' });
  const todo = server.addStack(B, { title: 'To do', order: 0 });
  const doing = server.addStack(B, { title: 'Doing', order: 1 });
  const a = server.addCard(todo, { title: 'a', order: 0 });
  const b = server.addCard(todo, { title: 'b', order: 1 });
  const u = server.addCard(doing, { title: 'u', order: 0 });
  const [label, other] = server.board(B)!.labels.map((l) => l.id);
  const records = new TestStore();
  const [board] = await new MemoryDeckStore(server).listBoards();
  /** A controller as the app makes one after a (re)start: a fresh client over the same server and records. */
  const open = (options: DeckBoardControllerOptions = {}, shown: DeckBoard = board) =>
    new DeckBoardController(new MemoryDeckStore(server), shown, { records, now: () => NOW, ...options });
  /** Hydrated and read once (online). */
  const loaded = async (options?: DeckBoardControllerOptions) => {
    const ctl = open(options);
    await ctl.hydrate();
    await ctl.refresh();
    await ctl.persisted();
    return ctl;
  };
  const ops = async () => (await records.scan<StoredOp>(opPrefix(B))).map((r) => r.value);
  const writes = () => server.calls.filter((c) => !c.startsWith('GET') && !c.startsWith('ocs:GET'));
  return {
    server, gate, records, board, B, todo, doing, a, b, u, label, other, open, loaded, ops, writes,
    goOffline: () => { offline = true; },
    goOnline: () => { offline = false; server.calls.length = 0; },
  };
}

const shape = (stacks: DeckStack[]) =>
  stacks.map((s) => `${s.title}: ${s.cards.map((c) => c.title).join(' ')}`).join(' | ');

describe('the Deck queue survives a restart', () => {
  it('a card created, edited, moved and tagged offline is sent after a restart with its mapped id (Review Focus 4)', async () => {
    const w = await world();
    const first = await w.loaded();
    w.goOffline();
    const temp = first.createCard(w.todo, 'new');
    first.updateCard(temp, { title: 'renamed' });
    first.moveCardToStackEnd(temp, w.doing);
    first.assignLabel(temp, w.label);
    await first.flush();
    await first.persisted();
    expect(first.getSnapshot().pending).toBe(4);
    expect(await w.ops()).toHaveLength(4);
    expect(first.getSnapshot().notice).toBeUndefined(); // offline is no failure
    first.dispose();

    // Restart: a new controller on the same records.
    const second = w.open();
    await second.hydrate();
    const snap = second.getSnapshot();
    expect(snap.loadedOnce).toBe(true);
    expect(snap.pending).toBe(4);
    expect(shape(snap.stacks)).toBe('To do: a b | Doing: u renamed');
    expect(second.card(temp)?.labels.map((l) => l.id)).toEqual([w.label]);

    w.goOnline();
    await second.flush();
    const id = second.resolveId(temp);
    expect(id).toBeGreaterThan(0);
    expect(w.writes()).toEqual([
      `POST /boards/${w.B}/stacks/${w.todo}/cards`,
      `PUT /boards/${w.B}/stacks/${w.todo}/cards/${id}`,
      `PUT ocs:/apps/deck/api/v1.0/cards/${id}/reorder`,
      `PUT /boards/${w.B}/stacks/${w.doing}/cards/${id}/assignLabel`,
    ]);
    expect(w.server.card(id)).toMatchObject({ title: 'renamed', stackId: w.doing, labelIds: [w.label] });
    expect(second.getSnapshot().pending).toBe(0);
    expect(second.getSnapshot().notice).toBeUndefined();
    await second.persisted();
    expect(await w.ops()).toEqual([]);
    expect(await w.records.get(idsKey(w.B))).toEqual({ ids: [[temp, id]] });
    const cached = await w.records.get<{ stacks: DeckStack[] }>(boardKey(w.B));
    expect(shape(cached!.stacks)).toBe('To do: a b | Doing: u renamed');
  });

  it('a restored op that is refused names it', async () => {
    const w = await world();
    const first = await w.loaded();
    w.goOffline();
    first.updateCard(w.a, { title: 'x' });
    await first.flush();
    await first.persisted();
    first.dispose();

    const second = w.open();
    await second.hydrate();
    w.goOnline();
    w.gate.fail({ method: 'PUT' }, 400);
    await second.flush();
    const [refused] = second.getSnapshot().refused;
    expect(refused.message).toMatch(/^Couldn't save "x"\./);
    expect(refused.message).not.toContain('undefined');
  });

  it('ids made after a restart are new: temporary ids and op ids', async () => {
    const w = await world();
    const first = await w.loaded();
    w.goOffline();
    const one = first.createCard(w.todo, 'one');
    await first.flush();
    await first.persisted();
    first.dispose();

    const second = w.open();
    await second.hydrate();
    const two = second.createCard(w.todo, 'two');
    expect(two).not.toBe(one);
    await second.flush();
    await second.persisted();
    const stored = await w.ops();
    expect(stored).toHaveLength(2);
    expect(new Set(stored.map((s) => s.op.opId)).size).toBe(2);
    expect(shape(second.getSnapshot().stacks)).toBe('To do: a b one two | Doing: u');

    w.goOnline();
    await second.flush();
    expect(w.writes().filter((c) => c.startsWith('POST'))).toHaveLength(2);
    expect(second.resolveId(one)).not.toBe(second.resolveId(two));
    expect(shape(second.getSnapshot().stacks)).toBe('To do: a b one two | Doing: u');
  });

  it('a comment queued behind an offline write is kept and sent after a restart (D4)', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.goOffline();
    ctl.updateCard(w.a, { title: 'x' });
    await ctl.flush();
    expect(await ctl.writeComment(w.a, { kind: 'add', message: 'hi' })).toBe(true);
    await ctl.flush();
    await ctl.persisted();
    expect(ctl.getSnapshot().pending).toBe(2);
    expect((await w.ops()).map((s) => s.op.kind)).toEqual(['editCard', 'addComment']);
    ctl.dispose();
    const again = w.open();
    await again.hydrate();
    w.goOnline();
    await again.flush();
    expect(w.writes()).toEqual([`PUT /boards/${w.B}/stacks/${w.todo}/cards/${w.a}`, `POST ocs:/apps/deck/api/v1.0/cards/${w.a}/comments`]);
    expect(again.getSnapshot().pending).toBe(0);
  });
});

describe('coalescing', () => {
  it('an edit never merges ahead of the creation of a tag it assigns', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.goOffline();
    ctl.updateCard(w.a, { title: 'x' });
    const temp = ctl.createLabel('Fresh', 'abcdef')!;
    ctl.assignLabel(w.a, temp);
    await ctl.flush();
    await ctl.persisted();
    expect((await w.ops()).map((s) => s.op.kind)).toEqual(['editCard', 'createLabel', 'editCard']);
    w.goOnline();
    await ctl.flush();
    const id = ctl.resolveId(temp);
    expect(id).toBeGreaterThan(0);
    expect(w.server.card(w.a)).toMatchObject({ title: 'x', labelIds: [id] });
    expect(ctl.card(w.a)?.labels.map((l) => l.id)).toEqual([id]);
  });

  it('merged actions are named by the card when refused', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.goOffline();
    ctl.setDone(w.a, true);
    ctl.assignLabel(w.a, w.label);
    await ctl.flush();
    w.goOnline();
    w.gate.fail({ method: 'PUT' }, 400);
    await ctl.flush();
    expect(ctl.getSnapshot().refused).toEqual([{ opId: expect.any(String), message: expect.stringMatching(/^Couldn't save "a"\./) }]);
  });

  it('two consecutive edits of a card are one stored op with the earliest base', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.goOffline();
    ctl.updateCard(w.a, { title: 'x' });
    ctl.updateCard(w.a, { description: 'y' });
    await ctl.flush();
    await ctl.persisted();
    const stored = await w.ops();
    expect(stored).toHaveLength(1);
    expect(stored[0].op).toMatchObject({ kind: 'editCard', fields: { title: 'x', description: 'y' }, base: { title: 'a' } });
    expect(ctl.getSnapshot().pending).toBe(1);

    w.goOnline();
    await ctl.flush();
    expect(w.writes()).toEqual([`PUT /boards/${w.B}/stacks/${w.todo}/cards/${w.a}`]);
    expect(w.server.card(w.a)).toMatchObject({ title: 'x', description: 'y' });
  });

  it('a running edit is not merged into', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.gate.hold({ method: 'PUT' });
    ctl.updateCard(w.a, { title: 'x' });
    await settle(60);
    ctl.updateCard(w.a, { title: 'y' });
    expect(ctl.getSnapshot().pending).toBe(2);
    w.gate.release();
    await ctl.flush();
    expect(w.server.card(w.a)?.title).toBe('y');
  });

  it('an edit merges into the card’s last op only when that is an edit', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.goOffline();
    ctl.updateCard(w.a, { title: 'x' });
    ctl.updateCard(w.b, { title: 'bb' }); // another card in between
    ctl.updateCard(w.a, { description: 'y' });
    ctl.moveCardToStackEnd(w.a, w.doing);
    ctl.updateCard(w.a, { title: 'z' });
    await ctl.flush();
    await ctl.persisted();
    expect((await w.ops()).map((s) => s.op.kind)).toEqual(['editCard', 'editCard', 'moveCard', 'editCard']);
    w.goOnline();
    await ctl.flush();
    expect(w.server.card(w.a)).toMatchObject({ title: 'z', description: 'y', stackId: w.doing });
    expect(w.server.card(w.b)?.title).toBe('bb');
  });

  it('tags merge with a text edit into one op based on the card as it was', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.goOffline();
    ctl.assignLabel(w.a, w.label);
    ctl.updateCard(w.a, { title: 'x' });
    ctl.assignLabel(w.a, w.other);
    ctl.unassignLabel(w.a, w.label);
    await ctl.flush();
    await ctl.persisted();
    const stored = await w.ops();
    expect(stored).toHaveLength(1);
    expect(stored[0].op).toMatchObject({ kind: 'editCard', fields: { title: 'x', labels: [w.other] }, base: { labels: [] } });
    expect(ctl.card(w.a)?.labels.map((l) => l.id)).toEqual([w.other]);

    w.goOnline();
    await ctl.flush();
    expect(w.server.card(w.a)).toMatchObject({ title: 'x', labelIds: [w.other] });
    expect(w.writes().filter((c) => c.endsWith('Label'))).toEqual([
      `PUT /boards/${w.B}/stacks/${w.todo}/cards/${w.a}/assignLabel`,
    ]);
  });

  it('a tag change after a move still applies against the card as shown', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.goOffline();
    ctl.assignLabel(w.a, w.label);
    ctl.moveCardToStackEnd(w.a, w.doing);
    ctl.unassignLabel(w.a, w.label);
    ctl.assignLabel(w.a, w.other);
    await ctl.flush();
    await ctl.persisted();
    expect((await w.ops()).map((s) => s.op.kind)).toEqual(['editCard', 'moveCard', 'editCard']);
    w.goOnline();
    await ctl.flush();
    expect(w.server.card(w.a)).toMatchObject({ stackId: w.doing, labelIds: [w.other] });
  });
});

describe('a create that already got its server id', () => {
  it('is not sent again after a restart: the stored id is adopted', async () => {
    const w = await world();
    const first = await w.loaded();
    w.goOffline();
    const temp = first.createCard(w.todo, 'new');
    first.updateCard(temp, { title: 'renamed' });
    await first.flush();
    await first.persisted();
    first.dispose();
    // A crash after the POST's answer and the stored id map, before the op's deletion.
    const id = w.server.addCard(w.todo, { title: 'new' });
    await w.records.batch([{ key: idsKey(w.B), value: { ids: [[temp, id]] } }]);

    const second = w.open();
    await second.hydrate();
    w.goOnline();
    await second.flush();
    expect(w.writes()).toEqual([`PUT /boards/${w.B}/stacks/${w.todo}/cards/${id}`]);
    expect(w.server.card(id)?.title).toBe('renamed');
    expect(shape(second.getSnapshot().stacks)).toBe('To do: a b renamed | Doing: u');
    expect(second.getSnapshot().pending).toBe(0);
  });
});

describe('records that pass the checks but can’t be used', () => {
  it('a malformed op blocks sending; hydrate resolves and the board still shows', async () => {
    const w = await world();
    const first = await w.loaded();
    first.dispose();
    await w.records.batch([{ key: opKey(w.B, 1), value: { op: { kind: 'moveCard', opId: 'x', attempts: 0 }, what: 'move' } }]);
    const second = w.open();
    await second.hydrate();
    expect(second.getSnapshot().storage).toBe("Saved changes for this board couldn't be read.");
    expect(shape(second.getSnapshot().stacks)).toBe('To do: a b | Doing: u');
  });

  it('an op that throws when read counts as unreadable', async () => {
    const w = await world();
    const first = await w.loaded();
    const base = first.card(w.a)!;
    first.dispose();
    const op = { kind: 'editCard', opId: 'x', attempts: 0, cardId: w.a, base: { ...base, labels: [null] }, fields: { title: 'x' } };
    await w.records.batch([{ key: opKey(w.B, 1), value: { op, what: 'save "x"' } }]);
    const second = w.open();
    await expect(second.hydrate()).resolves.toBeUndefined();
    expect(second.getSnapshot().storage).toBe("Saved changes for this board couldn't be read.");
    expect(second.getSnapshot().pending).toBe(1);
    expect(shape(second.getSnapshot().stacks)).toBe('To do: a b | Doing: u');
    second.updateCard(w.b, { title: 'bb' });
    expect(second.card(w.b)?.title).toBe('bb');
    w.server.calls.length = 0;
    await second.flush();
    expect(w.writes()).toEqual([]);
    expect(w.records.raw.has(opKey(w.B, 1))).toBe(true);
  });
});

describe('an op that passes the checks but fails to show', () => {
  it('counts as unreadable: hydrate resolves and nothing is sent', async () => {
    const w = await world();
    const first = await w.loaded();
    w.goOffline();
    first.updateCard(w.a, { title: 'x' });
    await first.flush();
    await first.persisted();
    first.dispose();
    const second = w.open();
    jest.spyOn(transforms, 'applyOp').mockImplementationOnce(() => { throw new TypeError('bad op'); });
    await expect(second.hydrate()).resolves.toBeUndefined();
    expect(second.getSnapshot()).toMatchObject({ pending: 1, storage: "Saved changes for this board couldn't be read." });
    expect(shape(second.getSnapshot().stacks)).toBe('To do: a b | Doing: u');
    w.goOnline();
    await second.flush();
    expect(w.writes()).toEqual([]);
    expect(await w.ops()).toHaveLength(1);
  });
});

describe('the board cache', () => {
  it('shows the board offline from the cache, before any request', async () => {
    const w = await world();
    const first = await w.loaded();
    first.dispose();
    w.goOffline();
    w.server.calls.length = 0;

    const placeholder: DeckBoard = { id: w.B, title: '', color: '', archived: false, labels: [], canManage: true };
    const second = w.open({}, placeholder);
    await second.hydrate();
    const snap = second.getSnapshot();
    expect(snap.loadedOnce).toBe(true);
    expect(snap.board.title).toBe('Board');
    expect(snap.board.labels.length).toBeGreaterThan(0);
    expect(shape(snap.stacks)).toBe('To do: a b | Doing: u');
    expect(w.server.calls).toEqual([]);
    await expect(second.refresh()).rejects.toBeInstanceOf(OfflineError);
    expect(shape(second.getSnapshot().stacks)).toBe('To do: a b | Doing: u');
  });

  it('a board never read shows its loading state', async () => {
    const w = await world();
    const ctl = w.open();
    await ctl.hydrate();
    expect(ctl.getSnapshot().loadedOnce).toBe(false);
  });

  it('a refresh replaces the cache', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.server.tamper(w.a, { title: 'elsewhere' });
    await ctl.refresh();
    await ctl.persisted();
    const cached = await w.records.get<{ stacks: DeckStack[] }>(boardKey(w.B));
    expect(shape(cached!.stacks)).toBe('To do: elsewhere b | Doing: u');
  });

  it('an op is deleted from the store only with its commit', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.gate.hold({ method: 'PUT' });
    ctl.updateCard(w.a, { title: 'x' });
    await settle(60);
    expect(await w.ops()).toHaveLength(1); // stored before it was sent, still there while it runs
    expect(w.server.calls).toContain(`GET /boards/${w.B}/stacks/${w.todo}/cards/${w.a}`); // it is running
    w.gate.release();
    await ctl.flush();
    await ctl.persisted();
    expect(await w.ops()).toEqual([]);
    const removal = w.records.batches.find((b) => b.deletes.some((k) => k.startsWith(opPrefix(w.B))))!;
    const board = removal.puts.find((p) => p.key === boardKey(w.B))?.value as { stacks: DeckStack[] };
    expect(shape(board.stacks)).toBe('To do: x b | Doing: u');
  });
});

describe('storage trouble', () => {
  it('nothing is sent until the op is stored; the error shows and recovery sends it', async () => {
    const w = await world();
    const { timers, fire } = manualTimers();
    const ctl = await w.loaded({ timers });
    w.records.failing = true;
    w.server.calls.length = 0;
    ctl.updateCard(w.a, { title: 'x' });
    await ctl.flush();
    expect(w.writes()).toEqual([]);
    expect(ctl.getSnapshot().storage).toBe("Changes couldn't be saved on this device.");
    expect(ctl.getSnapshot().pending).toBe(1);

    w.records.failing = false;
    fire();
    await settle(60);
    await ctl.flush();
    expect(w.server.card(w.a)?.title).toBe('x');
    expect(ctl.getSnapshot().storage).toBeUndefined();
    await ctl.persisted();
    expect(await w.ops()).toEqual([]);
  });

  it('a corrupt op record blocks sending for the board and is left as it is', async () => {
    const w = await world();
    const first = await w.loaded();
    first.dispose();
    w.records.raw.set(opKey(w.B, 1), '{nope');

    const second = w.open();
    await second.hydrate();
    expect(second.getSnapshot().storage).toBe("Saved changes for this board couldn't be read.");
    expect(second.getSnapshot().pending).toBe(1);
    w.server.calls.length = 0;
    second.updateCard(w.a, { title: 'x' });
    await second.flush();
    expect(w.writes()).toEqual([]);
    expect(second.getSnapshot().pending).toBe(2);
    expect(w.records.raw.get(opKey(w.B, 1))).toBe('{nope');
    await second.persisted();
    const stored = await w.records.scan(opPrefix(w.B), { onCorrupt: () => undefined });
    expect(stored).toHaveLength(1); // the new edit is stored, under another key
    expect(stored[0].key).not.toBe(opKey(w.B, 1));
  });

  it('an unreadable id map blocks sending', async () => {
    const w = await world();
    const first = await w.loaded();
    first.dispose();
    w.records.raw.set(idsKey(w.B), '{nope');
    const second = w.open();
    await second.hydrate();
    expect(second.getSnapshot().storage).toBe("Saved changes for this board couldn't be read.");
    w.server.calls.length = 0;
    second.updateCard(w.a, { title: 'x' });
    await second.flush();
    expect(w.writes()).toEqual([]);
  });
});

// D5: a board created here moves to its server id only with every record of it readable (an
// unreadable one would be left behind under the temporary id and cleared as garbage later).
describe('moving a created board\'s records', () => {
  it('refuses while one of them can\'t be read; a cache that can\'t be read goes', async () => {
    const records = new TestStore();
    const op = { op: { kind: 'createStack', tempId: -7, title: 'a', order: 0, opId: 'x', attempts: 0 }, what: 'add' };
    await records.batch([{ key: opKey(-5, 2), value: op }]);
    records.raw.set(boardKey(-5), '{nope');
    const batch = await movedBoardRecords(records, -5, 9);
    expect(batch.puts.map((p) => p.key)).toEqual([opKey(9, 2)]);
    expect(batch.deletes.sort()).toEqual([boardKey(-5), opKey(-5, 2)].sort());
    records.raw.set(opKey(-5, 1), '{nope');
    await expect(movedBoardRecords(records, -5, 9)).rejects.toBeInstanceOf(BoardRecordsUnreadable);
    records.raw.delete(opKey(-5, 1));
    records.raw.set(idsKey(-5), '{nope');
    await expect(movedBoardRecords(records, -5, 9)).rejects.toBeInstanceOf(BoardRecordsUnreadable);
  });
});
