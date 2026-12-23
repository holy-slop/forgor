/**
 * Pins how the read-only description view renders Markdown: the headless TipTap editor with the
 * production extensions (`createExtensions`: `@tiptap/markdown` on `marked`, plus the Nextcloud
 * dialect) and the HTML it renders. Run it first on every TipTap or `marked` bump: a change in how
 * supported syntax renders fails here. The view only reads; it never writes a description.
 */
import { EditorController } from '../editorController';
import { headlessEditor } from './headless';
import { SAMPLES } from './samples';

const render = (markdown: string) => headlessEditor(markdown).getHTML();
const sample = (id: string) => SAMPLES.find((s) => s.id === id)!.markdown;
/** The attributes TipTap's Link puts on every link. */
const a = (href: string, extra = '') => `<a target="_blank" rel="noopener noreferrer nofollow" href="${href}"${extra}>`;

/** [Markdown, the HTML the view renders]. What Nextcloud Text writes, and what people type by hand. */
const CASES: [string, string][] = [
  ["line one  \nline two\\\nline three", "<p>line one<br>line two<br>line three</p>"],
  ["soft\nbreak", "<p>soft\nbreak</p>"],
  ["a\n\n\nb", "<p>a</p><p>b</p>"],
  ["* star\n+ plus", "<ul><li><p>star</p></li></ul><ul><li><p>plus</p></li></ul>"],
  ["- [ ] task\n- normal\n- [x] done", "<ul data-type=\"taskList\"><li data-checked=\"false\" data-type=\"taskItem\"><label><input type=\"checkbox\"><span></span></label><div><p>task</p></div></li></ul><ul><li><p>normal</p></li></ul><ul data-type=\"taskList\"><li data-checked=\"true\" data-type=\"taskItem\"><label><input type=\"checkbox\" checked=\"checked\"><span></span></label><div><p>done</p></div></li></ul>"],
  ["1. one\n   - nested\n2. two", "<ol><li><p>one</p><ul><li><p>nested</p></li></ul></li><li><p>two</p></li></ol>"],
  ["3. starts at three", "<ol start=\"3\"><li><p>starts at three</p></li></ol>"],
  ["1) paren", "<ol><li><p>paren</p></li></ol>"],
  ["- a\n\n- b", "<ul><li><p>a</p></li><li><p>b</p></li></ul>"],
  ["Setext\n------", "<h2>Setext</h2>"],
  ["_em_ and __underline__ and ***both***", "<p><em>em</em> and <u>underline</u> and <strong><em>both</em></strong></p>"],
  ["~~strike~~ and ~single~", "<p><s>strike</s> and <s>single</s></p>"],
  ["    indented code", "<pre><code>indented code</code></pre>"],
  ["~~~\ntilde fence\n~~~", "<pre><code>tilde fence</code></pre>"],
  ["[ref link][1]\n\n[1]: https://example.com", `<p>${a("https://example.com")}ref link</a></p>`],
  ["<https://example.com/a_b> and https://example.com/c_d", `<p>${a("https://example.com/a_b")}https://example.com/a_b</a> and ${a("https://example.com/c_d")}https://example.com/c_d</a></p>`],
  ["![image](https://example.com/a.png)", "<img src=\"https://example.com/a.png\" alt=\"image\">"],
  ["| a | b |\n|:--|--:|\n| 1 | 2 |", "<table style=\"min-width: 50px;\"><colgroup><col style=\"min-width: 25px;\"><col style=\"min-width: 25px;\"></colgroup><tbody><tr><th style=\"text-align: left;\"><p>a</p></th><th style=\"text-align: right;\"><p>b</p></th></tr><tr><td style=\"text-align: left;\"><p>1</p></td><td style=\"text-align: right;\"><p>2</p></td></tr></tbody></table>"],
  ["R&D, a<b, 5 > 3, &amp;", "<p>R&amp;D, a&lt;b, 5 &gt; 3, &amp;</p>"],
  ["<b>bold html</b> <span>span</span> <!-- comment -->", "<p><strong>bold html</strong> span </p>"],
  ["<details><summary>More</summary>\n\nHidden\n\n</details>", "<p>More</p><p>Hidden</p><p></p>"],
  ["Text[^1]\n\n[^1]: Footnote", `<p>Text${a("Footnote")}^1</a></p>`],
  ["::: info\nNextcloud callout\n:::", "<p>::: info\nNextcloud callout\n:::</p>"],
  ["C:\\Users\\me and snake_case", "<p>C:\\Users\\me and snake_case</p>"],
  ["@alice please check", "<p>@alice please check</p>"],
  ["a&nbsp;b and &copy;", "<p>a&amp;nbsp;b and &amp;copy;</p>"],
  ["- [X] upper-case check", "<ul data-type=\"taskList\"><li data-checked=\"true\" data-type=\"taskItem\"><label><input type=\"checkbox\" checked=\"checked\"><span></span></label><div><p>upper-case check</p></div></li></ul>"],
  ["@[Alice](mention://user/alice) and ![x.png](.attachments.12/x.png)", `<p>@${a("")}Alice</a> and <img src=".attachments.12/x.png" alt="x.png"></p>`],
  ["```js title=\"a.js\"\nconst a = 1;\n```", "<pre><code class=\"language-js title=&quot;a.js&quot;\">const a = 1;</code></pre>"],
  ["[link](https://example.com \"title\") and [mail](mailto:a@example.com)", `<p>${a("https://example.com", " title=\"title\"")}link</a> and ${a("mailto:a@example.com")}mail</a></p>`],
  ["Ask about <the> order", "<p>Ask about &lt;the&gt; order</p>"],
  ["press <kbd>Ctrl</kbd>", "<p>press Ctrl</p>"],
  ["R&D and snake_case", "<p>R&amp;D and snake_case</p>"],
  ["Line one  \r\nLine two\r\n\r\n- item \t\n\n  ", "<p>Line one<br>Line two</p><ul><li><p>item</p></li></ul><p></p>"],
];

it.each(CASES)('renders %j', (markdown, html) => {
  expect(render(markdown)).toBe(html);
});

/** The research samples (Deck-style descriptions), rendered whole. */
const SAMPLE_HTML: Record<string, string> = {
  release: "<h2>Goal</h2><p>Ship <strong>2.4</strong> to the stores before the <em>holiday freeze</em>. <s>Was 2.3.1</s> Scope grew.</p><h3>Tasks</h3><ul data-type=\"taskList\"><li data-checked=\"true\" data-type=\"taskItem\"><label><input type=\"checkbox\" checked=\"checked\"><span></span></label><div><p>Bump version in <code>app.json</code></p></div></li><li data-checked=\"false\" data-type=\"taskItem\"><label><input type=\"checkbox\"><span></span></label><div><p>Write release notes</p><ul data-type=\"taskList\"><li data-checked=\"true\" data-type=\"taskItem\"><label><input type=\"checkbox\" checked=\"checked\"><span></span></label><div><p>English</p></div></li><li data-checked=\"false\" data-type=\"taskItem\"><label><input type=\"checkbox\"><span></span></label><div><p>German</p></div></li></ul></div></li><li data-checked=\"false\" data-type=\"taskItem\"><label><input type=\"checkbox\"><span></span></label><div><p>Submit for review</p></div></li></ul><blockquote><p>Reviews take 1–2 days in December.\nPlan for the worst case.</p></blockquote><p>Tracking: <a target=\"_blank\" rel=\"noopener noreferrer nofollow\" href=\"https://example.com/org/app/milestone/24\">milestone 2.4</a> and <a target=\"_blank\" rel=\"noopener noreferrer nofollow\" href=\"https://example.com/status\">https://example.com/status</a></p>",
  bug: "<h1>Steps to reproduce</h1><ol><li><p>Create a board with no columns</p></li><li><p>Open it on iOS</p></li><li><p>Pull to refresh</p></li></ol><p><strong>Expected:</strong> an empty state<br><strong>Actual:</strong> the app crashes</p><pre><code class=\"language-ts\">const first = board.stacks[0].cards; // TypeError</code></pre><table style=\"min-width: 75px;\"><colgroup><col style=\"min-width: 25px;\"><col style=\"min-width: 25px;\"><col style=\"min-width: 25px;\"></colgroup><tbody><tr><th><p>Device</p></th><th><p>iOS</p></th><th><p>Result</p></th></tr><tr><td><p>iPhone 15</p></td><td><p>26.1</p></td><td><p>crash</p></td></tr><tr><td><p>iPad Air</p></td><td><p>26.0</p></td><td><p>ok</p></td></tr></tbody></table><p>Logs are in <code>~/Library/Logs/forgor_debug.log</code>.</p>",
  meeting: "<h1>Meeting notes</h1><ul><li><p>Attendees: Ana, Ben, <em>Chris</em></p></li><li><p>Topics</p><ul><li><p>Budget for Q1</p><ul><li><p>travel</p></li><li><p>hardware</p></li></ul></li><li><p>Hiring</p></li></ul></li></ul><p><u>Decision:</u> we keep the weekly sync.</p><ul data-type=\"taskList\"><li data-checked=\"false\" data-type=\"taskItem\"><label><input type=\"checkbox\"><span></span></label><div><p>Ana sends the agenda</p></div></li><li data-checked=\"true\" data-type=\"taskItem\"><label><input type=\"checkbox\" checked=\"checked\"><span></span></label><div><p>Ben books the room</p></div></li></ul><hr><p>Price is 5*3 = 15 # not a heading; snake_case_name stays.\nContact <a target=\"_blank\" rel=\"noopener noreferrer nofollow\" href=\"mailto:ben@example.com\">ben@example.com</a> or <a target=\"_blank\" rel=\"noopener noreferrer nofollow\" href=\"https://example.com/wiki/Planning_2027\">https://example.com/wiki/Planning_2027</a>.</p>",
  plain: "<p>Milk\nEggs (12)\nBread - the dark one</p><ol start=\"2026\"><li><p>was a good year for tomatoes 🍅\nRemember: 50% off on Fridays!</p></li></ol><p>Ask about &lt;the&gt; order #42</p>",
};

it.each(Object.keys(SAMPLE_HTML))('sample %s renders as before', (id) => {
  expect(render(sample(id))).toBe(SAMPLE_HTML[id]);
});

it('viewing a description with trailing whitespace and CRLF changes nothing and emits no update', async () => {
  const source = 'Line one  \r\nLine two\r\n\r\n- item \t\n\n  ';
  const editor = headlessEditor();
  editor.setEditable(false);
  const updates = jest.fn();
  editor.on('update', updates);
  const controller = new EditorController(() => ({ onLoading: async () => {}, onReady: async () => {} }));
  await controller.attach(editor, 'card:1', source);
  expect(editor.getHTML()).toBe(render(source));
  expect(updates).not.toHaveBeenCalled();
  expect(editor.isEditable).toBe(false);
});
