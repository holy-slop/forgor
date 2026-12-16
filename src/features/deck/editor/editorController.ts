/**
 * The WebView side's document logic, kept out of the React component so Jest can run it on a
 * headless TipTap editor: loading a document, the dirty baseline, restoring the native-held
 * draft after a WebView reload, and throttled change reports.
 *
 * Why the draft: Expo's DOM wrapper keeps the props of the *first* mount and reloads the WebView
 * when its content process dies (R1 saw reloads in development too), so web-side state cannot be
 * trusted to survive. React Native holds the latest Markdown; after every load the controller asks
 * for it (`requestDraft`) and puts it back, while the baseline stays the server text's.
 */
import type { Editor } from '@tiptap/core';

import { withOriginalTrailingNewlines } from './markdownEscape';
import { createThrottle, type Throttle } from './throttle';
import type { DomChange, DomReadyInfo } from './types';

/** The native actions the controller talks to (the DOM component's action props). */
export interface NativeActions {
  onReady: (info: DomReadyInfo) => Promise<void>;
  onChange: (change: DomChange) => Promise<void>;
  /** The draft React Native holds for `docKey`, or `null`. */
  onRequestDraft: (docKey: string) => Promise<string | null>;
}

/** How long typing is batched before the Markdown goes to React Native. */
export const CHANGE_THROTTLE_MS = 150;

/** The editor's Markdown with the original's trailing newlines (TipTap drops them). */
export function serialize(editor: Editor, original: string): string {
  return withOriginalTrailingNewlines(original, editor.getMarkdown());
}

/** Replace the document without an `update` event and without an undo step. */
export function replaceDocument(editor: Editor, markdown: string): void {
  editor
    .chain()
    .setMeta('addToHistory', false)
    .setContent(markdown, { contentType: 'markdown', emitUpdate: false })
    .run();
}

export class EditorController {
  private editor: Editor | null = null;
  private docKey: string | null = null;
  private original = '';
  /** Bumped by every load; an async step of an older load sees a different value and stops. */
  private generation = 0;
  /** The user changed the document since the current load. */
  private touched = false;
  private readonly changes: Throttle;

  /**
   * @param actions returns the latest native actions (props change identity on every render).
   * @param now milliseconds since page start, for `loadMs`.
   */
  constructor(
    private readonly actions: () => NativeActions,
    private readonly now: () => number = () => 0,
  ) {
    this.changes = createThrottle(() => this.sendChange(null), CHANGE_THROTTLE_MS);
  }

  /** The editor exists: load the current document into it. */
  attach(editor: Editor, docKey: string, markdown: string): Promise<void> {
    this.editor = editor;
    return this.load(docKey, markdown, this.now());
  }

  /** New props: a different `docKey` loads its `markdown`; the same key changes nothing. */
  update(docKey: string, markdown: string): Promise<void> {
    if (!this.editor || docKey === this.docKey) return Promise.resolve();
    return this.load(docKey, markdown, 0);
  }

  /** A user transaction changed the document. */
  userChanged(): void {
    if (!this.editor || this.docKey === null) return;
    this.touched = true;
    this.changes.schedule();
  }

  /** The editor lost focus: send the pending change now. */
  blurred(): void {
    this.changes.flush();
  }

  /** Native asks for the current Markdown (before Save): answer at once, tagged with `requestId`. */
  flush(requestId: number): void {
    this.changes.cancel();
    this.sendChange(requestId);
  }

  /** The editor is going away (unmount): stop reporting. */
  detach(): void {
    this.changes.cancel();
    this.editor = null;
    this.generation++;
  }

  private sendChange(requestId: number | null) {
    const { editor, docKey } = this;
    if (!editor || docKey === null) return;
    void this.actions().onChange({ docKey, markdown: serialize(editor, this.original), requestId });
  }

  private async load(docKey: string, markdown: string, loadMs: number) {
    const editor = this.editor;
    if (!editor) return;
    const generation = ++this.generation;
    // A change still pending for the previous document must not be reported under the new key.
    this.changes.cancel();
    this.docKey = docKey;
    this.original = markdown;
    this.touched = false;
    replaceDocument(editor, markdown);
    const baseline = serialize(editor, markdown);

    let draft: string | null = null;
    try {
      draft = await this.actions().onRequestDraft(docKey);
    } catch {
      draft = null;
    }
    // Detached (unmounted) or overtaken by a newer load while waiting.
    if (generation !== this.generation || this.editor !== editor) return;
    if (draft !== null && draft !== baseline && !this.touched) replaceDocument(editor, draft);
    await this.actions().onReady({ docKey, baseline, markdown: serialize(editor, markdown), loadMs });
  }
}
