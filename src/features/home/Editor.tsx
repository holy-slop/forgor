import { Alert, Button, HStack, Image, Section, Spacer, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, foregroundStyle, frame } from '@expo/ui/swift-ui/modifiers';
import { useState, type ReactNode } from 'react';

import type { TaskList } from '../../model';
import { Badge } from '../../ui/components/Badge';
import { ContainerLocation } from '../../ui/details/LocationRow';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { sameColor } from '../../model/color';
import { DEFAULT_LIST_COLOR, rowChrome, rowHitShape } from '../../ui/theme';
import type { Draft, Editor } from './useHome';

function unchanged(opened: NonNullable<Draft['initial']>, draft: Draft, members: readonly string[]) {
  return draft.name === opened.name && sameColor(draft.color, opened.color) && (draft.icon || '') === (opened.icon || '')
    && draft.listIds.length === members.length && draft.listIds.every(listId => members.includes(listId));
}

export function ConfirmDelete({ kind, visible, setVisible, confirm, children }: {
  kind: string; visible: boolean; setVisible: (value: boolean) => void; confirm: () => void; children: ReactNode;
}) {
  return (
    <Alert title={`Delete ${kind}?`} isPresented={visible} onIsPresentedChange={setVisible}>
      <Alert.Trigger>{children}</Alert.Trigger>
      <Alert.Message>
        <Text>{kind === 'List' ? 'All reminders in this list will be deleted.' : 'The lists and their reminders will stay.'}</Text>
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
 * a smart list's filters, a list's Location (while a lists backend is connected), and Delete List
 * or Delete Group as the destructive row.
 */
export function HomeEditor({ editor, lists, close, save, remove, blocked, error, smart }: {
  smart?: { name?: string; icon?: string; color?: string; filters: ReactNode };
  editor: Editor; lists: readonly TaskList[]; close: () => void;
  /** `blocked`: a save is running (the smart list editor). */
  save: (draft: Draft) => void; remove?: () => void; blocked: boolean; error: string;
}) {
  const { kind, item } = editor;
  const initial = smart ? smart.name : kind === 'List' ? item?.name : kind === 'Group' ? item?.name : item?.title;
  const icon = smart ? smart.icon ?? 'list.bullet' : kind === 'List' ? item?.icon || 'list.bullet' : undefined;
  const initialColor = smart ? smart.color : kind === 'Group' ? undefined : item?.color;
  const color = kind === 'Group' && !smart ? undefined
    : initialColor ? '#' + initialColor.replace(/^#/, '') : DEFAULT_LIST_COLOR;
  const [listIds, setListIds] = useState(kind === 'Group' ? item?.listIds ?? [] : []);
  const [confirm, setConfirm] = useState(false);
  const noun = smart ? 'Smart List' : kind;
  const creating = !item && smart?.name === undefined;
  // What an existing list, group or board opened with, as the sheet shows it (a colourless list
  // shows the default colour). Smart lists save their filters on their own.
  const opened = item && !smart
    ? { name: (initial ?? '').trim(), color: color || DEFAULT_LIST_COLOR, icon: icon || '' } : undefined;
  return (
    <SettingsSheet title={creating ? 'New ' + noun : noun + ' Settings'} name={initial ?? ''} color={color} icon={icon}
      badge={kind === 'Group' ? 'folder.fill' : 'rectangle.stack.fill'} placeholder={noun + ' Name'} autoFocus={creating}
      disabled={blocked} error={error || undefined} onCancel={close}
      onSave={draft => {
        const next = { ...draft, color: draft.color || DEFAULT_LIST_COLOR, listIds };
        if (!opened) return save(next);
        // Byte-for-byte rule: an untouched sheet writes nothing, a changed one only its changes.
        if (unchanged(opened, next, item && kind === 'Group' ? item.listIds : [])) close();
        else save({ ...next, initial: opened });
      }}>
      {smart?.filters ? <Section>{smart.filters}</Section> : null}
      {kind === 'Group' && !smart ? (
        <Section title="Lists">
          {lists.map((list, i) => {
            const checked = listIds.includes(list.id);
            return (
              <Button key={list.id} testID={'include-' + i}
                modifiers={[...rowChrome(10), buttonStyle('plain'), accessibilityLabel((checked ? 'Exclude ' : 'Include ') + list.name)]}
                onPress={() => setListIds(checked ? listIds.filter(id => id !== list.id) : [...listIds, list.id])}>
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
      {remove && item && kind !== 'Board' ? (
        <Section>
          <ConfirmDelete kind={kind} visible={confirm} setVisible={setConfirm} confirm={remove}>
            <Button role="destructive" testID="settings-delete" onPress={() => setConfirm(true)}
              modifiers={[...rowChrome(10), buttonStyle('plain'), foregroundStyle('red'), accessibilityLabel('Delete ' + kind)]}>
              <Text modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
                {'Delete ' + kind}
              </Text>
            </Button>
          </ConfirmDelete>
        </Section>
      ) : null}
    </SettingsSheet>
  );
}
