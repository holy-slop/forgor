/**
 * The native wrapper's bookkeeping for one editor (no React, so Jest can drive it): which document
 * is current, its baseline and latest Markdown, the dirty flag, and `flush` requests that wait for
 * the WebView's answer. Events for an older `docKey` (a reload or a previous document) are ignored.
 */
import { isDirty } from './dirty';
import type { DomChange, DomReadyInfo, Restore } from './types';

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

/** How long `flush` waits for the WebView before it returns an unavailable snapshot. */
export const FLUSH_TIMEOUT_MS = 1000;

export class EditorSession {
  private state: EditorSnapshot;
  private nextRequest = 1;
  private acknowledged: number | null = null;
  private waiting?: { id: number; finish: (snapshot: EditorSnapshot) => void };
  private nextLoad = 1;
  private loadId: number | null = null;
  private sequence = -1;
  private draftDocument?: Restore['document'];
  private seed: string | null | undefined;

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
    this.invalidate();
    this.seed = undefined;
    this.draftDocument = undefined;
    this.state = { docKey, baseline: null, markdown: null, dirty: false };
    return wasDirty;
  }

  invalidate() {
    this.cancelFlush();
    this.sequence = -1;
    this.loadId = null;
  }

  /** Caller props seed the first restore only. Even a clean revert outranks a stale prop. */
  beginLoad(docKey: string, draft?: string | null): Restore | null {
    if (docKey !== this.state.docKey) return null;
    this.invalidate();
    this.loadId = this.nextLoad++;
    if (this.seed === undefined) this.seed = draft ?? null;
    return {
      loadId: this.loadId,
      draft: this.state.markdown === null ? this.seed : this.draftFor(docKey),
      document: this.draftDocument,
    };
  }

  /** The WebView loaded the current document (`null` for a stale event). */
  ready(info: DomReadyInfo): SessionUpdate | null {
    if (info.docKey !== this.state.docKey || info.loadId !== this.loadId || this.sequence !== -1) return null;
    if (this.state.markdown !== null && info.markdown !== this.state.markdown) return null;
    this.sequence = 0;
    return this.apply(info.baseline, info.markdown);
  }

  /** The WebView sent its Markdown (`null` for a stale event). Answers a matching `flush`. */
  change(change: DomChange): SessionUpdate | null {
    if (change.docKey !== this.state.docKey || change.loadId !== this.loadId || this.sequence < 0) return null;
    if (change.requestId !== null && change.requestId !== this.waiting?.id) return null;
    if (change.sequence <= this.sequence) return null;
    this.sequence = change.sequence;
    this.acknowledged = change.requestId;
    const update = this.apply(this.state.baseline, change.markdown);
    this.draftDocument = this.state.dirty ? change.document : undefined;
    if (change.requestId !== null) this.waiting?.finish(this.state);
    return update;
  }

  /** What to restore into the WebView for `docKey` after a (re)load: the unsaved edit, if any. */
  draftFor(docKey: string): string | null {
    return docKey === this.state.docKey && this.state.dirty ? this.state.markdown : null;
  }

  /** Only a matching live reply may return a writable snapshot. Preserve the actual draft on failure. */
  requestFlush(timeoutMs = FLUSH_TIMEOUT_MS): { id: number; done: Promise<EditorSnapshot> } {
    this.cancelFlush();
    const id = this.nextRequest++;
    const done = new Promise<EditorSnapshot>((resolve) => {
      const timer = setTimeout(() => this.cancelFlush(), timeoutMs);
      this.waiting = {
        id,
        finish: (snapshot) => {
          clearTimeout(timer);
          this.waiting = undefined;
          resolve(snapshot);
        },
      };
      if (this.sequence < 0) this.cancelFlush();
    });
    return { id, done };
  }

  /** Recheck after awaiting the bridge. Another request or load may already have taken over. */
  confirmed(id: number, snapshot: EditorSnapshot) {
    return this.acknowledged === id && snapshot === this.state;
  }

  private cancelFlush() {
    this.acknowledged = null;
    this.waiting?.finish({ docKey: this.state.docKey, baseline: null, markdown: null, dirty: false });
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
}
