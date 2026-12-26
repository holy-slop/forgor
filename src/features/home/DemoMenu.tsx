import { Button, Menu } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { useReducer } from 'react';
import type { DemoFaults } from '../../data/demo';

/** The demo server's network switch (the faults object holds it). */
function setOnline(faults: DemoFaults, online: boolean): void {
  faults.online = online;
}

/**
 * Home's Demo submenu, while the demo server is connected: go offline and back, simulate edits
 * made on another device (aimed at the pending changes), fail the next move between lists, hide a
 * list. Each conflict kind and recovery can be produced on the phone without an account. Every
 * item runs `onChange` (a sync pass) after its change.
 */
export function DemoMenu({ faults, onChange }: { faults: DemoFaults; onChange: () => void }) {
  // The faults hold the switch's state: the menu redraws itself after changing it.
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const changed = () => {
    redraw();
    onChange();
  };
  const online = faults.online;
  const network = online ? 'Go Offline' : 'Go Online';
  return (
    <Menu label="Demo" systemImage="wand.and.stars" testID="demo-menu" modifiers={[accessibilityLabel('Demo')]}>
      <Button label={network} systemImage={online ? 'wifi.slash' : 'wifi'} testID="demo-offline"
        modifiers={[accessibilityLabel(network)]} onPress={() => {
          setOnline(faults, !online);
          changed();
        }} />
      <Button label="Simulate Cloud Edits" systemImage="icloud" testID="demo-cloud-edits"
        modifiers={[accessibilityLabel('Simulate Cloud Edits')]}
        onPress={() => void faults.simulateCloudEdits().catch(() => 0).then(changed)} />
      <Button label="Fail Next Move" systemImage="arrow.right.circle" testID="demo-fail-move"
        modifiers={[accessibilityLabel('Fail Next Move')]} onPress={() => {
          faults.failNextMove();
          changed();
        }} />
      <Menu label="Hide a List" systemImage="eye.slash" testID="demo-hide-list" modifiers={[accessibilityLabel('Hide a List')]}>
        {faults.lists().map((list, i) => (
          <Button key={list.id} label={list.name} testID={`demo-hide-list-${i}`}
            modifiers={[accessibilityLabel(`Hide ${list.name}`)]} onPress={() => {
              faults.hideList(list.id);
              changed();
            }} />
        ))}
      </Menu>
    </Menu>
  );
}
