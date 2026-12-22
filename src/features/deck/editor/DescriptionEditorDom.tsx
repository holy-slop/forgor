'use dom';

/**
 * The WebView half of the Deck description editor: an Expo DOM component (web code: React DOM,
 * TipTap, CSS) running inside `@expo/dom-webview`, which Expo Go includes. Markdown in, rich text
 * out (the app renders it read-only), Markdown out. Use it only through `DescriptionEditor` (the
 * native wrapper owns the state).
 *
 * It talks to React Native only through the props below (async, JSON only). The document logic
 * (load, baseline, draft restore, throttled changes) lives in `editorController.ts`.
 */
import { EditorContent, useEditor } from '@tiptap/react';
import { type DOMProps, useDOMImperativeHandle } from 'expo/dom';
import { type MouseEvent, type Ref, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { EditorController, logBridgeFailure, type NativeActions } from './editorController';
import { createExtensions } from './extensions';
import type { DescriptionEditorDomRef, DescriptionLayout } from './types';

export interface DescriptionEditorDomProps extends NativeActions {
  /** The server text. Read when `docKey` changes (props arrive async; typing must not reset). */
  markdown: string;
  /** Identity of the document; a new key loads `markdown` and takes a new baseline. */
  docKey: string;
  editable: boolean;
  layout: DescriptionLayout;
  placeholder?: string;
  /** Content height in CSS px, so the native side can size the WebView. */
  onContentHeight: (height: number) => Promise<void>;
  /** A link was tapped in read-only mode: its `href` as written in the Markdown. */
  onOpenLink: (href: string) => Promise<void>;
  /** A tap in read-only mode that is not on a link. */
  onPressText: () => Promise<void>;
  ref?: Ref<DescriptionEditorDomRef>;
  dom?: DOMProps;
}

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
    controller: new EditorController((): NativeActions => latest),
  };
}

export default function DescriptionEditorDom({ ref, dom: _dom, ...props }: DescriptionEditorDomProps) {
  const { markdown, docKey, editable, layout, placeholder } = props;
  const [bridge] = useState(() => createBridge(props));
  // Props (including the action proxies) change identity on every native render.
  useLayoutEffect(() => {
    bridge.setProps(props);
  });

  const editor = useEditor({
    extensions: createExtensions({ placeholder }),
    // Every document goes in through the controller (one code path for the first load, later
    // documents and reloads), so the editor starts empty.
    content: '',
    editable: false,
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
    },
    onCreate: ({ editor: created }) => {
      void bridge.controller.attach(created, bridge.props.docKey, bridge.props.markdown).catch(logBridgeFailure);
    },
    onUpdate: () => bridge.controller.userChanged(),
    onBlur: () => bridge.controller.blurred(),
    onDestroy: () => bridge.controller.detach(),
  });

  useLayoutEffect(() => {
    void bridge.controller.update(docKey, markdown).catch(logBridgeFailure);
  }, [bridge, docKey, markdown]);

  useLayoutEffect(() => {
    bridge.controller.setEditable(editable);
  }, [bridge, editable]);

  // Report the content height whenever it changes.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let last = -1;
    const report = () => {
      const height = Math.ceil(root.getBoundingClientRect().height);
      if (height !== last) {
        last = height;
        void bridge.props.onContentHeight(height).catch(logBridgeFailure);
      }
    };
    const observer = new ResizeObserver(report);
    observer.observe(root);
    report();
    return () => observer.disconnect();
  }, [bridge]);

  useDOMImperativeHandle(
    ref as Ref<DescriptionEditorDomRef>,
    () => ({
      flush: (requestId: unknown) => {
        bridge.controller.flush(Number(requestId));
      },
    }),
    [bridge]
  );

  // Links never navigate the WebView. Read-only: open them natively, and report any other tap.
  // Editing: tapping places the caret.
  const onClick = (event: MouseEvent) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor) {
      if (!editable) void bridge.props.onPressText().catch(logBridgeFailure);
      return;
    }
    event.preventDefault();
    const href = anchor.getAttribute('href');
    if (!editable && href) void bridge.props.onOpenLink(href).catch(logBridgeFailure);
  };

  return (
    <div ref={rootRef} className={`de-root de-${layout}`} onClick={onClick}>
      <style>{CSS}</style>
      <EditorContent editor={editor} className="de-content" />
    </div>
  );
}

/**
 * iOS look: system colours for light and dark (`prefers-color-scheme`), and the body text style,
 * which follows Dynamic Type live (`-apple-system-body`). Everything else is sized in `em`, so the
 * checkboxes scale with it.
 */
const CSS = `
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
body { font: -apple-system-body; color: var(--label); -webkit-tap-highlight-color: transparent; }
.de-root { box-sizing: border-box; flex: 1; min-width: 0; width: 100%; } /* #root is display:flex */
.de-inline { padding: 2px 0; }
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
`;
