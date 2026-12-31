import { MenuItem, Submenu } from '../../ui/components/Menu';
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
    <Submenu label="Demo" icon="wand.and.stars" testID="demo-menu">
      <MenuItem label={network} icon={online ? 'wifi.slash' : 'wifi'} testID="demo-offline" onPress={() => {
        faults.setOnline(!online);
        changed();
      }} />
      <MenuItem label="Fail Next Move" icon="arrow.right.circle" testID="demo-fail-move" onPress={() => {
        faults.failNextMove();
        changed();
      }} />
      <MenuItem label="Add Unseen Items" icon="archivebox" testID="demo-add-unseen" onPress={() => {
        faults.addUnseen();
        changed();
      }} />
      {/* Nothing left to hide: no empty submenu. */}
      {hideable.length ? (
        <Submenu label="Hide a List" icon="eye.slash" testID="demo-hide-list">
          {hideable.map((list, i) => (
            <MenuItem key={list.id} label={list.name} testID={`demo-hide-list-${i}`} accessibilityLabel={`Hide ${list.name}`} onPress={() => {
              faults.hideList(list.id);
              changed();
            }} />
          ))}
        </Submenu>
      ) : null}
    </Submenu>
  );
}
