import { Picker, Section as FormSection, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, pickerStyle, tag, tint } from '@expo/ui/swift-ui/modifiers';

import type { Section } from '../../../data/local';

const NONE = '';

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
  const selected = value && ordered.some((s) => s.id === value) ? value : NONE;
  return (
    <FormSection>
      <Picker
        testID="section-picker"
        label="Section"
        selection={selected}
        onSelectionChange={(id: string) => onChange(id === NONE ? undefined : id)}
        modifiers={[pickerStyle('menu'), tint(accent), accessibilityLabel('Section')]}>
        <Text modifiers={[tag(NONE)]}>None</Text>
        {ordered.map((s) => (
          <Text key={s.id} modifiers={[tag(s.id)]}>
            {s.name}
          </Text>
        ))}
      </Picker>
    </FormSection>
  );
}
