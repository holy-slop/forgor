import { Box } from '@expo/ui/jetpack-compose';
import { defaultMinSize } from '@expo/ui/jetpack-compose/modifiers';
import { useState } from 'react';

import { ROW_HEIGHT, rowChrome } from '../../ui/theme';
import type { CardDescriptionProps } from './cardDescriptionProps';
import { DescriptionEditor, MarkdownDescriptionField } from './editor';

/**
 * A card's description, edited like a reminder's notes: rich text, and after a tap that isn't on a link its
 * Markdown in a text field, until that loses the focus. An empty description is the field itself.
 */
export function CardDescriptionField({ markdown, draft, onChange, docKey, onBlur }: CardDescriptionProps) {
  const [editing, setEditing] = useState(false);
  return (
    <Box contentAlignment="centerStart" modifiers={[...rowChrome(12), defaultMinSize({ minHeight: ROW_HEIGHT - 24 })]}>
      {/* The empty field is the one that is then typed in, or it would lose the keyboard. */}
      {editing || !draft ? (
        <MarkdownDescriptionField markdown={markdown} draft={draft} docKey={docKey} autoFocus={editing} placeholder="Description" onChange={onChange}
          onFocusChange={focused => {
            setEditing(focused);
            if (!focused) onBlur?.();
          }} />
      ) : (
        <DescriptionEditor key={docKey + draft} markdown={draft} docKey={docKey} testID="card-description-edit" onPress={() => setEditing(true)} />
      )}
    </Box>
  );
}
