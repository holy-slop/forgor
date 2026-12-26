import { Button, Menu } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { useEffect, useReducer } from 'react';
import type { DemoFaults } from '../../data/demo';
import { errorCategory } from '../../data/errorText';

/** What Simulate Cloud Edits says it did (offline, they arrive once online). */
export function cloudEditsText(count: number, online: boolean): string {
  const made = count === 0 ? 'No cloud edits were made.' : count === 1 ? '1 cloud edit was made.' : `${count} cloud edits were made.`;
  return online || count === 0 ? made : `${made} Go online to see them arrive.`;
}

/**
 * Home's Demo submenu, while the demo server is connected: go offline and back, simulate edits
 * made on another device (aimed at the pending changes), fail the next move between lists, hide a
 * list (gone once every list is hidden). Each conflict kind and recovery can be produced on the
 * phone without an account. Every item runs `onChange` (a sync pass) after its change. Simulate
 * Cloud Edits says how many edits it made (`onNotice`); one that failed says so, and is logged by
 * its category only.
 */
export function DemoMenu({ faults, onChange, onNotice, log }: {
  faults: DemoFaults;
  onChange: () => void;
  onNotice?: (message: string) => void;
  /** Categories only. */
  log?: (message: string) => void;
}) {
  // The faults hold the switch and the hidden lists: the menu redraws on any change to them.
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => faults.subscribe(redraw), [faults]);
  const changed = () => {
    redraw();
    onChange();
  };
  const online = faults.online;
  const network = online ? 'Go Offline' : 'Go Online';
  const hideable = faults.lists();
  return (
    <Menu label="Demo" systemImage="wand.and.stars" testID="demo-menu" modifiers={[accessibilityLabel('Demo')]}>
      <Button label={network} systemImage={online ? 'wifi.slash' : 'wifi'} testID="demo-offline"
        modifiers={[accessibilityLabel(network)]} onPress={() => {
          faults.setOnline(!online);
          changed();
        }} />
      <Button label="Simulate Cloud Edits" systemImage="icloud" testID="demo-cloud-edits"
        modifiers={[accessibilityLabel('Simulate Cloud Edits')]}
        onPress={() => void faults.simulateCloudEdits().then(
          (count) => onNotice?.(cloudEditsText(count, faults.online)),
          (error) => {
            log?.(`demo: simulating cloud edits failed: ${errorCategory(error)}`);
            onNotice?.('The cloud edits could not be made.');
          },
        ).then(changed)} />
      <Button label="Fail Next Move" systemImage="arrow.right.circle" testID="demo-fail-move"
        modifiers={[accessibilityLabel('Fail Next Move')]} onPress={() => {
          faults.failNextMove();
          changed();
        }} />
      {/* Nothing left to hide: no empty submenu. */}
      {hideable.length ? (
        <Menu label="Hide a List" systemImage="eye.slash" testID="demo-hide-list" modifiers={[accessibilityLabel('Hide a List')]}>
          {hideable.map((list, i) => (
            <Button key={list.id} label={list.name} testID={`demo-hide-list-${i}`}
              modifiers={[accessibilityLabel(`Hide ${list.name}`)]} onPress={() => {
                faults.hideList(list.id);
                changed();
              }} />
          ))}
        </Menu>
      ) : null}
    </Menu>
  );
}
