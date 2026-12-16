import { Lexer, type Token, type Tokens } from 'marked';

function inline(tokens: Token[]): string {
  return tokens.map((token, index) => {
    // The Expo transform of marked 17 can leave emphasis after embedded
    // backticks in a single text token. Lex only that suffix in isolation.
    const previous = tokens[index - 1];
    if (token.type === 'text' && previous?.type === 'codespan' && previous.text.includes('`')) {
      return inline(Lexer.lexInline(token.raw, { gfm: true }));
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

function blocks(tokens: Token[]): string {
  return tokens.map(token => {
    switch (token.type) {
      case 'list': return token.items.map((item: Tokens.ListItem) => blocks(item.tokens)).join('\n');
      case 'blockquote': return blocks(token.tokens ?? []);
      case 'table':
        return [token.header, ...token.rows].map(row =>
          row.map((cell: Tokens.TableCell) => inline(cell.tokens)).join(' '),
        ).join('\n');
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

export function preview(markdown: string) {
  // Match editor/lossy.ts without sharing mutable lexer state between documents.
  return blocks(new Lexer({ gfm: true }).lex(markdown)).replace(/\n{3,}/g, '\n\n').trim();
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

  const space = text.lastIndexOf(' ', budget);
  if (space > 0) return text.slice(0, space);
  let prefix = '';
  for (const point of Array.from(text)) {
    if (prefix && prefix.length + point.length > budget) break;
    prefix += point;
  }
  return prefix;
}

export function shortPreview(markdown: string, limit = 240) {
  const text = preview(markdown).replace(/\s+/g, ' ');
  return text.length <= limit ? text : excerpt(text, limit - 1) + '…';
}
