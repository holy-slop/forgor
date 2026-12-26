/**
 * Read-only rich text for Deck card descriptions (Markdown), for use inside the app's SwiftUI
 * screens. The rendering happens in a WebView (`DescriptionEditorDom.tsx`, TipTap); this
 * native wrapper sizes it to its content and shows the text natively until it has loaded. Links
 * open natively; a tap elsewhere calls `onPress`. Card descriptions are edited as raw Markdown in
 * `MarkdownDescriptionField`.
 */
import { RNHostView } from '@expo/ui/swift-ui';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type LayoutChangeEvent, PlatformColor, StyleSheet, Text, View } from 'react-native';

import { shortPreview } from '../preview';
import DescriptionEditorDom from './DescriptionEditorDom';
import { openLinkNatively } from './links';

interface DescriptionEditorProps {
  markdown: string;
  /** Identity of the document, e.g. `${card.id}:${card.etag}`: a new key loads a new document. */
  docKey: string;
  /** A tap that is not on a link (for example, to start editing). */
  onPress?: () => void;
  /** On the native view that holds the WebView. */
  testID?: string;
  placeholder?: string;
}

const LINE_HEIGHT = 22;
const MIN_HEIGHT = 44;
/** Estimate up to 12 lines for the card details before the editor has measured itself. */
const PREVIEW_LINES = 12;
/** The WebView mounts after this long without a layout with a width (a hosting quirk), so a tap still edits. */
const PLACE_FALLBACK_MS = 500;

/** Height of the inline row before the WebView reports its real content height. */
function estimateHeight(markdown: string): number {
  const lines = Math.min(PREVIEW_LINES, Math.max(1, markdown.split('\n').length));
  return Math.max(MIN_HEIGHT, lines * LINE_HEIGHT + 4);
}

export function DescriptionEditor(props: DescriptionEditorProps) {
  // A new document starts over: native preview, estimated height.
  return <DocumentEditor key={props.docKey} {...props} />;
}

interface WebViewProps {
  markdown: string;
  docKey: string;
  placeholder?: string;
  height: number;
  setReady: (ready: boolean) => void;
  setHeight: (height: number) => void;
  onPressText: () => Promise<void>;
}

/**
 * The WebView, rendered again only when what it shows changes. Expo's DOM wrapper sends a
 * WebView its props (`injectJavaScript`) after every render, and the call fails ("Unable to find
 * the 'DomWebView' view with tag N", an unhandled rejection) while the native view isn't there.
 */
const DocumentWebView = memo(function DocumentWebView({
  markdown, docKey, placeholder, height, setReady, setHeight, onPressText,
}: WebViewProps) {
  const dom = useMemo(() => ({ scrollEnabled: false, style: { height }, containerStyle: { width: '100%' as const, height } }), [height]);
  return (
    <DescriptionEditorDom
      markdown={markdown}
      docKey={docKey}
      placeholder={placeholder}
      // A (re)load of the WebView shows the native preview again until it is done.
      onLoading={async (key) => { if (key === docKey) setReady(false); }}
      onReady={async (key) => { if (key === docKey) setReady(true); }}
      onContentHeight={async (h) => setHeight(Math.max(MIN_HEIGHT, h))}
      onOpenLink={openLinkNatively}
      onPressText={onPressText}
      dom={dom}
    />
  );
});

function DocumentEditor({ markdown, docKey, placeholder, onPress, testID }: DescriptionEditorProps) {
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(() => estimateHeight(markdown));
  // The WebView mounts once SwiftUI has placed its container (a layout with a width): before that,
  // `RNHostView`'s content has no native view yet for Expo's prop messages to reach.
  const [placed, setPlaced] = useState(false);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    if (event.nativeEvent.layout.width > 0) setPlaced(true);
  }, []);
  // No such layout came (`RNHostView` may never report one): mount anyway, or the preview stays
  // and a tap never reaches `onPress` (only the WebView passes taps on).
  useEffect(() => {
    if (placed) return;
    const timer = setTimeout(() => setPlaced(true), PLACE_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [placed]);
  // The latest `onPress` for the WebView's tap, without rendering it again for a new function.
  const press = useRef(onPress);
  useLayoutEffect(() => {
    press.current = onPress;
  });
  const onPressText = useCallback(async () => press.current?.(), []);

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
    <RNHostView matchContents={{ vertical: true }}>
      <View testID={testID} onLayout={placed ? undefined : onLayout} style={{ width: '100%', minHeight: MIN_HEIGHT }}>
        <View pointerEvents={ready ? 'auto' : 'none'} style={[{ width: '100%', height }, !ready && styles.pending]}>
          {placed ? (
            <DocumentWebView markdown={markdown} docKey={docKey} placeholder={placeholder} height={height}
              setReady={setReady} setHeight={setHeight} onPressText={onPressText} />
          ) : null}
        </View>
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
