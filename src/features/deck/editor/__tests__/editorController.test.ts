import { CHANGE_THROTTLE_MS, EditorController, type NativeActions } from '../editorController';
import type { DomChange, DomReadyInfo } from '../types';
import { appendToFirstParagraph, headlessEditor } from './headless';

/** A fake React Native side: records what the WebView sends, answers draft requests. */
function fakeNative(drafts: Record<string, string> = {}) {
  const ready: DomReadyInfo[] = [];
  const changes: DomChange[] = [];
  let answerDraft: (docKey: string) => Promise<string | null> = async (key) => drafts[key] ?? null;
  const actions: NativeActions = {
    onReady: async (info) => {
      ready.push(info);
    },
    onChange: async (change) => {
      changes.push(change);
    },
    onRequestDraft: (key) => answerDraft(key),
  };
  return {
    actions,
    ready,
    changes,
    setDraftAnswer(fn: typeof answerDraft) {
      answerDraft = fn;
    },
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const SERVER = '* one\n* two\n';

it('loads a document and reports its own serialization as the baseline', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions, () => 812);
  const editor = headlessEditor();
  await controller.attach(editor, 'card:1', SERVER);
  expect(native.ready).toEqual([{ docKey: 'card:1', baseline: '- one\n- two\n', markdown: '- one\n- two\n', loadMs: 812 }]);
  expect(native.changes).toEqual([]);
});

it('reports user edits throttled, and at once on blur', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'card:1', 'note');
  appendToFirstParagraph(editor, '!');
  controller.userChanged();
  appendToFirstParagraph(editor, '?');
  controller.userChanged();
  expect(native.changes).toEqual([]);
  jest.advanceTimersByTime(CHANGE_THROTTLE_MS);
  expect(native.changes).toEqual([{ docKey: 'card:1', markdown: 'note!?', requestId: null }]);
  appendToFirstParagraph(editor, '.');
  controller.userChanged();
  controller.blurred();
  expect(native.changes.at(-1)).toEqual({ docKey: 'card:1', markdown: 'note!?.', requestId: null });
  jest.advanceTimersByTime(CHANGE_THROTTLE_MS);
  expect(native.changes).toHaveLength(2);
});

it('answers a flush at once with its request id', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'card:1', 'note');
  appendToFirstParagraph(editor, '!');
  controller.userChanged();
  controller.flush(7);
  expect(native.changes).toEqual([{ docKey: 'card:1', markdown: 'note!', requestId: 7 }]);
  jest.advanceTimersByTime(CHANGE_THROTTLE_MS);
  expect(native.changes).toHaveLength(1);
});

it('restores the draft React Native holds after a (re)load, keeping the server baseline', async () => {
  const native = fakeNative({ 'card:1': '- one\n- two\n- three\n' });
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'card:1', SERVER);
  expect(native.ready).toEqual([
    { docKey: 'card:1', baseline: '- one\n- two\n', markdown: '- one\n- two\n- three\n', loadMs: 0 },
  ]);
  expect(editor.getMarkdown()).toBe('- one\n- two\n- three');
});

it('does not overwrite typing that started before the draft arrived', async () => {
  const native = fakeNative();
  let answer: (draft: string | null) => void = () => {};
  native.setDraftAnswer(() => new Promise((resolve) => (answer = resolve)));
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  const loading = controller.attach(editor, 'card:1', 'note');
  appendToFirstParagraph(editor, ' typed');
  controller.userChanged();
  answer('old draft');
  await loading;
  expect(editor.getMarkdown()).toBe('note typed');
  expect(native.ready[0]).toMatchObject({ baseline: 'note', markdown: 'note typed' });
});

it('loads a new document for a new docKey and drops what was pending for the old one', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'card:1@a', 'first');
  appendToFirstParagraph(editor, ' edit');
  controller.userChanged();
  await controller.update('card:1@a', 'ignored: same key');
  await controller.update('card:1@b', 'second\n');
  jest.advanceTimersByTime(CHANGE_THROTTLE_MS);
  expect(native.changes).toEqual([]);
  expect(native.ready.map((r) => [r.docKey, r.baseline])).toEqual([['card:1@a', 'first'], ['card:1@b', 'second\n']]);
});

it('loads documents without an undo step and without an update event', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  const history: unknown[] = [];
  const updates = jest.fn();
  editor.on('transaction', ({ transaction }) => {
    if (transaction.docChanged) history.push(transaction.getMeta('addToHistory'));
  });
  editor.on('update', updates);
  await controller.attach(editor, 'a', 'first');
  await controller.update('b', 'second');
  expect(history).toEqual([false, false]);
  expect(updates).not.toHaveBeenCalled();
});

it('reports nothing for a load that a newer one overtook', async () => {
  const native = fakeNative();
  const answers: ((draft: string | null) => void)[] = [];
  native.setDraftAnswer(() => new Promise((resolve) => answers.push(resolve)));
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  const first = controller.attach(editor, 'old', 'old text');
  const second = controller.update('new', 'new text');
  answers.forEach((resolve) => resolve(null));
  await Promise.all([first, second]);
  expect(native.ready.map((r) => r.docKey)).toEqual(['new']);
  expect(editor.getMarkdown()).toBe('new text');
});

it('treats a failed draft request as no draft', async () => {
  const native = fakeNative();
  native.setDraftAnswer(() => Promise.reject(new Error('bridge gone')));
  const controller = new EditorController(() => native.actions);
  await controller.attach(headlessEditor(), 'card:1', 'note');
  expect(native.ready).toHaveLength(1);
});

it('stops reporting once detached', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'card:1', 'note');
  appendToFirstParagraph(editor, '!');
  controller.userChanged();
  controller.detach();
  jest.advanceTimersByTime(CHANGE_THROTTLE_MS);
  controller.flush(1);
  expect(native.changes).toEqual([]);
});
