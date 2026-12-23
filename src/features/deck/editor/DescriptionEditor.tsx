/**
 * Read-only rich text for Deck card descriptions (Markdown), for use inside the app's SwiftUI
 * screens (spec 16). The rendering happens in a WebView (`DescriptionEditorDom.tsx`, TipTap); this
 * native wrapper sizes it to its content and shows the text natively until it has loaded. Links
 * open natively; a tap elsewhere calls `onPress`. Card descriptions are edited as raw Markdown in
 * `MarkdownDescriptionField`.
 */
import { RNHostView } from '@expo/ui/swift-ui';
import { useState } from 'react';
import { PlatformColor, StyleSheet, Text, View } from 'react-native';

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

/** Height of the inline row before the WebView reports its real content height. */
function estimateHeight(markdown: string): number {
  const lines = Math.min(PREVIEW_LINES, Math.max(1, markdown.split('\n').length));
  return Math.max(MIN_HEIGHT, lines * LINE_HEIGHT + 4);
}

export function DescriptionEditor(props: DescriptionEditorProps) {
  // A new document starts over: native preview, estimated height.
  return <DocumentEditor key={props.docKey} {...props} />;
}

function DocumentEditor({ markdown, docKey, placeholder, onPress, testID }: DescriptionEditorProps) {
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(() => estimateHeight(markdown));

  const editor = (
    <DescriptionEditorDom
      markdown={markdown}
      docKey={docKey}
      placeholder={placeholder}
      // A (re)load of the WebView shows the native preview again until it is done.
      onLoading={async (key) => { if (key === docKey) setReady(false); }}
      onReady={async (key) => { if (key === docKey) setReady(true); }}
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
    <RNHostView matchContents={{ vertical: true }}>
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
