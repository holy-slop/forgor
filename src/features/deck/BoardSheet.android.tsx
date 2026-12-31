import { Column, Row, Text } from '@expo/ui/jetpack-compose';
import { fillMaxSize, fillMaxWidth, padding } from '@expo/ui/jetpack-compose/modifiers';

import { Sheet, spoken } from '../../../modules/forgor-compose';
import { BarButton } from '../../ui/components/BarButton';
import { FormRow, FormSection } from '../../ui/components/Form';
import { SheetBody } from '../../ui/details/DetailsSheetFrame';
import { useEditingActivity } from '../../ui/editingActivity';
import { useColors } from '../../ui/theme';
import type { BoardSheetProps } from './boardProps';

export type { Panel } from './boardProps';

/** A card's Move to…: the other columns, each of which moves the card to its end at once. */
export function BoardSheet({ alert, panel, show, actions, select }: BoardSheetProps) {
  const { session, layout } = actions;
  const { onSurface, surfaceContainer } = useColors();
  // The conflict editor doesn't open over an open sheet.
  useEditingActivity(!!panel);
  const close = () => show(null);
  const card = panel ? session.card(panel.card) : undefined;
  const targets = layout.filter(column => column.id !== card?.columnId);
  return (
    <Sheet isPresented={!!panel} onClose={close} containerColor={surfaceContainer}>
      <Column modifiers={[fillMaxSize()]}>
        <Row verticalAlignment="center" modifiers={[fillMaxWidth(), padding(4, 0, 16, 8)]}>
          <BarButton icon="xmark" label="Cancel" testID="deck-close" onPress={close} />
          <Text color={onSurface} style={{ typography: 'titleLarge' }} modifiers={[spoken({ heading: true }), padding(8, 0, 0, 0)]}>Move to</Text>
        </Row>
        <SheetBody>
          <FormSection>
            {targets.length ? null : <FormRow label="Add another column to move cards." />}
            {panel ? targets.map(({ id, title }) => (
              <FormRow key={id} label={title} testID={'move-to-' + id} accessibilityLabel={'Move to ' + title} onPress={() => {
                session.moveCardToColumnEnd(panel.card, id);
                select(id);
                close();
              }} />
            )) : null}
          </FormSection>
        </SheetBody>
        {panel ? alert : null}
      </Column>
    </Sheet>
  );
}
