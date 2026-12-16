/**
 * Detects Markdown that the rich editor would lose or corrupt on save, so such a description is
 * edited as plain Markdown instead ("Edit as Markdown", `MarkdownDescriptionField`).
 *
 * Lexes with `marked` (the same lexer `@tiptap/markdown` uses, GFM on), so code blocks and code
 * spans are skipped exactly as the editor skips them. What gets lost (measured in R1 and in
 * `__tests__/roundtrip.test.ts`, @tiptap/markdown 3.35.2):
 * - **HTML comments** are dropped;
 * - **HTML** with a standard or custom-element tag is parsed into the editor's schema: `<details>`
 *   is flattened, `<span>`/`<kbd>`/`<div>` are unwrapped, `<b>`/`<u>`/`<br>` are converted. Tags
 *   that are not HTML (`<the>`, `<enter foo>`) stay literal text and are fine;
 * - **footnotes** are corrupted (`Text[^1]` + `[^1]: Footnote` becomes `Text[^1](Footnote)`, or
 *   the definition is escaped to `\[^1\]: …`), so any footnote syntax counts;
 * - **named character references** other than `&amp; &lt; &gt; &quot;` stay literal and are then
 *   escaped (`&nbsp;` becomes `&amp;nbsp;`, `&copy;` becomes `&amp;copy;`).
 * - ambiguous link destinations, fences, escaped setext underlines and surplus table cells.
 *
 * Pure TypeScript, no platform imports.
 */
import { Lexer, type Token, type Tokens, walkTokens } from 'marked';

export type LossyKind = 'html' | 'html-comment' | 'footnote' | 'entity' | 'destination' | 'fence' | 'setext' | 'table';

export interface LossyConstruct {
  kind: LossyKind;
  /** The Markdown source of the construct (shortened to 80 characters). */
  source: string;
}

export type DescriptionEditorMode = 'rich' | 'markdown';

/**
 * HTML element names the editor parses as HTML (copied from @tiptap/markdown 3.35.2,
 * `STANDARD_HTML_TAGS`; names with a `-` count as custom elements and are parsed too). Any other tag
 * name makes the editor keep the whole HTML token as literal text.
 */
const STANDARD_HTML_TAGS = new Set(
  (
    'a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption ' +
    'cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset ' +
    'figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ' +
    'ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup ' +
    'option output p param picture pre progress q rp rt ruby s samp script search section select ' +
    'slot small source span strong style sub summary sup svg circle clippath defs ellipse ' +
    'foreignobject g image line lineargradient mask path polygon polyline radialgradient rect stop ' +
    'switch symbol textpath tspan use table tbody td template textarea tfoot th thead time title tr ' +
    'track u ul var video wbr'
  ).split(' ')
);

const TAG_NAME = /<\/?([a-zA-Z][\w-]*)/g;

/** Named references the editor decodes (`decodeHtmlEntities` in @tiptap/core 3.35.2). */
const DECODED_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot']);
const NAMED_ENTITY = /&([A-Za-z][A-Za-z0-9]{1,31});/g;

/** A footnote reference or a definition `marked` did not take as one (`[^label]`). */
const FOOTNOTE_LABEL = /\[\^[^\]\s]+\]/g;

const MAX_SOURCE = 80;

function shorten(source: string): string {
  const trimmed = source.trim();
  return trimmed.length <= MAX_SOURCE ? trimmed : `${trimmed.slice(0, MAX_SOURCE - 1)}…`;
}

/** Whether the editor would parse this HTML (rather than keep it as literal text). */
function isParsedHtml(html: string): boolean {
  const names = [...html.matchAll(TAG_NAME)].map((m) => m[1].toLowerCase());
  // @tiptap/markdown keeps the token literal as soon as one tag is unknown; declarations,
  // processing instructions and CDATA (`<!X`, `<?`) have no tag name and are parsed (dropped).
  if (names.length === 0) return /<[!?]/.test(html);
  return names.every((name) => name.includes('-') || STANDARD_HTML_TAGS.has(name));
}

function inspect(token: Token, found: LossyConstruct[]) {
  switch (token.type) {
    case 'link':
    case 'image':
      if (/\s/.test(token.href)) found.push({ kind: 'destination', source: shorten(token.raw) });
      return;
    case 'code':
      // TipTap always emits three backticks, even if the body contains a closing fence.
      if (/^[ \t]*```/m.test(token.text)) found.push({ kind: 'fence', source: shorten(token.raw) });
      return;
    case 'paragraph':
    case 'heading':
      if (/^[ \t]*\\[-=]+[ \t]*$/m.test(token.raw)) found.push({ kind: 'setext', source: shorten(token.raw) });
      return;
    case 'table': {
      // marked truncates rows during lexing. Count separators in the source before padding.
      const width = token.header.length;
      for (const row of token.raw.split('\n').slice(2)) {
        const cells = row.trim().replace(/\\./g, 'x').replace(/^\||\|$/g, '').split('|');
        if (cells.length > width) found.push({ kind: 'table', source: shorten(row) });
      }
      return;
    }
    case 'html': {
      if (/<!--/.test(token.raw)) found.push({ kind: 'html-comment', source: shorten(token.raw) });
      else if (isParsedHtml(token.raw)) found.push({ kind: 'html', source: shorten(token.raw) });
      return;
    }
    case 'def': {
      if ((token as Tokens.Def).tag.startsWith('^')) found.push({ kind: 'footnote', source: shorten(token.raw) });
      return;
    }
    case 'text': {
      // Only leaf text: block-level `text` tokens (in tight list items) carry inline children.
      if ((token as Tokens.Text).tokens?.length) return;
      for (const match of token.raw.matchAll(FOOTNOTE_LABEL)) found.push({ kind: 'footnote', source: match[0] });
      for (const match of token.raw.matchAll(NAMED_ENTITY)) {
        if (!DECODED_ENTITIES.has(match[1])) found.push({ kind: 'entity', source: match[0] });
      }
      return;
    }
  }
}

/** The constructs in `markdown` that the rich editor would lose or corrupt, in document order. */
export function findLossyConstructs(markdown: string): LossyConstruct[] {
  const tokens = new Lexer({ gfm: true }).lex(markdown);
  const found: LossyConstruct[] = [];
  walkTokens(tokens, (token) => inspect(token, found));
  return found;
}

/** `markdown` when the rich editor would lose something, `rich` otherwise. */
export function chooseEditorMode(markdown: string): DescriptionEditorMode {
  return findLossyConstructs(markdown).length > 0 ? 'markdown' : 'rich';
}
