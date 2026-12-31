import { Button, HStack, Image, Menu, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, font, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';

import type { Conflict } from '../../data/sync/conflicts';
import { copyText } from '../../platform/clipboard';
import { rowChrome, secondaryText } from '../../ui/theme';
import { copyLabel, copyTexts, GREEN, headerText, itemsOf, ORANGE, subtitleText } from './conflictText';
import { resolutionOf, type ConflictDraft } from './draft';
import type { FormatContext } from './format';

export const small = font({ textStyle: 'footnote' });
export { GREEN, ORANGE, readOnlyCause, type ReadOnlyCause } from './conflictText';

/**
 * One conflict in the editor, as one row: a status icon (orange warning, green check once
 * chosen), the title over `where · what happened`, and on the trailing side a menu labelled
 * "Choose" or the choice (only the label opens it). The menu holds a header line, the choices
 * (destructive ones red, a check on the chosen one) and, when there are texts (`copyTexts`), Copy
 * in its own group (Copy never resolves anything). A failed apply shows under the title.
 */
export function ConflictRow({ conflict, draft, onDraft, error, format = {} }: {
  conflict: Conflict;
  draft: ConflictDraft;
  onDraft(next: ConflictDraft): void;
  /** Why applying it failed last time. */
  error?: string;
  format?: FormatContext;
}) {
  const { id, object } = conflict;
  const title = object.title || 'Untitled';
  const items = itemsOf(conflict, format);
  const chosen = resolutionOf(conflict, draft) ? items.find((item) => item.id === draft.choice) : undefined;
  const texts = copyTexts(conflict);
  return (
    <HStack spacing={12} modifiers={rowChrome(10)}>
      <Image systemName={chosen ? 'checkmark' : 'exclamationmark.triangle'} size={17} color={chosen ? GREEN : ORANGE}
        modifiers={[accessibilityLabel(chosen ? 'Chosen' : 'Needs a choice')]} />
      <VStack alignment="leading" spacing={2} testID={`conflict-section-${id}`}>
        <Text modifiers={[foregroundStyle('primary'), lineLimit(2)]}>{title}</Text>
        <Text modifiers={[small, secondaryText, lineLimit(1)]}>
          {subtitleText(conflict)}
        </Text>
        {error ? <Text modifiers={[small, foregroundStyle('red')]}>{error}</Text> : null}
      </VStack>
      <Spacer />
      <Menu testID={`conflict-option-${id}`} label={
        <HStack spacing={4}>
          <Text modifiers={[lineLimit(1)]}>{chosen?.short ?? 'Choose'}</Text>
          <Image systemName="chevron.up.chevron.down" size={12} />
        </HStack>
      } modifiers={[buttonStyle('borderless'), accessibilityLabel('Choose for ' + title)]}>
        {/* A menu shows a section's title as a header that can't be tapped. */}
        <Section title={headerText(conflict)}>
          {items.map((item) => (
            <Button key={item.id} testID={`conflict-option-${id}-${item.id}`} label={item.label}
              systemImage={item === chosen ? 'checkmark' : undefined} role={item.destructive ? 'destructive' : undefined}
              onPress={() => onDraft({ choice: item.id })} />
          ))}
        </Section>
        {texts.length ? (
          <Section>
            <Button testID={`conflict-copy-${id}`} label={copyLabel(texts)} systemImage="doc.on.doc"
              onPress={() => void copyText(texts.join('\n\n'))} />
          </Section>
        ) : null}
      </Menu>
    </HStack>
  );
}
