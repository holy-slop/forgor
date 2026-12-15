/**
 * R1 spike: Markdown round-trip fidelity of TipTap v3, measured headless in Node.
 *
 *   npx tsx scripts/r1-roundtrip.ts            # table + per-sample diffs
 *   npx tsx scripts/r1-roundtrip.ts --brief    # table only
 *
 * Engines:
 *   official      @tiptap/markdown, official defaults
 *   official+nc   @tiptap/markdown + Nextcloud dialect tweaks (src/spikes/r1-editor/extensions.ts)
 *   community     tiptap-markdown 0.9.0 (markdown-it + prosemirror-markdown), needs a DOM -> jsdom
 *
 * For each sample: load + serialize without edits, serialize again (stability), and two small
 * edits done as editor transactions (append text to the first paragraph; toggle the first task).
 * No network, no server.
 */
import { Editor, type AnyExtension } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { StarterKit } from '@tiptap/starter-kit';
import { JSDOM } from 'jsdom';

import { changedLineCount, formatDiff } from '../src/spikes/r1-editor/diff';
import { withOriginalTrailingNewlines } from '../src/spikes/r1-editor/markdownEscape';
import { createExtensions } from '../src/spikes/r1-editor/extensions';
import { SAMPLES } from '../src/spikes/r1-editor/samples';

// tiptap-markdown parses through HTML, so it needs a DOM. The official engine does not, but runs
// the same here.
const dom = new JSDOM('<!doctype html><html><body></body></html>');
const g = globalThis as Record<string, unknown>;
for (const key of ['window', 'document', 'Node', 'HTMLElement', 'DOMParser', 'Element', 'getComputedStyle']) {
  g[key] = (dom.window as unknown as Record<string, unknown>)[key];
}
g.navigator ??= dom.window.navigator;

type Engine = {
  name: string;
  create: (markdown: string) => Editor;
  get: (editor: Editor, original: string) => string;
};

async function engines(): Promise<Engine[]> {
  const { Markdown: CommunityMarkdown } = await import('tiptap-markdown');
  const communityExtensions = (): AnyExtension[] => [
    StarterKit.configure({ link: { openOnClick: false }, trailingNode: false }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    CommunityMarkdown.configure({ html: true, tightLists: true, bulletListMarker: '-', breaks: false }),
  ];
  return [
    {
      name: 'official',
      create: (md) => new Editor({ extensions: createExtensions({ dialect: 'tiptap' }), content: md, contentType: 'markdown' }),
      get: (e) => e.getMarkdown(),
    },
    {
      name: 'official+nc',
      create: (md) =>
        new Editor({ extensions: createExtensions({ dialect: 'nextcloud' }), content: md, contentType: 'markdown' }),
      // What the v1 component would write: dialect output plus the original's trailing newlines.
      get: (e, original) => withOriginalTrailingNewlines(original, e.getMarkdown()),
    },
    {
      name: 'community',
      create: (md) => new Editor({ extensions: communityExtensions(), content: md }),
      get: (e) => (e.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown(),
    },
  ];
}

/** Append text at the end of the first paragraph, as one transaction (like typing). */
function appendToFirstParagraph(editor: Editor, text: string): boolean {
  let pos = -1;
  editor.state.doc.descendants((node, p) => {
    if (pos >= 0) return false;
    if (node.type.name === 'paragraph' && node.content.size > 0) pos = p + 1 + node.content.size;
    return true;
  });
  if (pos < 0) return false;
  return editor.commands.command(({ tr }) => {
    tr.insertText(text, pos);
    return true;
  });
}

/** Flip the first task item's checkbox (the most common edit on a Deck card). */
function toggleFirstTask(editor: Editor): boolean {
  let found: { pos: number; checked: boolean } | null = null;
  editor.state.doc.descendants((node, p) => {
    if (found) return false;
    if (node.type.name === 'taskItem') found = { pos: p, checked: Boolean(node.attrs.checked) };
    return true;
  });
  if (!found) return false;
  const { pos, checked } = found;
  return editor.commands.command(({ tr }) => {
    tr.setNodeAttribute(pos, 'checked', !checked);
    return true;
  });
}

/** Single constructs, to see exactly what changes (or gets lost). */
const EDGE_CASES = [
  'line one  \nline two\\\nline three',
  'soft\nbreak',
  'a\n\n\nb',
  '* star\n+ plus',
  '- [ ] task\n- normal\n- [x] done',
  '1. one\n   - nested\n2. two',
  '3. starts at three',
  '1) paren',
  '- a\n\n- b',
  'Setext\n------',
  '_em_ and __underline__ and ***both***',
  '~~strike~~ and ~single~',
  '    indented code',
  '~~~\ntilde fence\n~~~',
  '[ref link][1]\n\n[1]: https://example.com',
  '<https://example.com/a_b> and https://example.com/c_d',
  '![image](https://example.com/a.png)',
  '| a | b |\n|:--|--:|\n| 1 | 2 |',
  'R&D, a<b, 5 > 3, &amp;',
  '<b>bold html</b> <span>span</span> <!-- comment -->',
  '<details><summary>More</summary>\n\nHidden\n\n</details>',
  'Text[^1]\n\n[^1]: Footnote',
  '::: info\nNextcloud callout\n:::',
  'C:\\Users\\me and snake_case',
  '@alice please check',
];

type Row = {
  engine: string;
  sample: string;
  identical: boolean;
  changed: number;
  stable: boolean;
  appendChanged: number | null;
  toggleChanged: number | null;
  out: string;
  error?: string;
};

async function main() {
  const brief = process.argv.includes('--brief');
  const rows: Row[] = [];
  for (const engine of await engines()) {
    for (const sample of SAMPLES) {
      try {
        const input = sample.markdown;
        const out = engine.get(engine.create(input), input);
        const again = engine.get(engine.create(out), out);
        const e1 = engine.create(input);
        const appended = appendToFirstParagraph(e1, ' (edited)') ? engine.get(e1, input) : null;
        const e2 = engine.create(input);
        const toggled = toggleFirstTask(e2) ? engine.get(e2, input) : null;
        rows.push({
          engine: engine.name,
          sample: sample.id,
          identical: out === input,
          changed: changedLineCount(input, out),
          stable: again === out,
          appendChanged: appended === null ? null : changedLineCount(input, appended),
          toggleChanged: toggled === null ? null : changedLineCount(input, toggled),
          out,
        });
      } catch (error) {
        rows.push({
          engine: engine.name,
          sample: sample.id,
          identical: false,
          changed: -1,
          stable: false,
          appendChanged: null,
          toggleChanged: null,
          out: '',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  const lines = (s: string) => s.split('\n').length;
  console.log('| Engine | Sample (input lines) | Unedited: identical? | Unedited: changed lines | Stable on 2nd load | Append edit: changed lines (ideal 2) | Toggle task: changed lines (ideal 2) |');
  console.log('|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const input = SAMPLES.find((s) => s.id === r.sample)!.markdown;
    console.log(
      `| ${r.engine} | ${r.sample} (${lines(input)}) | ${r.error ? `error: ${r.error}` : r.identical ? 'yes' : 'no'} | ${r.changed} | ${r.stable ? 'yes' : 'no'} | ${r.appendChanged ?? 'n/a'} | ${r.toggleChanged ?? 'n/a'} |`
    );
  }
  console.log('\n#### Edge cases (official+nc, with a DOM like the WebView; unedited load + serialize)\n');
  console.log('| Input | Output | Same? |');
  console.log('|---|---|---|');
  const nc = (await engines()).find((e) => e.name === 'official+nc')!;
  const cell = (s: string) => '`' + JSON.stringify(s).slice(1, -1).replace(/\|/g, '\\|').replace(/`/g, '\u0060') + '`';
  for (const input of EDGE_CASES) {
    let out: string;
    try {
      out = nc.get(nc.create(input), input);
    } catch (error) {
      out = `error: ${error instanceof Error ? error.message : String(error)}`;
    }
    console.log(`| ${cell(input)} | ${cell(out)} | ${out === input ? 'yes' : 'no'} |`);
  }
  if (brief) return;
  for (const r of rows) {
    const input = SAMPLES.find((s) => s.id === r.sample)!.markdown;
    console.log(`\n### ${r.engine} / ${r.sample}: input -> output (unedited)\n`);
    console.log('```diff');
    console.log(r.error ? `error: ${r.error}` : formatDiff(input, r.out) || '(identical)');
    console.log('```');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
