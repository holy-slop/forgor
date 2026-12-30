import { Alert, Button, Section, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, foregroundStyle, frame } from '@expo/ui/swift-ui/modifiers';

import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { rowChrome, rowHitShape } from '../../ui/theme';
import { useTagSettings, type TagSettingsProps } from './useTagSettings';

/**
 * Tag Settings, on the shared `SettingsSheet` like List Settings: Cancel, "Tag Settings"
 * and Done over the tag badge and the centred name. Done with a new name (`tag-rename`) and Delete
 * Tag (`tag-delete`) ask first, naming what changes (`scope`); the rename or deletion then applies
 * in every writable list and on every board (`onRename`, `onDelete`). The new name is cleaned like
 * the tag field (`tagRenameTarget`: no '#', no commas, words joined): Done is off when nothing is
 * left, and just closes when the name is unchanged once cleaned. A name another tag has merges the
 * two, which the note says. Put it in a `BottomSheet`.
 */
export function TagSettings({ tag, scope, color, others, onRename, onDelete, onClose }: TagSettingsProps) {
  const { setName, confirm, setConfirm, confirmed, action, saveDisabled, question, note, submit } = useTagSettings({
    tag, scope, others, onRename, onDelete, onClose,
  });
  const footer = (
    <Alert title={question} isPresented={!!confirm}
      onIsPresentedChange={shown => { if (!shown) setConfirm(undefined); }}>
      <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
      <Alert.Actions>
        <Button label="Cancel" role="cancel" testID="tag-confirm-cancel" onPress={() => setConfirm(undefined)}
          modifiers={[accessibilityLabel('Cancel')]} />
        <Button label={action} role={confirm?.kind === 'delete' ? 'destructive' : undefined} testID="tag-confirm"
          onPress={confirmed} modifiers={[accessibilityLabel(action + ' Tag')]} />
      </Alert.Actions>
    </Alert>
  );
  return (
    <SettingsSheet title="Tag Settings" name={tag} badge="tag.fill" badgeColor={color} placeholder="Tag Name"
      saveDisabled={saveDisabled} footer={footer} onCancel={onClose}
      note={note}
      onChange={draft => setName(draft.name)}
      testIDs={{ name: 'tag-name', save: 'tag-rename', cancel: 'tag-cancel' }}
      onSave={draft => submit(draft.name)}>
      <Section>
        <Button role="destructive" testID="tag-delete" onPress={() => setConfirm({ kind: 'delete' })}
          modifiers={[...rowChrome(10), buttonStyle('plain'), foregroundStyle('red'), accessibilityLabel('Delete Tag')]}>
          <Text modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>Delete Tag</Text>
        </Button>
      </Section>
    </SettingsSheet>
  );
}
