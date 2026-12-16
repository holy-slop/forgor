'use dom';

/**
 * The WebView half of the Deck description editor: an Expo DOM component (web code: React DOM,
 * TipTap, CSS) running inside `@expo/dom-webview`, which Expo Go includes. Markdown in, WYSIWYG
 * editing, Markdown out. Use it only through `DescriptionEditor` (the native wrapper owns the state).
 *
 * It talks to React Native only through the props below (async, JSON only). The document logic
 * (load, baseline, draft restore, throttled changes) lives in `editorController.ts`.
 */
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { type DOMProps, useDOMImperativeHandle } from 'expo/dom';
import { type MouseEvent, type ReactNode, type Ref, useEffect, useRef, useState } from 'react';

import { applyLink, currentLink, runCommand } from './commands';
import { EditorController, type NativeActions } from './editorController';
import { createExtensions } from './extensions';
import type { DescriptionEditorDomRef, DescriptionLayout, DomChange, DomReadyInfo, ToolbarCommand } from './types';

export interface DescriptionEditorDomProps {
  /** The server text. Read when `docKey` changes (props arrive async; typing must not reset). */
  markdown: string;
  /** Identity of the document; a new key loads `markdown` and takes a new baseline. */
  docKey: string;
  editable: boolean;
  layout: DescriptionLayout;
  /** Show the web toolbar (only while editable). */
  toolbar: boolean;
  placeholder?: string;
  onReady: (info: DomReadyInfo) => Promise<void>;
  onChange: (change: DomChange) => Promise<void>;
  onRequestDraft: (docKey: string) => Promise<string | null>;
  /** Content height in CSS px (inline layout), so the native side can size the WebView. */
  onContentHeight: (height: number) => Promise<void>;
  onFocusChange: (focused: boolean) => Promise<void>;
  /** A link was tapped in read-only mode: its `href` as written in the Markdown. */
  onOpenLink: (href: string) => Promise<void>;
  /** Ask for a URL: `null` = cancelled, `''` = remove the link. */
  onRequestLink: (currentHref: string) => Promise<string | null>;
  ref?: Ref<DescriptionEditorDomRef>;
  dom?: DOMProps;
}

type Button = { command: ToolbarCommand | 'link'; title: string; icon: ReactNode; active?: string };

const svg = (children: ReactNode) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);

const BUTTONS: Button[] = [
  { command: 'bold', title: 'Bold', active: 'bold', icon: <b>B</b> },
  { command: 'italic', title: 'Italic', active: 'italic', icon: <i>I</i> },
  { command: 'strike', title: 'Strikethrough', active: 'strike', icon: <s>S</s> },
  { command: 'heading', title: 'Heading', active: 'heading', icon: <b>H</b> },
  {
    command: 'bulletList',
    title: 'Bulleted list',
    active: 'bulletList',
    icon: svg(<><path d="M10 6h10M10 12h10M10 18h10" /><circle cx="5" cy="6" r="1" fill="currentColor" /><circle cx="5" cy="12" r="1" fill="currentColor" /><circle cx="5" cy="18" r="1" fill="currentColor" /></>),
  },
  {
    command: 'orderedList',
    title: 'Numbered list',
    active: 'orderedList',
    icon: svg(<><path d="M10 6h10M10 12h10M10 18h10" /><path d="M4 5l1.5-1v4M3.5 14.5a1.5 1.5 0 1 1 2.5 1.2L3.5 18H6" strokeWidth={1.5} /></>),
  },
  {
    command: 'taskList',
    title: 'Checklist',
    active: 'taskList',
    icon: svg(<><circle cx="5.5" cy="7" r="2.5" /><circle cx="5.5" cy="17" r="2.5" /><path d="M11 7h9M11 17h9" /></>),
  },
  {
    command: 'link',
    title: 'Link',
    active: 'link',
    icon: svg(<><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" /><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" /></>),
  },
  { command: 'code', title: 'Code', active: 'code', icon: svg(<path d="M8 7l-5 5 5 5M16 7l5 5-5 5" />) },
  { command: 'undo', title: 'Undo', icon: svg(<><path d="M9 14L4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>) },
];

const ACTIVE_MARKS = BUTTONS.flatMap((b) => (b.active ? [b.active] : []));

/** Holds the controller and the latest props for the editor's callbacks (stable across renders). */
function createBridge(initial: DescriptionEditorDomProps) {
  let latest = initial;
  return {
    get props() {
      return latest;
    },
    setProps(next: DescriptionEditorDomProps) {
      latest = next;
    },
    controller: new EditorController((): NativeActions => latest, () => Math.round(performance.now())),
  };
}

export default function DescriptionEditorDom({ ref, dom: _dom, ...props }: DescriptionEditorDomProps) {
  const { markdown, docKey, editable, layout, toolbar, placeholder } = props;
  const [bridge] = useState(() => createBridge(props));
  // Props (including the action proxies) change identity on every native render.
  useEffect(() => {
    bridge.setProps(props);
  });

  const editor = useEditor({
    extensions: createExtensions({ placeholder }),
    // Every document goes in through the controller (one code path for the first load, later
    // documents and reloads), so the editor starts empty.
    content: '',
    editable,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        autocapitalize: 'off',
        autocorrect: 'on',
        spellcheck: 'true',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': 'Description',
      },
      // Keep the caret clear of the toolbar pinned above the keyboard (full screen).
      scrollMargin: layout === 'fullscreen' ? { top: 16, bottom: 96, left: 0, right: 0 } : 0,
      scrollThreshold: layout === 'fullscreen' ? { top: 16, bottom: 96, left: 0, right: 0 } : 0,
    },
    onCreate: ({ editor: created }) => {
      void bridge.controller.attach(created, bridge.props.docKey, bridge.props.markdown);
    },
    onUpdate: () => bridge.controller.userChanged(),
    onFocus: () => void bridge.props.onFocusChange(true),
    onBlur: () => {
      bridge.controller.blurred();
      void bridge.props.onFocusChange(false);
    },
    onDestroy: () => bridge.controller.detach(),
  });

  useEffect(() => {
    void bridge.controller.update(docKey, markdown);
  }, [bridge, docKey, markdown]);

  useEffect(() => {
    if (editor.isEditable !== editable) editor.setEditable(editable, false);
  }, [editor, editable]);

  // Inline layout: report the content height whenever it changes.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || layout !== 'inline') return;
    let last = -1;
    const report = () => {
      const height = Math.ceil(root.getBoundingClientRect().height);
      if (height !== last) {
        last = height;
        void bridge.props.onContentHeight(height);
      }
    };
    const observer = new ResizeObserver(report);
    observer.observe(root);
    report();
    return () => observer.disconnect();
  }, [bridge, layout]);

  // Full-screen layout: keep the toolbar on top of the keyboard (the visual viewport shrinks).
  useEffect(() => {
    const viewport = window.visualViewport;
    if (layout !== 'fullscreen' || !viewport) return;
    const update = () => {
      const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      document.documentElement.style.setProperty('--keyboard', `${covered}px`);
    };
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    update();
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [layout]);

  const active = useEditorState({
    editor,
    selector: ({ editor: e }): Record<string, boolean> =>
      Object.fromEntries(ACTIVE_MARKS.map((name) => [name, e.isActive(name)])),
  });

  const editLink = async () => {
    const href = currentLink(editor);
    applyLink(editor, await bridge.props.onRequestLink(href), href);
  };

  useDOMImperativeHandle(
    ref as Ref<DescriptionEditorDomRef>,
    () => ({
      run: (command: unknown) => {
        runCommand(editor, command);
      },
      setLink: (href: unknown) => {
        applyLink(editor, typeof href === 'string' ? href : null, currentLink(editor));
      },
      focus: () => {
        editor.commands.focus('end');
      },
      blur: () => {
        editor.commands.blur();
      },
      flush: (requestId: unknown) => {
        bridge.controller.flush(Number(requestId));
      },
    }),
    [bridge, editor]
  );

  // Links never navigate the WebView. Read-only: open them natively. Editing: tapping places the caret.
  const onClick = (event: MouseEvent) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.getAttribute('href');
    if (!editable && href) void bridge.props.onOpenLink(href);
  };

  return (
    <div ref={rootRef} className={`de-root de-${layout}`} onClick={onClick}>
      <style>{CSS}</style>
      {editable && toolbar ? (
        <div className="de-toolbar" role="toolbar" aria-label="Formatting">
          {BUTTONS.map((b) => (
            <button
              key={b.command}
              type="button"
              aria-label={b.title}
              aria-pressed={b.active ? Boolean(active?.[b.active]) : undefined}
              className={b.active && active?.[b.active] ? 'on' : undefined}
              // Keep the editor focused (and the keyboard up) when a button is tapped.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => (b.command === 'link' ? void editLink() : runCommand(editor, b.command))}>
              {b.icon}
            </button>
          ))}
        </div>
      ) : null}
      <EditorContent editor={editor} className="de-content" />
    </div>
  );
}

/**
 * iOS look: system colours for light and dark (`prefers-color-scheme`), and the body text style,
 * which follows Dynamic Type live (`-apple-system-body`). Everything else is sized in `em`, so the
 * checkboxes and the toolbar scale with it.
 */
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
body { font: -apple-system-body; color: var(--label); -webkit-tap-highlight-color: transparent; }
.de-root { box-sizing: border-box; flex: 1; min-width: 0; width: 100%; } /* #root is display:flex */
.de-inline { padding: 2px 0; }
.de-fullscreen { min-height: 100vh; padding: 12px 16px calc(4.5em + var(--keyboard)); }
.de-fullscreen .ProseMirror { min-height: 60vh; }
.ProseMirror { outline: none; white-space: pre-wrap; word-wrap: break-word; caret-color: var(--tint); min-height: 1.3em; }
.ProseMirror > :first-child { margin-top: 0; }
.ProseMirror > :last-child { margin-bottom: 0; }
.ProseMirror p { margin: 0 0 .5em; }
.ProseMirror h1, .ProseMirror h2, .ProseMirror h3, .ProseMirror h4, .ProseMirror h5, .ProseMirror h6 { margin: .8em 0 .35em; line-height: 1.2; }
.ProseMirror h1 { font-size: 1.45em; } .ProseMirror h2 { font-size: 1.25em; } .ProseMirror h3 { font-size: 1.1em; }
.ProseMirror h4, .ProseMirror h5, .ProseMirror h6 { font-size: 1em; }
.ProseMirror ul, .ProseMirror ol { margin: 0 0 .5em; padding-left: 1.4em; }
.ProseMirror li > p { margin: 0 0 .15em; }
.ProseMirror ul[data-type="taskList"] { list-style: none; padding-left: .1em; }
.ProseMirror ul[data-type="taskList"] li { display: flex; align-items: flex-start; gap: .5em; }
.ProseMirror ul[data-type="taskList"] li > label { flex: none; display: flex; padding-top: .12em; }
.ProseMirror ul[data-type="taskList"] li > div { flex: 1; min-width: 0; }
/* Form controls do not inherit the font size; without it the em sizes ignore Dynamic Type. */
.ProseMirror ul[data-type="taskList"] input {
  -webkit-appearance: none; appearance: none; box-sizing: border-box; margin: 0; font: inherit;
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
.de-toolbar { display: flex; gap: .05em; overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
.de-toolbar::-webkit-scrollbar { display: none; }
.de-inline .de-toolbar { margin: 0 0 .5em; padding-bottom: .35em; border-bottom: 1px solid var(--separator); }
.de-fullscreen .de-toolbar {
  position: fixed; left: 0; right: 0; bottom: var(--keyboard); z-index: 10;
  padding: .35em .5em calc(.35em + env(safe-area-inset-bottom)); background: var(--bar);
  -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px); border-top: 1px solid var(--separator);
}
.de-toolbar button {
  flex: none; min-width: 2.1em; height: 2.1em; border: none; border-radius: .5em; background: transparent;
  color: var(--label); font: 600 1em -apple-system, system-ui; padding: 0 .3em;
  display: inline-flex; align-items: center; justify-content: center;
}
.de-toolbar button svg { width: 1.25em; height: 1.25em; }
.de-toolbar button i { font-family: Georgia, serif; }
.de-toolbar button.on { background: var(--fill); color: var(--tint); }
`;
