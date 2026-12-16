/**
 * Toolbar commands on a TipTap editor (WebView side; also runs headless in Jest).
 */
import type { Editor } from '@tiptap/core';

import type { ToolbarCommand } from './types';

const COMMANDS: readonly string[] = [
  'bold', 'italic', 'strike', 'code', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'undo', 'redo',
] satisfies ToolbarCommand[];

export function isToolbarCommand(value: unknown): value is ToolbarCommand {
  return typeof value === 'string' && COMMANDS.includes(value);
}

/** Run a toolbar command. Unknown commands (from the native side) do nothing and return `false`. */
export function runCommand(editor: Editor, command: unknown): boolean {
  if (!isToolbarCommand(command)) return false;
  const chain = editor.chain().focus();
  switch (command) {
    case 'bold':
      return chain.toggleBold().run();
    case 'italic':
      return chain.toggleItalic().run();
    case 'strike':
      return chain.toggleStrike().run();
    case 'code':
      return chain.toggleCode().run();
    case 'heading':
      // Paragraph -> H2 -> H3 -> paragraph: enough levels for a card description.
      if (editor.isActive('heading', { level: 2 })) return chain.setHeading({ level: 3 }).run();
      if (editor.isActive('heading')) return chain.setParagraph().run();
      return chain.setHeading({ level: 2 }).run();
    case 'bulletList':
      return chain.toggleBulletList().run();
    case 'orderedList':
      return chain.toggleOrderedList().run();
    case 'taskList':
      return chain.toggleTaskList().run();
    case 'blockquote':
      return chain.toggleBlockquote().run();
    case 'undo':
      return chain.undo().run();
    case 'redo':
      return chain.redo().run();
  }
}

/**
 * Apply the answer of a link prompt: `null` = cancelled, `''` = remove the link. With an empty
 * selection outside a link, the URL is inserted as linked text.
 */
export function applyLink(editor: Editor, href: string | null, currentHref: string): boolean {
  if (href === null) return false;
  const chain = editor.chain().focus().extendMarkRange('link');
  if (href === '') return chain.unsetLink().run();
  if (editor.state.selection.empty && !currentHref) {
    return chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run();
  }
  return chain.setLink({ href }).run();
}

/** The href of the link at the selection, or `''`. */
export function currentLink(editor: Editor): string {
  return String(editor.getAttributes('link').href ?? '');
}
