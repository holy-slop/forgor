import { HttpError, OfflineError } from '../../errors';
import { ConflictCenter, type Conflict } from '../../sync/conflicts';
import { MemorySyncStore } from '../../sync/store';
import { DeckBoardController, MAX_ATTEMPTS } from '../boardController';
import { writeCardFields } from '../client';
import { MemoryDeckStore } from '../memoryStore';
import type { OpQueue } from '../opQueue';
import { DeckRefusal, deckHttpError } from '../transport';
import type { DeckStack } from '../types';
import { gatedDeckServer } from './helpers/gates';

/**
 * D3: Deck merges (catalogue #32-#47), conflicts in the ConflictCenter, the hold rules (decision 12),
 * the failure policy (decision 10) and uncertain creates (decision 8).
 */

const NOW = new Date('2026-12-15T12:00:00Z');

/** `device`: this device's clock; `server`: the server's (each may be off). */
async function world({ device = () => NOW, server: serverNow = () => NOW }: { device?: () => Date; server?: () => Date } = {}) {
  const server = gatedDeckServer({ user: { uid: 'alice', displayName: 'Alice' }, now: serverNow });
  const B = server.addBoard({ title: 'Board', color: '0082C9' });
  const todo = server.addStack(B, { title: 'To do', order: 0 });
  const doing = server.addStack(B, { title: 'Doing', order: 1 });
  const a = server.addCard(todo, { title: 'Buy milk today', order: 0, description: 'one\ntwo\nthree' });
  const b = server.addCard(todo, { title: 'b', order: 1 });
  const c = server.addCard(todo, { title: 'c', order: 2 });
  const u = server.addCard(doing, { title: 'u', order: 0 });
  const deck = new MemoryDeckStore(server);
  /** Another client (the Deck web app). */
  const cloud = new MemoryDeckStore(server);
  const records = new MemorySyncStore();
  const conflicts = new ConflictCenter(records, () => NOW);
  const [board] = await deck.listBoards();
  const ctl = new DeckBoardController(deck, board, { records, conflicts, now: device });
  await ctl.hydrate();
  await ctl.refresh();
  const labels = server.board(B)!.labels;
  const ref = (card: number) => ({ boardId: B, stackId: server.card(card)!.stackId, cardId: card });
  const only = (kind?: Conflict['kind']): Conflict => {
    const list = conflicts.getSnapshot().conflicts.filter((x) => !kind || x.kind === kind);
    expect(list).toHaveLength(1);
    return list[0];
  };
  const writes = () => server.calls.filter((call) => !call.startsWith('GET') && !call.startsWith('ocs:GET'));
  const settle = async () => {
    await ctl.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await ctl.flush();
  };
  return { server, B, todo, doing, a, b, c, u, deck, cloud, records, conflicts, ctl, labels, ref, only, writes, settle };
}

const shape = (stacks: DeckStack[]) =>
  stacks.map((s) => `${s.title}: ${s.cards.map((c) => c.title).join(' ')}`).join(' | ');

describe('card fields (#32-#35, #42)', () => {
  it('#32 merges word changes to the title and line changes to the description', async () => {
    const w = await world();
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy milk today please', description: 'one\ntwo\nthree\nfour' });
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today', description: 'zero\none\ntwo\nthree' });
    await w.settle();
    expect(w.server.card(w.a)).toMatchObject({ title: 'Buy oat milk today please', description: 'zero\none\ntwo\nthree\nfour' });
    expect(w.ctl.card(w.a)).toMatchObject({ title: 'Buy oat milk today please' });
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0 });
    expect(w.ctl.getSnapshot().notice).toBeUndefined();
  });

  it('#32 an overlapping title edit holds the card on a text conflict; a text choice resolves it', async () => {
    const w = await world();
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy soy milk today' });
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    await w.settle();
    const conflict = w.only('fields');
    expect(conflict).toMatchObject({
      owner: { kind: 'board', id: w.B },
      object: { type: 'card', key: String(w.a), where: 'Board › To do' },
      fields: [{ field: 'title', type: 'text', base: 'Buy milk today', mine: 'Buy oat milk today', cloud: 'Buy soy milk today' }],
    });
    expect(w.server.card(w.a)?.title).toBe('Buy soy milk today'); // nothing written
    expect(w.ctl.getSnapshot()).toMatchObject({ held: [w.a], pending: 1 });
    expect(w.ctl.card(w.a)?.title).toBe('Buy oat milk today'); // mine stays shown

    await w.conflicts.resolve(conflict.id, { kind: 'fields', choices: { title: { text: 'Buy oat and soy milk today' } } });
    await w.settle();
    expect(w.server.card(w.a)?.title).toBe('Buy oat and soy milk today');
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(w.ctl.getSnapshot()).toMatchObject({ held: [], pending: 0 });
  });

  it('a held card stays editable: the conflict shows the new "mine", which Keep Mine applies', async () => {
    const w = await world();
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy soy milk today' });
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    await w.settle();
    w.ctl.updateCard(w.a, { title: 'Buy almond milk today', description: 'mine' });
    await w.settle();
    const conflict = w.only('fields');
    expect(conflict.fields?.[0].mine).toBe('Buy almond milk today');
    expect(w.ctl.getSnapshot().held).toEqual([w.a]); // a new edit doesn't resolve it
    expect(w.server.card(w.a)?.description).toBe('one\ntwo\nthree');
    await w.conflicts.resolve(conflict.id, { kind: 'fields', choices: { title: 'mine' } });
    await w.settle();
    expect(w.server.card(w.a)).toMatchObject({ title: 'Buy almond milk today', description: 'mine' });
  });

  it('a resolution that meets a newer cloud change gives a new conflict', async () => {
    const w = await world();
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy soy milk today' });
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    await w.settle();
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy rice milk today' });
    await w.conflicts.resolve(w.only().id, { kind: 'fields', choices: { title: 'mine' } });
    await w.settle();
    expect(w.only('fields').fields?.[0]).toMatchObject({ base: 'Buy soy milk today', cloud: 'Buy rice milk today' });
    expect(w.server.card(w.a)?.title).toBe('Buy rice milk today');
  });

  it('#33 the due date changed on both sides is a scalar conflict; Use Cloud writes nothing', async () => {
    const w = await world();
    await writeCardFields(w.cloud, w.ref(w.a), { duedate: '2026-12-20' });
    w.ctl.updateCard(w.a, { duedate: '2026-12-22', title: 'Buy milk' });
    await w.settle();
    const conflict = w.only('fields');
    expect(conflict.fields).toEqual([expect.objectContaining({ field: 'duedate', type: 'scalar', mine: '2026-12-22', cloud: '2026-12-20' })]);
    expect(w.server.card(w.a)?.title).toBe('Buy milk today'); // the auto-merged title waits with the op
    w.server.calls.length = 0;
    await w.conflicts.resolve(conflict.id, { kind: 'fields', choices: { duedate: 'cloud' } });
    await w.settle();
    expect(w.ctl.card(w.a)).toMatchObject({ duedate: '2026-12-20', title: 'Buy milk' });
    expect(w.server.card(w.a)?.title).toBe('Buy milk');
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  it('#34 done here and an edit in the cloud merge; both done keeps the cloud time', async () => {
    const w = await world();
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy milk' });
    w.ctl.setDone(w.a, true);
    await w.settle();
    expect(w.server.card(w.a)).toMatchObject({ title: 'Buy milk', done: '2026-12-15T12:00:00+00:00' });
    await w.cloud.setDone(w.ref(w.b), true);
    const cloudDone = w.server.card(w.b)!.done;
    w.ctl.setDone(w.b, true);
    await w.settle();
    expect(w.server.card(w.b)!.done).toBe(cloudDone);
    // Reopened here while the cloud changed something else: reopened.
    await writeCardFields(w.cloud, w.ref(w.a), { description: 'cloud' });
    w.ctl.setDone(w.a, false);
    await w.settle();
    expect(w.server.card(w.a)).toMatchObject({ done: null, description: 'cloud' });
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  it('#35 tags merge as sets by id', async () => {
    const w = await world();
    const [l0, l1, l2] = w.labels.map((l) => l.id);
    w.ctl.assignLabel(w.a, l0);
    await w.settle();
    await w.cloud.assignLabel(w.ref(w.a), l2);
    await w.cloud.removeLabel(w.ref(w.a), l0);
    w.ctl.assignLabel(w.a, l1);
    await w.settle();
    expect([...w.server.card(w.a)!.labelIds].sort()).toEqual([l1, l2].sort());
    expect(w.ctl.card(w.a)?.labels.map((l) => l.id).sort()).toEqual([l1, l2].sort());
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  it('#42 fields Forgor does not edit stay the cloud’s: the PUT echoes a start date set elsewhere', async () => {
    const w = await world();
    w.server.tamper(w.a, { startdate: '2026-12-10T08:00:00+00:00' });
    w.ctl.updateCard(w.a, { title: 'Buy milk' });
    await w.settle();
    expect(w.server.card(w.a)).toMatchObject({ title: 'Buy milk', startdate: '2026-12-10T08:00:00+00:00' });
  });

  it('an op that stopped part-way runs again quietly: what it wrote is no conflict', async () => {
    const w = await world();
    w.server.gate.fail({ method: 'PUT', path: /cards\/\d+$/ }, 'offline');
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    w.ctl.assignLabel(w.a, w.labels[0].id);
    await w.ctl.flush();
    expect(w.server.card(w.a)?.labelIds).toEqual([w.labels[0].id]); // the assign landed before the failure
    expect(w.ctl.getSnapshot().pending).toBe(1);
    await w.settle();
    expect(w.server.card(w.a)).toMatchObject({ title: 'Buy oat milk today', labelIds: [w.labels[0].id] });
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, refused: [] });
    expect(w.ctl.getSnapshot().notice).toBeUndefined();
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
  });
});

describe('tags gone, moves and order (#36-#38)', () => {
  it.each(['recreate', 'drop'])('#36 a tag assigned here and deleted in the cloud: %s', async (choice) => {
    const w = await world();
    const gone = w.labels[1];
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    w.ctl.assignLabel(w.a, gone.id);
    await w.cloud.deleteLabel(w.B, gone.id);
    await w.settle();
    const conflict = w.only('labelGone');
    expect(conflict.options?.map((o) => o.id)).toEqual(['recreate', 'drop']);
    expect(w.server.card(w.a)?.title).toBe('Buy milk today');
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    const card = w.server.card(w.a)!;
    expect(card.title).toBe('Buy oat milk today');
    const recreated = w.server.board(w.B)!.labels.find((l) => l.title === gone.title);
    if (choice === 'recreate') {
      expect(recreated).toMatchObject({ color: gone.color });
      expect(card.labelIds).toEqual([recreated!.id]);
    } else {
      expect(recreated).toBeUndefined();
      expect(card.labelIds).toEqual([]);
    }
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, held: [] });
  });

  it.each(['recreate', 'drop'])('#36 found after another assign landed: a removal made while held is kept after %s', async (choice) => {
    const w = await world();
    const [kept, gone] = w.labels;
    w.ctl.assignLabel(w.a, kept.id);
    w.ctl.assignLabel(w.a, gone.id);
    await w.cloud.deleteLabel(w.B, gone.id);
    await w.settle();
    const conflict = w.only('labelGone');
    // The first assign landed before the second found its tag gone.
    expect(w.server.card(w.a)?.labelIds).toEqual([kept.id]);
    expect(w.ctl.card(w.a)?.labels.map((l) => l.id)).toContain(kept.id);
    // The user takes the landed tag off again while the edit waits.
    w.ctl.unassignLabel(w.a, kept.id);
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    // The removal wins over the assign that landed; Recreate still assigns the recreated tag.
    const recreated = w.server.board(w.B)!.labels.find((l) => l.title === gone.title);
    expect(w.server.card(w.a)?.labelIds).toEqual(choice === 'recreate' ? [recreated!.id] : []);
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, held: [] });
  });

  it.each(['recreate', 'drop'])('#36 a tag added while the held tag waits is kept, and the held tag shows: %s', async (choice) => {
    const w = await world();
    const [other, gone] = w.labels;
    w.ctl.assignLabel(w.a, gone.id);
    await w.cloud.deleteLabel(w.B, gone.id);
    await w.settle();
    const conflict = w.only('labelGone');
    // The board no longer lists it, but the card shows it while the conflict waits.
    expect(w.ctl.card(w.a)?.labels.map((l) => l.id)).toEqual([gone.id]);
    w.ctl.assignLabel(w.a, other.id);
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    const recreated = w.server.board(w.B)!.labels.find((l) => l.title === gone.title);
    expect(w.server.card(w.a)?.labelIds.sort()).toEqual((choice === 'recreate' ? [other.id, recreated!.id] : [other.id]).sort());
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, held: [] });
  });

  it('a queued assign of a tag the cloud deleted survives a later tag edit and asks (#36)', async () => {
    const w = await world();
    const [other, gone] = w.labels;
    w.server.gate.fail({ method: 'GET', path: /cards\/\d+$/ }, 'offline');
    w.ctl.assignLabel(w.a, gone.id);
    await w.ctl.flush();
    expect(w.ctl.getSnapshot().pending).toBe(1);
    await w.cloud.deleteLabel(w.B, gone.id);
    await w.ctl.refresh();
    w.ctl.assignLabel(w.a, other.id);
    await w.settle();
    const conflict = w.only('labelGone');
    expect(conflict.object.title).toBe('Buy milk today');
    expect(w.ctl.getSnapshot().held).toEqual([w.a]);
    // Drop sends the rest of the edit: the other tag.
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: 'drop' });
    await w.settle();
    expect(w.server.card(w.a)?.labelIds).toEqual([other.id]);
  });

  it.each(['mine', 'cloud'])('#37 moved to different columns on each side: %s', async (choice) => {
    const w = await world();
    const done = w.server.addStack(w.B, { title: 'Done', order: 2 });
    await w.ctl.refresh();
    w.ctl.moveCardToStackEnd(w.a, w.doing);
    await w.cloud.moveCard(w.ref(w.a), { stackId: done, order: 0 });
    await w.settle();
    const conflict = w.only('moveClash');
    expect(conflict.options).toEqual([{ id: 'mine', label: 'Move to Doing' }, { id: 'cloud', label: 'Keep in Done' }]);
    expect(w.server.card(w.a)?.stackId).toBe(done);
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    expect(w.server.card(w.a)?.stackId).toBe(choice === 'mine' ? w.doing : done);
    expect(w.ctl.card(w.a)?.stackId).toBe(choice === 'mine' ? w.doing : done);
    expect(w.ctl.getSnapshot().pending).toBe(0);
  });

  it('#38 order within a column: the local move wins among the cloud’s order', async () => {
    const w = await world();
    await w.cloud.moveCard(w.ref(w.c), { stackId: w.todo, order: 0 }); // cloud: c a b
    w.ctl.moveCard(w.b, w.todo, 0);
    await w.settle();
    await w.ctl.refresh();
    expect(shape(w.ctl.getSnapshot().stacks)).toBe('To do: b c Buy milk today | Doing: u');
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
  });
});

it('#38 the cloud made the same column move: the local index still applies', async () => {
  const w = await world();
  await w.cloud.moveCard(w.ref(w.a), { stackId: w.doing, order: 1 }); // cloud: Doing u a
  w.ctl.moveCard(w.a, w.doing, 0);
  await w.settle();
  await w.ctl.refresh();
  expect(shape(w.ctl.getSnapshot().stacks)).toBe('To do: b c | Doing: Buy milk today u');
  expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
});

describe('cards gone or archived (#39-#41)', () => {
  it.each(['unarchive', 'keepArchived'])('#39 edited here, archived in the cloud: %s', async (choice) => {
    const w = await world();
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    await w.cloud.setArchived(w.ref(w.a), true);
    await w.settle();
    const conflict = w.only('editedDeleted');
    expect(conflict.options?.map((o) => o.id)).toEqual(['unarchive', 'keepArchived']);
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    if (choice === 'unarchive') {
      expect(w.server.card(w.a)).toMatchObject({ archived: false, title: 'Buy oat milk today' });
      expect(w.ctl.card(w.a)?.title).toBe('Buy oat milk today');
    } else {
      expect(w.server.card(w.a)).toMatchObject({ archived: true, title: 'Buy milk today' });
      expect(w.ctl.card(w.a)).toBeUndefined();
    }
    expect(w.ctl.getSnapshot().pending).toBe(0);
  });

  it.each(['restore', 'accept'])('#40 edited here, deleted in the cloud: %s', async (choice) => {
    const w = await world();
    const tag = w.labels[0].id;
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    w.ctl.assignLabel(w.a, tag);
    w.ctl.moveCard(w.a, w.todo, 1);
    await w.cloud.deleteCard(w.ref(w.a));
    await w.settle();
    const conflict = w.only('editedDeleted');
    expect(conflict.options?.map((o) => o.id)).toEqual(['restore', 'accept']);
    expect(conflict.detail?.texts).toContain('Buy oat milk today');
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    const restored = w.ctl.getSnapshot().stacks[0].cards.find((card) => card.title === 'Buy oat milk today');
    if (choice === 'restore') {
      expect(restored).toBeDefined();
      expect(w.ctl.resolveId(restored!.id)).not.toBe(w.a);
      expect(w.server.card(w.ctl.resolveId(restored!.id))).toMatchObject({ title: 'Buy oat milk today', description: 'one\ntwo\nthree', labelIds: [tag] });
    } else {
      expect(restored).toBeUndefined();
    }
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, held: [], refused: [] });
  });

  it.each(['delete', 'keep'])('#40 deleted here, edited in the cloud: %s', async (choice) => {
    const w = await world();
    w.ctl.deleteCard(w.a);
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy milk tomorrow' });
    await w.settle();
    const conflict = w.only('deletedEdited');
    expect(conflict.options?.map((o) => o.id)).toEqual(['delete', 'keep']);
    expect(w.server.card(w.a)?.deletedAt).toBe(0);
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    if (choice === 'delete') {
      expect(w.server.card(w.a)?.deletedAt).toBeGreaterThan(0);
      expect(w.ctl.card(w.a)).toBeUndefined();
    } else {
      expect(w.server.card(w.a)?.deletedAt).toBe(0);
      expect(w.ctl.card(w.a)?.title).toBe('Buy milk tomorrow');
    }
  });

  it('#40 deleted on both sides, or deleted here after only a move elsewhere, needs no question', async () => {
    const w = await world();
    w.ctl.deleteCard(w.a);
    w.ctl.deleteCard(w.b);
    await w.cloud.deleteCard(w.ref(w.a));
    await w.cloud.moveCard(w.ref(w.b), { stackId: w.doing, order: 0 });
    await w.settle();
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(w.server.card(w.b)?.deletedAt).toBeGreaterThan(0);
  });

  it.each(['recreate', 'discard'])('#41 created and moved here into a column the cloud deleted: %s', async (choice) => {
    const w = await world();
    w.server.gate.fail({}, 'offline');
    const temp = w.ctl.createCard(w.doing, 'new card');
    await w.ctl.flush(); // offline: queued
    expect(w.ctl.getSnapshot().pending).toBe(1);
    await w.cloud.deleteStack(w.B, w.doing);
    await w.settle();
    const conflict = w.only('containerGone');
    expect(conflict.options?.map((o) => o.id)).toEqual(['recreate', 'discard']);
    expect(conflict.object.where).toBe('Board › Doing');
    expect(w.ctl.resolveId(temp)).toBeLessThan(0);
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    const stacks = w.ctl.getSnapshot().stacks;
    if (choice === 'recreate') {
      expect(shape(stacks)).toBe('To do: Buy milk today b c | Doing: new card');
      expect(w.server.card(w.ctl.resolveId(temp))?.stackId).toBe(stacks[1].id);
      expect(stacks[1].id).not.toBe(w.doing);
    } else {
      expect(shape(stacks)).toBe('To do: Buy milk today b c');
    }
    expect(w.ctl.getSnapshot().pending).toBe(0);
  });

  it('#41 a move into a column the cloud deleted asks too', async () => {
    const w = await world();
    w.ctl.moveCardToStackEnd(w.a, w.doing);
    await w.cloud.deleteStack(w.B, w.doing);
    await w.settle();
    expect(w.only('containerGone').options?.map((o) => o.id)).toEqual(['recreate', 'discard']);
  });
});

describe('columns, tags and the board (#43-#47)', () => {
  it('#43 a column renamed on both sides is a fields conflict; column order merges', async () => {
    const w = await world();
    await w.cloud.updateStack(w.B, w.doing, { title: 'Busy' });
    w.ctl.renameStack(w.doing, 'In progress');
    await w.settle();
    const conflict = w.only('fields');
    expect(conflict).toMatchObject({ object: { type: 'stack', key: String(w.doing) }, fields: [{ field: 'title', mine: 'In progress', cloud: 'Busy' }] });
    await w.conflicts.resolve(conflict.id, { kind: 'fields', choices: { title: 'mine' } });
    await w.settle();
    expect(w.ctl.getSnapshot().stacks.map((s) => s.title)).toEqual(['To do', 'In progress']);

    const third = w.server.addStack(w.B, { title: 'Third', order: 2 });
    await w.cloud.updateStack(w.B, third, { order: -1 }); // the cloud moved Third first
    w.ctl.moveStack(w.doing, 0);
    await w.settle();
    await w.ctl.refresh();
    expect(w.ctl.getSnapshot().stacks.map((s) => s.title)).toEqual(['In progress', 'Third', 'To do']);
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  it.each(['recreate', 'accept'])('#43 a column renamed here and deleted in the cloud: %s; a card added to it later follows', async (choice) => {
    const w = await world();
    w.ctl.renameStack(w.doing, 'In progress');
    w.ctl.createCard(w.doing, 'later card');
    await w.cloud.deleteStack(w.B, w.doing);
    await w.settle();
    const conflict = w.only('editedDeleted');
    expect(conflict.options?.map((o) => o.id)).toEqual(['recreate', 'accept']);
    expect(w.server.calls.filter((c) => c.startsWith('POST'))).toEqual([]); // the card waits for the column
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    if (choice === 'recreate') {
      expect(shape(w.ctl.getSnapshot().stacks)).toBe('To do: Buy milk today b c | In progress: later card');
      expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, held: [] });
    } else {
      // The card's column is gone: its own question comes next.
      expect(w.only('containerGone').object.title).toBe('later card');
    }
  });

  it.each(['recreate', 'accept'])('#46 a tag renamed here and deleted in the cloud: %s; a later assignment follows', async (choice) => {
    const w = await world();
    const tag = w.labels[0];
    w.ctl.updateLabel(tag.id, { title: 'Crimson' });
    w.ctl.assignLabel(w.b, tag.id);
    await w.cloud.deleteLabel(w.B, tag.id);
    await w.settle();
    const conflict = w.only('editedDeleted');
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    if (choice === 'recreate') {
      const crimson = w.server.board(w.B)!.labels.find((l) => l.title === 'Crimson');
      expect(crimson).toBeDefined();
      expect(w.server.card(w.b)?.labelIds).toEqual([crimson!.id]);
      expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, held: [] });
    } else {
      expect(w.only('labelGone').object.title).toBe('b');
    }
  });

  it.each(['delete', 'keep'])('#44 a column deleted here while the cloud added a card: %s', async (choice) => {
    const w = await world();
    w.ctl.deleteStack(w.doing);
    await w.cloud.createCard(w.B, w.doing, { title: 'from the web', order: 5 });
    await w.settle();
    const conflict = w.only('containerDeleteChanged');
    expect(conflict).toMatchObject({ object: { type: 'stack' }, detail: { affected: ['from the web'] } });
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: choice });
    await w.settle();
    expect(w.ctl.getSnapshot().stacks.map((s) => s.title)).toEqual(choice === 'delete' ? ['To do'] : ['To do', 'Doing']);
  });

  it('#45 a tag created here with a name the cloud already has is adopted, no POST', async () => {
    const w = await world();
    w.server.gate.fail({}, 'offline');
    const temp = w.ctl.createLabel('Urgent', 'ff0000')!;
    w.ctl.assignLabel(w.a, temp);
    await w.ctl.flush(); // offline: queued
    expect(w.ctl.getSnapshot().pending).toBe(2);
    const theirs = await w.cloud.createLabel(w.B, { title: 'urgent', color: '00ff00' });
    w.server.calls.length = 0;
    await w.settle();
    expect(w.ctl.resolveId(temp)).toBe(theirs.id);
    expect(w.writes().filter((call) => call.startsWith('POST'))).toEqual([]);
    expect(w.server.card(w.a)?.labelIds).toEqual([theirs.id]);
    expect(w.server.board(w.B)!.labels.filter((l) => l.title.toLowerCase() === 'urgent')).toHaveLength(1);
  });

  it('#45 a tag renamed here to a name the cloud has merges into that tag', async () => {
    const w = await world();
    const [first, second] = w.labels;
    w.ctl.assignLabel(w.a, first.id);
    await w.settle();
    await w.cloud.updateLabel(w.B, second.id, { title: 'Shared' });
    w.ctl.updateLabel(first.id, { title: 'shared' });
    await w.settle();
    expect(w.server.board(w.B)!.labels.some((l) => l.id === first.id)).toBe(false);
    expect(w.server.card(w.a)?.labelIds).toEqual([second.id]);
    expect(w.ctl.card(w.a)?.labels.map((l) => l.id)).toEqual([second.id]);
  });

  it('#46 a tag’s name and colour changed on both sides are fields conflicts', async () => {
    const w = await world();
    const tag = w.labels[0];
    await w.cloud.updateLabel(w.B, tag.id, { title: 'Theirs', color: '00ff00' });
    w.ctl.updateLabel(tag.id, { title: 'Mine', color: '#ff0000' });
    await w.settle();
    const conflict = w.only('fields');
    expect(conflict.object).toMatchObject({ type: 'label', key: String(tag.id) });
    expect(conflict.fields?.map((f) => f.field)).toEqual(['title', 'color']);
    await w.conflicts.resolve(conflict.id, { kind: 'fields', choices: { title: 'mine', color: 'cloud' } });
    await w.settle();
    expect(w.server.board(w.B)!.labels.find((l) => l.id === tag.id)).toMatchObject({ title: 'Mine', color: '00FF00' });
  });

  it('#47 the board’s name changed on both sides is a fields conflict', async () => {
    const w = await world();
    await w.cloud.updateBoard(w.B, { title: 'Theirs' });
    w.ctl.updateBoard({ title: 'Mine' });
    await w.settle();
    const conflict = w.only('fields');
    expect(conflict.object).toMatchObject({ type: 'board', key: String(w.B) });
    await w.conflicts.resolve(conflict.id, { kind: 'fields', choices: { title: 'cloud' } });
    await w.settle();
    expect(w.server.board(w.B)?.title).toBe('Theirs');
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, board: { title: 'Theirs' } });
  });

  it.each(['archiveBoard', 'deleteBoard'] as const)('#47 %s here while the cloud added a card asks first', async (method) => {
    const w = await world();
    w.ctl[method]();
    await w.cloud.createCard(w.B, w.todo, { title: 'new elsewhere', order: 9 });
    await w.settle();
    const conflict = w.only('containerDeleteChanged');
    expect(conflict.object.type).toBe('board');
    expect(w.server.board(w.B)).toMatchObject({ archived: false, deletedAt: 0 });
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: 'delete' });
    await w.settle();
    expect(w.ctl.getSnapshot().removed).toBe(true);
  });

  it('#47 the board deleted in the cloud with changes waiting here: Discard drops them', async () => {
    const w = await world();
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    w.ctl.updateCard(w.b, { title: 'bb' });
    await w.cloud.deleteBoard(w.B);
    await w.settle();
    const conflict = w.only('containerGone');
    expect(conflict).toMatchObject({ object: { type: 'board' }, options: [{ id: 'discard' }] });
    expect(conflict.detail?.texts).toEqual(expect.arrayContaining(['Buy oat milk today', 'bb']));
    expect(w.ctl.getSnapshot().pending).toBe(2);
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' });
    await w.settle();
    expect(w.ctl.getSnapshot().pending).toBe(0);
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
  });
});

describe('hold rules (decision 12)', () => {
  it('a held card edit holds a later move of the card and a delete of its column; another card’s edit runs', async () => {
    const w = await world();
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy soy milk today' });
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    w.ctl.moveCardToStackEnd(w.a, w.doing);
    w.ctl.updateCard(w.b, { title: 'bb' });
    w.ctl.deleteStack(w.todo);
    await w.settle();
    w.only('fields');
    expect(w.server.card(w.a)?.stackId).toBe(w.todo);
    expect(w.server.card(w.b)?.title).toBe('bb');
    expect(w.server.board(w.B) && w.server.card(w.c)?.deletedAt).toBe(0);
    expect(w.ctl.getSnapshot().pending).toBe(3);
    expect(w.ctl.getSnapshot().held).toEqual([w.a]);

    await w.conflicts.resolve(w.only().id, { kind: 'fields', choices: { title: 'mine' } });
    await w.settle();
    expect(w.server.card(w.a)).toMatchObject({ title: 'Buy oat milk today', stackId: w.doing });
    expect(w.ctl.getSnapshot().stacks.map((s) => s.title)).toEqual(['Doing']);
  });

  it('holds survive a restart; a hold whose conflict is missing is released', async () => {
    const w = await world();
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy soy milk today' });
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    await w.settle();
    await w.ctl.persisted();
    w.ctl.dispose();

    const conflicts = new ConflictCenter(w.records, () => NOW);
    await conflicts.hydrate();
    const again = new DeckBoardController(new MemoryDeckStore(w.server), w.ctl.getSnapshot().board, { records: w.records, conflicts, now: () => NOW });
    await again.hydrate();
    expect(again.releaseOrphanHolds()).toBe(0);
    expect(again.getSnapshot().held).toEqual([w.a]);
    await again.flush();
    expect(w.server.card(w.a)?.title).toBe('Buy soy milk today');

    // The conflict went missing (a crash between the two writes): the edit merges again.
    await conflicts.dropOwner({ kind: 'board', id: w.B });
    expect(again.releaseOrphanHolds()).toBe(1);
    expect(again.getSnapshot().held).toEqual([]);
    await again.flush();
    expect(again.getSnapshot().held).toEqual([w.a]); // the same overlap, asked again
    expect(conflicts.getSnapshot().conflicts).toHaveLength(1);
    expect(w.server.card(w.a)?.title).toBe('Buy soy milk today');
  });

  it('a conflict that can’t be stored holds nothing: the storage trouble shows and nothing is sent', async () => {
    const w = await world();
    const record = jest.spyOn(w.conflicts, 'record').mockRejectedValueOnce(new Error('disk full'));
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy soy milk today' });
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    await w.ctl.flush();
    expect(w.ctl.getSnapshot()).toMatchObject({ held: [], storage: "Changes couldn't be saved on this device." });
    expect(w.server.card(w.a)?.title).toBe('Buy soy milk today');
    record.mockRestore();
    await w.settle();
    expect(w.ctl.getSnapshot()).toMatchObject({ held: [w.a] });
    expect(w.ctl.getSnapshot().storage).toBeUndefined();
  });
});

describe('a conflict that couldn\'t be stored', () => {
  async function unstored() {
    const w = await world();
    jest.spyOn(w.conflicts, 'record').mockRejectedValueOnce(new Error('disk full'));
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy soy milk today' });
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    await w.ctl.flush();
    expect(w.ctl.getSnapshot().storage).toBe("Changes couldn't be saved on this device.");
    return w;
  }

  it('its storage line goes when the op is discarded', async () => {
    const w = await unstored();
    // Not refused nor held: no banner offers it, so the test reaches into the queue for its id.
    const [op] = (w.ctl as unknown as { queue: OpQueue }).queue.ops;
    w.ctl.discardOp(op.opId);
    expect(w.ctl.getSnapshot().storage).toBeUndefined();
  });

  it('it stays when an unrelated op is discarded', async () => {
    const w = await unstored();
    w.ctl.updateCard(w.b, { title: 'b2' });
    const other = (w.ctl as unknown as { queue: OpQueue }).queue.ops.find((o) => o.kind === 'editCard' && o.cardId === w.b)!;
    w.ctl.discardOp(other.opId);
    expect(w.ctl.getSnapshot().storage).toBe("Changes couldn't be saved on this device.");
  });

  it('its storage line goes when the op is sent after all (the cloud went back)', async () => {
    const w = await unstored();
    await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy milk today' });
    await w.settle();
    expect(w.server.card(w.a)?.title).toBe('Buy oat milk today');
    expect(w.ctl.getSnapshot().storage).toBeUndefined();
  });
});

describe('failure policy (decision 10)', () => {
  it('a 503 keeps the op; the fifth failure refuses it; Retry sends it again', async () => {
    const w = await world();
    for (let i = 0; i < MAX_ATTEMPTS; i++) w.server.gate.fail({ method: 'PUT' }, 503);
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    w.ctl.updateCard(w.b, { title: 'bb' });
    await w.ctl.flush();
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 2, refused: [] });
    expect(w.ctl.getSnapshot().notice).toBeUndefined();
    expect(w.ctl.card(w.a)?.title).toBe('Buy oat milk today');
    for (let i = 1; i < MAX_ATTEMPTS; i++) await w.ctl.flush();
    const { refused } = w.ctl.getSnapshot();
    expect(refused).toEqual([{ opId: expect.any(String), message: 'Couldn\'t save "Buy oat milk today". The server refused the request (HTTP 503).' }]);
    expect(w.server.card(w.b)?.title).toBe('bb'); // the rest of the queue went on
    expect(w.ctl.card(w.a)?.title).toBe('Buy oat milk today'); // still shown
    w.ctl.retryOp(refused[0].opId);
    await w.settle();
    expect(w.server.card(w.a)?.title).toBe('Buy oat milk today');
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, refused: [] });
  });

  it('a 500 "This board is archived." is refused at once; Discard rolls it back', async () => {
    const w = await world();
    w.server.gate.fail({ method: 'PUT' }, new DeckRefusal('This board is archived.'));
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    await w.settle();
    const { refused } = w.ctl.getSnapshot();
    expect(refused).toEqual([{ opId: expect.any(String), message: 'Couldn\'t save "Buy oat milk today". This board is archived.' }]);
    expect(w.ctl.card(w.a)?.title).toBe('Buy oat milk today');
    w.ctl.discardOp(refused[0].opId);
    expect(w.ctl.card(w.a)?.title).toBe('Buy milk today');
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 0, refused: [] });
    await w.settle();
    expect(w.server.card(w.a)?.title).toBe('Buy milk today');
  });

  it('a new edit of a refused change sends it again with the edit; a held one stays held', async () => {
    const w = await world();
    w.server.gate.fail({ method: 'PUT' }, 400);
    w.ctl.updateCard(w.a, { title: 'Buy oat milk today' });
    await w.settle();
    expect(w.ctl.getSnapshot().refused).toHaveLength(1);
    w.ctl.updateCard(w.a, { description: 'mine' });
    await w.settle();
    expect(w.server.card(w.a)).toMatchObject({ title: 'Buy oat milk today', description: 'mine' });
    expect(w.ctl.getSnapshot()).toMatchObject({ refused: [], pending: 0 });
  });

  it('the transport reads Deck’s readable 500s', () => {
    expect(deckHttpError(500, 'Operation not allowed. This board is archived.')).toEqual(new DeckRefusal('This board is archived.'));
    expect(deckHttpError(500, 'something else')).not.toBeInstanceOf(DeckRefusal);
    expect(deckHttpError(500)).toBeInstanceOf(HttpError);
  });

  it('a refused create holds what needs its card; Discard takes them along', async () => {
    const w = await world();
    w.server.gate.fail({ method: 'POST' }, 400);
    const temp = w.ctl.createCard(w.todo, 'new');
    w.ctl.updateCard(temp, { title: 'newer' });
    w.ctl.updateCard(w.b, { title: 'bb' });
    await w.settle();
    expect(w.ctl.getSnapshot()).toMatchObject({ pending: 2, refused: [expect.objectContaining({ message: expect.stringMatching(/^Couldn't add "new"\./) })] });
    expect(w.server.card(w.b)?.title).toBe('bb');
    w.ctl.discardOp(w.ctl.getSnapshot().refused[0].opId);
    expect(w.ctl.getSnapshot().pending).toBe(0);
    expect(shape(w.ctl.getSnapshot().stacks)).toBe('To do: Buy milk today bb c | Doing: u');
  });

  it('failure wording is the task list’s (offline, HTTP)', async () => {
    const w = await world();
    w.server.gate.fail({ path: /\/stacks$/ }, 'offline');
    await expect(w.ctl.refresh()).rejects.toBeInstanceOf(OfflineError);
    // A loaded board stays quiet offline (the status line says it); a board never loaded says
    // "Could not reach the server." (boardController.test.ts).
    expect(w.ctl.getSnapshot().error).toBeUndefined();
    w.server.gate.fail({ path: /\/stacks$/ }, 500);
    await expect(w.ctl.refresh()).rejects.toBeInstanceOf(HttpError);
    expect(w.ctl.getSnapshot().error).toBe('The server refused the request (HTTP 500).');
  });
});

describe('uncertain creates (decision 8)', () => {
  it('a card POST that committed but lost its answer is adopted after a re-list: no second POST', async () => {
    const w = await world();
    const post = w.deck.createCard.bind(w.deck);
    jest.spyOn(w.deck, 'createCard').mockImplementationOnce(async (...args) => {
      await post(...args);
      throw new OfflineError();
    });
    const temp = w.ctl.createCard(w.todo, 'new');
    await w.ctl.flush();
    expect(w.ctl.getSnapshot().pending).toBe(1);
    await w.settle();
    expect(w.server.calls.filter((call) => call.startsWith('POST'))).toHaveLength(1);
    expect(w.ctl.resolveId(temp)).toBeGreaterThan(0);
    expect(shape(w.ctl.getSnapshot().stacks)).toBe('To do: Buy milk today b c new | Doing: u');
    expect(w.ctl.getSnapshot().pending).toBe(0);
  });

  it('nothing found after a lost POST: it is sent again', async () => {
    const w = await world();
    w.server.gate.fail({ method: 'POST' }, 'offline');
    const temp = w.ctl.createCard(w.todo, 'new');
    await w.ctl.flush();
    await w.settle();
    expect(w.server.calls.filter((call) => call.startsWith('POST'))).toHaveLength(2);
    expect(w.server.card(w.ctl.resolveId(temp))?.title).toBe('new');
  });

  it('a device clock ahead of the server still adopts the lost card (decision 8)', async () => {
    const w = await world({ device: () => new Date(NOW.getTime() + 5 * 60_000) });
    const post = w.deck.createCard.bind(w.deck);
    jest.spyOn(w.deck, 'createCard').mockImplementationOnce(async (...args) => {
      await post(...args);
      throw new OfflineError();
    });
    w.ctl.createCard(w.todo, 'new');
    await w.ctl.flush();
    await w.settle();
    expect(w.server.calls.filter((call) => call.startsWith('POST'))).toHaveLength(1);
    expect(shape(w.ctl.getSnapshot().stacks)).toBe('To do: Buy milk today b c new | Doing: u');
  });

  it('a column the cloud had long before the POST is not taken for the lost one', async () => {
    let serverNow = new Date(NOW.getTime() - 3600_000);
    const w = await world({ server: () => serverNow });
    await w.cloud.createStack(w.B, 'Later', 5); // an hour old, not yet read here
    serverNow = NOW;
    w.server.calls.length = 0;
    const post = w.deck.createStack.bind(w.deck);
    jest.spyOn(w.deck, 'createStack').mockImplementationOnce(async (...args) => {
      await post(...args);
      throw new OfflineError();
    });
    const temp = w.ctl.createStack('Later');
    await w.ctl.flush();
    await w.settle();
    const later = (await w.cloud.listStacks(w.B)).filter((x) => x.title === 'Later');
    expect(later).toHaveLength(2);
    expect(w.ctl.resolveId(temp)).toBe(Math.max(...later.map((x) => x.id)));
    expect(w.server.calls.filter((call) => call.startsWith('POST'))).toHaveLength(1);
  });

  it('a column POST whose answer was lost is adopted too', async () => {
    const w = await world();
    const post = w.deck.createStack.bind(w.deck);
    jest.spyOn(w.deck, 'createStack').mockImplementationOnce(async (...args) => {
      await post(...args);
      throw new OfflineError();
    });
    const temp = w.ctl.createStack('Later');
    await w.ctl.flush();
    await w.settle();
    expect(w.server.calls.filter((call) => call.startsWith('POST'))).toHaveLength(1);
    expect(w.ctl.resolveId(temp)).toBeGreaterThan(0);
    expect(w.ctl.getSnapshot().stacks.map((s) => s.title)).toEqual(['To do', 'Doing', 'Later']);
  });

  it('the stamp is stored before the POST: after a restart the re-list adopts it', async () => {
    const w = await world();
    const post = w.deck.createCard.bind(w.deck);
    jest.spyOn(w.deck, 'createCard').mockImplementationOnce(async (...args) => {
      await post(...args);
      throw new OfflineError();
    });
    w.ctl.createCard(w.todo, 'new');
    await w.ctl.flush();
    await w.ctl.persisted();
    w.ctl.dispose();
    const again = new DeckBoardController(new MemoryDeckStore(w.server), w.ctl.getSnapshot().board, { records: w.records, now: () => NOW });
    await again.hydrate();
    await again.flush();
    expect(w.server.calls.filter((call) => call.startsWith('POST'))).toHaveLength(1);
    expect(shape(again.getSnapshot().stacks)).toBe('To do: Buy milk today b c new | Doing: u');
  });
});

it('a conflict on a board without a ConflictCenter refuses the op with the reason', async () => {
  const w = await world();
  const ctl = new DeckBoardController(w.deck, w.ctl.getSnapshot().board, { now: () => NOW });
  await ctl.refresh();
  await writeCardFields(w.cloud, w.ref(w.a), { title: 'Buy soy milk today' });
  ctl.updateCard(w.a, { title: 'Buy oat milk today' });
  await ctl.flush();
  expect(ctl.getSnapshot().refused).toEqual([
    { opId: expect.any(String), message: 'Couldn\'t save "Buy oat milk today". The card was changed in the cloud too.' },
  ]);
});
