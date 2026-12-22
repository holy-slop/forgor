/**
 * Regression check for the Nextcloud dialect (Jest port of R1's `scripts/r1-roundtrip.ts`).
 * Run it first on every TipTap bump: the expected values are R1's measurements with
 * @tiptap/markdown 3.35.2 (see `R1-editor.md`, "Markdown round-trip fidelity").
 */
import { decideSave } from '../dirty';
import { serialize } from '../editorController';
import { minimalEscapingApplies } from '../extensions';
import { findLossyConstructs } from '../lossy';
import { appendToFirstParagraph, headlessEditor, toggleFirstTask } from './headless';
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

/**
 * [input, output after load + save, lossy]. The first 25 rows are R1's edge-case table. `lossy`
 * rows lose or corrupt content, and the detector must send them to the Markdown field; every other
 * row only normalizes (same meaning).
 */
const EDGE_CASES: [string, string, boolean][] = [
  ['line one  \nline two\\\nline three', 'line one  \nline two  \nline three', false],
  ['soft\nbreak', 'soft\nbreak', false],
  ['a\n\n\nb', 'a\n\nb', false],
  ['* star\n+ plus', '- star\n\n- plus', false],
  ['- [ ] task\n- normal\n- [x] done', '- [ ] task\n\n- normal\n\n- [x] done', false],
  ['1. one\n   - nested\n2. two', '1. one\n   - nested\n2. two', false],
  ['3. starts at three', '3. starts at three', false],
  ['1) paren', '1. paren', false],
  ['- a\n\n- b', '- a\n- b', false],
  ['Setext\n------', '## Setext', false],
  ['_em_ and __underline__ and ***both***', '*em* and __underline__ and ***both***', false],
  ['~~strike~~ and ~single~', '~~strike~~ and ~~single~~', false],
  ['    indented code', '```\nindented code\n```', false],
  ['~~~\ntilde fence\n~~~', '```\ntilde fence\n```', false],
  ['[ref link][1]\n\n[1]: https://example.com', '[ref link](https://example.com)', false],
  ['<https://example.com/a_b> and https://example.com/c_d', 'https://example.com/a_b and https://example.com/c_d', false],
  ['![image](https://example.com/a.png)', '![image](https://example.com/a.png)', false],
  ['| a | b |\n|:--|--:|\n| 1 | 2 |', '| a   | b   |\n| :--- | ---: |\n| 1   | 2   |', false],
  ['R&D, a<b, 5 > 3, &amp;', 'R&D, a\\<b, 5 > 3, &', false],
  ['<b>bold html</b> <span>span</span> <!-- comment -->', '**bold html** span ', true],
  ['<details><summary>More</summary>\n\nHidden\n\n</details>', 'More\n\nHidden', true],
  ['Text[^1]\n\n[^1]: Footnote', 'Text[^1](Footnote)', true],
  ['::: info\nNextcloud callout\n:::', '::: info\nNextcloud callout\n:::', false],
  ['C:\\Users\\me and snake_case', 'C:\\Users\\me and snake_case', false],
  ['@alice please check', '@alice please check', false],
  // Found while porting (F1b).
  ['a&nbsp;b and &copy;', 'a&amp;nbsp;b and &amp;copy;', true],
  ['- [X] upper-case check', '- [x] upper-case check', false],
  ['@[Alice](mention://user/alice) and ![x.png](.attachments.12/x.png)', '@[Alice](mention://user/alice) and ![x.png](.attachments.12/x.png)', false],
  ['```js title="a.js"\nconst a = 1;\n```', '```js title="a.js"\nconst a = 1;\n```', false],
  ['[link](https://example.com "title") and [mail](mailto:a@example.com)', '[link](https://example.com "title") and [mail](mailto:a@example.com)', false],
  ['Ask about <the> order', 'Ask about \\<the> order', false],
  ['press <kbd>Ctrl</kbd>', 'press Ctrl', true],
];

it.each(EDGE_CASES)('%j becomes %j (lossy: %p)', (input, output, lossy) => {
  expect(roundTrip(input)).toBe(output);
  expect(findLossyConstructs(input).length > 0).toBe(lossy);
});

it.each([
  '[plan](<https://example.com/a b>)',
  '~~~\nfirst\n```\nlast\n~~~',
  'text\n\\---',
  '- text\n  \\---',
  '> - item\n>   continuation\n>   \\---',
  '<details><summary>More</summary>\n\nHidden\n\n</details>',
  '| a | b |\n|---|---|\n| one | two | surplus |',
])('preserves %j across an unrelated edit, save and reparse', (source) => {
  const original = 'note\n\n' + source;
  const edited = 'note!\n\n' + source;
  const editor = headlessEditor(original);
  appendToFirstParagraph(editor, '!');
  const rich = findLossyConstructs(original).length === 0;
  expect(rich).toBe(false);
  const save = decideSave(original, rich ? roundTrip(original) : original, rich ? serialize(editor, original) : edited);
  expect(save.write).toBe(true);
  expect(headlessEditor(save.markdown).getJSON()).toEqual(editor.getJSON());
  // Even the first parse discards surplus table cells.
  expect(save.markdown).toBe(edited);
});

it('keeps a titled reference link rich across edit and reparse', () => {
  const source = 'note\n\n[plan][p]\n\n[p]: https://example.com "Title"';
  expect(findLossyConstructs(source)).toEqual([]);
  const editor = headlessEditor(source);
  appendToFirstParagraph(editor, '!');
  const saved = decideSave(source, roundTrip(source), serialize(editor, source));
  expect(saved.markdown).toBe('note!\n\n[plan](https://example.com "Title")');
  expect(headlessEditor(saved.markdown).getJSON()).toEqual(editor.getJSON());
});

it('preserves unused reference definitions', () => {
  expect(findLossyConstructs('note\n\n[unused]: https://example.com')).not.toEqual([]);
});

it.each([
  '**[Read the docs](https://example.com)**',
  '*[Read the docs](https://example.com)*',
  '# **[Read the docs](https://example.com)**',
  '- [x] **[Read the docs](https://example.com)**',
  '[**Read the docs**](https://example.com)',
])('keeps equivalent link and emphasis ranges rich in %j', source => {
  const original = 'note\n\n' + source;
  expect(findLossyConstructs(original)).toEqual([]);
  const editor = headlessEditor(original);
  appendToFirstParagraph(editor, '!');
  const saved = decideSave(original, roundTrip(original), serialize(editor, original));
  expect(saved.write).toBe(true);
  expect(headlessEditor(saved.markdown).getJSON()).toEqual(editor.getJSON());
});
