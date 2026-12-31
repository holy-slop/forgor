/**
 * Read-only rich text for Deck card descriptions (Markdown), for use inside the app's SwiftUI
 * screens. The rendering happens in a WebView (`DescriptionEditorDom.tsx`, TipTap); this
 * native wrapper sizes it to its content and shows the raw Markdown, as while editing, until it has
 * loaded. Links open natively; a tap elsewhere calls `onPress`. Card descriptions are edited in
 * `MarkdownDescriptionField`.
 */
import { RNHostView } from '@expo/ui/swift-ui';
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PlatformColor, StyleSheet, Text, View } from 'react-native';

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

/** Height of the inline row before the WebView reports its real content height. */
function estimateHeight(markdown: string): number {
  return Math.max(MIN_HEIGHT, markdown.split('\n').length * LINE_HEIGHT + 4);
}

export function DescriptionEditor(props: DescriptionEditorProps) {
  // A new document starts over: raw text, estimated height.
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

/** The WebView, rendered again only when what it shows changes: every render sends it its props. */
const DocumentWebView = memo(function DocumentWebView({
  markdown, docKey, placeholder, height, setReady, setHeight, onPressText,
}: WebViewProps) {
  const dom = useMemo(() => ({ scrollEnabled: false, style: { height }, containerStyle: { width: '100%' as const, height } }), [height]);
  return (
    <DescriptionEditorDom
      markdown={markdown}
      docKey={docKey}
      placeholder={placeholder}
      // A (re)load of the WebView shows the raw text again until it is done.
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
  // The latest `onPress` for the WebView's tap, without rendering it again for a new function.
  const press = useRef(onPress);
  useLayoutEffect(() => {
    press.current = onPress;
  });
  const onPressText = useCallback(async () => press.current?.(), []);

  // Until the WebView reports ready, the text as the editing field shows it.
  const raw = ready ? null : (
    <Text allowFontScaling={false} style={styles.raw} onPress={onPress}>{markdown || placeholder || ''}</Text>
  );

  return (
    <RNHostView matchContents={{ vertical: true }}>
      <View testID={testID} style={{ width: '100%', minHeight: MIN_HEIGHT }}>
        <View pointerEvents={ready ? 'auto' : 'none'} style={[{ width: '100%', height }, !ready && styles.pending]}>
          <DocumentWebView markdown={markdown} docKey={docKey} placeholder={placeholder} height={height}
            setReady={setReady} setHeight={setHeight} onPressText={onPressText} />
        </View>
        {raw}
      </View>
    </RNHostView>
  );
}

const styles = StyleSheet.create({
  pending: { opacity: 0, position: 'absolute' },
  // `MarkdownDescriptionField`'s font, so the text stays as it is when editing ends.
  raw: { fontFamily: 'ui-monospace', fontSize: 15, color: PlatformColor('label') },
});
