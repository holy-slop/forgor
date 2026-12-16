/**
 * Minimal Markdown escaping for text nodes (part of the Nextcloud dialect, see `extensions.ts`).
 *
 * TipTap's default escapes every `\ * _ [ ] ~` and HTML-encodes `& < >`, so `R&D` becomes `R&amp;D`
 * and `snake_case` becomes `snake\_case` the first time a card is saved. This escapes only what
 * would otherwise be read back as formatting, so text the user did not touch stays as written.
 * Pure TypeScript, no platform imports (runs in the WebView and in Jest).
 */

/** URLs and e-mail addresses are left alone: GFM turns them back into links when parsing. */
const PROTECTED = /(?:https?:\/\/|www\.)[^\s<>]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const ALNUM = /[\p{L}\p{N}]/u;

function escapePlain(text: string, atBlockStart: boolean): string {
  let out = '';
  const hasLinkLikeBrackets = /\[[^\]]*\]\s*[([:]/.test(text);
  const tildeCount = (text.match(/~/g) ?? []).length;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const prev = text[i - 1] ?? '';
    const next = text[i + 1] ?? '';
    const lineStart = i === 0 ? atBlockStart : prev === '\n';
    switch (c) {
      case '\\':
        out += next === '' || ASCII_PUNCTUATION.test(next) ? '\\\\' : '\\';
        break;
      case '*':
      case '`':
        out += `\\${c}`;
        break;
      case '_':
        out += ALNUM.test(prev) && ALNUM.test(next) ? '_' : '\\_';
        break;
      case '~':
        out += tildeCount > 1 ? '\\~' : '~';
        break;
      case '[':
      case ']':
        out += hasLinkLikeBrackets || (lineStart && /^\[[ xX]\]/.test(text.slice(i))) ? `\\${c}` : c;
        break;
      case '<':
        out += /[A-Za-z/!?]/.test(next) ? '\\<' : '<';
        break;
      case '&':
        out += /^&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(text.slice(i)) ? '&amp;' : '&';
        break;
      case '>':
        out += lineStart ? '\\>' : '>';
        break;
      case '#':
        out += lineStart && /^#{1,6}(\s|$)/.test(text.slice(i)) ? '\\#' : '#';
        break;
      case '-':
      case '+':
        out += lineStart && /^[-+](\s|$)/.test(text.slice(i)) ? `\\${c}` : c;
        break;
      default: {
        // "1. " / "1) " at the start of a line would become an ordered list.
        const ordered = lineStart ? /^(\d{1,9})([.)])(\s|$)/.exec(text.slice(i)) : null;
        if (ordered) {
          out += `${ordered[1]}\\${ordered[2]}`;
          i += ordered[1].length;
        } else {
          out += c;
        }
      }
    }
  }
  return out;
}

/**
 * Escape a text node's content for Markdown output.
 * @param atBlockStart the text node is the first child of its paragraph/heading/cell.
 */
export function escapeMarkdownText(text: string, atBlockStart: boolean): string {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(PROTECTED)) {
    const index = match.index ?? 0;
    out += escapePlain(text.slice(last, index), last === 0 ? atBlockStart : text[last - 1] === '\n');
    out += match[0];
    last = index + match[0].length;
  }
  out += escapePlain(text.slice(last), last === 0 ? atBlockStart : text[last - 1] === '\n');
  return out;
}

/** Keep the original's trailing newlines: TipTap drops them, which would be a one-line diff on every save. */
export function withOriginalTrailingNewlines(original: string, serialized: string): string {
  const trailing = /\n*$/.exec(original)?.[0] ?? '';
  return serialized.replace(/\n*$/, '') + trailing;
}
