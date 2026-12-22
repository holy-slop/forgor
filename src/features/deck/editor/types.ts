/**
 * Types shared by the native wrapper (`DescriptionEditor.tsx`) and the WebView side
 * (`DescriptionEditorDom.tsx`, `editorController.ts`). Only JSON crosses between the two.
 */
import type { JSONContent } from '@tiptap/core';
import type { DOMImperativeFactory } from 'expo/dom';

/** `inline`: sized by its content, scrolls with the surrounding form (card details). */
export type DescriptionLayout = 'inline';

export interface Restore {
  document?: JSONContent;
  loadId: number;
  draft: string | null;
}

/** Sent by the WebView once a document (one `docKey`) is loaded. */
export interface DomReadyInfo {
  loadId: number;
  docKey: string;
  /** The editor's own serialization of `markdown` right after loading: the dirty baseline. */
  baseline: string;
  /** What the editor holds now: the baseline, or a restored draft. */
  markdown: string;
}

/** Sent by the WebView after user edits (throttled), on blur, and in answer to `flush`. */
export interface DomChange {
  document?: JSONContent;
  sequence: number;
  loadId: number;
  docKey: string;
  markdown: string;
  /** The `flush` request this answers, or `null` for an ordinary change. */
  requestId: number | null;
}

/** The commands the native side can run inside the WebView (fire and forget). */
export interface DescriptionEditorDomRef extends DOMImperativeFactory {
  flush: (...args: unknown[]) => void;
}
