import { Alert, Button, HStack, Image, List, Section, Spacer, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, font, foregroundStyle, frame, lineLimit,
} from '@expo/ui/swift-ui/modifiers';
import type { ReactNode } from 'react';

import { Badge } from '../../ui/components/Badge';
import { ContainerLocation } from '../../ui/details/LocationRow';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { labelColor } from '../../ui/shownColor';
import { rowChrome, rowHitShape } from '../../ui/theme';
import { LabelForm } from './LabelForm';
import { useBoardSettings, type BoardSettingsProps } from './useBoardSettings';

export type { BoardSettingsPage } from './useBoardSettings';

/**
 * Everything about a board on one page, like Reminders' list info: the name and colour
 * (saved on Done), then the columns (rename, delete, drag to reorder, Add Column), the tags (the UI
 * name of Deck labels: edit on the New Tag page, delete, Add Tag), the Location (while a boards
 * backend is connected; it applies at once), then Archive Board (only while the board is
 * `archivable`) and Delete Board. Column, tag and board commands change the board at
 * once; deleting and archiving ask first. Put it in a `BottomSheet`; `onClose` ends it.
 */
export function BoardSettings(props: BoardSettingsProps) {
  const { session, onClose, alert } = props;
  const {
    board, columns, labels, archivable, accent, draft, setDraft, page, setPage, main, setConfirm, question, saveColumn, dropColumn, save,
  } = useBoardSettings(props);

  if (page.kind === 'Add Column' || page.kind === 'Rename Column') {
    const column = page.kind === 'Rename Column' ? page.column : undefined;
    return (
      <SettingsSheet key={page.kind + (column?.id ?? '')} title={page.kind} name={column?.title ?? ''} placeholder="Column Name"
        autoFocus tint={accent} footer={alert} onCancel={main} onSave={({ name }) => saveColumn(column, name)} />
    );
  }
  if (page.kind === 'Add Label' || page.kind === 'Edit Label') {
    const label = page.kind === 'Edit Label' ? page.label : undefined;
    return <LabelForm key={page.kind + (label?.id ?? '')} initial={label?.title ?? ''} label={label}
      session={session} onDone={main} onClose={main} alert={alert} />;
  }

  const footer = (
    <>
      <Alert title={question.title} isPresented={question.asking}
        onIsPresentedChange={shown => { if (!shown) question.cancel(); }}>
        <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
        <Alert.Message><Text>{question.message}</Text></Alert.Message>
        <Alert.Actions>
          <Button label="Cancel" role="cancel" testID="deck-cancel-delete" onPress={question.cancel}
            modifiers={[accessibilityLabel('Cancel')]} />
          <Button label={question.action} role="destructive" testID="deck-confirm" onPress={question.confirmed}
            modifiers={[accessibilityLabel(question.action)]} />
        </Alert.Actions>
      </Alert>
      {alert}
    </>
  );

  return (
    <SettingsSheet title="Board Settings" name={draft.name} color={draft.color} badge="rectangle.stack.fill"
      placeholder="Board Name" tint={accent} editMode footer={footer} onCancel={onClose}
      onChange={({ name, color }) => setDraft({ name, color })}
      onSave={save}>
      <Section title="Columns">
        <List.ForEach data={columns} keyExtractor={c => c.id} onMove={([from], gap) => dropColumn(from, gap)}>
          {({ item }) => (
            <Row title={item.title} testID={`column-rename-${item.id}`} label={'Rename ' + item.title}
              onPress={() => setPage({ kind: 'Rename Column', column: item })}
              remove={{ testID: `column-delete-${item.id}`, onPress: () => setConfirm({ kind: 'Delete Column', column: item }) }} />
          )}
        </List.ForEach>
        <AddRow testID="settings-add-column" title="Add Column" color={accent} onPress={() => setPage({ kind: 'Add Column' })} />
      </Section>
      <Section title="Tags">
        {labels.map(label => (
          <Row key={label.id} title={label.title} testID={`edit-label-${label.id}`} label={'Edit ' + label.title}
            leading={<Badge icon="tag.fill" color={labelColor(label.color)} size={28} glyphSize={14} />}
            onPress={() => setPage({ kind: 'Edit Label', label })}
            remove={{ testID: `delete-label-${label.id}`, onPress: () => setConfirm({ kind: 'Delete Label', label }) }} />
        ))}
        <AddRow testID="add-label" title="Add Tag" color={accent} onPress={() => setPage({ kind: 'Add Label' })} />
      </Section>
      <ContainerLocation kind="board" id={board.id} name={board.title} />
      <Section>
        {archivable ? (
          <Button testID="archive-board" onPress={() => setConfirm({ kind: 'Archive Board' })}
            modifiers={[...rowChrome(10), buttonStyle('plain'), accessibilityLabel('Archive Board')]}>
            <HStack spacing={12} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
              <Image systemName="archivebox" color="#FF9500" />
              <Text>Archive Board</Text>
            </HStack>
          </Button>
        ) : null}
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
