import { Alert, Button, HStack, Image, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, foregroundStyle, frame, padding } from '@expo/ui/swift-ui/modifiers';
import { useState, type ReactNode } from 'react';

import type { TaskListInfo } from '../../data/caldav';
import { Badge } from '../../ui/components/Badge';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { sameColor } from '../../model/color';
import { DEFAULT_LIST_COLOR, rowChrome, rowHitShape } from '../../ui/theme';
import type { Draft, Editor } from './useHome';

function unchanged(opened: NonNullable<Draft['initial']>, draft: Draft, members: readonly string[]) {
  return draft.name === opened.name && sameColor(draft.color, opened.color) && (draft.icon || '') === (opened.icon || '')
    && draft.listUrls.length === members.length && draft.listUrls.every(url => members.includes(url));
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
 * a smart list's filters, and Delete List or Delete Group as the destructive row.
 */
export function HomeEditor({ editor, lists, close, save, remove, blocked, retryCleanup, error, smart }: {
  smart?: { name?: string; icon?: string; color?: string; filters: ReactNode };
  editor: Editor; lists: readonly TaskListInfo[]; close: () => void;
  save: (draft: Draft) => void; remove?: () => void; blocked: boolean; retryCleanup: boolean; error: string;
}) {
  const { kind, item } = editor;
  const initial = smart ? smart.name : kind === 'List' ? item?.displayName : kind === 'Group' ? item?.name : item?.title;
  const icon = smart ? smart.icon ?? 'list.bullet' : kind === 'List' ? item?.icon || 'list.bullet' : undefined;
  const initialColor = smart ? smart.color : kind === 'Group' ? undefined : item?.color;
  const color = kind === 'Group' && !smart ? undefined
    : initialColor ? '#' + initialColor.replace(/^#/, '') : DEFAULT_LIST_COLOR;
  const [listUrls, setUrls] = useState(kind === 'Group' ? item?.listUrls ?? [] : []);
  const [confirm, setConfirm] = useState(false);
  if (retryCleanup) {
    return (
      <VStack spacing={16} modifiers={[padding({ all: 16 })]}>
        <Text>The list was deleted. Local settings still need to be removed.</Text>
        <Button label="Retry" testID="retry-list-cleanup" onPress={remove}
          modifiers={[buttonStyle('borderless'), accessibilityLabel('Retry removing local list settings')]} />
        <Button label="Close" testID="close-list-cleanup" onPress={close}
          modifiers={[buttonStyle('borderless'), accessibilityLabel('Close')]} />
      </VStack>
    );
  }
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
        const next = { ...draft, color: draft.color || DEFAULT_LIST_COLOR, listUrls };
        if (!opened) return save(next);
        // Byte-for-byte rule: an untouched sheet writes nothing, a changed one only its changes.
        if (unchanged(opened, next, item && kind === 'Group' ? item.listUrls : [])) close();
        else save({ ...next, initial: opened });
      }}>
      {smart?.filters ? <Section>{smart.filters}</Section> : null}
      {kind === 'Group' && !smart ? (
        <Section title="Lists">
          {lists.map((list, i) => {
            const checked = listUrls.includes(list.url);
            return (
              <Button key={list.url} testID={'include-' + i}
                modifiers={[...rowChrome(10), buttonStyle('plain'), accessibilityLabel((checked ? 'Exclude ' : 'Include ') + list.displayName)]}
                onPress={() => setUrls(checked ? listUrls.filter(u => u !== list.url) : [...listUrls, list.url])}>
                <HStack modifiers={[rowHitShape()]}>
                  <Badge icon={list.icon || 'list.bullet'} color={list.color} />
                  <Text>{list.displayName}</Text>
                  <Spacer />
                  <Image systemName={checked ? 'checkmark.circle.fill' : 'circle'} color={DEFAULT_LIST_COLOR} />
                </HStack>
              </Button>
            );
          })}
        </Section>
      ) : null}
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
