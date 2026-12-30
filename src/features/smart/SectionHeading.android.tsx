import { Row, Text } from '@expo/ui/jetpack-compose';
import { defaultMinSize, fillMaxWidth, padding, testID, weight } from '@expo/ui/jetpack-compose/modifiers';

import { spoken } from '../../../modules/forgor-compose';
import { BarButton } from '../../ui/components/BarButton';
import { ROW_SIDE_INSET, TOUCH } from '../../ui/theme';

/** The heading of a day, a list or a board in a smart list, with a + to add there. */
export function SectionHeading({ title, color, testID: id, add }: {
  title: string;
  color: string;
  testID: string;
  add?: { testID: string; color: string; onPress(): void };
}) {
  return (
    // The + is as wide as a touch target; its symbol ends where the rows' last ones do.
    <Row verticalAlignment="center" modifiers={[fillMaxWidth(), padding(ROW_SIDE_INSET, 8, add ? 4 : ROW_SIDE_INSET, 0), defaultMinSize({ minHeight: TOUCH })]}>
      <Text color={color} style={{ typography: 'titleLarge', fontWeight: 'bold' }} modifiers={[testID(id), spoken({ heading: true }), weight(1)]}>
        {title}
      </Text>
      {add ? <BarButton icon="plus" tint={add.color} label={'Add reminder to ' + title} testID={add.testID} onPress={add.onPress} /> : null}
    </Row>
  );
}
