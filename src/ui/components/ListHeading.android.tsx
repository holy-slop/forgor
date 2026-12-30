import { Text } from '@expo/ui/jetpack-compose';
import { testID } from '@expo/ui/jetpack-compose/modifiers';
import { useCallback, useState } from 'react';

import { spoken } from '../../../modules/forgor-compose';
import { rowChrome } from '../theme';

/**
 * The list's title: the bar shows it only once the heading row has scrolled up under it. Pass
 * `onFirstRowVisibleChange` to the `ReorderableList` whose first row is the `ListHeading`, and `titleInBar`
 * to the screen's `titleVisible`.
 */
export function useTitleInBar() {
  const [titleInBar, setTitleInBar] = useState(false);
  const onFirstRowVisibleChange = useCallback((visible: boolean) => setTitleInBar(!visible), []);
  return { titleInBar, onFirstRowVisibleChange };
}

/**
 * The list's title as its first row: large, bold, in the list colour, in view when the list opens,
 * scrolling with the content.
 */
export function ListHeading({ title, color }: { title: string; color: string }) {
  return (
    <Text color={color} style={{ typography: 'headlineLarge', fontWeight: 'bold' }}
      modifiers={[testID('list-heading'), spoken({ heading: true }), ...rowChrome(8)]}>
      {title}
    </Text>
  );
}
