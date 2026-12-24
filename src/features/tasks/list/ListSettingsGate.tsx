import { Button, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';

/** Shown until the list's on-device settings load; `error` offers Retry. */
export function ListSettingsGate({ error, retry }: { error?: string; retry: () => void }) {
  return error ? (
    <Button
      testID="retry-list-settings"
      label="Retry loading list settings"
      modifiers={[accessibilityLabel('Retry loading list settings')]}
      onPress={retry}
    />
  ) : (
    <Text>Loading list settings…</Text>
  );
}
