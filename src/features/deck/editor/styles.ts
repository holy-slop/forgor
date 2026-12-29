// Plain strings only: this is bundled into the DOM component's web view (no native imports).

/**
 * iOS look: system colours for light and dark (`prefers-color-scheme`), and the body text style,
 * which follows Dynamic Type live (`-apple-system-body`). Everything else is sized in `em`, so the
 * checkboxes scale with it. Android's WebView doesn't know that font and keeps the one before it.
 * It also enlarges only the text, not what is sized in `em`: `--zoom` is that factor, 1 on iOS.
 */
export const CSS = `
:root {
  color-scheme: light dark;
  --label: #000; --secondary: rgba(60,60,67,.6); --separator: rgba(60,60,67,.29);
  --fill: rgba(118,118,128,.12); --tint: #007aff;
}
@media (prefers-color-scheme: dark) {
  :root {
    --label: #fff; --secondary: rgba(235,235,245,.6); --separator: rgba(84,84,88,.65);
    --fill: rgba(118,118,128,.24); --tint: #0a84ff;
  }
}
html, body { margin: 0; padding: 0; background: transparent; -webkit-text-size-adjust: 100%; }
body { font: 16px/1.5 system-ui, sans-serif; font: -apple-system-body; color: var(--label); -webkit-tap-highlight-color: transparent; }
.de-root { box-sizing: border-box; flex: 1; min-width: 0; width: 100%; } /* #root is display:flex */
.de-inline { padding: 2px 0; }
.ProseMirror { outline: none; white-space: pre-wrap; word-wrap: break-word; caret-color: var(--tint); min-height: 1.3em; }
.ProseMirror > :first-child { margin-top: 0; }
.ProseMirror > :last-child { margin-bottom: 0; }
.ProseMirror p { margin: 0 0 .5em; }
.ProseMirror h1, .ProseMirror h2, .ProseMirror h3, .ProseMirror h4, .ProseMirror h5, .ProseMirror h6 { margin: .8em 0 .35em; line-height: 1.2; }
.ProseMirror h1 { font-size: 1.45em; } .ProseMirror h2 { font-size: 1.25em; } .ProseMirror h3 { font-size: 1.1em; }
.ProseMirror h4, .ProseMirror h5, .ProseMirror h6 { font-size: 1em; }
.ProseMirror ul, .ProseMirror ol { margin: 0 0 .5em; padding-left: calc(1.4em * var(--zoom, 1)); }
.ProseMirror li > p { margin: 0 0 .15em; }
.ProseMirror ul[data-type="taskList"] { list-style: none; padding-left: .1em; }
.ProseMirror ul[data-type="taskList"] li { display: flex; align-items: flex-start; gap: .5em; }
.ProseMirror ul[data-type="taskList"] li > label { flex: none; display: flex; padding-top: calc(.12em * var(--zoom, 1)); }
.ProseMirror ul[data-type="taskList"] li > div { flex: 1; min-width: 0; }
/* Form controls do not inherit the font size; without it the em sizes ignore Dynamic Type. */
.ProseMirror ul[data-type="taskList"] input {
  -webkit-appearance: none; appearance: none; box-sizing: border-box; margin: 0; font: inherit; font-size: calc(1em * var(--zoom, 1));
  width: 1.15em; height: 1.15em; border-radius: 50%; border: .09em solid var(--secondary);
  display: grid; place-content: center; background: transparent;
}
.ProseMirror ul[data-type="taskList"] input:checked { background: var(--tint); border-color: var(--tint); }
.ProseMirror ul[data-type="taskList"] input:checked::after {
  content: ''; width: .28em; height: .52em; border: solid #fff; border-width: 0 .11em .11em 0;
  transform: translateY(-.05em) rotate(45deg);
}
.ProseMirror ul[data-type="taskList"] li[data-checked="true"] > div { color: var(--secondary); text-decoration: line-through; }
.ProseMirror a { color: var(--tint); text-decoration: none; }
.ProseMirror code { font: .9em ui-monospace, Menlo, monospace; background: var(--fill); border-radius: 4px; padding: .05em .3em; }
.ProseMirror pre { background: var(--fill); border-radius: 8px; padding: .6em .8em; overflow-x: auto; margin: 0 0 .5em; }
.ProseMirror pre code { background: none; padding: 0; font-size: .85em; }
.ProseMirror blockquote { margin: 0 0 .5em; padding-left: .8em; border-left: 3px solid var(--separator); color: var(--secondary); }
.ProseMirror hr { border: none; border-top: 1px solid var(--separator); margin: .8em 0; }
.ProseMirror table { border-collapse: collapse; margin: 0 0 .5em; display: block; overflow-x: auto; font-size: .9em; }
.ProseMirror th, .ProseMirror td { border: 1px solid var(--separator); padding: .25em .5em; text-align: left; vertical-align: top; }
.ProseMirror th { background: var(--fill); }
.ProseMirror td p, .ProseMirror th p { margin: 0; }
.ProseMirror img { max-width: 100%; }
.ProseMirror p.is-editor-empty:first-child::before { content: attr(data-placeholder); color: var(--secondary); float: left; height: 0; pointer-events: none; }
`;

/** Attributes on the editable element: no capitalisation, system spell check, a labelled textbox. */
export const EDITOR_ATTRIBUTES = {
  autocapitalize: 'off',
  autocorrect: 'on',
  spellcheck: 'true',
  role: 'textbox',
  'aria-multiline': 'true',
  'aria-label': 'Description',
};
