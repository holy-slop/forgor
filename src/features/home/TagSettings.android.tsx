import { Dialog } from '../../ui/components/Dialog';
import { FormRow, FormSection } from '../../ui/components/Form';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { useTagSettings, type TagSettingsProps } from './useTagSettings';

/**
 * Tag Settings, on the shared `SettingsSheet` like List Settings: Cancel, "Tag Settings"
 * and Done over the tag badge and the centred name. Done with a new name (`tag-rename`) and Delete
 * Tag (`tag-delete`) ask first, naming what changes (`scope`); the rename or deletion then applies
 * in every writable list and on every board (`onRename`, `onDelete`). The new name is cleaned like
 * the tag field (`tagRenameTarget`: no '#', no commas, words joined): Done is off when nothing is
 * left, and just closes when the name is unchanged once cleaned. A name another tag has merges the
 * two, which the note says. Put it in a `Sheet`.
 */
export function TagSettings({ tag, scope, color, others, onRename, onDelete, onClose }: TagSettingsProps) {
  const { setName, confirm, setConfirm, confirmed, action, saveDisabled, question, note, submit } = useTagSettings({
    tag, scope, others, onRename, onDelete, onClose,
  });
  const cancel = () => setConfirm(undefined);
  return (
    <SettingsSheet title="Tag Settings" name={tag} badge="tag.fill" badgeColor={color} placeholder="Tag Name"
      saveDisabled={saveDisabled} onCancel={onClose} note={note} onChange={draft => setName(draft.name)}
      testIDs={{ name: 'tag-name', save: 'tag-rename', cancel: 'tag-cancel' }} onSave={draft => submit(draft.name)}
      footer={
        <Dialog isPresented={!!confirm} title={action + ' Tag?'} message={question} onDismiss={cancel}
          confirm={{
            label: action, accessibilityLabel: action + ' Tag', role: confirm?.kind === 'delete' ? 'destructive' : undefined,
            testID: 'tag-confirm', onPress: confirmed,
          }}
          cancel={{ label: 'Cancel', testID: 'tag-confirm-cancel', onPress: cancel }} />
      }>
      <FormSection>
        <FormRow label="Delete Tag" role="destructive" testID="tag-delete" onPress={() => setConfirm({ kind: 'delete' })} />
      </FormSection>
    </SettingsSheet>
  );
}
