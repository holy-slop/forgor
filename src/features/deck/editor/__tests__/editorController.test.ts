import { EditorController, type NativeActions } from '../editorController';
import { headlessEditor } from './headless';

/** A fake React Native side: records what the WebView reports, in order. */
function fakeNative() {
  const events: string[] = [];
  let answerLoading: (docKey: string) => Promise<void> = async () => {};
  const actions: NativeActions = {
    onLoading: async (key) => {
      events.push('loading ' + key);
      await answerLoading(key);
    },
    onReady: async (key) => {
      events.push('ready ' + key);
    },
  };
  return {
    actions,
    events,
    setLoadingAnswer(fn: typeof answerLoading) {
      answerLoading = fn;
    },
  };
}

it('loads a document read-only and reports loading, then ready', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  editor.setEditable(false);
  await controller.attach(editor, 'card:1', '* one\n* two\n');
  expect(native.events).toEqual(['loading card:1', 'ready card:1']);
  expect(editor.getText({ blockSeparator: '|' })).toMatch(/one.*two/);
  expect(editor.getJSON().content?.[0].type).toBe('bulletList');
  expect(editor.isEditable).toBe(false);
});

it('loads a new document for a new docKey only', async () => {
  const native = fakeNative();
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  await controller.attach(editor, 'card:1@a', 'first');
  await controller.update('card:1@a', 'ignored: same key');
  expect(editor.getText()).toBe('first');
  await controller.update('card:1@b', 'second\n');
  expect(editor.getText()).toBe('second');
  expect(native.events).toEqual(['loading card:1@a', 'ready card:1@a', 'loading card:1@b', 'ready card:1@b']);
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

it('reports nothing ready for a load that a newer one overtook', async () => {
  const native = fakeNative();
  const answers: (() => void)[] = [];
  native.setLoadingAnswer(() => new Promise<void>((resolve) => answers.push(resolve)));
  const controller = new EditorController(() => native.actions);
  const editor = headlessEditor();
  const first = controller.attach(editor, 'old', 'old text');
  const second = controller.update('new', 'new text');
  answers.forEach((resolve) => resolve());
  await Promise.all([first, second]);
  expect(native.events.filter((e) => e.startsWith('ready'))).toEqual(['ready new']);
  expect(editor.getText()).toBe('new text');
});

it('reports nothing ready when the bridge fails, or once detached', async () => {
  const native = fakeNative();
  native.setLoadingAnswer(() => Promise.reject(new Error('bridge gone')));
  const controller = new EditorController(() => native.actions);
  await controller.attach(headlessEditor(), 'card:1', 'note');
  let release = () => {};
  native.setLoadingAnswer(() => new Promise<void>((resolve) => (release = resolve)));
  const loading = controller.update('card:2', 'other');
  controller.detach();
  release();
  await loading;
  expect(native.events).toEqual(['loading card:1', 'loading card:2']);
  await controller.update('card:3', 'ignored once detached');
  expect(native.events).toHaveLength(2);
});
