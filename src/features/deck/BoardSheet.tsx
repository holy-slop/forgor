import {
  Alert, BottomSheet, Button, ColorPicker, HStack, List, Spacer, Text, TextField, useNativeState, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, environment, font, listStyle, padding,
  textFieldStyle, textInputAutocapitalization, tint,
} from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import type { DeckLabel, DeckStack } from '../../data/deck';
import { HomeEditor } from '../home/Editor';
import { rowChrome } from '../../ui/theme';
import { displayColor, dropIndex } from './board';
import { Badge, type Actions } from './Cards';

export type Panel =
  | { kind: 'Rename/Recolour' | 'Labels' | 'Archive Board' | 'Delete Board' | 'Add Column' | 'Reorder Columns' }
  | { kind: 'Rename Column' | 'Delete Column'; stack: DeckStack }
  | { kind: 'Add Label' }
  | { kind: 'Edit Label' | 'Delete Label'; label: DeckLabel }
  | { kind: 'Move to'; card: number };

/** What a panel is called on screen: Deck labels are shown as tags; the kinds keep the API's names. */
export function panelTitle(kind: Panel['kind']): string {
  switch (kind) {
    case 'Labels': return 'Tags';
    case 'Add Label': return 'New Tag';
    case 'Edit Label': return 'Edit Tag';
    case 'Delete Label': return 'Delete Tag';
    default: return kind;
  }
}

interface Props {
  alert?: React.ReactNode;
  panel: Panel | null;
  show: (panel: Panel | null) => void;
  actions: Actions;
  select: (id: number) => void;
}

function Editor({ name, color, save }: {
  name: string;
  color?: string;
  save: (title: string, color: string) => void;
}) {
  const title = useNativeState(name);
  const [hex, setHex] = useState(displayColor(color ?? ''));
  const [empty, setEmpty] = useState(!name.trim());
  return (
    <VStack spacing={18}>
      <TextField autoFocus placeholder="Title" testID="deck-title" text={title}
        onTextChange={value => setEmpty(!value.trim())}
        modifiers={[accessibilityLabel('Title'), textInputAutocapitalization('never'), textFieldStyle('roundedBorder')]} />
      {color !== undefined ? (
        <ColorPicker label="Colour" testID="deck-color" selection={hex} supportsOpacity={false}
          modifiers={[accessibilityLabel('Colour')]} onSelectionChange={setHex} />
      ) : null}
      <Button label="Save" testID="deck-save" modifiers={[accessibilityLabel('Save'), buttonStyle('borderedProminent'), disabled(empty)]}
        onPress={() => { if (title.value.trim()) save(title.value.trim(), hex); }} />
      <Spacer />
    </VStack>
  );
}

export function BoardSheet({ alert, panel, show, actions, select }: Props) {
  const { controller, accent } = actions;
  const { board, stacks } = controller.getSnapshot();
  const close = () => show(null);

  function contents(p: Panel) {
    switch (p.kind) {
      case 'Move to': {
        const card = controller.card(p.card);
        const targets = stacks.filter(s => s.id !== card?.stackId);
        return (
          <List modifiers={[listStyle('plain')]}>
            {!targets.length ? <Text modifiers={rowChrome(10)}>Add another column to move cards.</Text> : null}
            {targets.map(s => (
              <Button key={s.id} label={s.title} testID={`move-to-${s.id}`}
                modifiers={[...rowChrome(10), accessibilityLabel('Move to ' + s.title)]}
                onPress={() => {
                  controller.moveCardToStackEnd(p.card, s.id);
                  select(s.id);
                  close();
                }} />
            ))}
          </List>
        );
      }
      case 'Reorder Columns':
        return (
          <List modifiers={[listStyle('plain'), environment('editMode', 'active')]}>
            <List.ForEach data={stacks} keyExtractor={s => String(s.id)} onMove={([from], gap) => {
              const to = dropIndex(from, gap);
              if (to !== undefined) controller.moveStack(stacks[from].id, to);
            }}>
              {({ item }) => <Text modifiers={rowChrome(10)}>{item.title}</Text>}
            </List.ForEach>
          </List>
        );
      case 'Labels':
        return (
          <List modifiers={[listStyle('plain')]}>
            <Button label="Add Tag" testID="add-label" onPress={() => show({ kind: 'Add Label' })}
              modifiers={[...rowChrome(10), accessibilityLabel('Add tag')]} />
            {board.labels.map(label => (
              <HStack key={label.id} modifiers={[...rowChrome(10), buttonStyle('borderless')]}>
                <Badge label={label} />
                <Spacer />
                <Button label="Edit" testID={`edit-label-${label.id}`} onPress={() => show({ kind: 'Edit Label', label })}
                  modifiers={[accessibilityLabel('Edit ' + label.title)]} />
                <Button label="Delete" role="destructive" testID={`delete-label-${label.id}`}
                  onPress={() => show({ kind: 'Delete Label', label })} modifiers={[accessibilityLabel('Delete ' + label.title)]} />
              </HStack>
            ))}
          </List>
        );
      case 'Archive Board':
        return (
          <VStack spacing={18}>
            <Text>{`Archive Board “${board.title}”?`}</Text>
            <Button role="destructive" label={p.kind} testID="deck-confirm" modifiers={[accessibilityLabel(p.kind)]}
              onPress={() => { controller.archiveBoard(); close(); }} />
            <Spacer />
          </VStack>
        );
      case 'Rename Column':
      case 'Add Column':
        return <Editor name={'stack' in p ? p.stack.title : ''} save={title => {
          if ('stack' in p) controller.renameStack(p.stack.id, title);
          else select(controller.createStack(title));
          close();
        }} />;
      case 'Add Label':
      case 'Edit Label':
        return <Editor name={'label' in p ? p.label.title : ''} color={'label' in p ? p.label.color : accent}
          save={(title, color) => {
            if ('label' in p) controller.updateLabel(p.label.id, title, color);
            else controller.createLabel(title, color);
            show({ kind: 'Labels' });
          }} />;
    }
  }

  const labelDelete = panel?.kind === 'Delete Label' ? panel : undefined;
  const boardDelete = panel?.kind === 'Delete Board' || panel?.kind === 'Delete Column' ? panel : undefined;
  const labels = () => show({ kind: 'Labels' });
  const done = panel?.kind === 'Labels' || panel?.kind === 'Reorder Columns' || !!labelDelete;
  const labelEditor = panel?.kind === 'Add Label' || panel?.kind === 'Edit Label';

  // Keep the label list mounted beneath its alert. Board and column alerts belong
  // on the board itself so they don't depend on a sheet presentation completing.
  function deletion(target: Panel | undefined, cancel: () => void) {
    const kind = target?.kind ?? 'Delete Board';
    const action = panelTitle(kind);
    const name = target?.kind === 'Delete Label' ? target.label.title
      : target?.kind === 'Delete Column' ? target.stack.title : board.title;
    const message = kind === 'Delete Label' ? 'This tag will be removed from all cards.'
      : kind === 'Delete Column' ? 'All cards in this column will also be deleted.'
      : 'All columns and cards on this board will be deleted.';
    return (
      <Alert title={`${action} “${name}”?`} isPresented={!!target}
        onIsPresentedChange={shown => { if (!shown && target) cancel(); }}>
        <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
        <Alert.Message><Text>{message}</Text></Alert.Message>
        <Alert.Actions>
          <Button label="Cancel" role="cancel" testID="deck-cancel-delete" onPress={cancel}
            modifiers={[accessibilityLabel('Cancel deletion')]} />
          <Button role="destructive" label={action} testID="deck-confirm" modifiers={[accessibilityLabel(action)]}
            onPress={() => {
              if (target?.kind === 'Delete Column') controller.deleteStack(target.stack.id);
              else if (target?.kind === 'Delete Label') controller.deleteLabel(target.label.id);
              else if (target?.kind === 'Delete Board') controller.deleteBoard();
              cancel();
            }} />
        </Alert.Actions>
      </Alert>
    );
  }

  return (
    <>
      {deletion(boardDelete, close)}
      <BottomSheet isPresented={!!panel && !boardDelete} onIsPresentedChange={shown => { if (!shown) close(); }}>
        {panel?.kind === 'Rename/Recolour' ? (
          <HomeEditor editor={{ kind: 'Board', item: board }} lists={[]} close={close}
            blocked={false} retryCleanup={false} error="" save={({ name, color }) => {
              controller.updateBoard(name, color);
              close();
            }} />
        ) : (
          <VStack spacing={20} modifiers={[padding({ all: 20 }), tint(accent)]}>
            <HStack>
              <Text modifiers={[font({ textStyle: 'headline' })]}>{panel ? panelTitle(labelDelete ? 'Labels' : panel.kind) : ''}</Text>
              <Spacer />
              <Button label={done ? 'Done' : 'Cancel'}
                testID={panel?.kind === 'Reorder Columns' ? 'finish-reorder-columns' : 'deck-close'}
                modifiers={[accessibilityLabel(done ? 'Done' : 'Cancel')]} onPress={labelEditor ? labels : close} />
            </HStack>
            {panel ? contents(labelDelete ? { kind: 'Labels' } : panel) : null}
            {deletion(labelDelete, labels)}
            {panel?.kind === 'Labels' || labelEditor ? alert : null}
          </VStack>
        )}
      </BottomSheet>
    </>
  );
}
