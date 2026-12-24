import { editLabelEverywhere } from '../labels';
import type { MemoryDeckServer } from '../memoryServer';
import { gatedDeckServer } from './helpers/gates';
import { MemoryDeckStore } from '../memoryStore';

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

describe('editLabelEverywhere', () => {
  it('renames label on every board having it, case-insensitively', async () => {
    const { server, deck, boards, alpha, beta, gamma, work, job, betaWork, x, y } = await setup();
    const before = server.card(x)!.lastModified;
    expect(await editLabelEverywhere(deck, boards, 'work', 'Office')).toEqual({ boards: 2, failedBoards: [], skippedBoards: [] });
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

  it('merges into an existing label and moves cards', async () => {
    const { server, deck, boards, alpha, beta, job, betaWork, x, y, z } = await setup();
    const zBefore = server.card(z)!.lastModified;
    expect(await editLabelEverywhere(deck, boards, 'Work', 'JOB')).toEqual({ boards: 2, failedBoards: [], skippedBoards: [] });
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
    expect(await editLabelEverywhere(deck, boards, ' WORK ', null)).toEqual({ boards: 2, failedBoards: [], skippedBoards: [] });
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
    expect(await editLabelEverywhere(deck, boards, 'Work', 'work')).toEqual({ boards: 2, failedBoards: [], skippedBoards: [] });
    expect(server.board(alpha)!.labels.find((l) => l.id === work)?.title).toBe('work');
    expect(server.board(beta)!.labels.map((l) => [l.id, l.title])).toEqual([[betaWork, 'work']]);
    expect(labelsOf(server, x)).toEqual([work]);
    expect(server.calls.some((c) => c.startsWith('DELETE') || c.includes('assignLabel'))).toBe(false);
  });

  it.each(['Office', 'Job', null])('skips a shared board where the user cannot manage labels (to %s): no request, not a failure', async (to) => {
    const { server, deck, alpha } = await setup();
    const shared = server.addBoard({ title: 'Shared', color: '0082C9', canManage: false, labels: [
      { title: 'work', color: 'FF0000' }, { title: 'Job', color: '00FF00' },
    ] });
    const [sharedWork] = server.board(shared)!.labels.map((l) => l.id);
    const card = server.addCard(server.addStack(shared, { title: 'To do', order: 0 }), { title: 's', labelIds: [sharedWork] });
    const boards = await deck.listBoards();
    expect(boards.find((b) => b.id === shared)!.canManage).toBe(false);
    server.calls.length = 0;
    expect(await editLabelEverywhere(deck, boards, 'work', to)).toEqual({ boards: 2, failedBoards: [], skippedBoards: [shared] });
    // No request at all for the shared board, not even the merge's stack read.
    expect(server.calls.filter((c) => c.includes(`/boards/${shared}`))).toEqual([]);
    expect(titles(server, shared)).toEqual(['work', 'Job']);
    expect(labelsOf(server, card)).toEqual([sharedWork]);
    expect(titles(server, alpha)).not.toContain('Work');
  });

  it('a board without the tag is not skipped, even when it cannot be managed', async () => {
    const { server, deck } = await setup();
    server.addBoard({ title: 'Shared', color: '0082C9', canManage: false, labels: [{ title: 'Home', color: 'FF0000' }] });
    expect(await editLabelEverywhere(deck, await deck.listBoards(), 'work', 'Office'))
      .toEqual({ boards: 2, failedBoards: [], skippedBoards: [] });
  });

  it('reports a board that failed and goes on with the others', async () => {
    const { server, deck, boards, alpha, beta, work } = await setup();
    server.gate.fail({ method: 'PUT', path: new RegExp(`^/boards/${alpha}/labels/${work}$`) }, 500);
    expect(await editLabelEverywhere(deck, boards, 'work', 'Office')).toEqual({ boards: 1, failedBoards: [alpha], skippedBoards: [] });
    expect(titles(server, alpha)).toEqual(['Work', 'Job']);
    expect(titles(server, beta)).toEqual(['Office']);
  });
});
