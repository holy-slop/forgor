import { Box, Column, FlowRow, Row, Shape, Surface, Text } from '@expo/ui/jetpack-compose';
import {
  alpha, clickable, defaultMinSize, fillMaxWidth, padding, semantics, testID, toggleable, weight, type ModifierConfig,
} from '@expo/ui/jetpack-compose/modifiers';
import { createContext, useContext, type ReactNode } from 'react';

import { spoken, unspoken } from '../../../modules/forgor-compose';
import { ROW_HEIGHT, ROW_SIDE_INSET, useColors } from '../theme';

/** What the rows of a sheet share: `disabled` (saving, not allowed) turns them all off, `tint` is the accent. */
export const FormContext = createContext<{ disabled: boolean; tint?: string }>({ disabled: false });

/** A group of rows on a card, in a sheet's page. */
export function FormSection({ title, footer, testID: id, children }: { title?: string; footer?: string; testID?: string; children: ReactNode }) {
  const { surfaceBright, onSurface, onSurfaceVariant } = useColors();
  return (
    <Column modifiers={[...(id ? [testID(id)] : []), fillMaxWidth()]}>
      {title ? (
        <Text color={onSurfaceVariant} style={{ typography: 'titleSmall' }}
          modifiers={[spoken({ heading: true }), padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 8)]}>
          {title}
        </Text>
      ) : null}
      <Surface color={surfaceBright} contentColor={onSurface} modifiers={[fillMaxWidth()]}
        shape={Shape.RoundedCorner({ cornerRadii: { topStart: 20, topEnd: 20, bottomStart: 20, bottomEnd: 20 } })}>
        <Column modifiers={[fillMaxWidth()]}>{children}</Column>
      </Surface>
      {footer ? (
        <Text color={onSurfaceVariant} style={{ typography: 'bodySmall' }} modifiers={[padding(ROW_SIDE_INSET, 8, ROW_SIDE_INSET, 0)]}>
          {footer}
        </Text>
      ) : null}
    </Column>
  );
}

/**
 * One row of a `FormSection`: something at the start, a label with an optional second line, and a value or
 * control at the end. With `onPress` the whole row is one button; with `checked` as well, one switch or
 * check box, which TalkBack reads as such.
 */
export function FormRow({
  label, labelColor, leading, subtitle, subtitleColor, value, trailing, role, checked, control = 'checkbox', disabled = false, testID: id, accessibilityLabel, accessibilityState, onPress,
}: {
  label: string;
  labelColor?: string;
  leading?: ReactNode;
  subtitle?: string;
  subtitleColor?: string;
  /** The current value, in secondary text. Beside the label, or below it when both don't fit in a line. */
  value?: string;
  trailing?: ReactNode;
  role?: 'destructive';
  checked?: boolean;
  control?: 'checkbox' | 'switch';
  disabled?: boolean;
  testID?: string;
  /** What TalkBack says instead of the row's texts. */
  accessibilityLabel?: string;
  /** What TalkBack adds to that: what the row only shows. It also says when this changes. For a row that is a button. */
  accessibilityState?: string;
  onPress?(): void;
}) {
  const form = useContext(FormContext);
  const { onSurface, onSurfaceVariant, error } = useColors();
  const off = disabled || form.disabled;
  const press: ModifierConfig[] = !onPress ? []
    : checked !== undefined ? [toggleable(checked, onPress, { role: control, enabled: !off })]
      : [spoken({ button: true, disabled: off, state: accessibilityState }), ...(off ? [] : [clickable(onPress)])];
  const text = (
    <>
      <Text color={role === 'destructive' ? error : labelColor ?? onSurface} style={{ typography: 'bodyLarge' }}
        modifiers={accessibilityLabel ? [unspoken()] : []}>{label}</Text>
      {subtitle ? <Text color={subtitleColor ?? onSurfaceVariant} style={{ typography: 'bodyMedium' }}>{subtitle}</Text> : null}
    </>
  );
  return (
    <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 12 }}
      modifiers={[
        ...(id ? [testID(id)] : []), ...(accessibilityLabel ? [semantics({ contentDescription: accessibilityLabel })] : []),
        ...press, fillMaxWidth(), defaultMinSize({ minHeight: ROW_HEIGHT }), ...(off ? [alpha(0.38)] : []),
        padding(ROW_SIDE_INSET, 8, ROW_SIDE_INSET, 8),
      ]}>
      {leading}
      {value === undefined ? <Column modifiers={[weight(1)]}>{text}</Column> : (
        // Side by side, or the value below the label when a line is too short for both.
        <FlowRow horizontalArrangement="spaceBetween" modifiers={[weight(1)]}>
          <Column modifiers={[padding(0, 0, 12, 0)]}>{text}</Column>
          <Text color={onSurfaceVariant} maxLines={2} overflow="ellipsis" style={{ typography: 'bodyMedium' }} modifiers={[padding(0, 2, 0, 2)]}>{value}</Text>
        </FlowRow>
      )}
      {trailing ? <Box>{trailing}</Box> : null}
    </Row>
  );
}
