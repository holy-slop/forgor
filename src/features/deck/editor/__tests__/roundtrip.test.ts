/**
 * Regression check for the Nextcloud dialect (Jest port of R1's `scripts/r1-roundtrip.ts`).
 * Run it first on every TipTap bump: the expected values are R1's measurements with
 * @tiptap/markdown 3.35.2 (see `R1-editor.md`, "Markdown round-trip fidelity").
 */
import { minimalEscapingApplies } from '../extensions';
import { appendToFirstParagraph, headlessEditor, serialize, toggleFirstTask } from './headless';
import { changedLineCount } from './lineDiff';
import { SAMPLES } from './samples';

const roundTrip = (markdown: string) => serialize(headlessEditor(markdown), markdown);
const sample = (id: string) => SAMPLES.find((s) => s.id === id)!.markdown;

it('applies the minimal-escaping patch to @tiptap/markdown', () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const editor = headlessEditor('R&D and snake_case');
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
  expect(minimalEscapingApplies(editor.markdown)).toBe(true);
  expect(serialize(editor, 'R&D and snake_case')).toBe('R&D and snake_case');
});

it('keeps a Nextcloud-Text-style description byte for byte', () => {
  expect(roundTrip(sample('release'))).toBe(sample('release'));
});

// Changed lines (removed + added) against the input, as in R1's table; a one-line edit's ideal is 2.
it.each([
  ['release', 0, 2, 2],
  ['bug', 8, 10, null],
  ['meeting', 25, 25, 25],
  ['plain', 3, 5, null],
])('sample %s: %p lines change unedited, %p after an append, %p after a task toggle', (id, unedited, append, toggle) => {
  const input = sample(id);
  const output = roundTrip(input);
  expect(changedLineCount(input, output)).toBe(unedited);
  expect(roundTrip(output)).toBe(output);

  const appended = headlessEditor(input);
  expect(appendToFirstParagraph(appended, ' (edited)')).toBe(true);
  expect(changedLineCount(input, serialize(appended, input))).toBe(append);

  const toggled = headlessEditor(input);
  expect(toggleFirstTask(toggled) ? changedLineCount(input, serialize(toggled, input)) : null).toBe(toggle);
});

/** [input, output after load + save]. The first 25 rows are R1's edge-case table. */
const EDGE_CASES: [string, string][] = [
  ['line one  \nline two\\\nline three', 'line one  \nline two  \nline three'],
  ['soft\nbreak', 'soft\nbreak'],
  ['a\n\n\nb', 'a\n\nb'],
  ['* star\n+ plus', '- star\n\n- plus'],
  ['- [ ] task\n- normal\n- [x] done', '- [ ] task\n\n- normal\n\n- [x] done'],
  ['1. one\n   - nested\n2. two', '1. one\n   - nested\n2. two'],
  ['3. starts at three', '3. starts at three'],
  ['1) paren', '1. paren'],
  ['- a\n\n- b', '- a\n- b'],
  ['Setext\n------', '## Setext'],
  ['_em_ and __underline__ and ***both***', '*em* and __underline__ and ***both***'],
  ['~~strike~~ and ~single~', '~~strike~~ and ~~single~~'],
  ['    indented code', '```\nindented code\n```'],
  ['~~~\ntilde fence\n~~~', '```\ntilde fence\n```'],
  ['[ref link][1]\n\n[1]: https://example.com', '[ref link](https://example.com)'],
  ['<https://example.com/a_b> and https://example.com/c_d', 'https://example.com/a_b and https://example.com/c_d'],
  ['![image](https://example.com/a.png)', '![image](https://example.com/a.png)'],
  ['| a | b |\n|:--|--:|\n| 1 | 2 |', '| a   | b   |\n| :--- | ---: |\n| 1   | 2   |'],
  ['R&D, a<b, 5 > 3, &amp;', 'R&D, a\\<b, 5 > 3, &'],
  ['<b>bold html</b> <span>span</span> <!-- comment -->', '**bold html** span '],
  ['<details><summary>More</summary>\n\nHidden\n\n</details>', 'More\n\nHidden'],
  ['Text[^1]\n\n[^1]: Footnote', 'Text[^1](Footnote)'],
  ['::: info\nNextcloud callout\n:::', '::: info\nNextcloud callout\n:::'],
  ['C:\\Users\\me and snake_case', 'C:\\Users\\me and snake_case'],
  ['@alice please check', '@alice please check'],
  // Found while porting (F1b).
  ['a&nbsp;b and &copy;', 'a&amp;nbsp;b and &amp;copy;'],
  ['- [X] upper-case check', '- [x] upper-case check'],
  ['@[Alice](mention://user/alice) and ![x.png](.attachments.12/x.png)', '@[Alice](mention://user/alice) and ![x.png](.attachments.12/x.png)'],
  ['```js title="a.js"\nconst a = 1;\n```', '```js title="a.js"\nconst a = 1;\n```'],
  ['[link](https://example.com "title") and [mail](mailto:a@example.com)', '[link](https://example.com "title") and [mail](mailto:a@example.com)'],
  ['Ask about <the> order', 'Ask about \\<the> order'],
  ['press <kbd>Ctrl</kbd>', 'press Ctrl'],
];

it.each(EDGE_CASES)('%j becomes %j', (input, output) => {
  expect(roundTrip(input)).toBe(output);
});
