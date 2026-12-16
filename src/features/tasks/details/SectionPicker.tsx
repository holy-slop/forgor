import { Button, HStack, Menu, Spacer, Section as FormSection, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, tint } from '@expo/ui/swift-ui/modifiers';

import type { Section } from '../../../data/local';

import { rowChrome, rowHitShape } from '../../../ui/theme';

/**
 * The section of the task's list (sections live in LocalMeta): None or one of the list's
 * sections. Renders nothing for a list without sections (as Reminders does).
 */
export function SectionPicker({
  value,
  sections,
  onChange,
  accent,
}: {
  value: string | undefined;
  sections: readonly Section[];
  onChange: (sectionId: string | undefined) => void;
  accent: string;
}) {
  if (sections.length === 0) return null;
  const ordered = [...sections].sort((a, b) => a.order - b.order);
  const selected = ordered.find(s => s.id === value);
  return (
    <FormSection>
      <Menu modifiers={[...rowChrome(10), tint(accent)]} label={
        <HStack modifiers={[rowHitShape()]} testID="section-picker"><Text>Section</Text><Spacer /><Text>{selected?.name ?? 'None'}</Text></HStack>
      }>
        <Button testID="section-option-none" label="None" onPress={() => onChange(undefined)}
          modifiers={[accessibilityLabel('No section')]} />
        {ordered.map((s, index) => (
          <Button key={s.id} testID={`section-option-${index}`} label={s.name} onPress={() => onChange(s.id)}
            modifiers={[accessibilityLabel(s.name)]} />
        ))}
      </Menu>
    </FormSection>
  );
}
