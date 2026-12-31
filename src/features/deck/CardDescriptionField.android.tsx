import { Box } from '@expo/ui/jetpack-compose';
import { clickable, defaultMinSize, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';
import { useMemo, useState } from 'react';

import { spoken, spokenActions, unspoken } from '../../../modules/forgor-compose';
import { canOpenLink, openLinkNatively } from '../../platform/openLinkNatively';
import { ROW_HEIGHT, rowChrome } from '../../ui/theme';
import type { CardDescriptionProps } from './cardDescriptionProps';
import { DescriptionEditor, MarkdownDescriptionField } from './editor';
import { linkLabels, linksIn, spokenText } from './preview';

/**
 * A card's description, edited like a reminder's notes: rich text, and after a tap that isn't on a link its
 * Markdown in a text field, until that loses the focus. An empty description is the field itself.
 */
export function CardDescriptionField({ markdown, draft, onChange, docKey, onBlur }: CardDescriptionProps) {
  const [editing, setEditing] = useState(false);
  const isField = editing || !draft;
  // TalkBack neither gets into a WebView inside Compose nor past it. So the text is one element for it, and
  // the WebView is silent. The tap here is TalkBack's: a finger's goes to what is inside.
  const shown = useMemo(() => {
    if (isField) return [];
    const links = linksIn(draft).filter(link => canOpenLink(link.href));
    const labels = linkLabels(links);
    return [
      testID('card-description'), semantics({ contentDescription: spokenText(draft) }), spoken({ button: true }),
      spokenActions(links.map(({ href }, i) => ({ label: 'Open ' + labels[i], onPress: () => void openLinkNatively(href) }))),
      clickable(() => setEditing(true), { indication: false }), unspoken(),
    ];
  }, [isField, draft]);
  return (
    <Box contentAlignment="centerStart" modifiers={[...shown, ...rowChrome(12), defaultMinSize({ minHeight: ROW_HEIGHT - 24 })]}>
      {/* The empty field is the one that is then typed in, or it would lose the keyboard. */}
      {isField ? (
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
