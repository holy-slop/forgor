'use dom';

/**
 * R1 spike: TipTap v3 rich-text editor for Deck card descriptions, as an Expo DOM component.
 * Markdown in (`markdown`), Markdown out (`onChange`), WYSIWYG in between.
 *
 * Runs in a WebView (@expo/dom-webview in SDK 58), so everything here is web code: React DOM,
 * TipTap, CSS. It talks to React Native only through the props below (async, JSON only).
 */
import { useDOMImperativeHandle, type DOMImperativeFactory } from 'expo/dom';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { useEffect, useRef, type Ref } from 'react';

import { createExtensions } from './extensions';
import { withOriginalTrailingNewlines } from './markdownEscape';

export type ToolbarCommand =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'heading'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote'
  | 'undo'
  | 'redo';

export interface MarkdownEditorRef extends DOMImperativeFactory {
  run: (...args: unknown[]) => void;
  setLink: (...args: unknown[]) => void;
  focus: (...args: unknown[]) => void;
  blur: (...args: unknown[]) => void;
}

export interface EditorReadyInfo {
  /** The editor's own serialization right after loading: the dirty baseline. */
  baseline: string;
  /** ms from WebView navigation start until the editor existed (rough load time). */
  loadMs: number;
  userAgent: string;
}

export interface MarkdownEditorProps {
  /** Markdown to load. Only read when `docKey` changes (props arrive async; typing must not reset). */
  markdown: string;
  /** Identity of the loaded document; a new key reloads `markdown` and resets the dirty baseline. */
  docKey: string;
  editable: boolean;
  /** `inline`: sized by content, toolbar on top. `fullscreen`: scrolls itself, toolbar above the keyboard. */
  layout: 'inline' | 'fullscreen';
  /** Show the web toolbar (`false` when a native toolbar drives the editor through the ref). */
  showToolbar: boolean;
  placeholder?: string;
  onReady: (info: EditorReadyInfo) => Promise<void>;
  /** Every user change: finalized Markdown + whether it differs from the baseline. */
  onChange: (markdown: string, dirty: boolean) => Promise<void>;
  /** Content height in CSS px (inline layout), so the native side can size the WebView. */
  onContentHeight: (height: number) => Promise<void>;
  onFocusChange: (focused: boolean) => Promise<void>;
  /** A link was tapped in read-only mode. */
  onOpenLink: (href: string) => Promise<void>;
  /** Ask the native side for a URL (Alert.prompt); `null` = cancelled, `''` = remove link. */
  onRequestLink: (currentHref: string) => Promise<string | null>;
  ref?: Ref<MarkdownEditorRef>;
  dom?: import('expo/dom').DOMProps;
}

function runCommand(editor: Editor, command: string) {
  const chain = editor.chain().focus();
  switch (command as ToolbarCommand) {
    case 'bold':
      return chain.toggleBold().run();
    case 'italic':
      return chain.toggleItalic().run();
    case 'strike':
      return chain.toggleStrike().run();
    case 'code':
      return chain.toggleCode().run();
    case 'heading': {
      // Paragraph -> H2 -> H3 -> paragraph: enough levels for a card description.
      if (editor.isActive('heading', { level: 2 })) return chain.toggleHeading({ level: 3 }).run();
      if (editor.isActive('heading', { level: 3 })) return chain.setParagraph().run();
      return chain.setHeading({ level: 2 }).run();
    }
    case 'bulletList':
      return chain.toggleBulletList().run();
    case 'orderedList':
      return chain.toggleOrderedList().run();
    case 'taskList':
      return chain.toggleTaskList().run();
    case 'blockquote':
      return chain.toggleBlockquote().run();
    case 'undo':
      return chain.undo().run();
    case 'redo':
      return chain.redo().run();
  }
  return false;
}

const BUTTONS: { command: ToolbarCommand | 'link'; label: string; title: string; mark?: string }[] = [
  { command: 'bold', label: 'B', title: 'Bold', mark: 'bold' },
  { command: 'italic', label: 'I', title: 'Italic', mark: 'italic' },
  { command: 'strike', label: 'S', title: 'Strikethrough', mark: 'strike' },
  { command: 'heading', label: 'H', title: 'Heading', mark: 'heading' },
  { command: 'bulletList', label: '•', title: 'Bulleted list', mark: 'bulletList' },
  { command: 'orderedList', label: '1.', title: 'Numbered list', mark: 'orderedList' },
  { command: 'taskList', label: '☑', title: 'Checklist', mark: 'taskList' },
  { command: 'link', label: '🔗', title: 'Link', mark: 'link' },
  { command: 'code', label: '</>', title: 'Code', mark: 'code' },
  { command: 'undo', label: '↺', title: 'Undo' },
];

export default function MarkdownEditorDom({ ref: handle, ...props }: MarkdownEditorProps) {
  const { markdown, docKey, editable, layout, showToolbar, placeholder } = props;
  // Props (including the action proxies) arrive asynchronously and change identity on every
  // native render; the editor's callbacks read the latest ones through this ref.
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const baseline = useRef<string | null>(null);
  const original = useRef(markdown);
  const loadedKey = useRef(docKey);

  const editor = useEditor({
    extensions: createExtensions({ dialect: 'nextcloud', placeholder }),
    content: markdown,
    contentType: 'markdown',
    editable,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        autocapitalize: 'off',
        autocorrect: 'on',
        spellcheck: 'true',
        'aria-label': 'Description',
      },
    },
    onCreate: ({ editor: e }) => {
      baseline.current = withOriginalTrailingNewlines(original.current, e.getMarkdown());
      latest.current.onReady({
        baseline: baseline.current,
        loadMs: Math.round(performance.now()),
        userAgent: navigator.userAgent,
      });
    },
    onUpdate: ({ editor: e }) => {
      const current = withOriginalTrailingNewlines(original.current, e.getMarkdown());
      latest.current.onChange(current, baseline.current !== null && current !== baseline.current);
    },
    onFocus: () => latest.current.onFocusChange(true),
    onBlur: () => latest.current.onFocusChange(false),
  });

  // A different document: load it without emitting an update, then take a new baseline.
  useEffect(() => {
    if (!editor || loadedKey.current === docKey) return;
    loadedKey.current = docKey;
    original.current = markdown;
    // Not undoable: a fresh document must not undo back into the previous one.
    editor.chain().setMeta('addToHistory', false).setContent(markdown, { contentType: 'markdown', emitUpdate: false }).run();
    baseline.current = withOriginalTrailingNewlines(markdown, editor.getMarkdown());
    latest.current.onReady({ baseline: baseline.current, loadMs: 0, userAgent: navigator.userAgent });
  }, [editor, docKey, markdown]);

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable, false);
  }, [editor, editable]);

  // Report the content height (inline layout) whenever it changes.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || layout !== 'inline') return;
    let last = -1;
    const report = () => {
      const height = Math.ceil(root.getBoundingClientRect().height);
      if (height !== last) {
        last = height;
        latest.current.onContentHeight(height);
      }
    };
    const observer = new ResizeObserver(report);
    observer.observe(root);
    report();
    return () => observer.disconnect();
  }, [layout]);

  // Full-screen layout: keep the toolbar on top of the keyboard (the visual viewport shrinks).
  useEffect(() => {
    const vv = window.visualViewport;
    if (layout !== 'fullscreen' || !vv) return;
    const update = () => {
      const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty('--keyboard', `${covered}px`);
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    update();
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, [layout]);

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? Object.fromEntries(BUTTONS.filter((b) => b.mark).map((b) => [b.mark!, e.isActive(b.mark!)]))
        : ({} as Record<string, boolean>),
  });

  const editLink = async () => {
    if (!editor) return;
    const current = String(editor.getAttributes('link').href ?? '');
    const href = await latest.current.onRequestLink(current);
    if (href === null) return;
    const chain = editor.chain().focus().extendMarkRange('link');
    if (href === '') chain.unsetLink().run();
    else if (editor.state.selection.empty && !current) chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run();
    else chain.setLink({ href }).run();
  };

  useDOMImperativeHandle(
    handle as Ref<MarkdownEditorRef>,
    () => ({
      run: (command: unknown) => {
        if (editor) runCommand(editor, String(command));
      },
      setLink: (href: unknown) => {
        if (!editor) return;
        const chain = editor.chain().focus().extendMarkRange('link');
        if (href) chain.setLink({ href: String(href) }).run();
        else chain.unsetLink().run();
      },
      focus: () => editor?.commands.focus('end'),
      blur: () => editor?.commands.blur(),
    }),
    [editor]
  );

  // Read-only: a tapped link opens natively (never navigate the WebView itself).
  const onClick = (event: React.MouseEvent) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor) return;
    event.preventDefault();
    if (!editable) latest.current.onOpenLink(anchor.href);
  };

  return (
    <div ref={rootRef} className={`r1-root r1-${layout}${editable ? ' r1-editable' : ''}`} onClick={onClick}>
      <style>{CSS}</style>
      {editable && showToolbar ? (
        <div className="r1-toolbar" role="toolbar">
          {BUTTONS.map((b) => (
            <button
              key={b.command}
              type="button"
              aria-label={b.title}
              className={b.mark && active?.[b.mark] ? 'on' : undefined}
              // Keep the editor focused (and the keyboard up) when a button is tapped.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => (b.command === 'link' ? editLink() : editor && runCommand(editor, b.command))}
            >
              {b.label}
            </button>
          ))}
        </div>
      ) : null}
      <EditorContent editor={editor} className="r1-content" />
    </div>
  );
}

const CSS = `
:root {
  color-scheme: light dark;
  --label: #000; --secondary: rgba(60,60,67,.6); --separator: rgba(60,60,67,.29);
  --fill: rgba(118,118,128,.12); --tint: #007aff; --bar: rgba(249,249,249,.94);
  --keyboard: 0px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --label: #fff; --secondary: rgba(235,235,245,.6); --separator: rgba(84,84,88,.65);
    --fill: rgba(118,118,128,.24); --tint: #0a84ff; --bar: rgba(30,30,30,.94);
  }
}
html, body { margin: 0; padding: 0; background: transparent; -webkit-text-size-adjust: 100%; }
/* -apple-system-body follows the iOS text size setting (Dynamic Type) inside WKWebView. */
body { font: -apple-system-body; color: var(--label); -webkit-tap-highlight-color: transparent; }
.r1-root { box-sizing: border-box; flex: 1; min-width: 0; width: 100%; } /* #root is display:flex */
.r1-inline { padding: 2px 0; }
.r1-fullscreen { min-height: 100vh; padding: 12px 16px calc(64px + var(--keyboard)); }
.ProseMirror { outline: none; white-space: pre-wrap; word-wrap: break-word; caret-color: var(--tint); min-height: 1.3em; }
.ProseMirror > :first-child { margin-top: 0; }
.ProseMirror > :last-child { margin-bottom: 0; }
.ProseMirror p { margin: 0 0 .5em; }
.ProseMirror h1, .ProseMirror h2, .ProseMirror h3, .ProseMirror h4 { margin: .8em 0 .35em; line-height: 1.2; }
.ProseMirror h1 { font-size: 1.45em; } .ProseMirror h2 { font-size: 1.25em; } .ProseMirror h3 { font-size: 1.1em; }
.ProseMirror ul, .ProseMirror ol { margin: 0 0 .5em; padding-left: 1.4em; }
.ProseMirror li > p { margin: 0 0 .15em; }
.ProseMirror ul[data-type="taskList"] { list-style: none; padding-left: .2em; }
.ProseMirror ul[data-type="taskList"] li { display: flex; align-items: flex-start; gap: .45em; }
.ProseMirror ul[data-type="taskList"] li > label { flex: none; margin-top: .1em; }
.ProseMirror ul[data-type="taskList"] li > div { flex: 1; min-width: 0; }
.ProseMirror ul[data-type="taskList"] input { width: 1.05em; height: 1.05em; accent-color: var(--tint); margin: 0; }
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
.r1-toolbar { display: flex; gap: 2px; overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
.r1-toolbar::-webkit-scrollbar { display: none; }
.r1-inline .r1-toolbar { margin: 0 0 8px; padding-bottom: 6px; border-bottom: 1px solid var(--separator); }
.r1-fullscreen .r1-toolbar {
  position: fixed; left: 0; right: 0; bottom: var(--keyboard); z-index: 10;
  padding: 6px 8px calc(6px + env(safe-area-inset-bottom)); background: var(--bar);
  -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px); border-top: 1px solid var(--separator);
}
.r1-toolbar button {
  flex: none; min-width: 40px; height: 36px; border: none; border-radius: 8px; background: transparent;
  color: var(--label); font: 600 17px -apple-system, system-ui; padding: 0 8px;
}
.r1-toolbar button:nth-child(2) { font-style: italic; }
.r1-toolbar button:nth-child(3) { text-decoration: line-through; }
.r1-toolbar button.on { background: var(--fill); color: var(--tint); }
`;
