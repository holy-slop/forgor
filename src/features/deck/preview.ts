import { Lexer, Marked, type Token, type Tokens } from 'marked';

import { underlineTokenizer } from './editor/dialect';

const dialect = new Marked({
  gfm: true,
  extensions: [{
    ...underlineTokenizer,
    tokenizer(source, tokens) {
      return underlineTokenizer.tokenize(source, tokens, this.lexer);
    },
  }],
});

function createLexer() {
  return new Lexer({ ...dialect.defaults });
}

function inline(tokens: Token[]): string {
  return tokens.map((token, index) => {
    // The Expo transform of marked 17 can leave emphasis after embedded
    // backticks in a single text token. Lex only that suffix in isolation.
    const previous = tokens[index - 1];
    if (token.type === 'text' && previous?.type === 'codespan' && previous.text.includes('`')) {
      return inline(createLexer().inlineTokens(token.raw));
    }
    switch (token.type) {
      case 'br': return '\n';
      case 'html': return /^<br\b/i.test(token.raw) ? '\n' : '';
      case 'escape':
      case 'codespan': return token.text;
      default:
        if ('tokens' in token && token.tokens) return inline(token.tokens);
        return 'text' in token ? token.text : '';
    }
  }).join('');
}

/** `spoken`: says what a checklist only shows. */
function blocks(tokens: Token[], spoken = false): string {
  return tokens.map(token => {
    switch (token.type) {
      case 'list': return token.items.map((item: Tokens.ListItem) =>
        (spoken && item.task ? (item.checked ? 'Done: ' : 'Not done: ') : '') + blocks(item.tokens, spoken)).join('\n');
      case 'blockquote': return blocks(token.tokens ?? [], spoken);
      case 'table': {
        // marked drops cells beyond the header width. Preserve their visible
        // text for tables that open in the source editor.
        const lines = token.raw.split('\n');
        return [token.header, ...token.rows].map((row, index) => {
          const cells = row.map((cell: Tokens.TableCell) => inline(cell.tokens));
          if (index) {
            const raw = lines[index + 1].trim().replace(/^\||\|$/g, '');
            // Match escaped pipes inside a cell before consuming its separator.
            const fields = raw.match(/(?:\\.|[^|\\])*(?:\||$)/g) ?? [];
            for (const field of fields.slice(row.length)) {
              const value = field.replace(/\|$/, '').trim();
              if (value) cells.push(inline(createLexer().inlineTokens(value)));
            }
          }
          return cells.join(' ');
        }).join('\n');
      }
      case 'code': return token.text;
      case 'html': return token.text.replace(/<!--[\s\S]*?-->|<[^>]+>/g, '');
      case 'paragraph':
      case 'heading':
      case 'text': return token.tokens ? inline(token.tokens) : token.text;
      case 'space': return '';
      default: return undefined;
    }
  }).filter(line => line !== undefined).join('\n');
}

/** The text of Markdown without its marks, line by line. */
export function preview(markdown: string, limit = 2000, spoken = false) {
  const lexer = createLexer();
  let source = markdown.slice(0, limit);
  if (source.length < markdown.length) {
    const blank = source.lastIndexOf('\n\n');
    const end = blank > 0 ? blank : source.lastIndexOf('\n');
    if (end > 0) source = source.slice(0, end);
    else source = source.replace(/[\ud800-\udbff]$/, '');
    // Only the label matters for visible link text. Look up late definitions
    // without passing the remaining document through the Markdown lexer.
    if (source.includes('[')) {
      for (const match of markdown.matchAll(/^ {0,3}\[([^\]\n]+)\]:[ \t]*\S/gm)) {
        const label = match[1].toLowerCase().replace(/\s+/g, ' ');
        lexer.tokens.links[label] = { href: '#', title: '' };
      }
    }
  }
  const text = blocks(lexer.lex(source), spoken).replace(/\n{3,}/g, '\n\n').trim();
  return source.length < markdown.length ? text + '…' : text;
}

/** Far more than anyone writes. Android can't hand over a text of about 500,000 characters. */
const SPOKEN_LIMIT = 100_000;

/** What TalkBack says for a description. Never empty: an element without a name is passed over. */
export const spokenText = (markdown: string) => preview(markdown, SPOKEN_LIMIT, true) || 'Description';

/** The links in Markdown with the text they show, in their order. The same text with the same address counts once. */
export function linksIn(markdown: string): { text: string; href: string }[] {
  const links = new Map<string, { text: string; href: string }>();
  dialect.walkTokens(createLexer().lex(markdown), token => {
    if (token.type !== 'link' || !token.href) return;
    const text = inline(token.tokens ?? []) || token.href;
    links.set(JSON.stringify([text, token.href]), { text, href: token.href });
  });
  return [...links.values()];
}

/** A name of its own for each link: its text, where it leads if others have that text, and a number if that isn't enough. */
export function linkLabels(links: readonly { text: string; href: string }[]): string[] {
  const used = new Set<string>();
  return links.map(({ text, href }) => {
    const isAlone = links.filter(link => link.text === text).length === 1;
    const name = isAlone ? text : `${text}, ${href.replace(/^[a-z]+:(\/\/)?/i, '').split(/[/?#]/)[0]}`;
    let label = name;
    for (let n = 2; used.has(label); n++) label = `${name} ${n}`;
    used.add(label);
    return label;
  });
}

function excerpt(text: string, budget: number) {
  if (typeof Intl.Segmenter === 'function') {
    const words = new Intl.Segmenter(undefined, { granularity: 'word' });
    let end = 0;
    for (const { index, segment } of words.segment(text)) {
      if (index + segment.length > budget) break;
      end = index + segment.length;
    }
    if (end) return text.slice(0, end).trimEnd();

    const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    for (const { index, segment } of graphemes.segment(text)) {
      if (end && index + segment.length > budget) break;
      end = index + segment.length;
    }
    return text.slice(0, end);
  }

  text = text.replace(/^[\p{M}\u200d]+/u, '');
  if (text.length <= budget) return text;
  const space = text.lastIndexOf(' ', budget);
  if (space > 0) return text.slice(0, space);
  // Record only complete boundaries. A joiner binds the next base to
  // this cluster, and marks and skin tones extend the preceding base.
  let end = 0;
  let safeEnd = 0;
  let previous = '';
  for (const point of text) {
    const extendsCluster = previous === '\u200d' || /[\u200d\p{M}\u{1f3fb}-\u{1f3ff}]/u.test(point);
    if (!extendsCluster && end) {
      if (end > budget && safeEnd) break;
      if (!/\p{Variation_Selector}/u.test(previous)) safeEnd = end;
      if (end >= budget) break;
    }
    previous = point;
    end += point.length;
  }
  return text.slice(0, safeEnd);
}

const cache = new Map<string, string>();

export function shortPreview(markdown: string, limit = 240) {
  const key = limit + ':' + markdown;
  let result = cache.get(key);
  if (result === undefined) {
    const text = preview(markdown).replace(/\s+/g, ' ');
    result = text.length <= limit ? text : excerpt(text, limit - 1) + '…';
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  } else {
    cache.delete(key);
  }
  cache.set(key, result);
  return result;
}
