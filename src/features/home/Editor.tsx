import { Alert, Button, ColorPicker, HStack, Image, List, Spacer, Text, TextField, VStack, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, background, buttonStyle, disabled, font, foregroundStyle, frame, padding, shapes,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { useState, type ComponentProps, type ReactNode } from 'react';

import type { TaskListInfo } from '../../data/caldav';
import { DEFAULT_LIST_COLOR, rowChrome, rowHitShape } from '../../ui/theme';
import type { Draft, Editor } from './useHome';

type Icon = NonNullable<ComponentProps<typeof Image>['systemName']>;
const icons: Icon[] = [
  'list.bullet', 'bookmark.fill', 'mappin', 'gift.fill', 'birthday.cake.fill',
  'graduationcap.fill', 'backpack.fill', 'pencil', 'doc.fill', 'book.fill',
  'cart.fill', 'basket.fill', 'fork.knife', 'cup.and.saucer.fill', 'wineglass.fill',
  'house.fill', 'building.2.fill', 'briefcase.fill', 'hammer.fill', 'wrench.fill',
  'airplane', 'car.fill', 'bicycle', 'figure.walk', 'heart.fill',
  'pawprint.fill', 'leaf.fill', 'music.note', 'gamecontroller.fill', 'star.fill',
];
const palette = [
  ['Red', '#FF3B30'], ['Orange', '#FF9500'], ['Yellow', '#FFCC00'], ['Green', '#34C759'],
  ['Mint', '#00C7BE'], ['Blue', '#007AFF'], ['Indigo', '#5856D6'], ['Pink', '#FF2D55'],
  ['Purple', '#AF52DE'], ['Brown', '#A2845E'], ['Gray', '#8E8E93'], ['Rose', '#D6A9A1'],
];

export function Badge({ icon, color = DEFAULT_LIST_COLOR, size = 40, glyphSize = 25 }: {
  icon: string; color?: string; size?: number; glyphSize?: number;
}) {
  return <Image systemName={icon as Icon} color="#FFFFFF" size={glyphSize}
    modifiers={[accessibilityHidden(), frame({ width: size, height: size }), background(color, shapes.circle())]} />;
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

export function HomeEditor({ editor, lists, close, save, remove, blocked, retryCleanup, error, smart }: {
  smart?: { name?: string; icon?: string; color?: string; filters: ReactNode };
  editor: Editor; lists: readonly TaskListInfo[]; close: () => void;
  save: (draft: Draft) => void; remove?: () => void; blocked: boolean; retryCleanup: boolean; error: string;
}) {
  const { kind, item } = editor;
  const initial = smart ? smart.name : kind === 'List' ? item?.displayName : kind === 'Group' ? item?.name : item?.title;
  const [name, setName] = useState(initial ?? '');
  const field = useNativeState(initial ?? '');
  const [icon, setIcon] = useState(smart ? smart.icon ?? 'list.bullet' : kind === 'List' ? item?.icon || 'list.bullet' : 'rectangle.stack.fill');
  const initialColor = smart ? smart.color : kind === 'Group' ? undefined : item?.color;
  const [color, setColor] = useState(initialColor ? '#' + initialColor.replace(/^#/, '') : DEFAULT_LIST_COLOR);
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
  const title = (creating ? 'New ' : 'Edit ') + noun;
  return (
    <VStack spacing={0}>
      <HStack modifiers={[padding({ all: 16 })]}>
        <Button label="Cancel" testID="editor-cancel" onPress={close} modifiers={[buttonStyle('borderless'), accessibilityLabel('Cancel')]} />
        <Spacer />
        <Text modifiers={[font({ weight: 'bold' })]}>{title}</Text>
        <Spacer />
        <Button label="Save" testID="editor-save" modifiers={[buttonStyle('borderless'), accessibilityLabel('Save ' + noun), disabled(!name.trim() || blocked)]}
          onPress={() => save({ name: name.trim(), icon, color, listUrls })} />
      </HStack>
      <List modifiers={[buttonStyle('plain'), disabled(blocked)]}>
        <VStack spacing={12} modifiers={rowChrome(10)}>
          <Badge icon={kind === 'Group' ? 'folder.fill' : icon} color={color} size={72} glyphSize={40} />
          <TextField autoFocus={creating} text={field} onTextChange={setName} placeholder={noun + ' name'} testID="editor-name"
            modifiers={[textInputAutocapitalization('never'), accessibilityLabel(noun + ' name'),
              font({ textStyle: 'title2', weight: 'bold' }), foregroundStyle(color)]} />
        </VStack>
        {error ? <Text modifiers={[...rowChrome(10), foregroundStyle('red')]}>{error}</Text> : null}
        {smart?.filters}
        {kind === 'Group' ? lists.map((list, i) => {
          const checked = listUrls.includes(list.url);
          return (
            <Button key={list.url} testID={'include-' + i}
              modifiers={[...rowChrome(10), accessibilityLabel((checked ? 'Exclude ' : 'Include ') + list.displayName)]}
              onPress={() => setUrls(checked ? listUrls.filter(u => u !== list.url) : [...listUrls, list.url])}>
              <HStack modifiers={[rowHitShape()]}>
                <Badge icon={list.icon || 'list.bullet'} color={list.color} />
                <Text>{list.displayName}</Text>
                <Spacer />
                <Image systemName={checked ? 'checkmark.circle.fill' : 'circle'} color={color} />
              </HStack>
            </Button>
          );
        }) : (
          <VStack spacing={10} modifiers={rowChrome(10)}>
            {[0, 6].map(start => (
              <HStack key={start} spacing={2}>
                {palette.slice(start, start + 6).map(([label, hex]) => (
                  <Button key={hex} testID={'color-' + label} onPress={() => setColor(hex)}
                    modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), accessibilityLabel(label + (color === hex ? ', selected' : ''))]}>
                    <Image systemName={color === hex ? 'checkmark.circle.fill' : 'circle.fill'} size={32} color={hex} />
                  </Button>
                ))}
              </HStack>
            ))}
            <ColorPicker label="Custom color" testID="custom-color" selection={color} supportsOpacity={false}
              modifiers={[accessibilityLabel('Custom color')]} onSelectionChange={setColor} />
          </VStack>
        )}
        {kind === 'List' ? icons.map((_, i) => i % 5 ? null : (
          <HStack key={i} spacing={2} modifiers={rowChrome(0)}>
            {icons.slice(i, i + 5).map(symbol => (
              <Button key={symbol} testID={'icon-' + symbol} onPress={() => setIcon(symbol)}
                modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }),
                  accessibilityLabel(symbol.replace(/\.fill$/, '').replaceAll('.', ' ') + (symbol === icon ? ', selected' : ''))]}>
                <Badge icon={symbol} size={34} glyphSize={19} color={symbol === icon ? color : '#8E8E93'} />
              </Button>
            ))}
          </HStack>
        )) : null}
        {remove && item && kind !== 'Board' ? (
          <ConfirmDelete kind={kind} visible={confirm} setVisible={setConfirm} confirm={remove}>
            <Button role="destructive" testID="editor-delete" onPress={() => setConfirm(true)}
              modifiers={[...rowChrome(10), foregroundStyle('red'), accessibilityLabel('Delete ' + kind)]}>
              <Text modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
                {'Delete ' + kind}
              </Text>
            </Button>
          </ConfirmDelete>
        ) : null}
      </List>
    </VStack>
  );
}
