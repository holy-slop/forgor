import { HttpError } from '../../errors';
import type { DeckRequest } from '../../deck/transport';
import { deleteBoard, setBoardLocation, updateBoard } from '../../store/boards';
import type { Tx } from '../../store/types';
import type { Conflict } from '../../sync/conflicts';
import { BACKEND, boardRow, harness, type Harness } from './harness';

/**
 * Moving a board to the device deletes on the server what Forgor can't keep: its archived cards, and
 * the attachments, assigned people and start dates of the others. It only goes with what the user was
 * told (docs/conflicts.md #55).
 */

const DELETE = (id: number) => `DELETE /boards/${id}`;

async function start(options: { archived?: number; attachments?: number; assigned?: string[]; startdate?: string } = {}) {
  const h = await harness({ deck: true });
  const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
  const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
  const { archived = 0, ...extra } = options;
  const draft = h.deck.addCard(todo, { title: 'Draft', ...extra });
  const old = Array.from({ length: archived }, (_, i) => h.deck.addCard(todo, { title: `Old ${i}`, archived: true }));
  await h.pass();
  h.deck.calls.length = 0;
  const id = h.boardId('Plans');
  const move = (told?: string[]) => h.edit((tx) => setBoardLocation(tx, id, null, told));
  return { h, id, remote, todo, draft, old, move };
}

const conflicts = (h: Harness) => h.center.getSnapshot().conflicts;
const deleted = (h: Harness, remote: number) => h.deck.calls.includes(DELETE(remote));
const choose = (h: Harness, conflict: Conflict, option: string) => h.center.resolve(conflict.id, { kind: 'option', option });
const syncOf = (h: Harness, id: string) => boardRow(h, id)?.sync;
const losing = (losses: string[]) => [{ kind: 'containerDeleteChanged', options: [{ id: 'delete' }, { id: 'keep' }], detail: { reason: 'relocating', losses } }];
const isCheck = (req: DeckRequest) => req.path.endsWith('/stacks/archived');

it('a move that said nothing (queued offline, or from the version before) asks, and names what would go', async () => {
  const { h, id, remote, draft, old, move } = await start({ archived: 2, attachments: 1, assigned: ['alex'], startdate: '2026-03-01T09:00:00+00:00' });
  h.goOffline();
  move();
  await h.pass();
  await h.restart();
  h.goOnline();
  await h.pass();
  expect(deleted(h, remote)).toBe(false);
  expect(conflicts(h)).toMatchObject(losing([`archived:${old[0]}`, `archived:${old[1]}`, `attachment:${draft}:1`, `person:${draft}:0:alex`, `start:${draft}`]));
  await h.pass();
  expect(deleted(h, remote)).toBe(false); // it waits for the answer
  await choose(h, conflicts(h)[0], 'delete');
  await h.pass();
  expect(deleted(h, remote)).toBe(true);
  expect(syncOf(h, id)).toBeUndefined();
  expect(conflicts(h)).toEqual([]);
});

it('what the question before the move named is deleted without asking again, directly after a check', async () => {
  const { h, id, remote, draft, old, move } = await start({ archived: 1, attachments: 2 });
  move([`archived:${old[0]}`, `attachment:${draft}:1`, `attachment:${draft}:2`]);
  await h.pass();
  expect(conflicts(h)).toEqual([]);
  expect(h.deck.calls.slice(-2)).toEqual([`GET /boards/${remote}/stacks/archived`, DELETE(remote)]);
  expect(syncOf(h, id)).toBeUndefined();
});

it('a board with nothing more on it moves without a question, whether or not anything was said', async () => {
  for (const told of [undefined, []]) {
    const { h, id, remote, move } = await start();
    move(told);
    await h.pass();
    expect(conflicts(h)).toEqual([]);
    expect(deleted(h, remote)).toBe(true);
    expect(syncOf(h, id)).toBeUndefined();
  }
});

it('something added after the question asks again, for the new things only; Keep It ends the move', async () => {
  const { h, id, remote, todo, old, move } = await start({ archived: 1 });
  move([`archived:${old[0]}`]);
  const added = h.deck.addCard(todo, { title: 'Archived since', archived: true });
  await h.pass();
  expect(deleted(h, remote)).toBe(false);
  expect(conflicts(h)).toMatchObject(losing([`archived:${added}`]));
  await choose(h, conflicts(h)[0], 'keep');
  await h.pass();
  expect(syncOf(h, id)?.relocating).toBeUndefined();
  expect(h.deck.board(remote)?.deletedAt).toBe(0);
});

it('Delete Anyway covers only what it was asked about: more added since asks once more', async () => {
  const { h, remote, todo, draft, old, move } = await start({ archived: 1 });
  move();
  await h.pass();
  await choose(h, conflicts(h)[0], 'delete');
  h.deck.tamper(draft, { attachments: 1 });
  const added = h.deck.addCard(todo, { title: 'Archived since', archived: true });
  await h.pass();
  expect(deleted(h, remote)).toBe(false);
  expect(conflicts(h)).toMatchObject(losing([`archived:${added}`, `attachment:${draft}:1`]));
  await choose(h, conflicts(h)[0], 'delete');
  await h.pass();
  expect(deleted(h, remote)).toBe(true);
  void old;
});

it('markers of the iOS version before (`force`, `sent`) still work, and don’t skip the check', async () => {
  const { h, id, remote, old } = await start({ archived: 1 });
  h.edit((tx) => tx.setSync('boards', id, { ...tx.raw('boards', id)!.sync!, relocating: { from: BACKEND, to: null, force: true, sent: true } }));
  await h.pass();
  expect(deleted(h, remote)).toBe(false);
  expect(conflicts(h)).toMatchObject(losing([`archived:${old[0]}`]));
  await choose(h, conflicts(h)[0], 'delete');
  await h.pass();
  expect(deleted(h, remote)).toBe(true);
});

it('a board the cloud changed after the pull asks once, naming what would go too', async () => {
  const { h, remote, old, move } = await start({ archived: 1 });
  move();
  let listings = 0;
  h.deckFaults.before = (req) => {
    if (req.method === 'GET' && req.path.startsWith('/boards?') && ++listings === 2) h.deck.serve({ api: 'rest', method: 'PUT', path: `/boards/${remote}`, body: { title: 'Plans B', color: '0082c9', archived: false } });
    return undefined;
  };
  await h.pass();
  expect(conflicts(h)).toMatchObject(losing([`archived:${old[0]}`]));
  await choose(h, conflicts(h)[0], 'delete');
  await h.pass();
  expect(conflicts(h)).toEqual([]);
  expect(deleted(h, remote)).toBe(true);
});

it.each([['a server error', () => new HttpError('x', 500)], ['a refusal', () => new HttpError('x', 403)], ['not found', () => new HttpError('x', 404)]])(
  'a check that fails (%s) never leads to a DELETE; the fifth asks as a refused move', async (_name, error) => {
    const { h, id, remote, move } = await start({ archived: 1 });
    h.deckFaults.before = (req) => (isCheck(req) ? error() : undefined);
    move();
    for (let i = 1; i < 5; i++) {
      await h.pass();
      expect(syncOf(h, id)?.relocating).toMatchObject({ attempts: i });
      expect(conflicts(h)).toEqual([]);
    }
    await h.pass();
    expect(conflicts(h)).toMatchObject([{ kind: 'readOnly', detail: { reason: 'relocating', unchecked: 'move' } }]);
    expect(deleted(h, remote)).toBe(false);
    h.deckFaults.before = undefined;
    await choose(h, conflicts(h)[0], 'retry');
    expect(syncOf(h, id)?.relocating).not.toHaveProperty('unchecked');
    await h.pass();
    expect(deleted(h, remote)).toBe(false);
    expect(conflicts(h)).toMatchObject([{ kind: 'containerDeleteChanged', detail: { losses: [expect.stringMatching(/^archived:/)] } }]);
  });

it('offline during the check ends the pass and counts nothing', async () => {
  const { h, id, remote, move } = await start({ archived: 1 });
  h.deckFaults.before = (req) => (isCheck(req) ? new TypeError('Network request failed') : undefined);
  move();
  expect(await h.pass()).toContain('offline');
  expect(syncOf(h, id)?.relocating?.attempts).toBeUndefined();
  expect(deleted(h, remote)).toBe(false);
});

it('offline while the user’s own name is looked up for a shared board counts nothing either', async () => {
  const { h, id, remote, move } = await start();
  h.deck.share(remote, 'alex');
  h.deckFaults.before = (req) => (req.path === '/cloud/user' ? new Error('fetch failed: java.net.UnknownHostException: x') : undefined);
  move();
  expect(await h.pass()).toContain('offline');
  expect(syncOf(h, id)?.relocating?.attempts).toBeUndefined();
  expect(deleted(h, remote)).toBe(false);
  h.deckFaults.before = undefined;
  await h.pass();
  expect(conflicts(h)).toMatchObject(losing(['share:0:alex']));
});

it('more on the board since the question names it alone when its shares are the same', async () => {
  const { h, remote, draft, move } = await start();
  h.deck.share(remote, 'alex');
  move(['share:0:alex']);
  h.deck.tamper(draft, { attachments: 1 });
  await h.pass();
  expect(conflicts(h)).toMatchObject(losing([`attachment:${draft}:1`]));
});

it('a DELETE whose answer was lost is checked again before the next one', async () => {
  const { h, remote, todo, move } = await start();
  move([]);
  h.deckFaults.before = (req) => (req.method === 'DELETE' ? new HttpError('x', 503) : undefined);
  await h.pass();
  const added = h.deck.addCard(todo, { title: 'Archived since', archived: true });
  h.deckFaults.before = undefined;
  h.deck.calls.length = 0;
  await h.restart();
  await h.pass();
  expect(deleted(h, remote)).toBe(false);
  expect(conflicts(h)).toMatchObject(losing([`archived:${added}`]));
});

it('attachments on an archived card are named by themselves: one added after the question asks again', async () => {
  const { h, remote, todo, old, move } = await start({ archived: 1 });
  h.deck.tamper(old[0], { attachments: 1 });
  move([`archived:${old[0]}`]);
  await h.pass();
  expect(deleted(h, remote)).toBe(false);
  expect(conflicts(h)).toMatchObject(losing([`attachment:${old[0]}:1`]));
  await choose(h, conflicts(h)[0], 'delete');
  h.deck.tamper(old[0], { attachments: 2 });
  await h.pass();
  expect(conflicts(h)).toMatchObject(losing([`attachment:${old[0]}:2`]));
  void todo;
});

it('a board shared with others asks before they lose it, also when it is shared since the question', async () => {
  const { h, remote, move } = await start();
  h.deck.share(remote, 'alex');
  move();
  await h.pass();
  expect(deleted(h, remote)).toBe(false);
  expect(conflicts(h)).toMatchObject(losing(['share:0:alex']));
  h.deck.share(remote, 'design', 1);
  await choose(h, conflicts(h)[0], 'delete');
  await h.pass();
  expect(conflicts(h)).toMatchObject(losing(['share:0:alex', 'share:1:design'])); // all of them: the text counts them
  await choose(h, conflicts(h)[0], 'delete');
  await h.pass();
  expect(deleted(h, remote)).toBe(true);
});

it.each([
  ['the listing before it', (req: DeckRequest) => req.method === 'GET' && req.path.startsWith('/boards?'), 'move'],
  ['the DELETE itself', (req: DeckRequest) => req.method === 'DELETE', undefined],
] as const)('what kept the move from happening: %s', async (_name, fails, unchecked) => {
  const { h, move } = await start();
  move();
  let listings = 0;
  h.deckFaults.before = (req) => {
    if (!fails(req)) return undefined;
    return req.method === 'GET' && ++listings % 2 === 1 ? undefined : new HttpError('x', 500); // the pass's own listing goes through
  };
  for (let i = 0; i < 5; i++) await h.pass();
  expect(conflicts(h)).toMatchObject([{ kind: 'readOnly', detail: { reason: 'relocating' } }]);
  expect(conflicts(h)[0].detail?.unchecked).toBe(unchecked);
});

it.each([['delete', deleteBoard], ['archive', (tx: Tx, id: string) => updateBoard(tx, id, { archived: true })]] as const)('a board whose contents can’t be read before its %s says it couldn’t be checked', async (what, remove) => {
  const { h, id, remote, todo } = await start();
  h.edit((tx) => remove(tx, id));
  await h.deckCloud.createCard(remote, todo, { title: 'Added', order: 1 });
  h.deckFaults.before = (req) => (req.path.endsWith('/stacks') ? new HttpError('x', 500) : undefined);
  for (let i = 0; i < 5; i++) await h.pass();
  expect(conflicts(h)).toMatchObject([{ kind: 'readOnly', detail: { reason: 'refused', unchecked: what } }]);
});
