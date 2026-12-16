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
import type { Editor, JSONContent } from '@tiptap/core';

import { applyLink, currentLink } from './commands';
import { withOriginalTrailingNewlines } from './markdownEscape';
import { createThrottle, type Throttle } from './throttle';
import type { DomChange, DomReadyInfo, Restore } from './types';

/** The native actions the controller talks to (the DOM component's action props). */
export interface NativeActions {
  onReady: (info: DomReadyInfo) => Promise<boolean>;
  onChange: (change: DomChange) => Promise<void>;
  /** The draft React Native holds for `docKey`, or `null`. */
  onRequestDraft: (docKey: string) => Promise<Restore | null>;
}

/** How long typing is batched before the Markdown goes to React Native. */
export const CHANGE_THROTTLE_MS = 150;

/** The editor's Markdown with the original's trailing newlines (TipTap drops them). */
export function serialize(editor: Editor, original: string): string {
  return withOriginalTrailingNewlines(original, editor.getMarkdown());
}

/** Replace the document without an `update` event and without an undo step. */
export function replaceDocument(editor: Editor, content: string | JSONContent): void {
  editor
    .chain()
    .setMeta('addToHistory', false)
    .setContent(content, { contentType: typeof content === 'string' ? 'markdown' : 'json', emitUpdate: false })
    .run();
}

// The WebView can outlive its native actions. Never log bridge payloads or errors.
export function logBridgeFailure() {
  if (__DEV__) console.warn('Deck description editor could not reach the native view.');
}

export class EditorController {
  private editor: Editor | null = null;
  private docKey: string | null = null;
  private original = '';
  /** Bumped by every load; an async step of an older load sees a different value and stops. */
  private generation = 0;
  private loadId: number | null = null;
  private sequence = 0;
  private editable = true;
  private prompt = 0;
  private readonly changes: Throttle;

  get canEdit() {
    return this.editable && this.loadId !== null;
  }

  setEditable(editable: boolean) {
    if (editable !== this.editable) this.prompt++;
    this.editable = editable;
    this.editor?.setEditable(this.canEdit, false);
  }

  async editLink(request: (href: string) => Promise<string | null>) {
    const editor = this.editor;
    if (!editor || !this.canEdit) return;
    const prompt = ++this.prompt;
    const { doc, selection } = editor.state;
    const href = currentLink(editor);
    const answer = await request(href);
    if (prompt !== this.prompt || !this.canEdit || editor !== this.editor) return;
    if (doc !== editor.state.doc || !selection.eq(editor.state.selection)) return;
    applyLink(editor, answer, href);
  }

  /**
   * @param actions returns the latest native actions (props change identity on every render).
   */
  constructor(
    private readonly actions: () => NativeActions,
  ) {
    this.changes = createThrottle(() => this.sendChange(null), CHANGE_THROTTLE_MS);
  }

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

  /** A user transaction changed the document. */
  userChanged(): void {
    if (!this.canEdit) return;
    this.changes.schedule();
  }

  /** The editor lost focus: send the pending change now. */
  blurred(): void {
    this.changes.flush();
  }

  /** Native asks for the current Markdown (before Save): answer at once, tagged with `requestId`. */
  flush(requestId: number): void {
    // A timed-out acknowledgement cannot carry the only copy of a pending edit.
    this.changes.flush();
    this.sendChange(requestId);
  }

  /** The editor is going away (unmount): stop reporting. */
  detach(): void {
    this.changes.cancel();
    this.loadId = null;
    this.editor = null;
    this.generation++;
  }

  private sendChange(requestId: number | null) {
    const { editor, docKey, loadId } = this;
    if (!editor || docKey === null || loadId === null) return;
    void this.actions().onChange({
      document: editor.getJSON(),
      docKey, loadId, sequence: ++this.sequence, markdown: serialize(editor, this.original), requestId,
    }).catch(logBridgeFailure);
  }

  private async load(docKey: string, markdown: string) {
    const editor = this.editor;
    if (!editor) return;
    const generation = ++this.generation;
    // A change still pending for the previous document must not be reported under the new key.
    this.changes.cancel();
    this.docKey = docKey;
    this.original = markdown;
    this.prompt++;
    this.loadId = null;
    this.sequence = 0;
    editor.setEditable(false, false);
    replaceDocument(editor, markdown);
    const baseline = serialize(editor, markdown);

    try {
      const restore = await this.actions().onRequestDraft(docKey);
      if (!restore || generation !== this.generation) return;
      const { draft, loadId } = restore;
      if (draft !== null && draft !== baseline) replaceDocument(editor, restore.document ?? draft);
      const accepted = await this.actions().onReady({
        docKey, loadId, baseline, markdown: serialize(editor, markdown),
      });
      if (!accepted || generation !== this.generation) return;
      this.loadId = loadId;
      editor.setEditable(this.editable, false);
    } catch {
      // A broken bridge cannot confirm restoration. Leave editing disabled and RN's draft intact.
      return;
    }
  }
}
