/**
 * Rich-text editor for Deck card descriptions (Markdown), for use inside the app's SwiftUI screens.
 *
 * The editing happens in a WebView (`DescriptionEditorDom.tsx`, TipTap); this native wrapper owns
 * the state: the dirty flag, the draft that survives a WebView reload, flushing before Save, and
 * the WebView's size. Recommended use (R1):
 * - card details: `editable={false}`, `layout="inline"` (grows with its content, links open natively);
 * - editing: a full-screen destination with `layout="fullscreen"` (web toolbar above the keyboard)
 *   and Save/Done in the navigation bar, which calls `ref.decideSave()`;
 * - descriptions with constructs the editor would lose (`chooseEditorMode(markdown) === 'markdown'`)
 *   go to `MarkdownDescriptionField` instead ("Edit as Markdown").
 */
import { RNHostView } from '@expo/ui/swift-ui';
import { type Ref, useLayoutEffect, useImperativeHandle, useRef, useState } from 'react';
import { PlatformColor, StyleSheet, Text, View } from 'react-native';

import DescriptionEditorDom from './DescriptionEditorDom';
import { decideSave, type SaveDecision } from './dirty';
import { openLinkNatively, promptForLink } from './links';
import { EditorSession, type EditorSnapshot } from './session';
import type { DescriptionEditorDomRef, DescriptionLayout, DomChange, DomReadyInfo, ToolbarCommand } from './types';

export interface DescriptionEditorRef {
  run(command: ToolbarCommand): void;
  /** Link the selection to `href`; `''` removes the link. */
  setLink(href: string): void;
  focus(): void;
  blur(): void;
  /** A live WebView snapshot, or null baseline and Markdown when unconfirmed. */
  flush(): Promise<EditorSnapshot>;
  /**
   * Flush, then decide what Save should do with the `markdown` prop as the original. Write only
   * when `write` is true; otherwise the original stays byte for byte.
   */
  decideSave(): Promise<SaveDecision>;
}

export interface DescriptionEditorProps {
  /** The server text. Only a new `docKey` reloads it; it is never compared with the editor output. */
  markdown: string;
  /** Identity of the document, e.g. `${card.id}:${card.etag}`: a new key loads a new document. */
  docKey: string;
  /**
   * Initial draft for this key. Subsequent reloads use the native session’s latest revision.
   */
  draft?: string | null;
  /** `false`: read-only rendering (links open natively, no toolbar). Default `true`. */
  editable?: boolean;
  /** Default `inline`. Changing it remounts the WebView. */
  layout?: DescriptionLayout;
  /** `web`: the formatting toolbar inside the editor (while editable). Default `web`. */
  toolbar?: 'web' | 'none';
  placeholder?: string;
  onReady?: (info: { baseline: string; loadMs: number }) => void;
  /** The editor's Markdown after user edits (throttled, ~150 ms) and on blur. */
  onChange?: (markdown: string, info: { dirty: boolean }) => void;
  /** Drives Save enabled / "discard changes?" on back. */
  onDirtyChange?: (dirty: boolean) => void;
  onFocusChange?: (focused: boolean) => void;
  /** A link was tapped in read-only mode. Default: `openLinkNatively`. */
  onOpenLink?: (href: string) => void;
  /** Ask for a URL (`null` = cancelled, `''` = remove the link). Default: `promptForLink`. */
  onRequestLink?: (currentHref: string) => Promise<string | null>;
  ref?: Ref<DescriptionEditorRef>;
}

const LINE_HEIGHT = 22;
const MIN_HEIGHT = 44;
/** Card details show up to 12 lines before the editor has measured itself (handoff §4). */
const PREVIEW_LINES = 12;

/** Height of the inline row before the WebView reports its real content height. */
function estimateHeight(markdown: string): number {
  const lines = Math.min(PREVIEW_LINES, Math.max(1, markdown.split('\n').length));
  return Math.max(MIN_HEIGHT, lines * LINE_HEIGHT + 4);
}

export function DescriptionEditor(props: DescriptionEditorProps) {
  // Expo installs its WebView command proxy only on an empty ref. Remount the
  // ref and native session together so the first draft request sees the new key.
  return <DocumentEditor key={props.docKey} {...props} />;
}

function DocumentEditor({
  markdown,
  docKey,
  draft,
  editable = true,
  layout = 'inline',
  toolbar = 'web',
  placeholder,
  onReady,
  onChange,
  onDirtyChange,
  onFocusChange,
  onOpenLink,
  onRequestLink,
  ref,
}: DescriptionEditorProps) {
  const [session] = useState(() => new EditorSession(docKey));
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(() => estimateHeight(markdown));
  const dom = useRef<DescriptionEditorDomRef>(null);
  const initialDirtyCallback = useRef(onDirtyChange);

  useLayoutEffect(() => {
    initialDirtyCallback.current?.(false);
  }, []);

  useLayoutEffect(() => () => session.invalidate(), [session, layout]);

  const handleReady = async (info: DomReadyInfo) => {
    const update = session.ready(info);
    if (!update) return false;
    setReady(true);
    onReady?.({ baseline: info.baseline, loadMs: info.loadMs });
    if (update.dirtyChanged) onDirtyChange?.(update.snapshot.dirty);
    return true;
  };

  const handleChange = async (change: DomChange) => {
    const update = session.change(change);
    if (!update) return;
    if (update.markdownChanged) onChange?.(change.markdown, { dirty: update.snapshot.dirty });
    if (update.dirtyChanged) onDirtyChange?.(update.snapshot.dirty);
  };

  const handleRequestDraft = async (key: string) => {
    const restore = session.beginLoad(key, draft);
    if (restore) setReady(false);
    return restore;
  };

  useImperativeHandle(
    ref,
    () => {
      const startFlush = () => {
        const { id, done } = session.requestFlush();
        // No live response means an unavailable snapshot, even with a dirty native draft.
        dom.current?.flush?.(id);
        return { id, done };
      };
      return {
        run: (command) => dom.current?.run?.(command),
        setLink: (href) => dom.current?.setLink?.(href),
        focus: () => dom.current?.focus?.(),
        blur: () => dom.current?.blur?.(),
        flush: () => startFlush().done,
        decideSave: async () => {
          const original = markdown;
          const { id, done } = startFlush();
          const snapshot = await done;
          if (!session.confirmed(id, snapshot) || snapshot.docKey !== docKey) return decideSave(original, null, null);
          return decideSave(original, snapshot.baseline, snapshot.markdown);
        },
      };
    },
    [session, markdown, docKey]
  );

  const inline = layout === 'inline';
  const editor = (
    <DescriptionEditorDom
      ref={dom}
      markdown={markdown}
      docKey={docKey}
      editable={editable}
      layout={layout}
      toolbar={editable && toolbar === 'web'}
      placeholder={placeholder}
      onReady={handleReady}
      onChange={handleChange}
      onRequestDraft={handleRequestDraft}
      onContentHeight={async (h) => setHeight(Math.max(MIN_HEIGHT, h))}
      onFocusChange={async (focused) => onFocusChange?.(focused)}
      onOpenLink={async (href) => (onOpenLink ?? openLinkNatively)(href)}
      onRequestLink={(current) => (onRequestLink ?? promptForLink)(current)}
      dom={
        inline
          ? { scrollEnabled: false, style: { height }, containerStyle: { width: '100%', height } }
          : { style: { flex: 1 }, containerStyle: { flex: 1 }, hideKeyboardAccessoryView: true }
      }
    />
  );

  // Until the WebView reports ready (~1 s on first load), show the text natively instead of a blank.
  const preview = ready ? null : (
    <Text
      style={[styles.preview, inline ? styles.previewInline : styles.previewFullscreen]}
      numberOfLines={inline ? PREVIEW_LINES : undefined}
      pointerEvents="none">
      {markdown || placeholder || ''}
    </Text>
  );

  return (
    <RNHostView key={layout} matchContents={inline ? { vertical: true } : undefined}>
      <View style={inline ? { width: '100%', height } : styles.fill}>
        <View pointerEvents={ready ? 'auto' : 'none'} style={[inline ? { width: '100%', height } : styles.fill, !ready && styles.hidden]}>{editor}</View>
        {preview}
      </View>
    </RNHostView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { opacity: 0 },
  preview: {
    position: 'absolute',
    left: 0,
    right: 0,
    fontSize: 17,
    lineHeight: LINE_HEIGHT,
    color: PlatformColor('secondaryLabel'),
  },
  previewInline: { top: 2 },
  previewFullscreen: { top: 12, paddingHorizontal: 16 },
});
