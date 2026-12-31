// Shared by TipTap and the text previews (`preview.ts`), without importing the DOM editor.
export const underlineTokenizer = {
  name: 'underline',
  level: 'inline' as const,
  start(src: string) {
    return src.indexOf('__');
  },
  tokenize<T>(src: string, _tokens: unknown[], lexer: { inlineTokens(source: string): T[] }) {
    const match = /^__(?!_)(?=\S)([\s\S]*?\S)__(?!_)/.exec(src);
    if (!match) return undefined;
    return { type: 'underline', raw: match[0], text: match[1], tokens: lexer.inlineTokens(match[1]) };
  },
};
