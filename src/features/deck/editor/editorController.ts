/**
 * The WebView side's document logic, kept out of the React component so Jest can run it on a
 * headless TipTap editor: loading a document into the read-only editor and telling React Native
 * when it shows.
 *
 * Expo's DOM wrapper keeps the props of the *first* mount and reloads the WebView when its content
 * process dies (R1 saw reloads in development too). So every load (the first, a new `docKey`, a
 * reload) announces itself with `onLoading`, and React Native shows its native preview until
 * `onReady`.
 */
import type { Editor } from '@tiptap/core';

/** The native actions the controller talks to (the DOM component's action props). */
export interface NativeActions {
  /** A load of `docKey` started. */
  onLoading: (docKey: string) => Promise<void>;
  /** `docKey` is loaded and rendered. */
  onReady: (docKey: string) => Promise<void>;
}

/** Replace the document without an `update` event and without an undo step. */
export function replaceDocument(editor: Editor, markdown: string): void {
  editor
    .chain()
    .setMeta('addToHistory', false)
    .setContent(markdown, { contentType: 'markdown', emitUpdate: false })
    .run();
}

// The WebView can outlive its native actions. Never log bridge payloads or errors.
export function logBridgeFailure() {
  if (__DEV__) console.warn('Deck description editor could not reach the native view.');
}

export class EditorController {
  private editor: Editor | null = null;
  private docKey: string | null = null;
  /** Bumped by every load; an async step of an older load sees a different value and stops. */
  private generation = 0;

  /**
   * @param actions returns the latest native actions (props change identity on every render).
   */
  constructor(
    private readonly actions: () => NativeActions,
  ) {}

  /** The editor exists: load the current document into it. */
  attach(editor: Editor, docKey: string, markdown: string): Promise<void> {
    this.editor = editor;
    return this.load(docKey, markdown);
  }

  /** New props: a different `docKey` loads its `markdown`; the same key changes nothing. */
  update(docKey: string, markdown: string): Promise<void> {
    if (!this.editor || docKey === this.docKey) return Promise.resolve();
    return this.load(docKey, markdown);
  }

  /** The editor is going away (unmount): stop reporting. */
  detach(): void {
    this.editor = null;
    this.generation++;
  }

  private async load(docKey: string, markdown: string) {
    const editor = this.editor;
    if (!editor) return;
    const generation = ++this.generation;
    this.docKey = docKey;
    replaceDocument(editor, markdown);
    try {
      await this.actions().onLoading(docKey);
      if (generation !== this.generation) return;
      await this.actions().onReady(docKey);
    } catch {
      // A broken bridge: React Native keeps showing its preview.
    }
  }
}
