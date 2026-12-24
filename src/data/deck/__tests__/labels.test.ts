import { MemorySyncStore } from '../../sync/store';
import { DeckBoardController } from '../boardController';
import { planLabelEdit } from '../labels';
import type { MemoryDeckServer } from '../memoryServer';
import { gatedDeckServer } from './helpers/gates';
import { MemoryDeckStore } from '../memoryStore';
import type { DeckBoard } from '../types';
import { OfflineError } from '../../errors';

const NOW = new Date('2026-12-15T12:00:00Z');

/**
 * Three boards: Alpha has "Work" (cards x and y) and "Job" (card y), Beta has "WORK" (card w),
 * Gamma has only "Home" (card h).
 */
async function setup() {
  const server = gatedDeckServer({ user: { uid: 'alice', displayName: 'Alice' }, now: () => NOW });
  const alpha = server.addBoard({ title: 'Alpha', color: '0082C9', labels: [
    { title: 'Work', color: 'FF0000' }, { title: 'Job', color: '00FF00' },
  ] });
  const beta = server.addBoard({ title: 'Beta', color: '0082C9', labels: [{ title: 'WORK', color: '0000FF' }] });
  const gamma = server.addBoard({ title: 'Gamma', color: '0082C9', labels: [{ title: 'Home', color: '0000FF' }] });
  const [work, job] = server.board(alpha)!.labels.map((l) => l.id);
  const [betaWork] = server.board(beta)!.labels.map((l) => l.id);
  const [home] = server.board(gamma)!.labels.map((l) => l.id);
  const alphaStack = server.addStack(alpha, { title: 'To do', order: 0 });
  const x = server.addCard(alphaStack, { title: 'x', labelIds: [work] });
  const y = server.addCard(alphaStack, { title: 'y', labelIds: [job, work] });
  const z = server.addCard(alphaStack, { title: 'z' });
  const w = server.addCard(server.addStack(beta, { title: 'To do', order: 0 }), { title: 'w', labelIds: [betaWork] });
  const h = server.addCard(server.addStack(gamma, { title: 'To do', order: 0 }), { title: 'h', labelIds: [home] });
  const deck = new MemoryDeckStore(server);
  const boards = await deck.listBoards();
  server.calls.length = 0;
  return { server, deck, boards, alpha, beta, gamma, work, job, betaWork, home, x, y, z, w, h };
}

const titles = (server: MemoryDeckServer, board: number) => server.board(board)!.labels.map((l) => l.title);
const labelsOf = (server: MemoryDeckServer, card: number) => server.card(card)!.labelIds;
const touches = (server: MemoryDeckServer, board: number) =>
  server.calls.filter((c) => c.includes(`/boards/${board}/`) && !c.startsWith('GET'));

/**
 * As Home's tag edit does it: each board's plan is queued on its controller (one never opened: made
 * from the board listing), then sent. Returns the boards whose changes were refused.
 */
async function editEverywhere(deck: MemoryDeckStore, boards: readonly DeckBoard[], from: string, to: string | null) {
  const queued = boards.map((board) => {
    const controller = new DeckBoardController(deck, board);
    return { board, controller, ids: controller.queueOps(planLabelEdit(board, from, to)) };
  });
  await Promise.all(queued.map((q) => q.controller.flush()));
  return queued.filter((q) => q.controller.getSnapshot().refused.some((r) => q.ids.includes(r.opId))).map((q) => q.board.id);
}

describe('planLabelEdit', () => {
  it('renames label on every board having it, case-insensitively', async () => {
    const { server, deck, boards, alpha, beta, gamma, work, job, betaWork, x, y } = await setup();
    const before = server.card(x)!.lastModified;
    expect(await editEverywhere(deck, boards, 'work', 'Office')).toEqual([]);
    expect(server.board(alpha)!.labels.map((l) => [l.id, l.title])).toEqual([[work, 'Office'], [job, 'Job']]);
    expect(server.board(beta)!.labels.map((l) => [l.id, l.title])).toEqual([[betaWork, 'Office']]);
    expect(titles(server, gamma)).toEqual(['Home']);
    // A rename touches no card and no board without the tag.
    expect(labelsOf(server, y)).toEqual([job, work]);
    expect(server.card(x)!.lastModified).toBe(before);
    expect(server.calls.some((c) => c.includes(`/boards/${gamma}`))).toBe(false);
    expect(server.calls.filter((c) => !c.startsWith('GET'))).toEqual([
      `PUT /boards/${alpha}/labels/${work}`, `PUT /boards/${beta}/labels/${betaWork}`,
    ]);
  });

  it('plans label ops only: a rename, or a delete per matching label', () => {
    const board: DeckBoard = {
      id: 1, title: 'B', color: '0082C9', archived: false, canManage: true,
      labels: [{ id: 5, title: 'Work', color: 'FF0000' }, { id: 6, title: 'Home', color: '00FF00' }],
    };
    expect(planLabelEdit(board, ' work ', 'Office')).toEqual([
      { kind: 'updateLabel', labelId: 5, base: board.labels[0], patch: { title: 'Office' } },
    ]);
    expect(planLabelEdit(board, 'WORK', null)).toEqual([{ kind: 'deleteLabel', labelId: 5 }]);
    // Nothing to do: no such tag, an empty name or a board whose tags can't be changed.
    expect(planLabelEdit(board, 'Play', 'Fun')).toEqual([]);
    expect(planLabelEdit(board, 'Work', '  ')).toEqual([]);
    expect(planLabelEdit({ ...board, canManage: false }, 'Work', 'Office')).toEqual([]);
  });

  it('merges into an existing label and moves cards', async () => {
    const { server, deck, boards, alpha, beta, job, betaWork, x, y, z } = await setup();
    const zBefore = server.card(z)!.lastModified;
    expect(await editEverywhere(deck, boards, 'Work', 'JOB')).toEqual([]);
    // Alpha already has "Job": its spelling and id stay, Work's cards move to it, Work is gone.
    expect(titles(server, alpha)).toEqual(['Job']);
    expect(labelsOf(server, x)).toEqual([job]);
    expect(labelsOf(server, y)).toEqual([job]); // once, not twice
    expect(server.card(z)!.lastModified).toBe(zBefore);
    // Beta has no "Job": a plain rename.
    expect(server.board(beta)!.labels.map((l) => [l.id, l.title])).toEqual([[betaWork, 'JOB']]);
  });

  it('deletes label', async () => {
    const { server, deck, boards, alpha, beta, gamma, job, x, y, w, h, home } = await setup();
    expect(await editEverywhere(deck, boards, ' WORK ', null)).toEqual([]);
    expect(titles(server, alpha)).toEqual(['Job']);
    expect(titles(server, beta)).toEqual([]);
    expect(labelsOf(server, x)).toEqual([]);
    expect(labelsOf(server, y)).toEqual([job]);
    expect(labelsOf(server, w)).toEqual([]);
    expect(titles(server, gamma)).toEqual(['Home']);
    expect(labelsOf(server, h)).toEqual([home]);
    expect(touches(server, gamma)).toEqual([]);
  });

  it('case-only rename on a board updates, does not merge', async () => {
    const { server, deck, boards, alpha, beta, work, betaWork, x } = await setup();
    expect(await editEverywhere(deck, boards, 'Work', 'work')).toEqual([]);
    expect(server.board(alpha)!.labels.find((l) => l.id === work)?.title).toBe('work');
    expect(server.board(beta)!.labels.map((l) => [l.id, l.title])).toEqual([[betaWork, 'work']]);
    expect(labelsOf(server, x)).toEqual([work]);
    expect(server.calls.some((c) => c.startsWith('DELETE') || c.includes('assignLabel'))).toBe(false);
  });

  it.each([['Job', 'Job'], ['work', 'work'], ['Office', 'Office']])(
    'several labels on one board matching the tag end up as one (to %s)', async (to, title) => {
      const { server, deck } = await setup();
      const board = server.addBoard({ title: 'Mixed', color: '0082C9', labels: [
        { title: 'Work', color: 'FF0000' }, { title: 'WORK', color: '00FF00' }, { title: 'Job', color: '0000FF' },
      ] });
      const [first, second, existing] = server.board(board)!.labels.map((l) => l.id);
      const stack = server.addStack(board, { title: 'To do', order: 0 });
      const p = server.addCard(stack, { title: 'p', labelIds: [first] });
      const q = server.addCard(stack, { title: 'q', labelIds: [second] });
      const mixed = (await deck.listBoards()).find((b) => b.id === board)!;
      expect(await editEverywhere(deck, [mixed], 'Work', to)).toEqual([]);
      const kept = server.board(board)!.labels.filter((l) => l.title === title);
      expect(kept).toHaveLength(1);
      // The tag spelled like the one renamed keeps its id; an existing target keeps its own.
      expect(kept[0].id).toBe(to === 'Job' ? existing : first);
      expect(labelsOf(server, p)).toEqual([kept[0].id]);
      expect(labelsOf(server, q)).toEqual([kept[0].id]);
      expect(server.board(board)!.labels.filter((l) => l.title.toLowerCase() === 'work')).toHaveLength(to === 'work' ? 1 : 0);
    });

  it.each(['Office', 'Job', null])('skips a shared board where the user cannot manage labels (to %s): no request', async (to) => {
    const { server, deck, alpha } = await setup();
    const shared = server.addBoard({ title: 'Shared', color: '0082C9', canManage: false, labels: [
      { title: 'work', color: 'FF0000' }, { title: 'Job', color: '00FF00' },
    ] });
    const [sharedWork] = server.board(shared)!.labels.map((l) => l.id);
    const card = server.addCard(server.addStack(shared, { title: 'To do', order: 0 }), { title: 's', labelIds: [sharedWork] });
    const boards = await deck.listBoards();
    expect(boards.find((b) => b.id === shared)!.canManage).toBe(false);
    server.calls.length = 0;
    expect(await editEverywhere(deck, boards, 'work', to)).toEqual([]);
    // No request at all for the shared board, not even the merge's stack read.
    expect(server.calls.filter((c) => c.includes(`/boards/${shared}`))).toEqual([]);
    expect(titles(server, shared)).toEqual(['work', 'Job']);
    expect(labelsOf(server, card)).toEqual([sharedWork]);
    expect(titles(server, alpha)).not.toContain('Work');
  });

  it('a board the server refuses is reported; the others go on', async () => {
    const { server, deck, boards, alpha, beta, work } = await setup();
    server.gate.fail({ method: 'PUT', path: new RegExp(`^/boards/${alpha}/labels/${work}$`) }, 400);
    expect(await editEverywhere(deck, boards, 'work', 'Office')).toEqual([alpha]);
    expect(titles(server, alpha)).toEqual(['Work', 'Job']);
    expect(titles(server, beta)).toEqual(['Office']);
  });

  it('a rename made offline across two boards is queued, shown, kept across a restart and sent once online', async () => {
    const { server, boards, alpha, beta, job, betaWork, x, y } = await setup();
    let offline = false;
    const records = new MemorySyncStore();
    // A client that fails like a lost connection while `offline`.
    const client = () => {
      const api = new MemoryDeckStore(server);
      return new Proxy(api, {
        get(target, key, receiver) {
          const value = Reflect.get(target, key, receiver);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            if (offline) return Promise.reject(new OfflineError());
            return value.apply(target, args);
          };
        },
      });
    };
    const make = (board: DeckBoard) => new DeckBoardController(client(), board, { records, now: () => NOW });
    const first = await Promise.all([alpha, beta].map(async (id) => {
      const ctl = make(boards.find((b) => b.id === id)!);
      await ctl.hydrate();
      await ctl.refresh();
      return ctl;
    }));
    offline = true;
    for (const ctl of first) ctl.queueOps(planLabelEdit(ctl.getSnapshot().board, 'Work', 'JOB'));
    await Promise.all(first.map((ctl) => ctl.flush()));
    // Shown at once: Alpha's Work merged into Job on its cards, Beta's renamed.
    expect(first[0].getSnapshot().board.labels.map((l) => l.title)).toEqual(['Job']);
    expect(first[0].card(x)?.labels.map((l) => l.title)).toEqual(['Job']);
    expect(first[0].card(y)?.labels.map((l) => l.title)).toEqual(['Job']);
    expect(first[1].getSnapshot().board.labels.map((l) => l.title)).toEqual(['JOB']);
    expect(first.map((ctl) => ctl.getSnapshot().pending)).toEqual([1, 1]);
    expect(titles(server, alpha)).toEqual(['Work', 'Job']);
    await Promise.all(first.map((ctl) => ctl.persisted()));
    first.forEach((ctl) => ctl.dispose());

    // Restart; online again: the same end state as the direct edit had.
    offline = false;
    const second = [alpha, beta].map((id) => make(boards.find((b) => b.id === id)!));
    await Promise.all(second.map((ctl) => ctl.hydrate()));
    await Promise.all(second.map((ctl) => ctl.flush()));
    expect(titles(server, alpha)).toEqual(['Job']);
    expect(labelsOf(server, x)).toEqual([job]);
    expect(labelsOf(server, y)).toEqual([job]);
    expect(server.board(beta)!.labels.map((l) => [l.id, l.title])).toEqual([[betaWork, 'JOB']]);
    expect(second.map((ctl) => ctl.getSnapshot().pending)).toEqual([0, 0]);
  });
});
