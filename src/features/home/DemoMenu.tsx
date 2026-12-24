import { Button, Menu } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import type { DemoFaults } from '../../data/demo';

/** Hide a List waits this long: time to open the list and start typing (the menu is on Home). */
export const HIDE_LIST_DELAY_MS = 10_000;

/**
 * Home's Demo submenu (demo mode only, docs/development.md, "Demo menu"): go offline and back,
 * simulate edits made on another device, fail the next move between lists, hide a list. Each
 * conflict kind and recovery can be produced on the phone without an account.
 */
export function DemoMenu({ faults }: { faults: DemoFaults }) {
  const online = useSyncExternalStore(faults.subscribe, () => faults.online);
  const network = online ? 'Go Offline' : 'Go Online';
  async function simulate() {
    let summary: string;
    try {
      summary = await faults.simulateCloudEdits();
    } catch {
      Alert.alert('Simulate Cloud Edits', 'The cloud edits could not be made.');
      return;
    }
    Alert.alert('Simulate Cloud Edits', faults.online ? summary : `${summary} Go online to see them arrive.`);
  }
  function failMove() {
    faults.failNextMove();
    Alert.alert('Fail Next Move', 'The next move to another list fails once. Retry Move then finishes it.');
  }
  function hideList() {
    const name = faults.hideListLater(HIDE_LIST_DELAY_MS);
    if (name === undefined) return;
    Alert.alert('Hide a List', `“${name}” is hidden in ${HIDE_LIST_DELAY_MS / 1000} seconds: open it and start ` +
      'typing to see it become unavailable. Pull to refresh on Home brings it back.');
  }
  return (
    <Menu label="Demo" systemImage="wand.and.stars" testID="demo-menu" modifiers={[accessibilityLabel('Demo')]}>
      <Button label={network} systemImage={online ? 'wifi.slash' : 'wifi'} testID="demo-network"
        modifiers={[accessibilityLabel(network)]} onPress={() => faults.setOnline(!online)} />
      <Button label="Simulate Cloud Edits" systemImage="icloud" testID="demo-cloud-edits"
        modifiers={[accessibilityLabel('Simulate Cloud Edits')]} onPress={() => void simulate()} />
      <Button label="Fail Next Move" systemImage="arrow.right.circle" testID="demo-fail-move"
        modifiers={[accessibilityLabel('Fail Next Move')]} onPress={failMove} />
      <Button label="Hide a List" systemImage="eye.slash" testID="demo-hide-list"
        modifiers={[accessibilityLabel('Hide a List')]} onPress={hideList} />
    </Menu>
  );
}
