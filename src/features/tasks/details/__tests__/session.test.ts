import { instrument } from '../../../../data/__tests__/helpers/caldav';
import { AccountStore } from '../../../../data/accountStore';
import { LocalMeta, MemoryKeyValueStore } from '../../../../data/local';
import { MemoryTodoStore } from '../../../../data/memoryStore';
import { createTodoIcs } from '../../../../model';
import { DetailsSession, frameDirty } from '../session';

const a = 'memory://test/a/';
const b = 'memory://test/b/';
async function setup(collision = false) {
  const todos = instrument(new MemoryTodoStore(a, [b]));
  const seed = (uid: string, title: string, list = a, parentUid?: string) =>
    todos.seed(uid, createTodoIcs({ uid, title, tags: [], completed: false, parentUid, sortOrder: 1 }, new Date()), list);
  seed('p','Parent');
  seed('c','Child',a,'p');
  seed('other','Other',b);
  if (collision) seed('p','Independent',b);
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ todos, local, lists: {
    listTaskLists: async () => [a,b].map(url => ({ url, displayName: 'List', readOnly: false })),
  } });
  await store.refresh();
  const close = jest.fn();
  const meta = new LocalMeta(new MemoryKeyValueStore());
  const s = new DetailsSession({ store, meta }, { listUrl: a, uid: 'p' }, close);
  return { s, store, meta, todos, close, controller: store.controllerFor(a) };
}

test('Done overlays changed fields on latest controller snapshot', async () => {
  const { s, controller, store } = await setup();
  s.patch({ title: 'Mine' });
  const tasks = controller.getSnapshot().ui.tasks;
  controller.dispatch({ type: 'setTasks', tasks: { ...tasks, p: { ...tasks.p, notes: 'Fresh', tags: ['Remote'] } } });
  await s.done();
  expect(store.task(a,'p')).toMatchObject({ title: 'Mine', notes: 'Fresh', tags: ['Remote'] });
});

test('refused collision never redirects edits', async () => {
  const { s, store, close } = await setup(true);
  s.choose(b);
  await s.done();
  expect(s.snapshot().owner).toBe(a);
  s.patch({ title: 'Edited' });
  await s.done();
  expect(store.task(b,'p')?.title).toBe('Independent');
  expect(store.task(a,'p')?.title).toBe('Edited');
  expect(close).not.toHaveBeenCalled();
});

test.each(['MOVE c.ics','PUT p.ics'])('resume after %s failure uses original tuple', async fail => {
  const { s, todos, store, close } = await setup();
  const move = jest.spyOn(store,'moveTask');
  s.choose(b);
  todos.failWhen = call => call === fail;
  await s.done();
  expect(s.snapshot().message).toMatch(/partially moved/i);
  expect(close).not.toHaveBeenCalled();
  todos.failWhen = undefined;
  await s.done();
  expect(move.mock.calls).toEqual([[a,'p',b],[a,'p',b]]);
  expect(store.task(b,'c')).toBeDefined();
  expect(close).toHaveBeenCalledTimes(1);
});

test('busy and reserved block actions, cancel blocks stale Done', async () => {
  const { s, controller, close, store, meta } = await setup();
  const blocked = () => {
    s.patch({ title: 'Ignored' });
    s.open('c');
    s.cancel();
    expect(s.snapshot().uid).toBe('p');
    expect(s.snapshot().draft?.title).toBe('Parent');
    expect(close).not.toHaveBeenCalled();
  };
  const lease = await controller.reserve();
  blocked();
  lease.end();
  s.choose(b);
  const saving = s.done();
  blocked();
  await saving;
  expect(close).toHaveBeenCalledTimes(1);
  const second = new DetailsSession({ store, meta }, { listUrl:b, uid:'p' }, close);
  second.patch({ title:'Cancelled' });
  second.cancel();
  await second.done();
  expect(store.task(b,'p')?.title).toBe('Parent');
});

test('child navigation preserves unsaved parent and chosen list', async () => {
  const { s, store } = await setup();
  s.choose(b);
  s.patch({ title:'Unsaved', newSubtasks:['Pending'] });
  s.open('c');
  expect(s.snapshot().uid).toBe('c');
  s.cancel();
  expect(s.snapshot()).toMatchObject({ uid:'p', chosen:b, draft:{ title:'Unsaved', newSubtasks:['Pending'] } });
  expect(store.task(a,'p')?.title).toBe('Parent');
  expect(store.getSnapshot().tasks).toHaveLength(3);
});

test('a completed move closes after one MOVE', async () => {
  const { s, store, close } = await setup();
  const move = jest.spyOn(store,'moveTask');
  s.choose(b);
  await s.done();
  expect(move).toHaveBeenCalledTimes(1);
  expect(store.task(b,'p')).toBeDefined();
  expect(close).toHaveBeenCalledTimes(1);
});

test('the list cannot change while the list is reserved', async () => {
  const { s, controller } = await setup();
  const lease = await controller.reserve();
  s.choose(b);
  expect(s.snapshot().chosen).toBe(a);
  lease.end();
  s.choose(b);
  expect(s.snapshot().chosen).toBe(b);
});

test('unverified root stays locked to D2 recovery without applying edits at destination', async () => {
  const { s, store, close } = await setup(true);
  const move = jest.spyOn(store,'moveTask').mockResolvedValueOnce({
    moved:[], remaining:[], placement:'unverified', failed:{ message:'Check transfer' },
  });
  s.choose(b);
  await s.done();
  expect(s.snapshot()).toMatchObject({ owner:a, chosen:b, retry:'move', message:'Check transfer' });
  s.patch({ title:'Wrong owner' });
  await s.done();
  expect(move.mock.calls).toEqual([[a,'p',b],[a,'p',b]]);
  expect(store.task(b,'p')?.title).toBe('Independent');
  expect(close).not.toHaveBeenCalled();
});

test('controller refusal shows fresh notice and retains edited draft', async () => {
  const { s, controller, close } = await setup();
  const dispatch = controller.dispatch;
  jest.spyOn(controller,'dispatch').mockImplementationOnce(() => dispatch({ type:'startEditing', uid:'missing' }));
  s.patch({ title:'Keep me' });
  await s.done();
  expect(s.snapshot().message).toMatch(/no longer/);
  expect(s.snapshot().draft?.title).toBe('Keep me');
  expect(close).not.toHaveBeenCalled();
});

test('refused move keeps mounted text and retry preserves the refreshed note without duplicating children', async () => {
  const { s, todos, controller, store, close } = await setup(true);
  s.choose(b);
  s.patch({ title: ' Edited ', newSubtasks: ['Added'] });
  todos.tamper(a + 'p.ics', ics => ics.replace('SUMMARY:Parent', 'SUMMARY:Parent\r\nDESCRIPTION:Fresh'));
  await controller.refresh();
  expect(store.task(a, 'p')?.notes).toBe('Fresh');
  await s.done();
  expect(close).not.toHaveBeenCalled();
  expect(s.snapshot().draft).toMatchObject({ title: ' Edited ', notes: '', newSubtasks: [] });
  s.patch({ title: 'Parent' });
  await s.done();
  expect(store.task(a, 'p')).toMatchObject({ title: 'Parent', notes: 'Fresh' });
  expect(Object.values(controller.getSnapshot().ui.tasks).filter(t => t.title === 'Added')).toHaveLength(1);
});

test('explicit Date off clears Repeat after staging a due date on a DTSTART-only task', async () => {
  const { todos, controller, store, meta } = await setup();
  todos.tamper(a + 'p.ics', ics => ics.replace('SUMMARY:Parent',
    'SUMMARY:Parent\r\nDTSTART;VALUE=DATE:20261210\r\nRRULE:FREQ=DAILY'));
  await controller.refresh();
  const session = new DetailsSession({ store, meta }, { listUrl: a, uid: 'p' }, jest.fn());
  expect(session.snapshot().draft?.recurrence).toBeDefined();
  session.patch({ due: '2026-12-16' });
  session.patch({ due: undefined });
  await session.done();
  expect(store.task(a, 'p')?.start).toBe('2026-12-10');
  expect(store.task(a, 'p')?.recurrence).toBeUndefined();
});

test('FX6: each message has an id, and clearing a stale id keeps the newer message', async () => {
  const { s } = await setup(true);
  s.choose(b);
  await s.done(); // the collision is refused with a message
  const first = s.snapshot();
  expect(first.message).toBeDefined();
  expect(first.messageId).toEqual(expect.any(Number));
  await s.done(); // a second event while the first alert is still open
  const second = s.snapshot();
  expect(second.message).toBeDefined();
  expect(second.messageId).not.toBe(first.messageId);
  s.clearMessage(first.messageId);
  expect(s.snapshot().message).toBe(second.message);
  s.clearMessage(second.messageId);
  expect(s.snapshot().message).toBeUndefined();
});

test('Done records the tags added in this edit as recently used', async () => {
  const { s, store, meta, controller } = await setup();
  const tasks = controller.getSnapshot().ui.tasks;
  controller.dispatch({ type: 'setTasks', tasks: { ...tasks, p: { ...tasks.p, tags: ['Kept'] } } });
  const session = new DetailsSession({ store, meta }, { listUrl: a, uid: 'p' }, jest.fn());
  await meta.noteTagsUsed(['old']);
  session.patch({ tags: ['Kept', 'Home', 'work'] });
  await session.done();
  await new Promise(setImmediate); // the recency write is not awaited by Done
  expect(store.task(a, 'p')?.tags).toEqual(['Kept', 'Home', 'work']);
  expect(await meta.getRecentTags()).toEqual(['work', 'Home', 'old']);
  s.patch({ title: 'No tag change' });
  await s.done();
  await new Promise(setImmediate);
  expect(await meta.getRecentTags()).toEqual(['work', 'Home', 'old']);
});

test('the frame is dirty after an edit, a chosen list or an unfinished move', async () => {
  const { s, store } = await setup();
  expect(frameDirty(s.snapshot())).toBe(false);
  s.patch({ title: 'Mine' });
  expect(frameDirty(s.snapshot())).toBe(true);
  s.patch({ title: 'Parent' });
  expect(frameDirty(s.snapshot())).toBe(false);
  jest.spyOn(store, 'moveTask').mockResolvedValueOnce({
    moved: ['p'], remaining: ['c'], placement: 'pending', failed: { message: 'Partly moved' },
  } as never);
  s.choose(b);
  expect(frameDirty(s.snapshot())).toBe(true);
  await s.done();
  // The root moved (owner is now the chosen list) but the move is unfinished: Cancel must ask.
  expect(s.snapshot()).toMatchObject({ owner: b, chosen: b, retry: 'move' });
  expect(frameDirty(s.snapshot())).toBe(true);
});
