import { Lexer } from 'marked';

import { headlessEditor } from '../editor/__tests__/headless';
import { linksIn, preview, shortPreview } from '../preview';

test.each([
  ['__go__now', 'gonow'],
  ['__under __line__ text__', 'under __line text__'],
])('matches rich editor text for %s', (source, expected) => {
  const editor = headlessEditor(source);
  expect(editor.getText()).toBe(expected);
  expect(shortPreview(source)).toBe(expected);
});

test('retains overflow cells when the editor preserves Markdown source', () => {
  const table = '| A | B |\n| --- | --- |\n| a | b | Urgent |';
  expect(shortPreview(table)).toBe('A B a b Urgent');
});

afterEach(() => jest.restoreAllMocks());

test.each(['paragraph\n\n', 'continuous'])('bounds lexer work for 52 KB of %s', unit => {
  const source = unit.repeat(Math.ceil(52000 / unit.length));
  const lex = jest.spyOn(Lexer.prototype, 'lex');
  shortPreview(source);
  expect(lex).toHaveBeenCalledTimes(1);
  expect(lex.mock.calls[0][0].length).toBeLessThanOrEqual(2000);
});

test('reuses previews by source and limit across repeated calls', () => {
  const lex = jest.spyOn(Lexer.prototype, 'lex');
  for (let i = 0; i < 24; i++) {
    expect(shortPreview('cached sample', 7)).toBe('cached…');
    expect(shortPreview('cached sample')).toBe('cached sample');
  }
  expect(lex.mock.calls.length).toBeLessThanOrEqual(2);
});

test('resolves a reference defined after the prefix', () => {
  expect(shortPreview('[pricing page][ref]\n\n' + 'x'.repeat(52000) + '\n\n[ref]: link'))
    .toMatch(/^pricing page…/);
});

test('without Segmenter keeps joined families and combining sequences whole', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')!;
  Object.defineProperty(Intl, 'Segmenter', { value: undefined });
  try {
    const family = '👩‍👩‍👧‍👦';
    expect(shortPreview(family.repeat(30))).toBe(family.repeat(21) + '…');
    expect(shortPreview(family.repeat(30), 8)).toBe(family + '…');
    expect(shortPreview('abe\u0301more', 4)).toBe('ab…');
    expect(shortPreview('ab✈️more', 4)).toBe('ab…');
    expect(shortPreview('ab✈️more', 5)).toBe('ab…');
    expect(shortPreview('\u0301more', 2)).toBe('m…');
  } finally {
    Object.defineProperty(Intl, 'Segmenter', descriptor);
  }
});

test('the source bound never exposes half a surrogate pair', () => {
  expect(shortPreview('a'.repeat(1999) + '😀', 2100)).toBe('a'.repeat(1999) + '…');
});

test('keeps all of a long text when asked to', () => {
  const source = 'A line of the plan.\n\n'.repeat(300) + '**The end**';
  expect(preview(source).endsWith('…')).toBe(true);
  expect(preview(source, Infinity)).toMatch(/^(A line of the plan\.\s+){300}The end$/);
  expect(preview(source, Infinity)).not.toContain('…');
});

test('finds the links of a text once each, with what they show', () => {
  expect(linksIn('See [**Writing** tips](https://example.com/tips) and\n\n- <https://example.org>\n- [Writing tips](https://example.com/tips)\n- [nothing](<>)'))
    .toEqual([{ text: 'Writing tips', href: 'https://example.com/tips' }, { text: 'https://example.org', href: 'https://example.org' }]);
  expect(linksIn('No link')).toEqual([]);
});
