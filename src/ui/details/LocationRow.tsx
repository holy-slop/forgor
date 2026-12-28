import { Alert, Button, Section, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { useContext, useState, useSyncExternalStore } from 'react';

import { DEVICE_NAME } from '../../data/deviceName';
import type { Location } from '../../data/workspace';
import { WorkspaceContext } from '../WorkspaceContext';
import { PickerRow } from './PickerRow';

/** The menu item's testID: `location-option-device`, or `location-option-<backend id>`. */
const optionId = (id: string | null) => 'location-option-' + (id ?? 'device');

/**
 * Where a list or board lives, as a `PickerRow` (Location): On This iPhone or the connected
 * backend. A change applies at once (not on Done). Moving a synced one to the device asks first,
 * because the backend's copy goes for every device: "Move to This iPhone?".
 */
export function LocationRow({ value, options, onChange, testID, name }: {
  /** The backend's id, or null for On This iPhone. */
  value: string | null;
  options: readonly Location[];
  onChange(id: string | null): void;
  testID: string;
  /** The list's or board's name, for the question. */
  name: string;
}) {
  const [asking, setAsking] = useState(false);
  // A value no option offers (its backend isn't connected now) shows the device, not the first option.
  const current = options.find((o) => o.id === value) ?? options.find((o) => o.id === null);
  const onDevice = !current || current.id === null;
  const choose = (id: string | null) => {
    if (id === value) return;
    if (id === null) setAsking(true);
    else onChange(id);
  };
  const confirm = () => {
    setAsking(false);
    onChange(null);
  };
  return (
    <Alert title={`Move to This ${DEVICE_NAME}?`} isPresented={asking} onIsPresentedChange={setAsking}>
      <Alert.Trigger>
        <PickerRow label="Location" value={current?.label ?? ''} icon={onDevice ? 'iphone' : 'icloud.fill'}
          color={onDevice ? '#8E8E93' : '#007AFF'} testID={testID}>
          {options.map((o) => (
            <Button key={o.id ?? 'device'} testID={optionId(o.id)} label={o.label}
              systemImage={o.id === value ? 'checkmark' : undefined}
              modifiers={[accessibilityLabel(o.label)]} onPress={() => choose(o.id)} />
          ))}
        </PickerRow>
      </Alert.Trigger>
      <Alert.Message>
        <Text>{`"${name}" will be deleted from ${onDevice ? 'its server' : current.label}, and your other devices will lose it.`}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button label="Cancel" role="cancel" testID="location-cancel" onPress={() => setAsking(false)}
          modifiers={[accessibilityLabel('Cancel')]} />
        <Button label={`Move to This ${DEVICE_NAME}`} role="destructive" testID="location-confirm" onPress={confirm}
          modifiers={[accessibilityLabel(`Move to This ${DEVICE_NAME}`)]} />
      </Alert.Actions>
    </Alert>
  );
}

const NO_STATUS = () => () => undefined;

/**
 * The Location row of a list's or board's settings, in its own section, from the provided
 * workspace: only while a backend that has the part is connected (`Workspace.locations`). A list
 * or board on its way to the device already shows On This iPhone.
 */
export function ContainerLocation({ kind, id, name }: { kind: 'list' | 'board'; id: string; name: string }) {
  const workspace = useContext(WorkspaceContext);
  // Connecting and disconnecting change the status: read the locations again then.
  useSyncExternalStore(workspace?.subscribeStatus ?? NO_STATUS, () => workspace?.status);
  const options = workspace?.locations(kind) ?? [];
  const value = useSyncExternalStore(workspace?.store.subscribe ?? NO_STATUS, () => {
    const row = workspace?.store.getState().tables[kind === 'list' ? 'lists' : 'boards'].get(id);
    // Moved back after its move's delete was sent (`relocating.back`): it shows the backend again.
    return !row?.sync || row.sync.deleted || (row.sync.relocating && !row.sync.relocating.back) ? null : row.sync.backend;
  });
  if (!workspace || options.length < 2) return null;
  return (
    <Section>
      <LocationRow value={value} options={options} name={name} testID="location-row"
        onChange={(to) => workspace.setLocation(kind, id, to)} />
    </Section>
  );
}
