import { Alert, Button, Section, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, foregroundStyle, frame } from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import { tagKey } from '../../model';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { rowChrome, rowHitShape } from '../../ui/theme';
import { tagConfirmText, type TagScope } from './tagEdit';

type Confirm = { kind: 'rename'; to: string } | { kind: 'delete' };

/**
 * Tag Settings (spec 7), on the shared `SettingsSheet` like List Settings: Cancel, "Tag Settings"
 * and Done over the tag badge and the centred name. Done with a new name (`tag-rename`) and Delete
 * Tag (`tag-delete`) ask first, naming what changes (`scope`); the rename or deletion then applies
 * in every writable list and on every board (`onRename`, `onDelete`). Done with the name unchanged
 * just closes. A name another tag has merges the two, which the note says. Put it in a
 * `BottomSheet`.
 */
export function TagSettings({ tag, scope, color, others = [], disabled = false, onRename, onDelete, onClose }: {
  tag: string;
  scope: TagScope;
  /** The tag's colour (badge and name). */
  color?: string;
  /** The other tags' names, to tell a merge. */
  others?: readonly string[];
  disabled?: boolean;
  onRename(to: string): void;
  onDelete(): void;
  onClose(): void;
}) {
  const [name, setName] = useState(tag);
  const [confirm, setConfirm] = useState<Confirm>();
  const key = tagKey(name);
  const merge = key !== tagKey(tag) ? others.find(o => tagKey(o) === key) : undefined;
  const confirmed = () => {
    const current = confirm;
    setConfirm(undefined);
    if (current?.kind === 'rename') onRename(current.to);
    else if (current) onDelete();
  };
  const action = confirm?.kind === 'rename' ? 'Rename' : 'Delete';
  const footer = (
    <Alert title={confirm ? tagConfirmText(confirm.kind, tag, scope) : ''} isPresented={!!confirm}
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
      disabled={disabled} footer={footer} onCancel={onClose}
      note={merge ? `‘${merge}’ already exists. The two tags will be merged.` : undefined}
      onChange={draft => setName(draft.name)}
      testIDs={{ name: 'tag-name', save: 'tag-rename', cancel: 'tag-cancel' }}
      onSave={draft => {
        if (draft.name === tag.trim()) onClose();
        else setConfirm({ kind: 'rename', to: draft.name });
      }}>
      <Section>
        <Button role="destructive" testID="tag-delete" onPress={() => setConfirm({ kind: 'delete' })}
          modifiers={[...rowChrome(10), buttonStyle('plain'), foregroundStyle('red'), accessibilityLabel('Delete Tag')]}>
          <Text modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>Delete Tag</Text>
        </Button>
      </Section>
    </SettingsSheet>
  );
}
