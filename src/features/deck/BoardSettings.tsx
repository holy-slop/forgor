import { Alert, Button, HStack, Image, List, Section, Spacer, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, font, foregroundStyle, frame, lineLimit,
} from '@expo/ui/swift-ui/modifiers';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

import type { DeckBoardController, DeckLabel, DeckStack } from '../../data/deck';
import { Badge } from '../../ui/components/Badge';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { sameColor } from '../../model/color';
import { rowChrome, rowHitShape, secondaryText } from '../../ui/theme';
import { displayColor, dropIndex } from './board';
import { LabelForm } from './CardLabels';

/** The pages of Board Settings, swapped in place (spec 26: no navigation stack in the sheet). */
export type BoardSettingsPage =
  | { kind: 'Board Settings' | 'Add Column' | 'Add Label' }
  | { kind: 'Rename Column'; stack: DeckStack }
  | { kind: 'Edit Label'; label: DeckLabel };

type Confirm =
  | { kind: 'Archive Board' | 'Delete Board' }
  | { kind: 'Delete Column'; stack: DeckStack }
  | { kind: 'Delete Label'; label: DeckLabel };

/**
 * Everything about a board on one page (spec 26), like Reminders' list info: the name and colour
 * (saved on Done), then the columns (rename, delete, drag to reorder, Add Column), the tags (the UI
 * name of Deck labels: edit on the New Tag page, delete, Add Tag), then Archive Board and Delete
 * Board. Column, tag and board commands change the board at once; deleting and archiving ask
 * first. Put it in a `BottomSheet`; `onClose` ends it.
 */
export function BoardSettings({ controller, onClose, start, alert }: {
  controller: DeckBoardController;
  onClose(): void;
  /** Open on a page other than the main one (the empty board's Add Column). */
  start?: 'Add Column';
  /** The board's notice anchor, shown here while the sheet covers the board. */
  alert?: ReactNode;
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { board, stacks } = snapshot;
  const accent = displayColor(board.color);
  // The name and colour survive a visit to a column or tag page.
  const [draft, setDraft] = useState(() => ({ name: board.title, color: accent }));
  // What the sheet opened with: Done writes only what differs from it (byte-for-byte rule), and a
  // refresh while the sheet is open (Home loads the board) is not mistaken for an edit.
  const [opened] = useState(draft);
  const [page, setPage] = useState<BoardSettingsPage>({ kind: start ?? 'Board Settings' });
  const [confirm, setConfirm] = useState<Confirm>();
  const main = () => setPage({ kind: 'Board Settings' });

  // Opened from Home, the board may not be loaded yet.
  useEffect(() => {
    if (!controller.getSnapshot().loadedOnce) controller.refresh().catch(() => {});
  }, [controller]);

  if (page.kind === 'Add Column' || page.kind === 'Rename Column') {
    const stack = page.kind === 'Rename Column' ? page.stack : undefined;
    return (
      <SettingsSheet key={page.kind + (stack?.id ?? '')} title={page.kind} name={stack?.title ?? ''} placeholder="Column Name"
        autoFocus tint={accent} footer={alert} onCancel={main} onSave={({ name }) => {
          // `name` comes trimmed: compare it with the trimmed title, so an untouched Done writes nothing.
          if (!stack) controller.createStack(name);
          else if (name !== stack.title.trim()) controller.renameStack(stack.id, name);
          main();
        }} />
    );
  }
  if (page.kind === 'Add Label' || page.kind === 'Edit Label') {
    const label = page.kind === 'Edit Label' ? page.label : undefined;
    return <LabelForm key={page.kind + (label?.id ?? '')} initial={label?.title ?? ''} label={label}
      controller={controller} onDone={main} onClose={main} alert={alert} />;
  }

  const target = confirm?.kind === 'Delete Column' ? confirm.stack.title
    : confirm?.kind === 'Delete Label' ? confirm.label.title : board.title;
  const message = confirm?.kind === 'Delete Label' ? 'This tag will be removed from all cards.'
    : confirm?.kind === 'Delete Column' ? 'All cards in this column will also be deleted.'
    : confirm?.kind === 'Archive Board' ? 'The board and its cards move to the archive in Deck.'
    : 'All columns and cards on this board will be deleted.';
  const action = confirm?.kind === 'Delete Label' ? 'Delete Tag' : confirm?.kind ?? 'Delete Board';
  const confirmed = () => {
    setConfirm(undefined);
    if (confirm?.kind === 'Delete Column') controller.deleteStack(confirm.stack.id);
    else if (confirm?.kind === 'Delete Label') controller.deleteLabel(confirm.label.id);
    else if (confirm) {
      onClose();
      if (confirm.kind === 'Archive Board') controller.archiveBoard();
      else controller.deleteBoard();
    }
  };
  const footer = (
    <>
      <Alert title={`${action} “${target}”?`} isPresented={!!confirm}
        onIsPresentedChange={shown => { if (!shown) setConfirm(undefined); }}>
        <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
        <Alert.Message><Text>{message}</Text></Alert.Message>
        <Alert.Actions>
          <Button label="Cancel" role="cancel" testID="deck-cancel-delete" onPress={() => setConfirm(undefined)}
            modifiers={[accessibilityLabel('Cancel')]} />
          <Button label={action} role="destructive" testID="deck-confirm" onPress={confirmed}
            modifiers={[accessibilityLabel(action)]} />
        </Alert.Actions>
      </Alert>
      {alert}
    </>
  );

  return (
    <SettingsSheet title="Board Settings" name={draft.name} color={draft.color} badge="rectangle.stack.fill"
      placeholder="Board Name" tint={accent} editMode footer={footer} onCancel={onClose}
      onChange={({ name, color }) => setDraft({ name, color })}
      onSave={({ name, color }) => {
        const renamed = name !== opened.name.trim();
        const recoloured = !sameColor(color, opened.color);
        // Only what changed: an unchanged field keeps the live value, byte for byte.
        if (renamed || recoloured) controller.updateBoard({ ...(renamed ? { title: name } : {}), ...(recoloured ? { color } : {}) });
        onClose();
      }}>
      <Section title="Columns">
        {!snapshot.loadedOnce ? (
          <Text modifiers={[...rowChrome(10), secondaryText]}>{snapshot.error ?? 'Loading columns…'}</Text>
        ) : null}
        <List.ForEach data={stacks} keyExtractor={s => String(s.id)} onMove={([from], gap) => {
          const to = dropIndex(from, gap);
          if (to !== undefined && stacks[from]) controller.moveStack(stacks[from].id, to);
        }}>
          {({ item }) => (
            <Row title={item.title} testID={`column-rename-${item.id}`} label={'Rename ' + item.title}
              onPress={() => setPage({ kind: 'Rename Column', stack: item })}
              remove={{ testID: `column-delete-${item.id}`, onPress: () => setConfirm({ kind: 'Delete Column', stack: item }) }} />
          )}
        </List.ForEach>
        <AddRow testID="settings-add-column" title="Add Column" color={accent} onPress={() => setPage({ kind: 'Add Column' })} />
      </Section>
      <Section title="Tags">
        {board.labels.map(label => (
          <Row key={label.id} title={label.title} testID={`edit-label-${label.id}`} label={'Edit ' + label.title}
            leading={<Badge icon="tag.fill" color={displayColor(label.color)} size={28} glyphSize={14} />}
            onPress={() => setPage({ kind: 'Edit Label', label })}
            remove={{ testID: `delete-label-${label.id}`, onPress: () => setConfirm({ kind: 'Delete Label', label }) }} />
        ))}
        <AddRow testID="add-label" title="Add Tag" color={accent} onPress={() => setPage({ kind: 'Add Label' })} />
      </Section>
      <Section>
        <Button testID="archive-board" onPress={() => setConfirm({ kind: 'Archive Board' })}
          modifiers={[...rowChrome(10), buttonStyle('plain'), accessibilityLabel('Archive Board')]}>
          <HStack spacing={12} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
            <Image systemName="archivebox" color="#FF9500" />
            <Text>Archive Board</Text>
          </HStack>
        </Button>
        <Button testID="delete-board" role="destructive" onPress={() => setConfirm({ kind: 'Delete Board' })}
          modifiers={[...rowChrome(10), buttonStyle('plain'), foregroundStyle('red'), accessibilityLabel('Delete Board')]}>
          <HStack spacing={12} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
            <Image systemName="trash" color="#FF3B30" />
            <Text>Delete Board</Text>
          </HStack>
        </Button>
      </Section>
    </SettingsSheet>
  );
}

/** A column or tag: the row opens its page, the trailing trash asks to delete it. */
function Row({ title, testID, label, leading, onPress, remove }: {
  title: string; testID: string; label: string; leading?: ReactNode; onPress(): void;
  remove: { testID: string; onPress(): void };
}) {
  return (
    <HStack spacing={12} modifiers={rowChrome(10)}>
      <Button testID={testID} onPress={onPress} modifiers={[buttonStyle('plain'), accessibilityLabel(label)]}>
        <HStack spacing={12} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
          {leading}
          <Text modifiers={[lineLimit(2)]}>{title}</Text>
          <Spacer />
        </HStack>
      </Button>
      <Button testID={remove.testID} role="destructive" onPress={remove.onPress}
        modifiers={[buttonStyle('borderless'), accessibilityLabel('Delete ' + title)]}>
        <Image systemName="trash" color="#FF3B30" />
      </Button>
    </HStack>
  );
}

/** Reminders' add row: a green plus and the command in the accent colour. */
function AddRow({ testID, title, color, onPress }: { testID: string; title: string; color: string; onPress(): void }) {
  return (
    <Button testID={testID} onPress={onPress}
      modifiers={[...rowChrome(10), buttonStyle('plain'), accessibilityLabel(title)]}>
      <HStack spacing={12} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
        <Image systemName="plus.circle.fill" color="#34C759" modifiers={[font({ textStyle: 'title3' })]} />
        <Text modifiers={[foregroundStyle(color)]}>{title}</Text>
      </HStack>
    </Button>
  );
}
