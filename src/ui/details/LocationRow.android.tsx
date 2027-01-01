import { DEVICE_NAME } from '../../data/deviceName';
import { Dialog } from '../components/Dialog';
import { FormSection } from '../components/Form';
import { MenuItem } from '../components/Menu';
import { PickerRow } from './PickerRow';
import { optionId, useContainerLocation, useLocationRow, type LocationRowProps } from './useLocation';

/**
 * Where a list or board lives, as a `PickerRow` (Location): On This Device or the connected backend. A
 * change applies at once (not on Done). Moving a synced one to the device asks first, because the
 * backend's copy goes for every device: "Move to This Device?".
 * For a list or board being created (`isNew`) it only changes the page's draft.
 */
export function LocationRow({ value, options, onChange, check, isNew, testID, name }: LocationRowProps) {
  const { asking, setAsking, onDevice, choose, confirm, label, title, question, refused } =
    useLocationRow({ value, options, onChange, check, isNew, name });
  return (
    <>
      <PickerRow label="Location" value={label} icon={onDevice ? 'iphone' : 'icloud.fill'}
        color={onDevice ? '#8E8E93' : '#007AFF'} testID={testID}>
        {options.map(o => (
          <MenuItem key={o.id ?? 'device'} testID={optionId(o.id)} label={o.label} selected={o.id === value} onPress={() => choose(o.id)} />
        ))}
      </PickerRow>
      <Dialog isPresented={asking} title={title} message={question} onDismiss={() => setAsking(false)}
        confirm={refused ? { label: 'OK', testID: 'location-cancel', onPress: () => setAsking(false) } : { label: 'Move', accessibilityLabel: `Move to This ${DEVICE_NAME}`, role: 'destructive', testID: 'location-confirm', onPress: confirm }}
        cancel={refused ? undefined : { label: 'Cancel', testID: 'location-cancel', onPress: () => setAsking(false) }} />
    </>
  );
}

/** The Location row in a settings page's own section. */
export function LocationSection(props: Omit<LocationRowProps, 'testID'>) {
  return (
    <FormSection>
      <LocationRow {...props} testID="location-row" />
    </FormSection>
  );
}

/**
 * The Location row of a list's or board's settings, in its own section, from the provided workspace: only
 * while a backend that has the part is connected (`Workspace.locations`). A list or board on its way to
 * the device already shows On This Device.
 */
export function ContainerLocation({ kind, id, name }: { kind: 'list' | 'board'; id: string; name: string }) {
  const location = useContainerLocation(kind, id);
  if (!location) return null;
  return <LocationSection {...location} name={name} />;
}
