import { marked } from 'marked';

import { chooseEditorMode, findLossyConstructs } from '../lossy';
import { SAMPLES } from './samples';

const kinds = (markdown: string) => findLossyConstructs(markdown).map((c) => c.kind);

describe('lossy-construct detector', () => {
  it.each(SAMPLES.map((s) => [s.id, s.markdown]))('lets the R1 sample "%s" use the rich editor', (_id, markdown) => {
    expect(findLossyConstructs(markdown)).toEqual([]);
    expect(chooseEditorMode(markdown)).toBe('rich');
  });

  it('finds HTML comments', () => {
    expect(findLossyConstructs('Text <!-- hidden note --> more')).toEqual([
      { kind: 'html-comment', source: '<!-- hidden note -->' },
    ]);
    expect(kinds('<!--\nblock comment\n-->')).toEqual(['html-comment']);
  });

  it('finds HTML blocks such as <details>', () => {
    expect(kinds('<details><summary>More</summary>\n\nHidden\n\n</details>')).toEqual(['html', 'html']);
    expect(kinds('<div align="center">\n\nx\n\n</div>')).toEqual(['html', 'html']);
  });

  it('finds inline HTML that the editor would convert or unwrap', () => {
    expect(kinds('<b>bold html</b> <span>span</span> <!-- comment -->')).toEqual([
      'html', 'html', 'html', 'html', 'html-comment',
    ]);
    expect(kinds('line<br>break')).toEqual(['html']);
    expect(kinds('press <kbd>Ctrl</kbd>')).toEqual(['html', 'html']);
    expect(kinds('a <custom-el>x</custom-el>')).toEqual(['html', 'html']);
  });

  it('ignores angle-bracket text the editor keeps as literal text', () => {
    expect(kinds('Ask about <the> order #42')).toEqual([]);
    expect(kinds('R&D, a<b, 5 > 3, &amp;')).toEqual([]);
    expect(kinds('<enter foo bar> and \\<b>')).toEqual([]);
    expect(kinds('Contact <ben@example.com> or <https://example.com/wiki>.')).toEqual([]);
  });

  it('ignores HTML inside code', () => {
    expect(kinds('```html\n<details><!-- x --></details>\n```')).toEqual([]);
    expect(kinds('Use `<br>` or `&nbsp;` here')).toEqual([]);
    expect(kinds('    <b>indented code</b>')).toEqual([]);
  });

  it('finds footnote syntax (the editor turns footnotes into links or escapes them)', () => {
    expect(findLossyConstructs('Text[^1]\n\n[^1]: Footnote')).toEqual([{ kind: 'footnote', source: '[^1]: Footnote' }]);
    expect(findLossyConstructs('- item\n\n  [^note]: a definition in a list')).toEqual([
      { kind: 'footnote', source: '[^note]' },
    ]);
    expect(kinds('x [^note] y')).toEqual(['footnote']);
    expect(kinds('`[^code]` and [^ not a label]')).toEqual([]);
    // Ordinary reference links are only normalized to inline links.
    expect(kinds('[ref link][1]\n\n[1]: https://example.com')).toEqual([]);
  });

  it('finds named character references the editor would write out literally', () => {
    expect(findLossyConstructs('a&nbsp;b')).toEqual([{ kind: 'entity', source: '&nbsp;' }]);
    expect(kinds('&copy; 2026 and **&mdash;** and [&apos;](https://example.com)')).toEqual(['entity', 'entity', 'entity']);
    // Decoded by the editor: the basic named references and numeric ones.
    expect(kinds('&amp; &lt; &gt; &quot; &#160; &#xA0;')).toEqual([]);
  });

  it('accepts Nextcloud callouts, mentions, tables, images and task lists', () => {
    expect(kinds('::: info\nNextcloud callout\n:::')).toEqual([]);
    expect(kinds('@alice and @[Alice](mention://user/alice)')).toEqual([]);
    expect(kinds('| a | b |\n|:--|--:|\n| 1 | 2 |')).toEqual([]);
    expect(kinds('![image](https://example.com/a.png) ![x](.attachments.1/x.png)')).toEqual([]);
    expect(kinds('- [ ] task\n  - [x] nested')).toEqual([]);
  });

  it('chooses the Markdown field when anything would be lost', () => {
    expect(chooseEditorMode('Text[^1]\n\n[^1]: Footnote')).toBe('markdown');
    expect(chooseEditorMode('')).toBe('rich');
  });

  it('shortens long sources', () => {
    const [found] = findLossyConstructs(`<!-- ${'x'.repeat(200)} -->`);
    expect(found.source.length).toBeLessThanOrEqual(80);
    expect(found.source.endsWith('…')).toBe(true);
  });
});

it('runs the structural gate without a browser DOM', () => {
  expect(chooseEditorMode('- text\n  \\---')).toBe('markdown');
  expect(chooseEditorMode('> - item\n>   continuation\n>   \\---')).toBe('markdown');
  expect(chooseEditorMode('[plan][p]\n\n[p]: https://example.com "Title"')).toBe('rich');
});

it('leaves default Marked tokenizer and start callback counts unchanged', () => {
  function counts() {
    const ext = marked.defaults.extensions;
    return [ext?.inline, ext?.block, ext?.startInline, ext?.startBlock].map(group => group?.length ?? 0);
  }
  const before = counts();
  for (let i = 0; i < 20; i++) expect(chooseEditorMode('plain')).toBe('rich');
  expect(counts()).toEqual(before);
});
