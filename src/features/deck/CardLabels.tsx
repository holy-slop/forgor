import {
  BottomSheet, Button, ColorPicker, HStack, Section, Spacer, Text, TextField, useNativeState, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, disabled, font, padding, textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { useState, type ReactNode } from 'react';

import type { DeckBoardController, DeckCard, DeckLabel } from '../../data/deck';
import { TagCombobox } from '../../ui/details/TagCombobox';
import { displayColor } from './board';
import { labelColorOf, labelIdsOf, labelOptions, labelTitles } from './details';

/**
 * The card's Labels section (spec 18): the shared tag combobox over the board's labels. Labels are
 * strings there, so ids and titles are mapped through `labels` (ruling R3; exact titles first, so
 * labels that differ only in case keep their own ids). A new name goes to
 * `onCreate`, which opens the New Label page (`NewLabelSheet`): a Deck label needs a colour first.
 */
export function CardLabels({ labels, cards, applied, recent, accent, onChange, onCreate }: {
  /** Every label the ids may refer to (the board's, plus any the card still shows). */
  labels: readonly DeckLabel[];
  /** The board's cards, to rank labels by use. */
  cards: readonly DeckCard[];
  /** The draft's label ids. */
  applied: readonly number[];
  /** Recently used label titles, most recent first (`LocalMeta.getRecentLabels`). */
  recent: readonly string[];
  accent: string;
  onChange(ids: number[]): void;
  onCreate(name: string): void;
}) {
  const titles = labelTitles(labels, applied);
  return (
    <Section title="Labels">
      <TagCombobox
        testID="card-labels"
        applied={titles}
        onChange={(next) => onChange(labelIdsOf(labels, next, applied))}
        options={(typed) => labelOptions(labels, cards, titles, typed, recent)}
        known={labels.map((l) => l.title)}
        color={(title) => labelColorOf(labels, title) ?? accent}
        placeholder="Add Label"
        onCreate={onCreate}
      />
    </Section>
  );
}

/**
 * The New Label page, prefilled with the name typed in the combobox: a name and a colour. It is
 * shown while `name` is set. Creating the label is a board change and happens at once;
 * `onCreated` gets its (temporary) id, for the card's draft.
 */
export function NewLabelSheet({ name, controller, onCreated, onClose, alert }: {
  name: string | undefined;
  controller: DeckBoardController;
  onCreated(labelId: number): void;
  onClose(): void;
  /** The notice anchor, shown here while the page covers the details sheet. */
  alert: ReactNode;
}) {
  // Each opening starts a new form; the last one stays rendered while the sheet slides away.
  const [shown, setShown] = useState({ name: name ?? '', open: name !== undefined, seq: 0 });
  if ((name !== undefined) !== shown.open) {
    setShown({ name: name ?? shown.name, open: name !== undefined, seq: shown.seq + (name !== undefined ? 1 : 0) });
  }
  return (
    <BottomSheet isPresented={name !== undefined} onIsPresentedChange={(open) => { if (!open) onClose(); }}>
      <VStack spacing={16} modifiers={[padding({ all: 20 })]}>
        <NewLabelForm key={shown.seq} initial={shown.name} controller={controller} onClose={onClose}
          onCreated={(id) => {
            onCreated(id);
            onClose();
          }} />
        {name !== undefined ? alert : null}
      </VStack>
    </BottomSheet>
  );
}

function NewLabelForm({ initial, controller, onCreated, onClose }: {
  initial: string;
  controller: DeckBoardController;
  onCreated(labelId: number): void;
  onClose(): void;
}) {
  const { board } = controller.getSnapshot();
  const name = useNativeState(initial);
  const [title, setTitle] = useState(initial.trim());
  const [color, setColor] = useState(displayColor(board.color));
  const duplicate = labelIdsOf(board.labels, [title]).length > 0;
  return (
    <>
      <HStack>
        <Text modifiers={[font({ textStyle: 'headline' })]}>New Label</Text>
        <Spacer />
        <Button label="Cancel" testID="cancel-new-label" modifiers={[accessibilityLabel('Cancel new label')]}
          onPress={onClose} />
      </HStack>
      <VStack spacing={16}>
        <TextField autoFocus testID="new-label-title" placeholder="Label name" text={name}
          onTextChange={(v) => setTitle(v.trim())}
          modifiers={[accessibilityLabel('Label name'), textInputAutocapitalization('never')]} />
        {duplicate ? <Text>A label with this name already exists.</Text> : null}
        <ColorPicker label="Colour" testID="new-label-color" selection={color} supportsOpacity={false}
          modifiers={[accessibilityLabel('Label colour')]} onSelectionChange={setColor} />
        <Button label="Create and Assign" testID="create-card-label"
          modifiers={[accessibilityLabel('Create and assign label'), disabled(!title || duplicate)]}
          onPress={() => {
            const label = controller.createLabel(title, color);
            if (label !== undefined) onCreated(label);
          }} />
        <Spacer />
      </VStack>
    </>
  );
}
