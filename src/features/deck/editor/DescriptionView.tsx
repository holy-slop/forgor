/**
 * What both systems' `DescriptionEditor` put into their `RNHostView`: the WebView that renders the
 * description (`DescriptionEditorDom.tsx`, TipTap), sized to its content, and the text shown natively
 * until that has loaded.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type LayoutChangeEvent, StyleSheet, Text, type TextStyle, View } from 'react-native';

import { preview, shortPreview } from '../preview';
import DescriptionEditorDom from './DescriptionEditorDom';
import { openLinkNatively } from './links';

export interface DescriptionEditorProps {
  markdown: string;
  /** Identity of the document, e.g. `${card.id}:${card.etag}`: a new key loads a new document. */
  docKey: string;
  /** A tap that is not on a link (for example, to start editing). */
  onPress?: () => void;
  /** On the native view that holds the WebView. */
  testID?: string;
  placeholder?: string;
}

export const LINE_HEIGHT = 22;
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

interface WebViewProps {
  markdown: string;
  docKey: string;
  placeholder?: string;
  textZoom?: number;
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
  markdown, docKey, placeholder, textZoom, height, setReady, setHeight, onPressText,
}: WebViewProps) {
  const dom = useMemo(() => ({
    scrollEnabled: false,
    // Android only: otherwise the WebView keeps every touch, and a finger on the text can't scroll the sheet.
    nestedScrollEnabled: false,
    style: { height },
    containerStyle: { width: '100%' as const, height },
  }), [height]);
  return (
    <DescriptionEditorDom
      markdown={markdown}
      docKey={docKey}
      placeholder={placeholder}
      textZoom={textZoom}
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

/** The last wait for a WebView was in vain (`patience`), so the next text needn't wait as long. */
let noneCame = false;

/** Give it a new `key` for a new document, so that it starts over: native preview, estimated height. */
export function DescriptionView({ markdown, docKey, placeholder, onPress, testID, previewStyle, textZoom, patience }: DescriptionEditorProps & {
  /** The text style of the WebView's body, for the native preview. */
  previewStyle: TextStyle;
  /** How much the WebView enlarges its text by itself; only Android's does. */
  textZoom?: number;
  /**
   * Set where the phone may have no WebView that works: after this long without it (ms) the native text is
   * shown in full, and a tap on it is `onPress` too.
   */
  patience?: number;
}) {
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(() => estimateHeight(markdown));
  // The WebView mounts once SwiftUI or Compose has placed its container (a layout with a width): before that,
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

  const [isLate, setLate] = useState(patience !== undefined && noneCame);
  useEffect(() => {
    if (patience === undefined) return;
    if (ready) {
      noneCame = false;
      return;
    }
    const timer = setTimeout(() => {
      noneCame = true;
      setLate(true);
    }, patience);
    return () => clearTimeout(timer);
  }, [ready, patience]);

  // Until the WebView reports ready (~1 s on first load), show the text natively instead of a blank.
  const text = ready ? null : (
    <Text
      dynamicTypeRamp="body"
      style={previewStyle}
      {...(patience === undefined ? { pointerEvents: 'none' as const } : { onPress })}>
      {(markdown && (isLate ? preview(markdown, Infinity) || markdown : shortPreview(markdown))) || placeholder || ''}
    </Text>
  );

  return (
    <View testID={testID} onLayout={placed ? undefined : onLayout} style={{ width: '100%', minHeight: MIN_HEIGHT }}>
      <View pointerEvents={ready ? 'auto' : 'none'} style={[{ width: '100%', height }, !ready && styles.pending]}>
        {placed ? (
          <DocumentWebView markdown={markdown} docKey={docKey} placeholder={placeholder} textZoom={textZoom} height={height}
            setReady={setReady} setHeight={setHeight} onPressText={onPressText} />
        ) : null}
      </View>
      {text}
    </View>
  );
}

const styles = StyleSheet.create({
  pending: { opacity: 0, position: 'absolute' },
});

/** The part of `previewStyle` both systems share: where `.de-inline` (`styles.ts`) puts the text. */
export const PREVIEW_PLACE = { left: 0, right: 0, paddingVertical: 2 } satisfies TextStyle;
