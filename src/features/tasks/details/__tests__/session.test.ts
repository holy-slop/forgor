import { parseTodo } from '../../../../model';
import { listFixture } from '../../../__tests__/helpers/workspaceSource';
import { DetailsSession, frameDirty } from '../session';

async function setup({ collision = false }: { collision?: boolean } = {}) {
  const fx = await listFixture(
    [{ uid: 'p', title: 'Parent' }, { uid: 'c', title: 'Child', parentUid: 'p' }],
    { name: 'A', others: [{ name: 'B', tasks: [{ uid: 'other', title: 'Other' }, ...(collision ? [{ uid: 'p', title: 'Independent' }] : [])] }] },
  );
  const a = fx.ids.A;
  const b = fx.ids.B;
  const close = jest.fn();
  const env = { account: fx.account, meta: fx.meta };
  const s = new DetailsSession(env, { listId: a, uid: 'p' }, close);
  return { ...fx, a, b, s, env, close, controller: fx.source };
}

/** An account whose next `failures` moves fail with `message` (nothing moves). */
function failing(fx: Awaited<ReturnType<typeof setup>>, failures: number, message = 'Could not move.') {
  let left = failures;
  const moveTask = jest.fn(async (from: string, uid: string, to: string) => {
    if (left-- > 0) throw new Error(message);
    return fx.account.moveTask(from, uid, to);
  });
  const env = { account: { ...fx.account, moveTask }, meta: fx.meta };
  return { moveTask, s: new DetailsSession(env, { listId: fx.a, uid: 'p' }, fx.close) };
}

test('Done overlays changed fields on latest controller snapshot', async () => {
  const { s, controller, account, a } = await setup();
  s.patch({ title: 'Mine' });
  const tasks = controller.getSnapshot().ui.tasks;
  controller.dispatch({ type: 'setTasks', tasks: { ...tasks, p: { ...tasks.p, notes: 'Fresh', tags: ['Remote'] } } });
  await s.done();
  expect(account.task(a, 'p')).toMatchObject({ title: 'Mine', notes: 'Fresh', tags: ['Remote'] });
});

test('moving onto a list that has the same uid keeps both: the moved task gets a new uid', async () => {
  const { s, account, a, b, close } = await setup({ collision: true });
  s.choose(b);
  s.patch({ title: 'Edited' });
  await s.done();
  expect(close).toHaveBeenCalledTimes(1);
  expect(account.task(a, 'p')).toBeUndefined();
  expect(account.task(b, 'p')?.title).toBe('Independent');
  const moved = account.tasks().filter((t) => t.listId === b && t.task.title === 'Edited');
  expect(moved).toHaveLength(1);
  expect(moved[0].task.uid).not.toBe('p');
  expect(account.tasks().find((t) => t.task.title === 'Child')).toMatchObject({ listId: b, task: { parentUid: moved[0].task.uid } });
});

test('a failed move keeps the typed text; Done retries the same move once, without applying the edits twice', async () => {
  const fx = await setup();
  const { s, moveTask } = failing(fx, 1);
  s.choose(fx.b);
  s.patch({ title: ' Edited ', newSubtasks: ['Added'] });
  await s.done();
  expect(s.snapshot()).toMatchObject({ owner: fx.a, chosen: fx.b, retry: 'move', message: 'Could not move.' });
  expect(s.snapshot().draft).toMatchObject({ title: ' Edited ', newSubtasks: [] });
  expect(fx.close).not.toHaveBeenCalled();
  // The form is locked to the move while it is unfinished.
  s.patch({ title: 'Ignored' });
  expect(s.snapshot().draft?.title).toBe(' Edited ');
  await s.done();
  expect(moveTask.mock.calls).toEqual([[fx.a, 'p', fx.b], [fx.a, 'p', fx.b]]);
  expect(fx.account.task(fx.b, 'p')?.title).toBe('Edited');
  expect(fx.account.tasks().filter((t) => t.task.title === 'Added')).toHaveLength(1);
  expect(fx.close).toHaveBeenCalledTimes(1);
});

test('busy blocks actions, cancel blocks stale Done', async () => {
  const { s, close, account, env, a, b } = await setup();
  const blocked = () => {
    s.patch({ title: 'Ignored' });
    s.open('c');
    s.cancel();
    expect(s.snapshot().uid).toBe('p');
    expect(s.snapshot().draft?.title).toBe('Parent');
    expect(close).not.toHaveBeenCalled();
  };
  s.choose(b);
  const saving = s.done();
  blocked();
  await saving;
  expect(close).toHaveBeenCalledTimes(1);
  const second = new DetailsSession(env, { listId: b, uid: 'p' }, close);
  second.patch({ title: 'Cancelled' });
  second.cancel();
  await second.done();
  expect(account.task(b, 'p')?.title).toBe('Parent');
  expect(account.task(a, 'p')).toBeUndefined();
});

test('child navigation preserves unsaved parent and chosen list', async () => {
  const { s, account, a, b } = await setup();
  s.choose(b);
  s.patch({ title: 'Unsaved', newSubtasks: ['Pending'] });
  s.open('c');
  expect(s.snapshot().uid).toBe('c');
  s.cancel();
  expect(s.snapshot()).toMatchObject({ uid: 'p', chosen: b, draft: { title: 'Unsaved', newSubtasks: ['Pending'] } });
  expect(account.task(a, 'p')?.title).toBe('Parent');
  expect(account.tasks()).toHaveLength(3);
});

test('a completed move closes after one move', async () => {
  const fx = await setup();
  const { s, moveTask } = failing(fx, 0);
  s.choose(fx.b);
  await s.done();
  expect(moveTask).toHaveBeenCalledTimes(1);
  expect(fx.account.task(fx.b, 'p')).toBeDefined();
  expect(fx.account.task(fx.b, 'c')).toBeDefined();
  expect(fx.close).toHaveBeenCalledTimes(1);
});

test('controller refusal shows fresh notice and retains edited draft', async () => {
  const { s, controller, close } = await setup();
  const dispatch = controller.dispatch;
  jest.spyOn(controller, 'dispatch').mockImplementationOnce(() => dispatch({ type: 'startEditing', uid: 'missing' }));
  s.patch({ title: 'Keep me' });
  await s.done();
  expect(s.snapshot().message).toMatch(/no longer/);
  expect(s.snapshot().draft?.title).toBe('Keep me');
  expect(controller.getSnapshot().notice).toBeUndefined();
  expect(close).not.toHaveBeenCalled();
});

test('explicit Date off clears Repeat after staging a due date on a DTSTART-only task', async () => {
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:p', 'SUMMARY:Parent',
    'DTSTART;VALUE=DATE:20261210', 'RRULE:FREQ=DAILY', 'END:VTODO', 'END:VCALENDAR'].join('\r\n');
  const fx = await listFixture([{ ...parseTodo(ics)!.task, title: 'Parent' }], { name: 'A' });
  const session = new DetailsSession({ account: fx.account, meta: fx.meta }, { listId: fx.listId, uid: 'p' }, jest.fn());
  expect(session.snapshot().draft?.recurrence).toBeDefined();
  session.patch({ due: '2026-12-16' });
  session.patch({ due: undefined });
  await session.done();
  expect(fx.account.task(fx.listId, 'p')?.start).toBe('2026-12-10');
  expect(fx.account.task(fx.listId, 'p')?.recurrence).toBeUndefined();
});

test('FX6: each message has an id, and clearing a stale id keeps the newer message', async () => {
  const fx = await setup();
  const { s } = failing(fx, 2);
  s.choose(fx.b);
  await s.done(); // the move fails with a message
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
  const { s, account, meta, controller, env, a } = await setup();
  const tasks = controller.getSnapshot().ui.tasks;
  controller.dispatch({ type: 'setTasks', tasks: { ...tasks, p: { ...tasks.p, tags: ['Kept'] } } });
  const session = new DetailsSession(env, { listId: a, uid: 'p' }, jest.fn());
  await meta.noteTagsUsed(['old']);
  session.patch({ tags: ['Kept', 'Home', 'work'] });
  await session.done();
  await new Promise(setImmediate); // the recency write is not awaited by Done
  expect(account.task(a, 'p')?.tags).toEqual(['Kept', 'Home', 'work']);
  expect(await meta.getRecentTags()).toEqual(['work', 'Home', 'old']);
  s.patch({ title: 'No tag change' });
  await s.done();
  await new Promise(setImmediate);
  expect(await meta.getRecentTags()).toEqual(['work', 'Home', 'old']);
});

test('the frame is dirty after an edit, a chosen list or an unfinished move', async () => {
  const fx = await setup();
  const { s } = failing(fx, 1);
  expect(frameDirty(s.snapshot())).toBe(false);
  s.patch({ title: 'Mine' });
  expect(frameDirty(s.snapshot())).toBe(true);
  s.patch({ title: 'Parent' });
  expect(frameDirty(s.snapshot())).toBe(false);
  s.choose(fx.b);
  expect(frameDirty(s.snapshot())).toBe(true);
  await s.done();
  // The move is unfinished: Cancel must ask.
  expect(s.snapshot()).toMatchObject({ owner: fx.a, chosen: fx.b, retry: 'move' });
  expect(frameDirty(s.snapshot())).toBe(true);
});

test('subtasks added before a render all arrive, also the same title twice', async () => {
  const { s, account, a } = await setup();
  s.patch({ typedSubtask: 'a' });
  s.addSubtask('a');
  s.addSubtask('b');
  s.addSubtask('b');
  expect(s.snapshot().draft).toMatchObject({ newSubtasks: ['a', 'b', 'b'], typedSubtask: '' });
  await s.done();
  const added = account.tasks().filter((t) => t.listId === a && t.task.parentUid === 'p' && t.task.uid !== 'c');
  expect(added.map((t) => t.task.title).sort()).toEqual(['a', 'b', 'b']);
});

test('Done creates the text still in Add Subtask once, also when a move fails first', async () => {
  const fx = await setup();
  const { s } = failing(fx, 1);
  const milk = () => fx.account.tasks().filter((t) => t.task.title === 'milk');
  s.choose(fx.b);
  s.patch({ typedSubtask: 'milk' });
  await s.done();
  expect(s.snapshot()).toMatchObject({ retry: 'move', draft: { newSubtasks: [], typedSubtask: '' } });
  expect(milk()).toMatchObject([{ listId: fx.a, task: { parentUid: 'p' } }]);
  await s.done();
  expect(milk()).toMatchObject([{ listId: fx.b, task: { parentUid: 'p' } }]);
  expect(fx.close).toHaveBeenCalledTimes(1);
});

test('a refused save keeps the text still in Add Subtask', async () => {
  const { s, controller } = await setup();
  const dispatch = controller.dispatch;
  jest.spyOn(controller, 'dispatch').mockImplementationOnce(() => dispatch({ type: 'startEditing', uid: 'missing' }));
  s.patch({ typedSubtask: 'milk' });
  await s.done();
  expect(s.snapshot()).toMatchObject({ busy: false, draft: { newSubtasks: [], typedSubtask: 'milk' } });
});

test('a refused subtask adds nothing and creates nothing twice', async () => {
  const fx = await setup();
  const { s } = failing(fx, 1);
  const titles = () => fx.account.tasks().map((t) => t.task.title).sort();
  s.choose(fx.b);
  s.patch({ typedSubtask: 'milk' });
  const saving = s.done();
  // Return comes while Done runs: Done has already taken the typed text.
  s.addSubtask('milk');
  s.addSubtask('late');
  await saving;
  expect(s.snapshot()).toMatchObject({ retry: 'move', busy: false, draft: { newSubtasks: [], typedSubtask: '' } });
  s.addSubtask('milk');
  s.addSubtask('later');
  expect(s.snapshot().draft?.newSubtasks).toEqual([]);
  await s.done();
  expect(fx.close).toHaveBeenCalledTimes(1);
  expect(titles()).toEqual(['Child', 'Other', 'Parent', 'milk']);
});

test('a read-only list refuses a subtask and keeps the typed text', async () => {
  const { s, workspace, account, a, close } = await setup();
  s.patch({ typedSubtask: 'milk' });
  workspace.store.transact((tx) => tx.put('lists', a, { ...tx.get('lists', a)!.data, readOnly: true }));
  s.addSubtask('milk');
  await s.done();
  expect(s.snapshot().draft).toMatchObject({ newSubtasks: [], typedSubtask: 'milk' });
  expect(account.tasks().map((t) => t.task.title)).not.toContain('milk');
  expect(close).not.toHaveBeenCalled();
});
