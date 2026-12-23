/**
 * A headless TipTap editor with the production extensions, for Jest (test helper, not a test).
 *
 * In the WebView, HTML inside Markdown is parsed through the DOM (`<b>x</b>` becomes bold). Plain
 * Node has no DOM and would keep it as text, so jsdom provides the parser here.
 */
import { Editor } from '@tiptap/core';
import { JSDOM } from 'jsdom';

import { createExtensions } from '../extensions';

const { window } = new JSDOM('<!doctype html><html><body></body></html>');
const globals = globalThis as Record<string, unknown>;
for (const key of ['document', 'Node', 'Element', 'HTMLElement', 'DOMParser'] as const) {
  globals[key] ??= window[key];
}

export function headlessEditor(markdown = ''): Editor {
  return new Editor({ element: null, extensions: createExtensions(), content: markdown, contentType: 'markdown' });
}
