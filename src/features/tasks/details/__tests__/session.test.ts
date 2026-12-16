import { AccountStore } from '../../../../data/accountStore';
import { LocalMeta, MemoryKeyValueStore } from '../../../../data/local';
import { MemoryTodoStore } from '../../../../data/memoryStore';
import { createTodoIcs } from '../../../../model';
import { DetailsSession } from '../session';

const a = 'memory://test/a/';
const b = 'memory://test/b/';
const section = { id: 'work', name: 'Work', order: 0 };
async function setup(collision = false) {
  const todos = new MemoryTodoStore(a, [b]);
  const seed = (uid: string, title: string, list = a, parentUid?: string) =>
    todos.seed(uid, createTodoIcs({ uid, title, tags: [], completed: false, parentUid, sortOrder: 1 }, new Date()), list);
  seed('p','Parent');
  seed('c','Child',a,'p');
  seed('other','Other',b);
  if (collision) seed('p','Independent',b);
  const local = new MemoryKeyValueStore();
  const meta = new LocalMeta(local);
  await meta.setSections(b,[section]);
  const store = new AccountStore({ todos, local, lists: {
    listTaskLists: async () => [a,b].map(url => ({ url, displayName: 'List', readOnly: false })),
  } });
  await store.refresh();
  const close = jest.fn();
  const s = new DetailsSession({ store, meta }, { listUrl: a, uid: 'p' }, close);
  await s.load(a);
  return { s, store, todos, meta, close, controller: store.controllerFor(a) };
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
  await s.load(b);
  await s.done();
  expect(s.snapshot().owner).toBe(a);
  s.patch({ title: 'Edited' });
  await s.done();
  expect(store.task(b,'p')?.title).toBe('Independent');
  expect(store.task(a,'p')?.title).toBe('Edited');
  expect(close).not.toHaveBeenCalled();
});

test.each(['MOVE c.ics','PUT p.ics'])('resume after %s failure uses original tuple', async fail => {
  const { s, todos, store, close, meta } = await setup();
  const move = jest.spyOn(store,'moveTask');
  await s.load(b);
  s.select(b,'work');
  todos.failWhen = call => call === fail;
  await s.done();
  expect(s.snapshot().message).toMatch(/partially moved/i);
  expect(close).not.toHaveBeenCalled();
  todos.failWhen = undefined;
  await s.done();
  expect(move.mock.calls).toEqual([[a,'p',b],[a,'p',b]]);
  expect(store.task(b,'c')).toBeDefined();
  expect(await meta.getMembership(b)).toEqual({ p:'work' });
  expect(close).toHaveBeenCalledTimes(1);
});

test('busy and reserved block actions, cancel blocks stale Done', async () => {
  const { s, controller, close, store } = await setup();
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
  await s.load(b);
  const saving = s.done();
  blocked();
  await saving;
  expect(close).toHaveBeenCalledTimes(1);
  const second = new DetailsSession({ store }, { listUrl:b, uid:'p' }, close);
  second.patch({ title:'Cancelled' });
  second.cancel();
  await second.done();
  expect(store.task(b,'p')?.title).toBe('Parent');
});

test('child navigation preserves unsaved parent and section', async () => {
  const { s, store } = await setup();
  await s.load(b);
  s.select(b,'work');
  s.patch({ title:'Unsaved', newSubtasks:['Pending'] });
  s.open('c');
  expect(s.snapshot().uid).toBe('c');
  s.cancel();
  expect(s.snapshot()).toMatchObject({ uid:'p', chosen:b, section:'work', draft:{ title:'Unsaved', newSubtasks:['Pending'] } });
  expect(store.task(a,'p')?.title).toBe('Parent');
  expect(store.getSnapshot().tasks).toHaveLength(3);
});

test('list change clears options, rejects stale results and surfaces errors', async () => {
  const { s, meta } = await setup();
  await s.load(b);
  const stale = s.load(a);
  expect(s.snapshot().sections).toEqual([]);
  s.select(b,'work');
  expect(s.snapshot().section).toBeUndefined();
  jest.spyOn(meta,'getSections').mockRejectedValueOnce(new Error());
  await Promise.all([stale,s.load(b)]);
  expect(s.snapshot()).toMatchObject({ chosen:b, sections:[], status:'error' });
});

test('metadata retry never repeats completed move', async () => {
  const { s, store, meta, close } = await setup();
  const move = jest.spyOn(store,'moveTask');
  await s.load(b);
  s.select(b,'work');
  jest.spyOn(meta,'setMembership').mockRejectedValueOnce(new Error());
  await s.done();
  expect(s.snapshot().owner).toBe(b);
  expect(close).not.toHaveBeenCalled();
  await s.done();
  expect(move).toHaveBeenCalledTimes(1);
  expect(await meta.getMembership(b)).toEqual({ p:'work' });
  expect(close).toHaveBeenCalled();
});

test('unverified root stays locked to D2 recovery without applying edits at destination', async () => {
  const { s, store, close } = await setup(true);
  const move = jest.spyOn(store,'moveTask').mockResolvedValueOnce({
    moved:[], remaining:[], placement:'unverified', failed:{ message:'Check transfer' },
  });
  await s.load(b);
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

test('opening during a reservation can still finish the initial section read', async () => {
  const { controller, store, meta } = await setup();
  const lease = await controller.reserve();
  const s = new DetailsSession({ store, meta }, { listUrl:a, uid:'p' }, jest.fn());
  await s.load(a);
  lease.end();
  expect(s.snapshot().status).toBe('ready');
});

test('refused move keeps mounted text and retry preserves the refreshed note without duplicating children', async () => {
  const { s, todos, controller, store, close } = await setup(true);
  await s.load(b);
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
  const { todos, controller, store } = await setup();
  todos.tamper(a + 'p.ics', ics => ics.replace('SUMMARY:Parent',
    'SUMMARY:Parent\r\nDTSTART;VALUE=DATE:20261210\r\nRRULE:FREQ=DAILY'));
  await controller.refresh();
  const session = new DetailsSession({ store }, { listUrl: a, uid: 'p' }, jest.fn());
  expect(session.snapshot().draft?.recurrence).toBeDefined();
  session.patch({ due: '2026-12-16' });
  session.patch({ due: undefined });
  await session.done();
  expect(store.task(a, 'p')?.start).toBe('2026-12-10');
  expect(store.task(a, 'p')?.recurrence).toBeUndefined();
});

test('FX6: each message has an id, and clearing a stale id keeps the newer message', async () => {
  const { s } = await setup(true);
  await s.load(b);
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
