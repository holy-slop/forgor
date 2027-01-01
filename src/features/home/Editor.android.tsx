import { useState } from 'react';

import { Badge } from '../../ui/components/Badge';
import { Dialog } from '../../ui/components/Dialog';
import { FormRow, FormSection } from '../../ui/components/Form';
import { Glyph } from '../../ui/components/Glyph';
import { ContainerLocation, LocationSection } from '../../ui/details/LocationRow';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { DEFAULT_LIST_COLOR } from '../../ui/theme';
import { deleteLabel, deleteMessage, useHomeEditor, type HomeEditorProps } from './useHomeEditor';

/** The question before a deletion. Render it anywhere in the screen or sheet. */
export function ConfirmDelete({ kind, visible, setVisible, confirm }: {
  kind: string; visible: boolean; setVisible: (value: boolean) => void; confirm: () => void;
}) {
  return (
    <Dialog isPresented={visible} title={`Delete ${kind}?`} message={deleteMessage(kind)} onDismiss={() => setVisible(false)}
      confirm={{ label: `Delete ${kind}`, role: 'destructive', testID: 'confirm-delete', onPress: confirm }}
      cancel={{ label: 'Cancel', accessibilityLabel: 'Cancel deletion', testID: 'cancel-delete', onPress: () => setVisible(false) }} />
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
  const {
    noun, creating, initial, icon, color, listIds, submit, toggleMember, membersChanged, newLocation, locationChanged,
  } = useHomeEditor({ editor, smart, save, close });
  const [confirm, setConfirm] = useState(false);
  return (
    <SettingsSheet title={creating ? 'New ' + noun : noun + ' Settings'} name={initial ?? ''} color={color} icon={icon}
      badge={kind === 'Group' ? 'folder.fill' : 'rectangle.stack.fill'} placeholder={noun + ' Name'} autoFocus={creating}
      disabled={blocked || waiting} cancelDisabled={waiting} dirty={membersChanged || locationChanged || !!smart?.dirty} error={error || undefined} onCancel={close} onSave={submit}>
      {smart?.filters ?? null}
      {kind === 'Group' && !smart ? (
        <FormSection title="Lists">
          {lists.map((list, i) => {
            const checked = listIds.includes(list.id);
            return (
              <FormRow key={list.id} testID={'include-' + i} label={list.name} checked={checked} onPress={() => toggleMember(list.id)}
                leading={<Badge icon={list.icon || 'list.bullet'} color={list.color} />}
                trailing={<Glyph name={checked ? 'checkmark.circle.fill' : 'circle'} tint={DEFAULT_LIST_COLOR} />} />
            );
          })}
        </FormSection>
      ) : null}
      {kind === 'List' && item && !smart ? <ContainerLocation kind="list" id={item.id} name={item.name} /> : null}
      {newLocation ? <LocationSection {...newLocation} /> : null}
      {remove && item && kind !== 'Board' ? (
        <FormSection>
          <FormRow label={deleteLabel(kind, waiting)} role="destructive" testID="settings-delete" onPress={() => setConfirm(true)} />
        </FormSection>
      ) : null}
      <ConfirmDelete kind={kind} visible={confirm} setVisible={setConfirm} confirm={() => { setConfirm(false); remove?.(); }} />
    </SettingsSheet>
  );
}
