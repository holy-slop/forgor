import { EditorSession } from '../session';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const ready = (docKey: string, baseline: string, markdown = baseline) => ({ docKey, baseline, markdown, loadMs: 0 });
const change = (docKey: string, markdown: string, requestId: number | null = null) => ({ docKey, markdown, requestId });

it('is clean until the user changes the loaded document', () => {
  const session = new EditorSession('a');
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
  expect(session.ready(ready('a', 'base', 'draft'))).toMatchObject({ dirtyChanged: true, snapshot: { dirty: true } });
});

it('ignores events for another document', () => {
  const session = new EditorSession('a');
  session.ready(ready('a', 'x'));
  expect(session.change(change('old', 'other'))).toBeNull();
  expect(session.ready(ready('old', 'other'))).toBeNull();
  expect(session.snapshot.markdown).toBe('x');
});

it('starts clean on a new docKey and says when that cleared a dirty flag', () => {
  const session = new EditorSession('a');
  session.ready(ready('a', 'x'));
  session.change(change('a', 'xy'));
  expect(session.open('a')).toBe(false);
  expect(session.open('b')).toBe(true);
  expect(session.snapshot).toEqual({ docKey: 'b', baseline: null, markdown: null, dirty: false });
  expect(session.open('c')).toBe(false);
});

it('offers the unsaved edit, and only that, as the draft to restore', () => {
  const session = new EditorSession('a');
  expect(session.draftFor('a')).toBeNull();
  session.ready(ready('a', 'x'));
  expect(session.draftFor('a')).toBeNull();
  session.change(change('a', 'xy'));
  expect(session.draftFor('a')).toBe('xy');
  expect(session.draftFor('b')).toBeNull();
});

it('resolves a flush with the state after the WebView answered it', async () => {
  const session = new EditorSession('a');
  session.ready(ready('a', 'x'));
  const { id, done } = session.requestFlush();
  session.change(change('a', 'xy'));
  session.change(change('a', 'xyz', id));
  await expect(done).resolves.toEqual({ docKey: 'a', baseline: 'x', markdown: 'xyz', dirty: true });
});

it('settles a flush with the last known state when the WebView does not answer', async () => {
  const session = new EditorSession('a');
  const { done } = session.requestFlush(1000);
  jest.advanceTimersByTime(1000);
  await expect(done).resolves.toEqual({ docKey: 'a', baseline: null, markdown: null, dirty: false });
});

it('settles pending flushes with the old document when the docKey changes', async () => {
  const session = new EditorSession('a');
  session.ready(ready('a', 'x'));
  session.change(change('a', 'xy'));
  const { done } = session.requestFlush();
  session.open('b');
  await expect(done).resolves.toMatchObject({ docKey: 'a', markdown: 'xy', dirty: true });
});
