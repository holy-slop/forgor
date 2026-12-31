import { Button, ColorPicker, HStack, Image, List, Section, Text, TextField, useNativeState, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, background, buttonStyle, disabled, environment, font, foregroundStyle, frame, listStyle,
  multilineTextAlignment, padding, presentationDetents, shapes, textFieldStyle, textInputAutocapitalization, tint as tintModifier,
} from '@expo/ui/swift-ui/modifiers';
import { PlatformColor } from 'react-native';

import { Badge } from '../components/Badge';
import { fieldFill, rowChrome, secondaryText } from '../theme';
import { SheetHeader } from './DetailsSheetFrame';
import { LIST_ICONS, LIST_SWATCHES } from './settingsOptions';
import { useSettingsDraft, type SettingsSheetProps } from './useSettingsDraft';

export { LIST_ICONS, LIST_SWATCHES };
export type { SettingsDraft, SettingsTestIDs } from './useSettingsDraft';

/**
 * A settings page like Reminders' list info: Cancel, a bold title and Done over a large colour
 * badge with the centred, rounded name, then the colour swatches, then (lists only) the icons, then
 * the caller's sections (`children`). The page keeps its own draft from the initial `name`,
 * `color` and `icon`; Done hands it to `onSave` with the name trimmed.
 *
 * Without `color` there are no swatches (groups, columns); without `icon` there is no icon grid and
 * the badge shows `badge`; with neither there is no badge. Lists, groups, boards, smart lists, Deck
 * columns and tags all use it. Put it in a `BottomSheet`.
 */
export function SettingsSheet({
  title, name, color, icon, badge, badgeColor, placeholder, autoFocus = false, swatches = LIST_SWATCHES, saveDisabled = false,
  note, error, disabled: blocked = false, cancelDisabled, editMode = false, tint, footer, testIDs, onChange, onSave, onCancel, children,
}: SettingsSheetProps) {
  const field = useNativeState(name);
  const { ids, draft, update, accent, preview, off, save } = useSettingsDraft({
    name, color, icon, badge, badgeColor, saveDisabled, disabled: blocked, testIDs, onChange, onSave,
  });
  return (
    <VStack spacing={0} modifiers={[...(tint ? [tintModifier(tint)] : []), presentationDetents(['large'])]}>
      <SheetHeader title={title} dirty={false} onCancel={onCancel} cancelDisabled={cancelDisabled} doneDisabled={off} onDone={save}
        testIDs={{ cancel: ids.cancel, done: ids.save, discard: ids.cancel + '-discard', keep: ids.cancel + '-keep' }} />
      {/* Plain buttons, as on Home: rows keep the primary text colour, and only the control tapped acts. */}
      <List modifiers={[
        listStyle('insetGrouped'), buttonStyle('plain'), disabled(blocked), ...(editMode ? [environment('editMode', 'active')] : []),
      ]}>
        <Section>
          <VStack spacing={14} modifiers={rowChrome(16)}>
            {preview ? <Badge icon={preview} color={accent} size={88} glyphSize={44} /> : null}
            <TextField autoFocus={autoFocus} testID={ids.name} placeholder={placeholder} text={field}
              onTextChange={value => update({ name: value })}
              modifiers={[
                textFieldStyle('plain'), multilineTextAlignment('center'), font({ textStyle: 'title2', weight: 'bold' }),
                foregroundStyle(accent), padding({ horizontal: 12, vertical: 12 }), fieldFill(12),
                textInputAutocapitalization('never'), accessibilityLabel(placeholder),
              ]} />
            {note ? <Text modifiers={[font({ textStyle: 'footnote' }), secondaryText]}>{note}</Text> : null}
          </VStack>
        </Section>
        {error ? (
          <Section>
            <Text modifiers={[...rowChrome(10), foregroundStyle('red')]}>{error}</Text>
          </Section>
        ) : null}
        {color !== undefined ? (
          <Section>
            <VStack spacing={8} modifiers={rowChrome(10)}>
              {[0, 6].map(start => (
                <HStack key={start} spacing={0}>
                  {swatches.slice(start, start + 6).map(([label, hex]) => (
                    <Swatch key={hex} testID={ids.swatch + label} label={label} hex={hex}
                      selected={draft.color.toUpperCase() === hex.toUpperCase()} onPress={() => update({ color: hex })} />
                  ))}
                </HStack>
              ))}
            </VStack>
            <ColorPicker label="Custom Colour" testID={ids.color} selection={draft.color} supportsOpacity={false}
              modifiers={[...rowChrome(10), accessibilityLabel('Custom colour')]} onSelectionChange={hex => update({ color: hex })} />
          </Section>
        ) : null}
        {icon !== undefined ? (
          <Section>
            {LIST_ICONS.map((_, i) => i % 5 ? null : (
              <HStack key={i} spacing={2} modifiers={rowChrome(0)}>
                {LIST_ICONS.slice(i, i + 5).map(symbol => (
                  <Button key={symbol} testID={'icon-' + symbol} onPress={() => update({ icon: symbol })}
                    modifiers={[buttonStyle('plain'), frame({ maxWidth: Infinity, minHeight: 44 }),
                      accessibilityLabel(symbol.replace(/\.fill$/, '').replaceAll('.', ' ') + (symbol === draft.icon ? ', selected' : ''))]}>
                    <Badge icon={symbol} size={34} glyphSize={19} color={symbol === draft.icon ? accent : '#8E8E93'} />
                  </Button>
                ))}
              </HStack>
            ))}
          </Section>
        ) : null}
        {children}
      </List>
      {footer}
    </VStack>
  );
}

/** A round colour swatch; the selected one has a grey ring around it, as in Reminders. */
function Swatch({ testID, label, hex, selected, onPress }: {
  testID: string; label: string; hex: string; selected: boolean; onPress(): void;
}) {
  return (
    <Button testID={testID} onPress={onPress}
      modifiers={[buttonStyle('plain'), frame({ maxWidth: Infinity, minHeight: 48 }),
        accessibilityLabel(label + (selected ? ', selected' : ''))]}>
      <Image systemName="circle.fill" size={32} color={hex} modifiers={[
        frame({ width: 38, height: 38 }),
        background(PlatformColor('secondarySystemGroupedBackground'), shapes.circle()),
        frame({ width: 44, height: 44 }),
        background(selected ? PlatformColor('systemGray3') : 'clear', shapes.circle()),
      ]} />
    </Button>
  );
}
