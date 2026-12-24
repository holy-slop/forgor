import { Button, ColorPicker, HStack, Image, List, Section, Text, TextField, useNativeState, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, background, buttonStyle, disabled, environment, font, foregroundStyle, frame, listStyle,
  multilineTextAlignment, padding, presentationDetents, shapes, textFieldStyle, textInputAutocapitalization, tint as tintModifier,
} from '@expo/ui/swift-ui/modifiers';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { PlatformColor } from 'react-native';

import { Badge } from '../components/Badge';
import { useEditingActivity } from '../editingActivity';
import { DEFAULT_LIST_COLOR, fieldFill, rowChrome, secondaryText } from '../theme';
import { SheetHeader } from './DetailsSheetFrame';

type Icon = NonNullable<ComponentProps<typeof Image>['systemName']>;

/** The symbols a list can have, in the order of the icon grid. */
export const LIST_ICONS: readonly Icon[] = [
  'list.bullet', 'bookmark.fill', 'mappin', 'gift.fill', 'birthday.cake.fill',
  'graduationcap.fill', 'backpack.fill', 'pencil', 'doc.fill', 'book.fill',
  'cart.fill', 'basket.fill', 'fork.knife', 'cup.and.saucer.fill', 'wineglass.fill',
  'house.fill', 'building.2.fill', 'briefcase.fill', 'hammer.fill', 'wrench.fill',
  'airplane', 'car.fill', 'bicycle', 'figure.walk', 'heart.fill',
  'pawprint.fill', 'leaf.fill', 'music.note', 'gamecontroller.fill', 'star.fill',
];

/** The colours of lists and boards, with their spoken names. */
export const LIST_SWATCHES: readonly (readonly [name: string, hex: string])[] = [
  ['Red', '#FF3B30'], ['Orange', '#FF9500'], ['Yellow', '#FFCC00'], ['Green', '#34C759'],
  ['Mint', '#00C7BE'], ['Blue', '#007AFF'], ['Indigo', '#5856D6'], ['Pink', '#FF2D55'],
  ['Purple', '#AF52DE'], ['Brown', '#A2845E'], ['Gray', '#8E8E93'], ['Rose', '#D6A9A1'],
];

export interface SettingsDraft {
  /** As typed; `onSave` gets it trimmed. */
  name: string;
  /** `#RRGGBB`, or '' when the sheet has no colour. */
  color: string;
  /** The SF Symbol, or '' when the sheet has no icon picker. */
  icon: string;
}

/** The ids of the controls. `swatch` is a prefix: the colour's name follows. */
export interface SettingsTestIDs { name: string; color: string; save: string; cancel: string; swatch: string }

const DEFAULT_IDS: SettingsTestIDs = {
  name: 'settings-name', color: 'settings-color', save: 'settings-save', cancel: 'settings-cancel', swatch: 'color-',
};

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
  note, error, disabled: blocked = false, editMode = false, tint, footer, testIDs, onChange, onSave, onCancel, children,
}: {
  title: string;
  name: string;
  color?: string;
  icon?: string;
  badge?: string;
  /** The badge's and name's colour when the sheet has no colour of its own (a tag's colour). */
  badgeColor?: string;
  /** The name field's placeholder, also its spoken label. */
  placeholder: string;
  autoFocus?: boolean;
  swatches?: readonly (readonly [name: string, hex: string])[];
  /** Another reason Done is off (a taken name); a blank name always turns it off. */
  saveDisabled?: boolean;
  /** A line under the name (why Done is off). */
  note?: string;
  error?: string;
  /** Saving or not allowed: the form and Done are off. */
  disabled?: boolean;
  /** The list is in edit mode, so `children` with `List.ForEach onMove` show drag handles. */
  editMode?: boolean;
  /** Accent of the header buttons and controls. */
  tint?: string;
  /** Anchors beside the form (alerts). */
  footer?: ReactNode;
  testIDs?: Partial<SettingsTestIDs>;
  /** Every edit of the draft (a parent that swaps pages keeps it). */
  onChange?(draft: SettingsDraft): void;
  onSave(draft: SettingsDraft): void;
  onCancel(): void;
  children?: ReactNode;
}) {
  const ids = { ...DEFAULT_IDS, ...testIDs };
  // Mounted only while its sheet shows: the conflict editor waits for it to close.
  useEditingActivity(true);
  const field = useNativeState(name);
  const [draft, setDraft] = useState<SettingsDraft>({ name, color: color ?? '', icon: icon ?? '' });
  const update = (patch: Partial<SettingsDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onChange?.(next);
  };
  const accent = draft.color || badgeColor || DEFAULT_LIST_COLOR;
  const preview = icon !== undefined ? draft.icon : badge;
  const off = !draft.name.trim() || blocked || saveDisabled;
  return (
    <VStack spacing={0} modifiers={[...(tint ? [tintModifier(tint)] : []), presentationDetents(['large'])]}>
      <SheetHeader title={title} dirty={false} onCancel={onCancel} doneDisabled={off}
        onDone={() => { if (!off) onSave({ ...draft, name: draft.name.trim() }); }}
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
