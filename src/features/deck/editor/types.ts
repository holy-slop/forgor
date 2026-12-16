/**
 * Types shared by the native wrapper (`DescriptionEditor.tsx`) and the WebView side
 * (`DescriptionEditorDom.tsx`, `editorController.ts`). Only JSON crosses between the two.
 */
import type { JSONContent } from '@tiptap/core';
import type { DOMImperativeFactory } from 'expo/dom';

/** Commands for the web toolbar and for `DescriptionEditorRef.run`. */
export type ToolbarCommand =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'heading'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote'
  | 'undo'
  | 'redo';

/**
 * `inline`: sized by its content, scrolls with the surrounding form (card details).
 * `fullscreen`: fills its screen and scrolls itself; the web toolbar sits above the keyboard.
 */
export type DescriptionLayout = 'inline' | 'fullscreen';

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
  /** Milliseconds since the WebView page started (rough load time; 0 for later documents). */
  loadMs: number;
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
  run: (...args: unknown[]) => void;
  setLink: (...args: unknown[]) => void;
  focus: (...args: unknown[]) => void;
  blur: (...args: unknown[]) => void;
  flush: (...args: unknown[]) => void;
}
