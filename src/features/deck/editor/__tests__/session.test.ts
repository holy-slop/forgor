import { decideSave } from '../dirty';
import { EditorSession } from '../session';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

let sequence = 0;
const ready = (docKey: string, baseline: string, markdown = baseline) => ({ loadId: 1, docKey, baseline, markdown, loadMs: 0 });
const change = (docKey: string, markdown: string, requestId: number | null = null) => ({ loadId: 1, sequence: ++sequence, docKey, markdown, requestId });

it('is clean until the user changes the loaded document', () => {
  const session = new EditorSession('a');
  session.beginLoad('a');
  expect(session.snapshot).toEqual({ docKey: 'a', baseline: null, markdown: null, dirty: false });
  expect(session.ready(ready('a', '- x'))).toEqual({
    snapshot: { docKey: 'a', baseline: '- x', markdown: '- x', dirty: false },
    markdownChanged: true,
    dirtyChanged: false,
  });
  expect(session.change(change('a', '- x\n- y'))).toMatchObject({ dirtyChanged: true, snapshot: { dirty: true } });
  expect(session.change(change('a', '- x\n- y\n- z'))).toMatchObject({ dirtyChanged: false, markdownChanged: true });
  expect(session.change(change('a', '- x'))).toMatchObject({ dirtyChanged: true, snapshot: { dirty: false } });
});

it('is dirty right after a load that restored a draft', () => {
  const session = new EditorSession('a');
  session.beginLoad('a');
  expect(session.ready(ready('a', 'base', 'draft'))).toMatchObject({ dirtyChanged: true, snapshot: { dirty: true } });
});

it('ignores events for another document', () => {
  const session = new EditorSession('a');
  session.beginLoad('a');
  session.ready(ready('a', 'x'));
  expect(session.change(change('old', 'other'))).toBeNull();
  expect(session.ready(ready('old', 'other'))).toBeNull();
  expect(session.snapshot.markdown).toBe('x');
});

it('starts clean on a new docKey and says when that cleared a dirty flag', () => {
  const session = new EditorSession('a');
  session.beginLoad('a');
  session.ready(ready('a', 'x'));
  session.change(change('a', 'xy'));
  expect(session.open('a')).toBe(false);
  expect(session.open('b')).toBe(true);
  expect(session.snapshot).toEqual({ docKey: 'b', baseline: null, markdown: null, dirty: false });
  expect(session.open('c')).toBe(false);
});

it('offers the unsaved edit, and only that, as the draft to restore', () => {
  const session = new EditorSession('a');
  session.beginLoad('a');
  expect(session.draftFor('a')).toBeNull();
  session.ready(ready('a', 'x'));
  expect(session.draftFor('a')).toBeNull();
  session.change(change('a', 'xy'));
  expect(session.draftFor('a')).toBe('xy');
  expect(session.draftFor('b')).toBeNull();
});

it('resolves a flush with the state after the WebView answered it', async () => {
  const session = new EditorSession('a');
  session.beginLoad('a');
  session.ready(ready('a', 'x'));
  const { id, done } = session.requestFlush();
  session.change(change('a', 'xy'));
  session.change(change('a', 'xyz', id));
  await expect(done).resolves.toEqual({ docKey: 'a', baseline: 'x', markdown: 'xyz', dirty: true });
});

it('refuses a flush before ready', async () => {
  const session = new EditorSession('a');
  session.beginLoad('a');
  const { done } = session.requestFlush(1000);
  jest.advanceTimersByTime(1000);
  await expect(done).resolves.toEqual({ docKey: 'a', baseline: null, markdown: null, dirty: false });
});

it('invalidates pending flushes when the docKey changes', async () => {
  const session = new EditorSession('a');
  session.beginLoad('a');
  session.ready(ready('a', 'x'));
  session.change(change('a', 'xy'));
  const { done } = session.requestFlush();
  session.open('b');
  await expect(done).resolves.toMatchObject({ docKey: 'a', markdown: null, dirty: false });
});

function editedSession() {
  const session = new EditorSession('a');
  session.beginLoad('a');
  session.ready(ready('a', 'base'));
  session.change(change('a', 'edited'));
  return session;
}

it('ignores a duplicate ready after typing', () => {
  const session = editedSession();
  session.ready(ready('a', 'base'));
  expect(session.snapshot.markdown).toBe('edited');
});

it.each(['timeout', 'switch', 'superseded'])('refuses a cached write after %s', async (cause) => {
  const session = editedSession();
  const { done } = session.requestFlush();
  if (cause === 'switch') session.open('b');
  if (cause === 'superseded') session.requestFlush();
  jest.advanceTimersByTime(1000);
  const snapshot = await done;
  expect(decideSave('base', snapshot.baseline, snapshot.markdown).write).toBe(false);
});

it('ignores an expired reply after a revert', () => {
  const session = editedSession();
  const { id } = session.requestFlush();
  jest.advanceTimersByTime(1000);
  session.change(change('a', 'base'));
  session.change(change('a', 'edited', id));
  expect(session.snapshot.dirty).toBe(false);
});

it('uses a live revert instead of the cached edit', async () => {
  const session = editedSession();
  const { id, done } = session.requestFlush();
  session.change(change('a', 'base', id));
  expect((await done).dirty).toBe(false);
});

it('rejects reordered snapshots and never resurrects a caller draft after undo', () => {
  const session = editedSession();
  const older = change('a', 'older');
  session.change(change('a', 'base'));
  expect(session.change(older)).toBeNull();
  expect(session.beginLoad('a', 'stale prop')?.draft).toBeNull();
});

it('preserves the native draft across an incorrect restore and invalidates the previous flush', async () => {
  const session = editedSession();
  const { id, done } = session.requestFlush();
  const restore = session.beginLoad('a')!;
  expect(session.change(change('a', 'late', id))).toBeNull();
  expect(session.ready({ ...ready('a', 'base'), loadId: restore.loadId })).toBeNull();
  expect(session.beginLoad('a')?.draft).toBe('edited');
  expect((await done).baseline).toBeNull();
});

it('accepts only the latest flush and rejects its acknowledgement if a reload intervenes before Save', async () => {
  const session = editedSession();
  const old = session.requestFlush();
  const active = session.requestFlush();
  expect(session.change(change('a', 'stale', old.id))).toBeNull();
  session.change(change('a', 'latest', active.id));
  const snapshot = await active.done;
  expect(session.confirmed(active.id, snapshot)).toBe(true);
  session.beginLoad('a');
  expect(session.confirmed(active.id, snapshot)).toBe(false);
});
