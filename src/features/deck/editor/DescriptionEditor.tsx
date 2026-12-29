/**
 * Read-only rich text for Deck card descriptions (Markdown), for use inside the app's SwiftUI
 * screens. The rendering happens in a WebView (`DescriptionEditorDom.tsx`, TipTap); `DescriptionView`
 * sizes it to its content and shows the text natively until it has loaded. Links open natively; a tap
 * elsewhere calls `onPress`. Card descriptions are edited as raw Markdown in `MarkdownDescriptionField`.
 */
import { RNHostView } from '@expo/ui/swift-ui';
import { PlatformColor, StyleSheet } from 'react-native';

import { type DescriptionEditorProps, DescriptionView, LINE_HEIGHT, PREVIEW_PLACE } from './DescriptionView';

export function DescriptionEditor(props: DescriptionEditorProps) {
  // A new document starts over: native preview, estimated height.
  return (
    <RNHostView key={props.docKey} matchContents={{ vertical: true }}>
      <DescriptionView {...props} previewStyle={styles.preview} />
    </RNHostView>
  );
}

const styles = StyleSheet.create({
  preview: { ...PREVIEW_PLACE, fontSize: 17, lineHeight: LINE_HEIGHT, color: PlatformColor('secondaryLabel') },
});
