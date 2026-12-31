import { Box, Column, Row, Text, TextButton } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, padding, semantics, testID as withTestID, weight, width } from '@expo/ui/jetpack-compose/modifiers';
import { useContext, type ReactNode } from 'react';
import { useWindowDimensions } from 'react-native';

import { onFirstLine, spoken } from '../../../modules/forgor-compose';
import { FormContext } from '../../ui/components/Form';
import { Glyph } from '../../ui/components/Glyph';
import { Menu, MenuHeader } from '../../ui/components/Menu';
import { ROW_SIDE_INSET, useColors } from '../../ui/theme';
import { GREEN, ORANGE } from './conflictText';

/** A longer choice wraps on the button, so that it leaves room for the texts. */
const LONG_CHOICE = 12;
const CHOICE_WIDTH = 132;

/**
 * A row of Sync Issues: a warning, or a check once something is chosen; the issue's texts in full; and a
 * button that opens the menu of choices, beside the texts, or below them in large type.
 * Without `menu` there is nothing to choose.
 */
export function IssueRow({ status, testID, title, subtitle, error, menu }: {
  status: 'Chosen' | 'Needs a choice' | 'Waiting';
  testID: string;
  title: string;
  subtitle: string;
  /** Why applying the choice failed last time. */
  error?: string;
  menu?: {
    testID: string;
    /** The choice made, on the button. */
    chosen?: string;
    /** What happened, above the choices. */
    header: string;
    items: ReactNode;
  };
}) {
  const { disabled } = useContext(FormContext);
  const { onSurface, onSurfaceVariant, error: red } = useColors();
  const isChosen = status === 'Chosen';
  const isLarge = useWindowDimensions().fontScale > 1.3;
  const isLong = !isLarge && (menu?.chosen?.length ?? 0) > LONG_CHOICE;
  const button = menu ? (
    <Box contentAlignment="centerEnd" modifiers={isLong ? [width(CHOICE_WIDTH)] : []}>
      <Menu trigger={open => (
        <TextButton enabled={!disabled} onClick={open} modifiers={[
          withTestID(menu.testID), semantics({ contentDescription: 'Choose for ' + title }), ...(menu.chosen ? [spoken({ state: menu.chosen })] : []),
        ]}>
          <Text style={{ typography: 'labelLarge', textAlign: isLarge ? 'start' : 'end' }}>{menu.chosen ?? 'Choose'}</Text>
        </TextButton>
      )}>
        <MenuHeader>{menu.header}</MenuHeader>
        {menu.items}
      </Menu>
    </Box>
  ) : null;
  return (
    <Row verticalAlignment="top" horizontalArrangement={{ spacedBy: 12 }}
      modifiers={[fillMaxWidth(), padding(ROW_SIDE_INSET, 12, 4, 4)]}>
      <Glyph name={isChosen ? 'checkmark' : 'exclamationmark.triangle'} size={20} tint={isChosen ? GREEN : ORANGE} label={status}
        modifiers={[onFirstLine()]} />
      <Column modifiers={[weight(1)]}>
        <Column modifiers={[withTestID(testID), padding(0, 0, 0, 8)]}>
          <Text color={onSurface} style={{ typography: 'bodyLarge' }}>{title}</Text>
          <Text color={onSurfaceVariant} style={{ typography: 'bodyMedium' }}>{subtitle}</Text>
          {error ? <Text color={red} style={{ typography: 'bodyMedium' }}>{error}</Text> : null}
        </Column>
        {isLarge ? button : null}
      </Column>
      {isLarge ? null : button}
    </Row>
  );
}
