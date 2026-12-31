/**
 * Read-only rich text for card descriptions (Markdown) inside a Compose `Host`: the same WebView as on
 * iOS (`DescriptionView`). Links open outside the app; a tap elsewhere calls `onPress`.
 */
import { RNHostView, useMaterialColors } from '@expo/ui/jetpack-compose';

import { useFontScale } from '../../../../modules/forgor-compose';
import { type DescriptionEditorProps, DescriptionView, PREVIEW_PLACE } from './DescriptionView';

/** The WebView takes about a second when it is the first; Android 7 may have one that can't run the page. */
const PATIENCE_MS = 4000;

export function DescriptionEditor(props: DescriptionEditorProps) {
  const { onSurfaceVariant } = useMaterialColors();
  const fontScale = useFontScale();
  // A new document starts over: native preview, estimated height. So does another font size, which a WebView
  // takes on only when it is made.
  return (
    <RNHostView key={fontScale + ':' + props.docKey} matchContents={{ vertical: true }}>
      {/* The size of the WebView's text (`styles.ts`), so that it doesn't jump when it takes over. */}
      <DescriptionView {...props} textZoom={fontScale} patience={PATIENCE_MS}
        previewStyle={{ ...PREVIEW_PLACE, fontSize: 16, lineHeight: 24, color: onSurfaceVariant }} />
    </RNHostView>
  );
}
