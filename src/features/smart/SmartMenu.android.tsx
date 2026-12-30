import { BarButton } from '../../ui/components/BarButton';
import { CLEAR_AGES } from '../../ui/components/confirm';
import { Menu, MenuDivider, MenuItem, Submenu } from '../../ui/components/Menu';
import { alsoTags, type SmartMenuProps } from './smartProps';

/** The ⋮ menu of a smart result screen: refresh, edit titles, tag matching, Show Completed, Clear and the Smart List's own commands. */
export function SmartMenu({
  locked, inline, show, tags, tagKey, kind: { tag, all, completed }, hasDefinition, tagChoices,
  refresh, run, setInline, setShow, setTags, setConfirm, edit,
}: SmartMenuProps) {
  const also = tag ? alsoTags({ tags, tagChoices, tagKey }) : [];
  return (
    <Menu trigger={open => <BarButton icon="ellipsis" label="More" testID="more-menu" enabled={!locked} onPress={open} />}>
      <MenuItem label="Refresh" testID="smart-refresh" icon="arrow.clockwise" onPress={refresh} />
      <MenuItem label={inline ? 'Done' : 'Edit Titles'} testID="smart-edit-titles" icon={inline ? 'checkmark' : 'pencil'}
        onPress={() => void run(async () => setInline(!inline))} />
      {also.length ? <MenuDivider /> : null}
      {also.map((t, i) => {
        const selected = tags.includes(t);
        return (
          <MenuItem key={t} label={'#' + t} testID={'also-tag-' + i} icon="tag.fill" selected={selected}
            accessibilityLabel={(selected ? 'Remove tag ' : 'Also match tag ') + t}
            onPress={() => void run(async () => setTags(selected ? tags.filter(v => v !== t) : [...tags, t]))} />
        );
      })}
      {all ? (
        <MenuItem label="Show Completed" testID="smart-show" icon="checkmark.circle" selected={show}
          onPress={() => void run(async () => setShow(!show))} />
      ) : null}
      {completed ? (
        <Submenu label="Clear…" testID="clear-completed" accessibilityLabel="Clear completed reminders" icon="trash">
          {CLEAR_AGES.map(({ label, months }, i) => (
            <MenuItem key={label} label={label} testID={'clear-' + i} role="destructive" onPress={() => void run(async () => setConfirm(months))} />
          ))}
        </Submenu>
      ) : null}
      {hasDefinition ? <MenuDivider /> : null}
      {hasDefinition ? <MenuItem label="Edit Smart List" testID="smart-edit" icon="gearshape" onPress={() => void run(async () => edit())} /> : null}
      {hasDefinition ? (
        <MenuItem label="Delete Smart List" testID="smart-delete" icon="trash" role="destructive"
          onPress={() => void run(async () => setConfirm('delete'))} />
      ) : null}
    </Menu>
  );
}
