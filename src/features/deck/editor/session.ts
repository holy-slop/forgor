/**
 * The native wrapper's bookkeeping for one editor (no React, so Jest can drive it): which document
 * is current, its baseline and latest Markdown, the dirty flag, and `flush` requests that wait for
 * the WebView's answer. Events for an older `docKey` (a reload or a previous document) are ignored.
 */
import { isDirty } from './dirty';
import type { DomChange, DomReadyInfo } from './types';

export interface EditorSnapshot {
  docKey: string;
  /** `null` until the WebView loaded the document. */
  baseline: string | null;
  /** The latest Markdown from the WebView, `null` until loaded. */
  markdown: string | null;
  dirty: boolean;
}

export interface SessionUpdate {
  snapshot: EditorSnapshot;
  markdownChanged: boolean;
  dirtyChanged: boolean;
}

/** How long `flush` waits for the WebView before it settles for the last known state. */
export const FLUSH_TIMEOUT_MS = 1000;

export class EditorSession {
  private state: EditorSnapshot;
  private nextRequest = 1;
  private readonly waiting = new Map<number, (snapshot: EditorSnapshot) => void>();

  constructor(docKey: string) {
    this.state = { docKey, baseline: null, markdown: null, dirty: false };
  }

  get snapshot(): EditorSnapshot {
    return this.state;
  }

  /** The `docKey` prop changed. Returns whether this cleared a dirty flag. */
  open(docKey: string): boolean {
    if (docKey === this.state.docKey) return false;
    const wasDirty = this.state.dirty;
    this.settleAll();
    this.state = { docKey, baseline: null, markdown: null, dirty: false };
    return wasDirty;
  }

  /** The WebView loaded the current document (`null` for a stale event). */
  ready(info: DomReadyInfo): SessionUpdate | null {
    if (info.docKey !== this.state.docKey) return null;
    return this.apply(info.baseline, info.markdown);
  }

  /** The WebView sent its Markdown (`null` for a stale event). Answers a matching `flush`. */
  change(change: DomChange): SessionUpdate | null {
    if (change.docKey !== this.state.docKey) return null;
    const update = this.apply(this.state.baseline, change.markdown);
    if (change.requestId !== null) this.settle(change.requestId);
    return update;
  }

  /** What to restore into the WebView for `docKey` after a (re)load: the unsaved edit, if any. */
  draftFor(docKey: string): string | null {
    return docKey === this.state.docKey && this.state.dirty ? this.state.markdown : null;
  }

  /**
   * Start a flush: send `id` to the WebView; `done` resolves with the state after its answer, or
   * after `timeoutMs` with the last known state (WebView not loaded, reloading or gone).
   */
  requestFlush(timeoutMs = FLUSH_TIMEOUT_MS): { id: number; done: Promise<EditorSnapshot> } {
    const id = this.nextRequest++;
    const done = new Promise<EditorSnapshot>((resolve) => {
      const timer = setTimeout(() => this.settle(id), timeoutMs);
      this.waiting.set(id, (snapshot) => {
        clearTimeout(timer);
        resolve(snapshot);
      });
    });
    return { id, done };
  }

  private apply(baseline: string | null, markdown: string): SessionUpdate {
    const before = this.state;
    const dirty = isDirty(baseline, markdown);
    this.state = { docKey: before.docKey, baseline, markdown, dirty };
    return {
      snapshot: this.state,
      markdownChanged: before.markdown !== markdown,
      dirtyChanged: before.dirty !== dirty,
    };
  }

  private settle(id: number) {
    const resolve = this.waiting.get(id);
    if (!resolve) return;
    this.waiting.delete(id);
    resolve(this.state);
  }

  private settleAll() {
    for (const id of [...this.waiting.keys()]) this.settle(id);
  }
}
