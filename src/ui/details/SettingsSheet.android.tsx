import { Box, Column, Row, Shape, Text, TextField, useNativeState } from '@expo/ui/jetpack-compose';
import {
  background, clickable, clip, fillMaxSize, fillMaxWidth, height, padding, semantics, Shapes, size, testID, weight,
} from '@expo/ui/jetpack-compose/modifiers';
import { useMemo, useState, type ReactElement } from 'react';

import { spoken } from '../../../modules/forgor-compose';
import { hexColor } from '../color';
import { Badge } from '../components/Badge';
import { FormContext, FormRow, FormSection } from '../components/Form';
import { Glyph } from '../components/Glyph';
import { badgeInk, useColors } from '../theme';
import { useBack } from '../useBack';
import { ColorDialog } from './ColorDialog';
import { SheetBody, SheetHeader } from './DetailsSheetFrame';
import { LIST_ICONS, LIST_SWATCHES } from './settingsOptions';
import { useSettingsDraft, type SettingsSheetProps } from './useSettingsDraft';

export { LIST_ICONS, LIST_SWATCHES };
export type { SettingsDraft, SettingsTestIDs } from './useSettingsDraft';

const GREY = '#8E8E93';
/** For the error, which stays readable when the rest is off. */
const ENABLED = { disabled: false };
const FIELD_CORNERS = { topStart: 16, topEnd: 16, bottomStart: 16, bottomEnd: 16 };

/** What TalkBack says for an icon: `cart.fill` is a cart. */
const spokenIcon = (icon: string) => icon.replace(/\.fill$/, '').replaceAll('.', ' ');

/**
 * A settings page: Cancel, the title and Done over a large colour badge with the centred name, then the
 * colour swatches, then (lists only) the icons, then the caller's sections (`children`, as `FormSection`s).
 * The page keeps its own draft from the initial `name`, `color` and `icon`; Done hands it to `onSave` with
 * the name trimmed.
 *
 * Without `color` there are no swatches (groups, columns); without `icon` there is no icon grid and the
 * badge shows `badge`; with neither there is no badge. Lists, groups, boards, smart lists, Deck columns and
 * tags all use it. Put it in a `Sheet`: with unsaved changes (the draft's or the caller's own, `dirty`)
 * that asks before it is swiped away or closed with Back, as Cancel itself does not.
 */
export function SettingsSheet({
  title, name, color, icon, badge, badgeColor, placeholder, autoFocus = false, swatches = LIST_SWATCHES, saveDisabled = false,
  note, error, disabled: blocked = false, cancelDisabled = false, dirty = false, tint, footer, testIDs, nested = false, onChange, onSave, onCancel, body, children,
}: SettingsSheetProps & {
  /** Instead of `children`, for a page that is a scrolling list of its own: gets the badge, name and colours as its first row. */
  body?(head: ReactElement): ReactElement;
}) {
  const field = useNativeState(name);
  // Else a field that opens focused starts in front of its text.
  const selection = useNativeState({ start: name.length, end: name.length });
  const { ids, draft, changed, update, accent: raw, preview, off, save } = useSettingsDraft({
    name, color, icon, badge, badgeColor, saveDisabled, disabled: blocked, testIDs, onChange, onSave,
  });
  const accent = hexColor(raw);
  const [custom, setCustom] = useState(false);
  const colors = useColors();
  const form = useMemo(() => ({ disabled: blocked, tint }), [blocked, tint]);
  useBack(nested && !changed && !dirty, onCancel);
  const isSwatch = swatches.some(([, hex]) => hex.toUpperCase() === draft.color.toUpperCase());
  const head = (
    <>
      <Column horizontalAlignment="center" verticalArrangement={{ spacedBy: 16 }} modifiers={[fillMaxWidth(), padding(0, 4, 0, 0)]}>
        {preview ? <Badge icon={preview} color={accent} size={80} glyphSize={44} /> : null}
        <TextField value={field} selection={selection} autoFocus={autoFocus} singleLine enabled={!blocked} onValueChange={value => update({ name: value })}
          textStyle={{ textAlign: 'center', fontSize: 22, fontWeight: '600', color: colors.onSurface }}
          keyboardOptions={{ capitalization: 'none', imeAction: 'done' }}
          shape={Shape.RoundedCorner({ cornerRadii: FIELD_CORNERS })}
          colors={{
            focusedContainerColor: colors.surfaceBright, unfocusedContainerColor: colors.surfaceBright,
            disabledContainerColor: colors.surfaceBright, focusedIndicatorColor: 'transparent',
            unfocusedIndicatorColor: 'transparent', disabledIndicatorColor: 'transparent', cursorColor: accent,
          }}
          modifiers={[testID(ids.name), semantics({ contentDescription: placeholder }), fillMaxWidth()]}>
          <TextField.Placeholder>
            <Text color={colors.onSurfaceVariant} style={{ fontSize: 22, textAlign: 'center' }} modifiers={[fillMaxWidth(), spoken({ hidden: true })]}>
              {placeholder}
            </Text>
          </TextField.Placeholder>
        </TextField>
        {note ? <Text color={colors.onSurfaceVariant} style={{ typography: 'bodySmall', textAlign: 'center' }}>{note}</Text> : null}
        {/* In here: as a section of its own it would move those below, and a field in them would lose the keyboard. */}
        {error ? (
          <FormContext.Provider value={ENABLED}><FormSection><FormRow label={error} role="destructive" /></FormSection></FormContext.Provider>
        ) : null}
      </Column>
      {color !== undefined ? (
        <FormSection>
          <Column verticalArrangement={{ spacedBy: 4 }} modifiers={[fillMaxWidth(), padding(8, 12, 8, 4)]}>
            {[0, 6].map(start => (
              <Row key={start} modifiers={[fillMaxWidth()]}>
                {swatches.slice(start, start + 6).map(([label, hex]) => (
                  <Swatch key={hex} testID={ids.swatch + label} label={label} hex={hex} disabled={blocked}
                    selected={draft.color.toUpperCase() === hex.toUpperCase()} onPress={() => update({ color: hex })} />
                ))}
              </Row>
            ))}
          </Column>
          <FormRow label="Custom Colour" testID={ids.color} value={isSwatch ? undefined : draft.color.toUpperCase()}
            leading={<Glyph name="paintpalette" />} onPress={() => setCustom(true)}
            trailing={isSwatch ? undefined : <Box modifiers={[size(24, 24), clip(Shapes.Circle), background(hexColor(draft.color))]} />} />
        </FormSection>
      ) : null}
    </>
  );
  return (
    <Column modifiers={[fillMaxSize()]}>
      <SheetHeader title={title} dirty={false} guarded={cancelDisabled || changed || dirty} onCancel={onCancel} cancelDisabled={cancelDisabled} doneDisabled={off} onDone={save}
        testIDs={{ cancel: ids.cancel, done: ids.save, discard: ids.cancel + '-discard', keep: ids.cancel + '-keep' }} />
      <FormContext.Provider value={form}>
        {body ? body(<Column verticalArrangement={{ spacedBy: 16 }}>{head}</Column>) : <SheetBody>
          {head}
          {icon !== undefined ? (
            <FormSection>
              <Column modifiers={[fillMaxWidth(), padding(8, 8, 8, 8)]}>
                {LIST_ICONS.map((_, i) => i % 5 ? null : (
                  <Row key={i} modifiers={[fillMaxWidth()]}>
                    {LIST_ICONS.slice(i, i + 5).map(symbol => {
                      const selected = symbol === draft.icon;
                      return (
                        <Box key={symbol} contentAlignment="center" modifiers={[
                          testID('icon-' + symbol), weight(1), height(56), clip(Shapes.RoundedCorner(16)),
                          semantics({ contentDescription: spokenIcon(symbol) }), spoken({ button: true, selected, disabled: blocked }),
                          ...(blocked ? [] : [clickable(() => update({ icon: symbol }))]),
                        ]}>
                          <Badge icon={symbol} color={selected ? accent : GREY} />
                        </Box>
                      );
                    })}
                  </Row>
                ))}
              </Column>
            </FormSection>
          ) : null}
          {children}
        </SheetBody>}
      </FormContext.Provider>
      {custom ? <ColorDialog color={draft.color} onPick={hex => update({ color: hex })} onClose={() => setCustom(false)} /> : null}
      {footer}
    </Column>
  );
}

/** A round colour swatch; the selected one has a ring around it and a check mark in it. */
function Swatch({ testID: id, label, hex, selected, disabled, onPress }: {
  testID: string; label: string; hex: string; selected: boolean; disabled: boolean; onPress(): void;
}) {
  const { outline, surfaceBright } = useColors();
  const circle = (across: number, color: string) => [size(across, across), clip(Shapes.Circle), background(color)];
  return (
    <Box contentAlignment="center" modifiers={[
      testID(id), weight(1), height(52), clip(Shapes.RoundedCorner(16)), semantics({ contentDescription: label }),
      spoken({ button: true, selected, disabled }), ...(disabled ? [] : [clickable(onPress)]),
    ]}>
      <Box contentAlignment="center" modifiers={circle(46, selected ? outline : surfaceBright)}>
        <Box contentAlignment="center" modifiers={circle(42, surfaceBright)}>
          <Box contentAlignment="center" modifiers={circle(36, hex)}>
            {selected ? <Glyph name="checkmark" size={20} tint={badgeInk(hex)} /> : null}
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
