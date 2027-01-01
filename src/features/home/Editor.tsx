import { Alert, Button, HStack, Image, Section, Spacer, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, foregroundStyle, frame } from '@expo/ui/swift-ui/modifiers';
import { useState, type ReactNode } from 'react';

import { Badge } from '../../ui/components/Badge';
import { ContainerLocation, LocationSection } from '../../ui/details/LocationRow';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { DEFAULT_LIST_COLOR, rowChrome, rowHitShape } from '../../ui/theme';
import { deleteLabel, deleteMessage, useHomeEditor, type HomeEditorProps } from './useHomeEditor';

export function ConfirmDelete({ kind, visible, setVisible, confirm, children }: {
  kind: string; visible: boolean; setVisible: (value: boolean) => void; confirm: () => void; children: ReactNode;
}) {
  return (
    <Alert title={`Delete ${kind}?`} isPresented={visible} onIsPresentedChange={setVisible}>
      <Alert.Trigger>{children}</Alert.Trigger>
      <Alert.Message>
        <Text>{deleteMessage(kind)}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button label="Cancel" role="cancel" testID="cancel-delete" onPress={() => setVisible(false)}
          modifiers={[accessibilityLabel('Cancel deletion')]} />
        <Button label={`Delete ${kind}`} role="destructive" testID="confirm-delete" onPress={confirm}
          modifiers={[accessibilityLabel(`Delete ${kind}`)]} />
      </Alert.Actions>
    </Alert>
  );
}

/**
 * The settings of a list, group, board or smart list (and the New … pages) on the shared
 * `SettingsSheet`: name and colour, the icon for lists and smart lists, a group's member lists,
 * a smart list's filters, the Location of a list or a new board (while a backend that has the part is
 * connected), and Delete List or Delete Group as the destructive row.
 */
export function HomeEditor({ editor, lists, close, save, remove, blocked, waiting = false, error, smart }: HomeEditorProps) {
  const { kind, item } = editor;
  const { noun, creating, initial, icon, color, listIds, submit, toggleMember, newLocation } = useHomeEditor({ editor, smart, save, close });
  const [confirm, setConfirm] = useState(false);
  return (
    <SettingsSheet title={creating ? 'New ' + noun : noun + ' Settings'} name={initial ?? ''} color={color} icon={icon}
      badge={kind === 'Group' ? 'folder.fill' : 'rectangle.stack.fill'} placeholder={noun + ' Name'} autoFocus={creating}
      disabled={blocked || waiting} cancelDisabled={waiting} error={error || undefined} onCancel={close}
      onSave={submit}>
      {smart?.filters ? <Section>{smart.filters}</Section> : null}
      {kind === 'Group' && !smart ? (
        <Section title="Lists">
          {lists.map((list, i) => {
            const checked = listIds.includes(list.id);
            return (
              <Button key={list.id} testID={'include-' + i}
                modifiers={[...rowChrome(10), buttonStyle('plain'), accessibilityLabel((checked ? 'Exclude ' : 'Include ') + list.name)]}
                onPress={() => toggleMember(list.id)}>
                <HStack modifiers={[rowHitShape()]}>
                  <Badge icon={list.icon || 'list.bullet'} color={list.color} />
                  <Text>{list.name}</Text>
                  <Spacer />
                  <Image systemName={checked ? 'checkmark.circle.fill' : 'circle'} color={DEFAULT_LIST_COLOR} />
                </HStack>
              </Button>
            );
          })}
        </Section>
      ) : null}
      {kind === 'List' && item && !smart ? <ContainerLocation kind="list" id={item.id} name={item.name} /> : null}
      {newLocation ? <LocationSection {...newLocation} /> : null}
      {remove && item && kind !== 'Board' ? (
        <Section>
          <ConfirmDelete kind={kind} visible={confirm} setVisible={setConfirm} confirm={remove}>
            <Button role="destructive" testID="settings-delete" onPress={() => setConfirm(true)}
              modifiers={[...rowChrome(10), buttonStyle('plain'), foregroundStyle('red'), accessibilityLabel(deleteLabel(kind, waiting))]}>
              <Text modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
                {deleteLabel(kind, waiting)}
              </Text>
            </Button>
          </ConfirmDelete>
        </Section>
      ) : null}
    </SettingsSheet>
  );
}
