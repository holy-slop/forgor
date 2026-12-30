import { Button, Menu, Toggle } from '@expo/ui/swift-ui';
import { accessibilityLabel, disabled } from '@expo/ui/swift-ui/modifiers';
import { CLEAR_AGES } from '../../ui/components/confirm';
import { alsoTags, type SmartMenuProps } from './smartProps';

/** The More menu of a smart result screen: refresh, edit titles, tag matching, Show Completed, Clear and the Smart List's own commands. */
export function SmartMenu({
  locked, inline, show, tags, tagKey, kind, hasDefinition, tagChoices,
  refresh, run, setInline, setShow, setTags, setConfirm, edit,
}: SmartMenuProps) {
  const { tag, all, completed } = kind;
  return (
    <Menu
      label="More"
      systemImage="ellipsis"
      testID="more-menu"
      modifiers={[accessibilityLabel('More'), disabled(locked)]}
    >
      <Button
        label="Refresh"
        systemImage="arrow.clockwise"
        testID="smart-refresh"
        modifiers={[accessibilityLabel('Refresh')]}
        onPress={refresh}
      />
      <Button
        label={inline ? 'Done' : 'Edit Titles'}
        testID="smart-edit-titles"
        modifiers={[accessibilityLabel(inline ? 'Done' : 'Edit Titles')]}
        onPress={() => void run(async () => setInline(!inline))}
      />
      {tag
        ? alsoTags({ tags, tagChoices, tagKey }).map((t, i) => {
              const selected = tags.includes(t);
              return (
                <Button
                  key={t}
                  testID={'also-tag-' + i}
                  label={(selected ? '✓ ' : '') + '#' + t}
                  modifiers={[accessibilityLabel((selected ? 'Remove tag ' : 'Also match tag ') + t)]}
                  onPress={() =>
                    void run(async () => setTags(selected ? tags.filter((v) => v !== t) : [...tags, t]))
                  }
                />
              );
            })
        : null}
      {all ? (
        <Toggle
          label="Show Completed"
          testID="smart-show"
          isOn={show}
          onIsOnChange={(value) => void run(async () => setShow(value))}
        />
      ) : null}
      {completed ? (
        <Menu
          label="Clear…"
          systemImage="trash"
          testID="clear-completed"
          modifiers={[accessibilityLabel('Clear completed reminders')]}
        >
          {CLEAR_AGES.map(({ label, months }, i) => (
            <Button
              key={label}
              label={label}
              role="destructive"
              testID={'clear-' + i}
              modifiers={[accessibilityLabel(label)]}
              onPress={() => void run(async () => setConfirm(months))}
            />
          ))}
        </Menu>
      ) : null}
      {hasDefinition ? (
        <Button
          label="Edit Smart List"
          testID="smart-edit"
          modifiers={[accessibilityLabel('Edit Smart List')]}
          onPress={() => void run(async () => edit())}
        />
      ) : null}
      {hasDefinition ? (
        <Button
          label="Delete Smart List"
          role="destructive"
          testID="smart-delete"
          modifiers={[accessibilityLabel('Delete Smart List')]}
          onPress={() => void run(async () => setConfirm('delete'))}
        />
      ) : null}
    </Menu>
  );
}
