'use dom';

/**
 * The WebView half of the Deck description view: an Expo DOM component (web code: React DOM,
 * TipTap, CSS) running inside `@expo/dom-webview`, which Expo Go includes. Markdown in, read-only
 * rich text out. Use it only through `DescriptionEditor` (the native wrapper owns the state).
 *
 * It talks to React Native only through the props below (async, JSON only). The document logic
 * (loading, reporting it shown) lives in `editorController.ts`.
 */
import { EditorContent, useEditor } from '@tiptap/react';
import type { DOMProps } from 'expo/dom';
import { type CSSProperties, type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { EditorController, logBridgeFailure, type NativeActions } from './editorController';
import { createExtensions } from './extensions';
import { observeContentHeight } from './layoutObservers';
import { CSS, EDITOR_ATTRIBUTES } from './styles';

export interface DescriptionEditorDomProps extends NativeActions {
  /** The text to show. Read when `docKey` changes (props arrive async). */
  markdown: string;
  /** Identity of the document; a new key loads `markdown`. */
  docKey: string;
  placeholder?: string;
  /** How much Android's WebView enlarges the text by itself (`--zoom` in `styles.ts`). */
  textZoom?: number;
  /** Content height in CSS px, so the native side can size the WebView. */
  onContentHeight: (height: number) => Promise<void>;
  /** A link was tapped: its `href` as written in the Markdown. */
  onOpenLink: (href: string) => Promise<void>;
  /** A tap that is not on a link. */
  onPressText: () => Promise<void>;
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

export default function DescriptionEditorDom({ dom: _dom, ...props }: DescriptionEditorDomProps) {
  const { markdown, docKey, placeholder, textZoom = 1 } = props;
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
      attributes: EDITOR_ATTRIBUTES,
    },
    onCreate: ({ editor: created }) => {
      void bridge.controller.attach(created, bridge.props.docKey, bridge.props.markdown).catch(logBridgeFailure);
    },
    onDestroy: () => bridge.controller.detach(),
  });

  useLayoutEffect(() => {
    void bridge.controller.update(docKey, markdown).catch(logBridgeFailure);
  }, [bridge, docKey, markdown]);

  // Report the content height whenever it changes.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    return observeContentHeight(root, (height) => {
      void bridge.props.onContentHeight(height).catch(logBridgeFailure);
    });
  }, [bridge]);

  // Links never navigate the WebView: they open natively, and any other tap is reported.
  const onClick = (event: MouseEvent) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor) {
      void bridge.props.onPressText().catch(logBridgeFailure);
      return;
    }
    event.preventDefault();
    const href = anchor.getAttribute('href');
    if (href) void bridge.props.onOpenLink(href).catch(logBridgeFailure);
  };

  return (
    <div ref={rootRef} className="de-root de-inline" style={{ '--zoom': textZoom } as CSSProperties} onClick={onClick}>
      <style>{CSS}</style>
      <EditorContent editor={editor} className="de-content" />
    </div>
  );
}
