import { Alert, Button, Section, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';

import { DEVICE_NAME } from '../../data/deviceName';
import { PickerRow } from './PickerRow';
import { optionId, useContainerLocation, useLocationRow, type LocationRowProps } from './useLocation';

/**
 * Where a list or board lives, as a `PickerRow` (Location): On This iPhone or the connected
 * backend. A change applies at once (not on Done). Moving a synced one to the device asks first,
 * because the backend's copy goes for every device: "Move to This iPhone?".
 * For a list or board being created (`isNew`) it only changes the page's draft.
 */
export function LocationRow({ value, options, onChange, check, isNew, testID, name }: LocationRowProps) {
  const { asking, setAsking, onDevice, choose, confirm, label, title, question, refused } =
    useLocationRow({ value, options, onChange, check, isNew, name });
  return (
    <Alert title={title} isPresented={asking} onIsPresentedChange={setAsking}>
      <Alert.Trigger>
        <PickerRow label="Location" value={label} icon={onDevice ? 'iphone' : 'icloud.fill'}
          color={onDevice ? '#8E8E93' : '#007AFF'} testID={testID}>
          {options.map((o) => (
            <Button key={o.id ?? 'device'} testID={optionId(o.id)} label={o.label}
              systemImage={o.id === value ? 'checkmark' : undefined}
              modifiers={[accessibilityLabel(o.label)]} onPress={() => choose(o.id)} />
          ))}
        </PickerRow>
      </Alert.Trigger>
      <Alert.Message>
        <Text>{question}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button label={refused ? 'OK' : 'Cancel'} role="cancel" testID="location-cancel" onPress={() => setAsking(false)}
          modifiers={[accessibilityLabel(refused ? 'OK' : 'Cancel')]} />
        {refused ? null : <Button label={`Move to This ${DEVICE_NAME}`} role="destructive" testID="location-confirm" onPress={confirm}
          modifiers={[accessibilityLabel(`Move to This ${DEVICE_NAME}`)]} />}
      </Alert.Actions>
    </Alert>
  );
}

/** The Location row in a settings page's own section. */
export function LocationSection(props: Omit<LocationRowProps, 'testID'>) {
  return (
    <Section>
      <LocationRow {...props} testID="location-row" />
    </Section>
  );
}

/**
 * The Location row of a list's or board's settings, in its own section, from the provided
 * workspace: only while a backend that has the part is connected (`Workspace.locations`). A list
 * or board on its way to the device already shows On This iPhone.
 */
export function ContainerLocation({ kind, id, name }: { kind: 'list' | 'board'; id: string; name: string }) {
  const location = useContainerLocation(kind, id);
  if (!location) return null;
  return <LocationSection {...location} name={name} />;
}
