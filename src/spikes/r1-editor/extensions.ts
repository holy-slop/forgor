/**
 * R1 spike: the TipTap extension set shared by the DOM editor and the Node round-trip script.
 *
 * No React Native or DOM imports here: `scripts/r1-roundtrip.ts` runs this in plain Node.
 *
 * Two dialects:
 * - `tiptap`: the official @tiptap/markdown defaults;
 * - `nextcloud`: small overrides so that what the Deck web editor (Nextcloud Text) wrote survives a
 *   load/save with as few changed lines as possible.
 */
import { Extension, type AnyExtension, type JSONContent, type MarkdownLexerConfiguration, type MarkdownToken } from '@tiptap/core';
import { Image } from '@tiptap/extension-image';
import { Link } from '@tiptap/extension-link';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { renderTableToMarkdown, Table, TableKit } from '@tiptap/extension-table';
import { Underline } from '@tiptap/extension-underline';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { StarterKit } from '@tiptap/starter-kit';

import { escapeMarkdownText } from './markdownEscape';

/**
 * Nextcloud Text writes underline as `__text__`; CommonMark reads that as bold. This keeps `__x__`
 * as underline in both directions so a web-written description keeps its meaning.
 */
export const NextcloudUnderline = Underline.extend({
  markdownTokenizer: {
    name: 'underline',
    level: 'inline',
    start(src: string) {
      return src.indexOf('__');
    },
    tokenize(src: string, _tokens: MarkdownToken[], lexer: MarkdownLexerConfiguration) {
      const match = /^__(?!_)(?=\S)([\s\S]*?\S)__(?!_)/.exec(src);
      if (!match) return undefined;
      return { type: 'underline', raw: match[0], text: match[1], tokens: lexer.inlineTokens(match[1]) };
    },
  },
  renderMarkdown(node, helpers) {
    return `__${helpers.renderChildren(node)}__`;
  },
});

/** A bare URL or e-mail (GFM autolink) stays bare instead of becoming `[url](url)`. */
export const NextcloudLink = Link.extend({
  renderMarkdown(node, helpers, context) {
    const href = String(node.attrs?.href ?? '');
    const title = node.attrs?.title ? String(node.attrs.title) : '';
    const text = (context?.meta as { markText?: string } | undefined)?.markText;
    const children = helpers.renderChildren(node);
    if (!title && text && (text === href || `mailto:${text}` === href)) return children;
    return title ? `[${children}](${href} "${title}")` : `[${children}](${href})`;
  },
});

/** The stock table renderer wraps the table in extra newlines (two blank lines around it). */
export const NextcloudTable = Table.extend({
  renderMarkdown(node, helpers) {
    return renderTableToMarkdown(node, helpers).replace(/^\n+|\n+$/g, '');
  },
});

/** Replace TipTap's escape-everything text encoding with `escapeMarkdownText`. */
const MinimalEscaping = Extension.create({
  name: 'minimalEscaping',
  onBeforeCreate() {
    const manager = this.editor.markdown as unknown as {
      encodeTextForMarkdown: (text: string, node: JSONContent, parent?: JSONContent) => string;
      codeTypes: Set<string>;
    };
    if (!manager) return;
    manager.encodeTextForMarkdown = (text, node, parent) => {
      const inCode =
        (parent?.type != null && manager.codeTypes.has(parent.type)) ||
        (node.marks ?? []).some((m) => manager.codeTypes.has(typeof m === 'string' ? m : m.type));
      if (inCode) return text;
      return escapeMarkdownText(text, parent?.content?.[0] === node);
    };
  },
});

export type Dialect = 'tiptap' | 'nextcloud';

export interface ExtensionOptions {
  /** `tiptap`: the official defaults. `nextcloud`: matches what Nextcloud Text writes where it differs. */
  dialect?: Dialect;
  /** Placeholder text for an empty editor. */
  placeholder?: string;
}

export function createExtensions({ dialect = 'nextcloud', placeholder }: ExtensionOptions = {}): AnyExtension[] {
  const nc = dialect === 'nextcloud';
  const linkOptions = { openOnClick: false, autolink: true, linkOnPaste: true };
  return [
    StarterKit.configure({
      // Links open through the native side, never inside the WebView.
      link: nc ? false : linkOptions,
      underline: nc ? false : undefined,
      // TrailingNode appends an empty paragraph after a trailing list/table/code block, which
      // changes the document (and the Markdown) on mount without any user input.
      trailingNode: false,
    }),
    ...(nc ? [NextcloudUnderline, NextcloudLink.configure(linkOptions)] : []),
    Image.configure({ inline: true }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: nc ? false : { resizable: false } }),
    ...(nc ? [NextcloudTable.configure({ resizable: false })] : []),
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
    Markdown.configure({ indentation: { style: 'space', size: 2 } }),
    // Must come after Markdown: it patches the manager Markdown creates in its onBeforeCreate.
    ...(nc ? [MinimalEscaping] : []),
  ];
}
