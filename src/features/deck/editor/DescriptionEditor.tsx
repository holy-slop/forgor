/**
 * Rich-text editor for Deck card descriptions (Markdown), for use inside the app's SwiftUI screens.
 *
 * The editing happens in a WebView (`DescriptionEditorDom.tsx`, TipTap); this native wrapper owns
 * the state: the dirty flag, the draft that survives a WebView reload, flushing before Save, and
 * the WebView's size. The app uses it read-only (spec 16): `editable={false}`, `layout="inline"`
 * (grows with its content, links open natively, a tap elsewhere calls `onPress`). Card descriptions
 * are edited as raw Markdown in `MarkdownDescriptionField`.
 */
import { RNHostView } from '@expo/ui/swift-ui';
import { type Ref, useLayoutEffect, useImperativeHandle, useRef, useState } from 'react';
import { PlatformColor, StyleSheet, Text, View } from 'react-native';

import { shortPreview } from '../preview';
import DescriptionEditorDom from './DescriptionEditorDom';
import { decideSave, type SaveDecision } from './dirty';
import { openLinkNatively } from './links';
import { EditorSession } from './session';
import type { DescriptionEditorDomRef, DescriptionLayout, DomChange, DomReadyInfo } from './types';

export interface DescriptionEditorRef {
  /**
   * Flush, then decide what Save should do with the `markdown` prop as the original. Write only
   * when `write` is true; otherwise the original stays byte for byte.
   */
  decideSave(): Promise<SaveDecision>;
}

interface DescriptionEditorProps {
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
  /** Read-only: a tap that is not on a link (for example, to start editing). */
  onPress?: () => void;
  /** On the native view that holds the WebView. */
  testID?: string;
  placeholder?: string;
  /** Drives Save enabled / "discard changes?" on back. */
  onDirtyChange?: (dirty: boolean) => void;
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
  placeholder,
  onPress,
  testID,
  onDirtyChange,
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
    if (update.dirtyChanged) onDirtyChange?.(update.snapshot.dirty);
    return true;
  };

  const handleChange = async (change: DomChange) => {
    const update = session.change(change);
    if (!update) return;
    if (update.dirtyChanged) onDirtyChange?.(update.snapshot.dirty);
  };

  const handleRequestDraft = async (key: string) => {
    const restore = session.beginLoad(key, draft);
    if (restore) setReady(false);
    return restore;
  };

  useImperativeHandle(
    ref,
    () => ({
      decideSave: async () => {
        const { id, done } = session.requestFlush();
        // Only a live WebView response can confirm the draft for Save.
        dom.current?.flush?.(id);
        const snapshot = await done;
        if (!session.confirmed(id, snapshot) || snapshot.docKey !== docKey) return decideSave(markdown, null, null);
        return decideSave(markdown, snapshot.baseline, snapshot.markdown);
      },
    }),
    [session, markdown, docKey]
  );

  const editor = (
    <DescriptionEditorDom
      ref={dom}
      markdown={markdown}
      docKey={docKey}
      editable={editable}
      layout={layout}
      placeholder={placeholder}
      onReady={handleReady}
      onChange={handleChange}
      onRequestDraft={handleRequestDraft}
      onContentHeight={async (h) => setHeight(Math.max(MIN_HEIGHT, h))}
      onOpenLink={openLinkNatively}
      onPressText={async () => onPress?.()}
      dom={{ scrollEnabled: false, style: { height }, containerStyle: { width: '100%', height } }}
    />
  );

  // Until the WebView reports ready (~1 s on first load), show the text natively instead of a blank.
  const preview = ready ? null : (
    <Text
      dynamicTypeRamp="body"
      style={styles.preview}
      pointerEvents="none">
      {(markdown && shortPreview(markdown)) || placeholder || ''}
    </Text>
  );

  return (
    <RNHostView key={layout} matchContents={{ vertical: true }}>
      <View testID={testID} style={{ width: '100%', minHeight: MIN_HEIGHT }}>
        <View pointerEvents={ready ? 'auto' : 'none'} style={[{ width: '100%', height }, !ready && styles.pending]}>{editor}</View>
        {preview}
      </View>
    </RNHostView>
  );
}

const styles = StyleSheet.create({
  pending: { opacity: 0, position: 'absolute' },
  preview: {
    left: 0,
    right: 0,
    fontSize: 17,
    lineHeight: LINE_HEIGHT,
    color: PlatformColor('secondaryLabel'),
    paddingVertical: 2,
  },
});
