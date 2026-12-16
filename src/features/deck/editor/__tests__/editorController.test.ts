import { decideSave } from '../dirty';
import { chooseEditorMode } from '../lossy';
import { EditorSession } from '../session';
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
      return true;
    },
    onChange: async (change) => {
      changes.push(change);
    },
    onRequestDraft: async (key) => ({ loadId: 1, draft: await answerDraft(key) }),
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
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'card:1', SERVER);
  expect(native.ready).toMatchObject([{ docKey: 'card:1', baseline: '- one\n- two\n', markdown: '- one\n- two\n' }]);
  expect(native.changes).toMatchObject([]);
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
  expect(native.changes).toMatchObject([]);
  jest.advanceTimersByTime(CHANGE_THROTTLE_MS);
  expect(native.changes).toMatchObject([{ docKey: 'card:1', markdown: 'note!?', requestId: null }]);
  appendToFirstParagraph(editor, '.');
  controller.userChanged();
  controller.blurred();
  expect(native.changes.at(-1)).toMatchObject({ docKey: 'card:1', markdown: 'note!?.', requestId: null });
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
  expect(native.changes).toMatchObject([
    { sequence: 1, markdown: 'note!', requestId: null },
    { sequence: 2, markdown: 'note!', requestId: 7 },
  ]);
  jest.advanceTimersByTime(CHANGE_THROTTLE_MS);
  expect(native.changes).toHaveLength(2);
});

it('restores the draft React Native holds after a (re)load, keeping the server baseline', async () => {
  const native = fakeNative({ 'card:1': '- one\n- two\n- three\n' });
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'card:1', SERVER);
  expect(native.ready).toMatchObject([
    { docKey: 'card:1', baseline: '- one\n- two\n', markdown: '- one\n- two\n- three\n' },
  ]);
  expect(editor.getMarkdown()).toBe('- one\n- two\n- three');
});

it('disables typing and flush until the draft arrives', async () => {
  const native = fakeNative();
  let answer: (draft: string | null) => void = () => {};
  native.setDraftAnswer(() => new Promise((resolve) => (answer = resolve)));
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  const loading = controller.attach(editor, 'card:1', 'note');
  expect(editor.options.editable).toBe(false);
  controller.flush(1);
  expect(native.changes).toHaveLength(0);
  answer('old draft');
  await loading;
  expect(editor.getMarkdown()).toBe('old draft');
  expect(native.ready[0]).toMatchObject({ baseline: 'note', markdown: 'old draft' });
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
  expect(native.changes).toMatchObject([]);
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

it('does not publish server text when restore fails', async () => {
  const native = fakeNative();
  native.setDraftAnswer(() => Promise.reject(new Error('bridge gone')));
  const controller = new EditorController(() => native.actions);
  await controller.attach(headlessEditor(), 'card:1', 'note');
  expect(native.ready).toHaveLength(0);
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
  expect(native.changes).toMatchObject([]);
});

it('rejects a deferred link after switching documents', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'a', 'first');
  const prompt = controller.editLink(async () => 'https://example.com');
  await controller.update('b', 'second');
  await prompt;
  expect(editor.getMarkdown()).toBe('second');
});

it.each(['draft', 'ready'])('reload supersedes a delayed %s and preserves the latest native revision', async (stage) => {
  const session = new EditorSession('a');
  let resume!: () => void;
  const delay = new Promise<void>((resolve) => { resume = resolve; });
  let pause = false;
  const actions: NativeActions = {
    onRequestDraft: async (key) => {
      const restore = session.beginLoad(key, 'caller');
      if (pause && stage === 'draft') await delay;
      return restore;
    },
    onReady: async (info) => {
      if (pause && stage === 'ready') await delay;
      return session.ready(info) !== null;
    },
    onChange: async (change) => { session.change(change); },
  };
  const load = () => {
    const controller = new EditorController(() => actions);
    const editor = headlessEditor();
    return { controller, editor, done: controller.attach(editor, 'a', 'base') };
  };
  const first = load();
  await first.done;
  appendToFirstParagraph(first.editor, '!');
  first.controller.userChanged();
  first.controller.blurred();
  pause = true;
  const slow = load();
  await Promise.resolve();
  expect(slow.editor.options.editable).toBe(false);
  pause = false;
  const active = load();
  await active.done;
  expect(active.editor.getMarkdown()).toBe('caller!');
  appendToFirstParagraph(active.editor, '?');
  active.controller.userChanged();
  active.controller.blurred();
  resume();
  await slow.done;
  expect(slow.editor.options.editable).toBe(false);
  first.controller.flush(42);
  expect(session.snapshot.markdown).toBe('caller!?');
});

it.each(['selection', 'editable', 'reload'])('discards a prompt after a change to %s', async (context) => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'a', 'first');
  const prompt = controller.editLink(async () => 'https://example.com');
  if (context === 'selection') editor.commands.selectAll();
  if (context === 'editable') {
    controller.setEditable(false);
    controller.setEditable(true);
  }
  if (context === 'reload') await controller.attach(editor, 'a', 'first');
  await prompt;
  expect(editor.getMarkdown()).toBe('first');
});

function bridge(source = 'base') {
  const session = new EditorSession('a');
  const held: DomChange[] = [];
  const actions: NativeActions = {
    onRequestDraft: async key => session.beginLoad(key),
    onReady: async info => session.ready(info) !== null,
    onChange: async change => {
      if (change.requestId === null) session.change(change);
      else held.push(change);
    },
  };
  async function reload() {
    const controller = new EditorController(() => actions);
    const editor = headlessEditor();
    await controller.attach(editor, 'a', source);
    return { controller, editor };
  }
  return { session, held, reload };
}

it('keeps the ordinary draft across a timed-out Save, late reply, blur and reload', async () => {
  const { session, held, reload } = bridge();
  const { controller, editor } = await reload();
  appendToFirstParagraph(editor, ' cached');
  controller.userChanged();
  jest.advanceTimersByTime(CHANGE_THROTTLE_MS);
  expect(session.snapshot.markdown).toBe('base cached');
  appendToFirstParagraph(editor, ' latest');
  controller.userChanged();
  const save = session.requestFlush();
  controller.flush(save.id);
  jest.advanceTimersByTime(1001);
  expect(await save.done).toMatchObject({ baseline: null, markdown: null });
  expect(session.change(held[0])).toBeNull();
  controller.blurred();
  expect((await reload()).editor.getText()).toBe('base cached latest');
});

it('restores a four-space paragraph twice and allows editing and saving', async () => {
  const { session, held, reload } = bridge();
  const first = await reload();
  first.editor.commands.command(({ tr }) => {
    tr.insertText('    ', 1);
    return true;
  });
  first.controller.userChanged();
  jest.advanceTimersByTime(CHANGE_THROTTLE_MS);
  expect(session.snapshot.markdown).toBe('    base');
  const second = await reload();
  const third = await reload();
  for (const { editor, controller } of [second, third]) {
    expect(controller.canEdit).toBe(true);
    expect(editor.getJSON()).toEqual(first.editor.getJSON());
  }
  appendToFirstParagraph(third.editor, '!');
  third.controller.userChanged();
  const save = session.requestFlush();
  third.controller.flush(save.id);
  session.change(held[0]);
  const snapshot = await save.done;
  expect(session.confirmed(save.id, snapshot)).toBe(true);
  expect(snapshot).toMatchObject({ baseline: 'base', markdown: '    base!', dirty: true });
});

it.each(['', '\n~~~\n  ``````'])('saves edited literal fences with extra lines %j', async extra => {
  const source = '~~~md\nbefore\n```js\nafter\n~~~\n\nOutside.';
  expect(chooseEditorMode(source)).toBe('rich');
  const { session, held, reload } = bridge(source);
  const { controller, editor } = await reload();
  const start = 1 + 'before\n```'.length;
  editor.commands.command(({ tr }) => {
    tr.insertText(extra, start, start + 2);
    return true;
  });
  expect(editor.state.doc.firstChild?.textContent).toBe('before\n```' + extra + '\nafter');
  controller.userChanged();
  const save = session.requestFlush();
  controller.flush(save.id);
  session.change(held[0]);
  const snapshot = await save.done;
  expect(session.confirmed(save.id, snapshot)).toBe(true);
  const saved = decideSave(source, snapshot.baseline, snapshot.markdown);
  expect(saved.write).toBe(true);
  expect(headlessEditor(saved.markdown).getJSON()).toEqual(editor.getJSON());
});

it('handles a lost change response and can answer the next flush', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  await controller.attach(headlessEditor(), 'card:1', 'note');
  jest.spyOn(native.actions, 'onChange').mockRejectedValueOnce(new Error('view gone'));
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    controller.flush(1);
    await Promise.resolve();
    expect(warning).toHaveBeenCalledTimes(1);
    controller.flush(2);
    expect(native.changes).toMatchObject([{ requestId: 2, markdown: 'note' }]);
  } finally {
    warning.mockRestore();
  }
});
