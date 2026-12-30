import { Column, FilledTonalButton, Text } from '@expo/ui/jetpack-compose';
import { fillMaxSize, testID } from '@expo/ui/jetpack-compose/modifiers';

import { LoadingState } from '../../../ui/components/States';

/** Shown until the list's on-device settings load; `error` offers Retry. */
export function ListSettingsGate({ error, retry }: { error?: string; retry: () => void }) {
  if (!error) return <LoadingState fill />;
  return (
    <Column horizontalAlignment="center" verticalArrangement="center" modifiers={[fillMaxSize()]}>
      <FilledTonalButton onClick={retry} modifiers={[testID('retry-list-settings')]}>
        <Text>Retry loading list settings</Text>
      </FilledTonalButton>
    </Column>
  );
}
