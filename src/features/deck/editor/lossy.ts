/** Source guards cover information the lexer discards and dialect features outside GFM.
 * For other changes compare the structure before and after production serialization.
 */
import { decodeHtmlEntities, Editor } from '@tiptap/core';
import { Lexer, type Token, type Tokens, walkTokens } from 'marked';

import { createExtensions } from './extensions';
import { withOriginalTrailingNewlines } from './markdownEscape';

export type LossyKind = 'html' | 'html-comment' | 'footnote' | 'entity' | 'roundtrip' | 'table';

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
    case 'code':
      // Preserve the existing source fallback for tilde blocks containing a literal
      // backtick closing line. Newly typed lines are protected by FencedCodeBlock.
      if (/^ {0,3}~~~/.test(token.raw) && /^ {0,3}`{3,}[ \t]*$/m.test(token.text)) {
        found.push({ kind: 'roundtrip', source: shorten(token.raw) });
      }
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

// Keep block boundaries and inline marks, coalescing literal text split by escapes.
// Tight lists use block text instead of paragraphs. Checkbox placement also varies
// with list spacing, so read checked state from the item itself.
function structure(tokens: Token[] = []): unknown[] {
  const result: unknown[] = [];
  // Compare contiguous text ranges with the same marks, independent of wrapper order.
  function visit(children: Token[], marks: string[]) {
    const key = JSON.stringify(marks);
    function literal(value: string) {
      const previous = result.at(-1);
      if (Array.isArray(previous) && previous[0] === 'text' && previous[1] === key) previous[2] += value;
      else result.push(['text', key, value]);
    }
    for (const token of children) {
      const { type } = token;
      switch (type) {
        case 'space':
        case 'checkbox':
        case 'def': // resolved destinations and titles live on link/image tokens
          break;
        case 'text':
          if (token.tokens) result.push(['paragraph', structure(token.tokens)]);
          else literal(decodeHtmlEntities(token.text));
          break;
        case 'escape':
          literal(token.text);
          break;
        case 'html':
          // Parsed tags were rejected by inspect. Unknown names are literal in TipTap.
          if (isParsedHtml(token.raw)) result.push([type, token.raw]);
          else literal(token.raw);
          break;
        case 'list':
          // A bullet marker change splits an unordered list in marked.
          if (token.ordered) result.push([type, token.start, structure(token.items)]);
          else result.push(...structure(token.items));
          break;
        case 'list_item':
          result.push([type, token.checked, structure(token.tokens)]);
          break;
        case 'table': {
          const row = (cells: Tokens.TableCell[]) => cells.map(cell => structure(cell.tokens));
          result.push([type, token.align, row(token.header), token.rows.map(row)]);
          break;
        }
        case 'heading':
          result.push([type, token.depth, structure(token.tokens)]);
          break;
        case 'image':
          result.push([type, marks, token.href, token.title ?? '', structure(token.tokens)]);
          break;
        case 'strong':
        case 'em':
        case 'del':
        case 'link': {
          const mark = type === 'link'
            ? JSON.stringify([type, token.href, token.title ?? ''])
            : type === 'strong' && token.raw.startsWith('__') ? 'underline' : type;
          if (token.tokens?.length) visit(token.tokens, [...marks, mark].sort());
          else result.push([mark, marks, token.raw]); // Preserve empty links too.
          break;
        }
        case 'code':
          result.push([type, token.lang ?? '', token.text]);
          break;
        case 'codespan':
          result.push([type, marks, token.text]);
          break;
        case 'hr':
        case 'br':
          result.push([type, marks]);
          break;
        default:
          result.push([type, 'tokens' in token && token.tokens ? structure(token.tokens) : token.raw]);
      }
    }
  }
  visit(tokens, []);
  return result;
}

// Only discard a definition when a reference actually uses it. Its destination
// and title will then be compared at the use site, including inside nested blocks.
function hasUnusedDefinition(tokens: Token[]): boolean {
  const definitions: string[] = [];
  const references = new Set<string>();
  walkTokens(tokens, token => {
    if (token.type === 'def') definitions.push(token.tag);
    if (token.type === 'link' || token.type === 'image') {
      const match = /^!?\[([\s\S]+?)\](?:\[([^\]]*)\])?$/.exec(token.raw);
      if (match) references.add((match[2] || match[1]).replace(/\s+/g, ' ').toLowerCase());
    }
  });
  return definitions.some(tag => !references.delete(tag));
}

function roundTrips(markdown: string, original: Token[]): boolean {
  if (!markdown) return true;
  const editor = new Editor({
    element: null, extensions: createExtensions(), content: markdown, contentType: 'markdown',
  });
  try {
    const output = withOriginalTrailingNewlines(markdown, editor.getMarkdown());
    if (output === markdown) return true;
    if (hasUnusedDefinition(original)) return false;
    const serialized = new Lexer({ gfm: true }).lex(output);
    return !hasUnusedDefinition(serialized) && JSON.stringify(structure(original)) === JSON.stringify(structure(serialized));
  } finally {
    editor.destroy();
  }
}

export function findLossyConstructs(markdown: string): LossyConstruct[] {
  const found: LossyConstruct[] = [];
  try {
    const tokens = new Lexer({ gfm: true }).lex(markdown);
    walkTokens(tokens, (token) => inspect(token, found));
    if (found.length || roundTrips(markdown, tokens)) return found;
  } catch {
    // A parse or serialization failure must also preserve the source.
  }
  return [{ kind: 'roundtrip', source: shorten(markdown) }];
}

export function chooseEditorMode(markdown: string): DescriptionEditorMode {
  return findLossyConstructs(markdown).length > 0 ? 'markdown' : 'rich';
}
