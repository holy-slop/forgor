/**
 * The TipTap extension set of the read-only Deck description view: TipTap 3.35.2 with the official
 * `@tiptap/markdown` extension (which parses with `marked`) plus the **Nextcloud dialect** below.
 * The app only reads Markdown: descriptions are edited as raw Markdown text
 * (`MarkdownDescriptionField`) and never serialised from the editor.
 *
 * Shared by the DOM view (`DescriptionEditorDom.tsx`, runs in the WebView) and the Jest render
 * test (`__tests__/render.test.ts`). No React Native or DOM imports here.
 *
 * Why a dialect: Deck descriptions are written by the Deck web app's editor (Nextcloud Text), which
 * has its own Markdown conventions. `__x__` is **underline** there; CommonMark reads it as bold.
 *
 * PINNED: every `@tiptap/*` package and `marked` are pinned to exact versions in package.json. On
 * a bump, run `npx jest src/features/deck` first: the render test fails if supported syntax
 * renders differently.
 */
import { type AnyExtension } from '@tiptap/core';
import { CodeBlock } from '@tiptap/extension-code-block';
import { Image } from '@tiptap/extension-image';
import { Link } from '@tiptap/extension-link';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableKit } from '@tiptap/extension-table';
import { Underline } from '@tiptap/extension-underline';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { StarterKit } from '@tiptap/starter-kit';
import { Marked, type marked } from 'marked';

import { underlineTokenizer } from './dialect';

/**
 * Nextcloud Text writes underline as `__text__`; CommonMark reads that as bold. This reads `__x__`
 * as underline so a web-written description keeps its meaning.
 */
export const NextcloudUnderline = Underline.extend({
  markdownTokenizer: underlineTokenizer,
});

export interface ExtensionOptions {
  /** Placeholder text for an empty description. */
  placeholder?: string;
}

/** The view's extensions: StarterKit, task lists, tables, images, Markdown and the Nextcloud dialect. */
export function createExtensions({ placeholder }: ExtensionOptions = {}): AnyExtension[] {
  return [
    StarterKit.configure({
      // Configured below. Links never open inside the WebView (`openOnClick: false`); the
      // native side opens them.
      codeBlock: false,
      link: false,
      underline: false,
      // TrailingNode appends an empty paragraph after a trailing list, table or code block, which
      // would add a blank line below such a description.
      trailingNode: false,
    }),
    CodeBlock,
    NextcloudUnderline,
    Link.configure({ openOnClick: false }),
    // Inline, so a Markdown image inside a paragraph (Deck attachments) is kept.
    Image.configure({ inline: true }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: false }),
    Table.configure({ resizable: false }),
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
    Markdown.configure({
      // TipTap types this as the callable singleton but uses only Marked instance methods.
      marked: new Marked() as unknown as typeof marked,
    }),
  ];
}
