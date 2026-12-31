import { AuthError, HttpError } from '../../errors';
import { withLimit } from '../../requestLimit';
import { addComment, updateCard } from '../../store/boards';
import { deleteList, setListLocation, updateList, updateTask } from '../../store/lists';
import { SyncScheduler } from '../../sync/scheduler';
import { harness, WORK, type Harness } from './harness';

/**
 * A request the server never answers (a timeout, a connection that breaks off): the device is offline
 * only when nothing else was answered either. Otherwise it is that request's failure, which counts, so
 * one that always times out can't hold up everything else (docs/conflicts.md, decision 10).
 */

const TIMEOUT = () => new Error('fetch failed: java.net.SocketTimeoutException: timeout');
const DROPPED = () => new Error('java.net.SocketException: Connection reset');
const NO_NETWORK = () => new Error('fetch failed: java.net.UnknownHostException: Unable to resolve host "cloud.test"');

async function start() {
  const h = await harness({ deck: true, tasks: { Work: ['Call'], Personal: ['Milk'] } });
  const board = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
  const column = h.deck.addStack(board, { title: 'To do', order: 0 });
  const card = h.deck.addCard(column, { title: 'Draft' });
  await h.pass();
  return { h, board, column, card };
}

const conflicts = (h: Harness) => h.center.getSnapshot().conflicts;
const rename = (h: Harness, list: string, title: string, to: string) => {
  const id = h.listId(list);
  h.edit((tx) => updateTask(tx, id, h.task(id, title).data.task.uid, { title: to }));
};
const attemptsOf = (h: Harness, list: string, title: string) => h.task(h.listId(list), title).sync?.attempts;
const renameCard = (h: Harness, to: string) => {
  const [id] = [...h.store.getState().tables.cards.keys()];
  h.edit((tx) => updateCard(tx, id, { title: to }));
};

it.each([['a timeout', TIMEOUT], ['a broken connection', DROPPED]])('%s of one write: it counts, everything else goes on, and the fifth asks', async (_name, error) => {
  const { h, card } = await start();
  rename(h, 'Work', 'Call', 'Call Ann');
  h.todos.failWhen = (call) => (call.startsWith('PUT work-') ? error() : false);
  for (let i = 1; i < 5; i++) {
    rename(h, 'Personal', i === 1 ? 'Milk' : `Milk ${i - 1}`, `Milk ${i}`);
    renameCard(h, `Draft ${i}`);
    expect(await h.pass()).toEqual([]);
    expect(attemptsOf(h, 'Work', 'Call Ann')).toBe(i);
    expect(h.engine.stalled()).toBe(true);
    expect(h.cloudTask('Personal', `Milk ${i}`)).toBeDefined();
    expect(h.deck.card(card)?.title).toBe(`Draft ${i}`);
    expect(conflicts(h)).toEqual([]);
  }
  await h.pass();
  expect(conflicts(h)).toMatchObject([{ kind: 'readOnly', detail: { reason: 'refused' } }]);
  h.todos.failWhen = undefined;
  await h.center.resolve(conflicts(h)[0].id, { kind: 'option', option: 'retry' });
  await h.pass();
  expect(h.cloudTask('Work', 'Call Ann')).toBeDefined();
  expect(conflicts(h)).toEqual([]);
});

it('one list whose reading always times out: the other lists and the boards still sync', async () => {
  const { h, board, column } = await start();
  const read = h.todos.listTodos.bind(h.todos);
  jest.spyOn(h.todos, 'listTodos').mockImplementation(async (url) => (url === WORK.url ? Promise.reject(TIMEOUT()) : read(url)));
  h.cloudEdit('Work', 'Call', (ics) => ics.replace('SUMMARY:Call', 'SUMMARY:Call Bob'));
  h.cloudEdit('Personal', 'Milk', (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Oat milk'));
  await h.deckCloud.createCard(board, column, { title: 'Final', order: 1 });
  for (let i = 0; i < 6; i++) expect(await h.pass({ full: true })).toEqual([]);
  expect(h.engine.stalled()).toBe(true);
  expect(h.task(h.listId('Personal'), 'Oat milk')).toBeDefined();
  expect([...h.store.getState().tables.cards.values()].map((row) => row.data.title)).toEqual(['Draft', 'Final']);
  expect(conflicts(h)).toEqual([]);
});

it('the listing of the lists always times out: the boards still sync, and it isn’t offline', async () => {
  const { h, card } = await start();
  h.todos.failWhen = (call) => (call === 'PROPFIND' ? TIMEOUT() : false);
  renameCard(h, 'Final');
  expect(await h.pass()).toEqual(['no answer']);
  expect(h.engine.stalled()).toBe(true);
  expect(h.deck.card(card)?.title).toBe('Final');
});

it('nothing is answered: offline, and nothing counts', async () => {
  const { h } = await start();
  rename(h, 'Work', 'Call', 'Call Ann');
  renameCard(h, 'Final');
  h.todos.failWhen = () => TIMEOUT();
  h.deckFaults.before = () => TIMEOUT();
  for (let i = 0; i < 6; i++) {
    const failures = await h.pass();
    expect(failures.length).toBeGreaterThan(0);
    expect(new Set(failures)).toEqual(new Set(['offline']));
  }
  expect(attemptsOf(h, 'Work', 'Call Ann')).toBeUndefined();
  expect(conflicts(h)).toEqual([]);
});

it('no network halfway through a pass still ends it, and nothing counts', async () => {
  const { h } = await start();
  rename(h, 'Work', 'Call', 'Call Ann');
  h.todos.failWhen = (call) => (call.startsWith('PUT') ? NO_NETWORK() : false);
  h.deck.calls.length = 0;
  expect(await h.pass()).toEqual(['offline']);
  expect(attemptsOf(h, 'Work', 'Call Ann')).toBeUndefined();
  expect(h.deck.calls).toEqual([]);
});

it('a signal lost halfway through a pass costs one attempt; the passes without any answer cost none', async () => {
  const { h } = await start();
  rename(h, 'Work', 'Call', 'Call Ann');
  let lost = false;
  h.todos.failWhen = (call) => ((lost ||= call.startsWith('PUT')) ? DROPPED() : false);
  h.deckFaults.before = () => (lost ? DROPPED() : undefined);
  for (let i = 0; i < 6; i++) await h.pass();
  expect(attemptsOf(h, 'Work', 'Call Ann')).toBe(1);
  expect(conflicts(h)).toEqual([]);
  h.todos.failWhen = undefined;
  h.deckFaults.before = undefined;
  lost = false;
  await h.pass();
  expect(h.cloudTask('Work', 'Call Ann')).toBeDefined();
});

it('an answer that is an error is an answer too', async () => {
  const { h } = await start();
  h.todos.failWhen = (call) => (call === 'PROPFIND' ? new HttpError('x', 503) : false);
  h.deckFaults.before = (req) => (req.path.startsWith('/boards?') ? TIMEOUT() : undefined);
  expect(await h.pass()).toEqual(['http 503', 'no answer']);
});

it('a sign-in failure ends the pass as before', async () => {
  const { h } = await start();
  h.todos.failWhen = (call) => (call === 'PROPFIND' ? new AuthError() : false);
  expect(await h.pass()).toEqual(['auth']);
});

it('the check before a list’s delete or move always times out: never deleted, and the fifth asks', async () => {
  const { h } = await start();
  const [work, personal] = [h.listId('Work'), h.listId('Personal')];
  h.todos.failWhen = (call) => (call.startsWith('REPORT-other') ? TIMEOUT() : false);
  h.edit((tx) => {
    deleteList(tx, work);
    setListLocation(tx, personal, null);
  });
  for (let i = 0; i < 5; i++) expect(await h.pass()).toEqual([]);
  expect(h.todos.calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);
  expect(conflicts(h).map((c) => c.detail?.reason).sort()).toEqual(['refused', 'relocating']);
});

it('a list’s own change that always times out counts too', async () => {
  const { h } = await start();
  const id = h.listId('Work');
  h.edit((tx) => updateList(tx, id, { name: 'Office' }));
  h.todos.failWhen = (call) => (call.startsWith('PROPPATCH') ? TIMEOUT() : false);
  await h.pass();
  expect(h.store.getState().tables.lists.get(id)?.sync?.attempts).toBe(1);
});

it('a comment whose answer never came is refused at once, says when it seems posted, and the pass goes on', async () => {
  const { h } = await start();
  const [cardId] = [...h.store.getState().tables.cards.keys()];
  h.edit((tx) => addComment(tx, cardId, 'Hello', '2026-12-25T10:00:00Z'));
  h.deckFaults.after = (req) => (req.method === 'POST' && req.path.endsWith('/comments') ? TIMEOUT() : undefined);
  expect(await h.pass()).toEqual([]);
  const [comment] = [...h.store.getState().tables.comments.values()];
  expect(comment.sync?.refused?.message).toContain('A matching comment appeared.');
});

it('a server that takes a request and stays silent holds up one pass, not all sync', async () => {
  const { h, card } = await start();
  const silent = withLimit(() => new Promise(() => undefined), 20);
  const list = h.lists.listTaskLists.bind(h.lists);
  jest.spyOn(h.lists, 'listTaskLists').mockImplementationOnce(async () => (await silent('https://cloud.test/')) as never).mockImplementation(list);
  const scheduler = new SyncScheduler(h.engine);
  rename(h, 'Work', 'Call', 'Call Ann');
  renameCard(h, 'Final');
  await scheduler.run({ full: true });
  expect(scheduler.getSnapshot()).toMatchObject({ running: false });
  await scheduler.run({ full: true });
  expect(h.cloudTask('Work', 'Call Ann')).toBeDefined();
  expect(h.deck.card(card)?.title).toBe('Final');
  expect(conflicts(h)).toEqual([]);
  scheduler.dispose();
});
