import { escapeMarkdownText, withOriginalTrailingNewlines } from '../markdownEscape';

describe('R1 minimal Markdown escaping', () => {
  it('leaves ordinary punctuation alone', () => {
    expect(escapeMarkdownText('R&D, 5 > 3, a < b, 50% off, Eggs [12]', true)).toBe(
      'R&D, 5 > 3, a < b, 50% off, Eggs [12]'
    );
  });

  it('keeps intraword underscores and escapes the others', () => {
    expect(escapeMarkdownText('snake_case_name and _x_', false)).toBe('snake_case_name and \\_x\\_');
  });

  it('always escapes emphasis and code delimiters', () => {
    expect(escapeMarkdownText('5*3 and `x`', false)).toBe('5\\*3 and \\`x\\`');
  });

  it('escapes things that would parse as HTML, entities, or links', () => {
    expect(escapeMarkdownText('Ask about <the> order', false)).toBe('Ask about \\<the> order');
    expect(escapeMarkdownText('literally &amp;', false)).toBe('literally &amp;amp;');
    expect(escapeMarkdownText('[text](url)', false)).toBe('\\[text\\](url)');
  });

  it('escapes block markers only at the start of a line', () => {
    expect(escapeMarkdownText('# not a heading', true)).toBe('\\# not a heading');
    expect(escapeMarkdownText('a # b', true)).toBe('a # b');
    expect(escapeMarkdownText('- no list\n1. no list\n> no quote', true)).toBe('\\- no list\n1\\. no list\n\\> no quote');
    expect(escapeMarkdownText('# mid-paragraph', false)).toBe('# mid-paragraph');
    expect(escapeMarkdownText('[ ] not a task', true)).toBe('\\[ ] not a task');
  });

  it('escapes a backslash only where it would escape something', () => {
    expect(escapeMarkdownText('C:\\Users\\me', false)).toBe('C:\\Users\\me');
    expect(escapeMarkdownText('a\\*b', false)).toBe('a\\\\\\*b');
  });

  it('escapes tildes only when there are two or more', () => {
    expect(escapeMarkdownText('~/Library', false)).toBe('~/Library');
    expect(escapeMarkdownText('~a~', false)).toBe('\\~a\\~');
  });

  it('does not touch URLs and e-mail addresses', () => {
    expect(escapeMarkdownText('see https://example.com/a_b_(c)*d and ben_x@example.com', false)).toBe(
      'see https://example.com/a_b_(c)*d and ben_x@example.com'
    );
  });

  it('keeps the original trailing newlines', () => {
    expect(withOriginalTrailingNewlines('a\n', 'a')).toBe('a\n');
    expect(withOriginalTrailingNewlines('a', 'a\n\n')).toBe('a');
    expect(withOriginalTrailingNewlines('', 'new text')).toBe('new text');
  });
});
