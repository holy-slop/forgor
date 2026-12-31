import { Button, Menu } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';

import { useDemoMenu, type DemoMenuProps } from './useDemoMenu';

/**
 * Home's Demo submenu, while the demo server is connected: go offline and back, fail the next
 * move between lists, add what Forgor doesn't show (an event), hide a list (gone once every list is hidden), so offline edits and
 * recoveries can be tried on the phone without an account (a fresh demo server brings the
 * conflicts). Every item runs `onChange` (a sync pass) after its change.
 */
export function DemoMenu({ faults, onChange }: DemoMenuProps) {
  const { online, network, hideable, changed } = useDemoMenu({ faults, onChange });
  return (
    <Menu label="Demo" systemImage="wand.and.stars" testID="demo-menu" modifiers={[accessibilityLabel('Demo')]}>
      <Button label={network} systemImage={online ? 'wifi.slash' : 'wifi'} testID="demo-offline"
        modifiers={[accessibilityLabel(network)]} onPress={() => {
          faults.setOnline(!online);
          changed();
        }} />
      <Button label="Fail Next Move" systemImage="arrow.right.circle" testID="demo-fail-move"
        modifiers={[accessibilityLabel('Fail Next Move')]} onPress={() => {
          faults.failNextMove();
          changed();
        }} />
      <Button label="Add Unseen Items" systemImage="archivebox" testID="demo-add-unseen"
        modifiers={[accessibilityLabel('Add Unseen Items')]} onPress={() => {
          faults.addUnseen();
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
