/**
 * A headless TipTap editor with the production extensions, for Jest (test helper, not a test).
 *
 * In the WebView, HTML inside Markdown is parsed through the DOM (`<b>x</b>` becomes bold). Plain
 * Node has no DOM and would keep it as text, so jsdom provides the parser here.
 */
import { Editor } from '@tiptap/core';
import { JSDOM } from 'jsdom';

import { createExtensions } from '../extensions';
import { withOriginalTrailingNewlines } from '../markdownEscape';

const { window } = new JSDOM('<!doctype html><html><body></body></html>');
const globals = globalThis as Record<string, unknown>;
for (const key of ['document', 'Node', 'Element', 'HTMLElement', 'DOMParser'] as const) {
  globals[key] ??= window[key];
}

export function headlessEditor(markdown = ''): Editor {
  return new Editor({ element: null, extensions: createExtensions(), content: markdown, contentType: 'markdown' });
}

/** The editor's Markdown with the original's trailing newlines (TipTap drops them). */
export function serialize(editor: Editor, original: string): string {
  return withOriginalTrailingNewlines(original, editor.getMarkdown());
}

/** Append text at the end of the first non-empty paragraph, as one transaction (like typing). */
export function appendToFirstParagraph(editor: Editor, text: string): boolean {
  let pos = -1;
  editor.state.doc.descendants((node, p) => {
    if (pos >= 0) return false;
    if (node.type.name === 'paragraph' && node.content.size > 0) pos = p + 1 + node.content.size;
    return true;
  });
  if (pos < 0) return false;
  return editor.commands.command(({ tr }) => {
    tr.insertText(text, pos);
    return true;
  });
}

/** Flip the first task item's checkbox (the most common edit on a Deck card). */
export function toggleFirstTask(editor: Editor): boolean {
  let found: { pos: number; checked: boolean } | null = null;
  editor.state.doc.descendants((node, p) => {
    if (found) return false;
    if (node.type.name === 'taskItem') found = { pos: p, checked: Boolean(node.attrs.checked) };
    return true;
  });
  if (!found) return false;
  const { pos, checked } = found;
  return editor.commands.command(({ tr }) => {
    tr.setNodeAttribute(pos, 'checked', !checked);
    return true;
  });
}
