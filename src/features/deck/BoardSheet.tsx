import {
  BottomSheet, Button, ColorPicker, HStack, List, Spacer, Text, TextField, useNativeState, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, environment, font, listStyle, padding,
  textFieldStyle, textInputAutocapitalization, tint,
} from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import type { DeckLabel, DeckStack } from '../../data/deck';
import { rowChrome } from '../../ui/theme';
import { displayColor, dropIndex } from './board';
import { Badge, type Actions } from './Cards';

export type Panel =
  | { kind: 'Rename/Recolour' | 'Labels' | 'Archive Board' | 'Delete Board' | 'Add Column' | 'Reorder Columns' }
  | { kind: 'Rename Column' | 'Delete Column'; stack: DeckStack }
  | { kind: 'Add Label' }
  | { kind: 'Edit Label' | 'Delete Label'; label: DeckLabel }
  | { kind: 'Move to'; card: number };

interface Props {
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

export function BoardSheet({ panel, show, actions, select }: Props) {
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
            <Button label="Add Label" testID="add-label" onPress={() => show({ kind: 'Add Label' })}
              modifiers={[...rowChrome(10), accessibilityLabel('Add label')]} />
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
      case 'Delete Label':
      case 'Delete Column':
      case 'Delete Board':
      case 'Archive Board': {
        const name = 'label' in p ? p.label.title : 'stack' in p ? p.stack.title : board.title;
        return (
          <VStack spacing={18}>
            <Text>{`${p.kind} “${name}”?`}</Text>
            {p.kind === 'Delete Column' ? <Text>All cards in this column will also be deleted.</Text> : null}
            <Button role="destructive" label={p.kind} testID="deck-confirm" modifiers={[accessibilityLabel(p.kind)]}
              onPress={() => {
                if (p.kind === 'Delete Column') controller.deleteStack(p.stack.id);
                else if (p.kind === 'Delete Label') controller.deleteLabel(p.label.id);
                else if (p.kind === 'Archive Board') controller.archiveBoard();
                else controller.deleteBoard();
                close();
              }} />
            <Spacer />
          </VStack>
        );
      }
      case 'Rename Column':
      case 'Add Column':
        return <Editor name={'stack' in p ? p.stack.title : ''} save={title => {
          if ('stack' in p) controller.renameStack(p.stack.id, title);
          else select(controller.createStack(title));
          close();
        }} />;
      case 'Rename/Recolour':
        return <Editor name={board.title} color={board.color} save={(title, color) => {
          controller.updateBoard(title, color);
          close();
        }} />;
      case 'Add Label':
      case 'Edit Label':
        return <Editor name={'label' in p ? p.label.title : ''} color={'label' in p ? p.label.color : accent}
          save={(title, color) => {
            if ('label' in p) controller.updateLabel(p.label.id, title, color);
            else controller.createLabel(title, color);
            close();
          }} />;
    }
  }

  const done = panel?.kind === 'Labels' || panel?.kind === 'Reorder Columns';
  return (
    <BottomSheet isPresented={!!panel} onIsPresentedChange={shown => { if (!shown) close(); }}>
      <VStack spacing={20} modifiers={[padding({ all: 20 }), tint(accent)]}>
        <HStack>
          <Text modifiers={[font({ textStyle: 'headline' })]}>{panel?.kind ?? ''}</Text>
          <Spacer />
          <Button label={done ? 'Done' : 'Cancel'} testID="deck-close"
            modifiers={[accessibilityLabel(done ? 'Done' : 'Cancel')]} onPress={close} />
        </HStack>
        {panel ? contents(panel) : null}
      </VStack>
    </BottomSheet>
  );
}
