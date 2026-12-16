/**
 * The TipTap extension set of the Deck description editor: TipTap 3.35.2 with the official
 * `@tiptap/markdown` extension plus the **Nextcloud dialect** below.
 *
 * Shared by the DOM editor (`DescriptionEditorDom.tsx`, runs in the WebView) and the Jest round-trip
 * test (`__tests__/roundtrip.test.ts`). No React Native or DOM imports here.
 *
 * Why a dialect: Deck descriptions are written by the Deck web app's editor (Nextcloud Text), which
 * has its own Markdown conventions. With the official defaults, merely loading and saving a
 * web-written description rewrites it. The overrides (measured in R1, see `R1-editor.md`):
 * - `__x__` stays **underline** (Nextcloud Text writes underline that way; CommonMark reads it as bold);
 * - bare URLs and e-mail addresses stay bare (the default writes `[url](url)`);
 * - tables get no blank lines added around them;
 * - **minimal escaping** (`markdownEscape.ts`): the default writes `R&D` as `R&amp;D` and
 *   `snake_case` as `snake\_case`;
 * - `trailingNode: false`: StarterKit's trailing empty paragraph would add a line on every save.
 * The original's trailing newlines are restored by `withOriginalTrailingNewlines` (DOM side).
 *
 * PINNED: every `@tiptap/*` package is pinned to exactly 3.35.2 in package.json. `MinimalEscaping`
 * replaces a **private** method of `@tiptap/markdown`'s `MarkdownManager` (`encodeTextForMarkdown`)
 * at runtime. On a TipTap bump, run `npx jest src/features/deck/editor` first: the round-trip test
 * fails if the patch stops applying or the dialect output changes.
 */
import { Extension, type AnyExtension, type JSONContent, type MarkdownLexerConfiguration, type MarkdownToken } from '@tiptap/core';
import { CodeBlock } from '@tiptap/extension-code-block';
import { Image } from '@tiptap/extension-image';
import { Link } from '@tiptap/extension-link';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { renderTableToMarkdown, Table, TableKit } from '@tiptap/extension-table';
import { Underline } from '@tiptap/extension-underline';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { StarterKit } from '@tiptap/starter-kit';
import { Marked, type marked } from 'marked';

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

// A user can turn a literal opening fence into a closing fence while editing.
const FencedCodeBlock = CodeBlock.extend({
  renderMarkdown(node, helpers) {
    const body = helpers.renderChildren(node.content ?? []);
    const language = String(node.attrs?.language ?? '');
    // CommonMark forbids backticks in a backtick fence's info string.
    const marker = language.includes('`') ? '~' : '`';
    let length = 3;
    for (const [run] of body.matchAll(marker === '`' ? /`{3,}/g : /~{3,}/g)) {
      length = Math.max(length, run.length + 1);
    }
    const fence = marker.repeat(length);
    return [fence + language, body, fence].join('\n');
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

/** The private `MarkdownManager` members the escaping patch relies on (@tiptap/markdown 3.35.2). */
interface MarkdownManagerInternals {
  encodeTextForMarkdown?: (text: string, node: JSONContent, parent?: JSONContent) => string;
  codeTypes?: Set<string>;
}

/** Whether `MinimalEscaping` found the private method it replaces (checked by the round-trip test). */
export function minimalEscapingApplies(manager: unknown): boolean {
  const internals = manager as MarkdownManagerInternals | undefined;
  return typeof internals?.encodeTextForMarkdown === 'function' && internals.codeTypes instanceof Set;
}

/** Replace TipTap's escape-everything text encoding with `escapeMarkdownText`. */
const MinimalEscaping = Extension.create({
  name: 'minimalEscaping',
  onBeforeCreate() {
    const manager = this.editor.markdown as unknown as MarkdownManagerInternals | undefined;
    if (!manager || !minimalEscapingApplies(manager)) {
      // TipTap changed its internals: the editor still works, with TipTap's default escaping.
      console.warn('[DescriptionEditor] minimal Markdown escaping could not be applied');
      return;
    }
    const codeTypes = manager.codeTypes!;
    manager.encodeTextForMarkdown = (text, node, parent) => {
      const inCode =
        (parent?.type != null && codeTypes.has(parent.type)) ||
        (node.marks ?? []).some((m) => codeTypes.has(typeof m === 'string' ? m : m.type));
      if (inCode) return text;
      return escapeMarkdownText(text, parent?.content?.[0] === node);
    };
  },
});

export interface ExtensionOptions {
  /** Placeholder text for an empty editor. */
  placeholder?: string;
}

/** The editor's extensions: StarterKit, task lists, tables, images, Markdown and the Nextcloud dialect. */
export function createExtensions({ placeholder }: ExtensionOptions = {}): AnyExtension[] {
  return [
    StarterKit.configure({
      // Replaced by the Nextcloud variants below. Links never open inside the WebView
      // (`openOnClick: false`); the native side opens them.
      codeBlock: false,
      link: false,
      underline: false,
      // TrailingNode appends an empty paragraph after a trailing list/table/code block, which
      // changes the document (and the Markdown) on mount without any user input.
      trailingNode: false,
    }),
    FencedCodeBlock,
    NextcloudUnderline,
    NextcloudLink.configure({ openOnClick: false, autolink: true, linkOnPaste: true }),
    // Inline, so a Markdown image inside a paragraph (Deck attachments) is kept.
    Image.configure({ inline: true }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: false }),
    NextcloudTable.configure({ resizable: false }),
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
    Markdown.configure({
      // TipTap types this as the callable singleton but uses only Marked instance methods.
      marked: new Marked() as unknown as typeof marked,
      indentation: { style: 'space', size: 2 },
    }),
    // Must come after Markdown: it patches the manager Markdown creates in its onBeforeCreate.
    MinimalEscaping,
  ];
}
