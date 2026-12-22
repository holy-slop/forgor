import {
  BottomSheet, Button, ColorPicker, Form, HStack, Image, Section, Text, TextField, useNativeState, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, background, buttonStyle, font, foregroundStyle, frame, multilineTextAlignment, padding,
  presentationDetents, shapes, textFieldStyle, textInputAutocapitalization, tint,
} from '@expo/ui/swift-ui/modifiers';
import { PlatformColor } from 'react-native';
import { useState, type ReactNode } from 'react';

import type { DeckBoardController, DeckCard, DeckLabel } from '../../data/deck';
import { Badge } from '../../ui/components/Badge';
import { SheetHeader } from '../../ui/details/DetailsSheetFrame';
import { TagCombobox } from '../../ui/details/TagCombobox';
import { TAG_SWATCHES } from '../../ui/tagColor';
import { fieldFill, rowChrome, secondaryText } from '../../ui/theme';
import { displayColor } from './board';
import { labelColorOf, labelIdsOf, labelOptions, labelTitles } from './details';

/**
 * The card's Tags section (spec 18): the shared tag combobox over the board's labels, which the UI
 * calls tags. Labels are strings there, so ids and titles are mapped through `labels` (ruling R3;
 * exact titles first, so labels that differ only in case keep their own ids). A new name goes to
 * `onCreate`, which opens the New Tag page (`NewLabelSheet`): a Deck label needs a colour first.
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
    <Section title="Tags">
      <TagCombobox
        testID="card-labels"
        applied={titles}
        onChange={(next) => onChange(labelIdsOf(labels, next, applied))}
        options={(typed) => labelOptions(labels, cards, titles, typed, recent)}
        known={labels.map((l) => l.title)}
        color={(title) => labelColorOf(labels, title) ?? accent}
        placeholder="Add Tag"
        onCreate={onCreate}
      />
    </Section>
  );
}

/**
 * The New Tag page, like Reminders' New List: Cancel, "New Tag" and Done over a colour badge, the
 * name (prefilled with what was typed in the combobox) and the colour swatches. It is shown while
 * `name` is set. Creating the label is a board change and happens at once on Done; `onCreated`
 * gets its (temporary) id, for the card's draft.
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
      <NewLabelForm key={shown.seq} initial={shown.name} controller={controller} onClose={onClose}
        alert={name !== undefined ? alert : null}
        onCreated={(id) => {
          onCreated(id);
          onClose();
        }} />
    </BottomSheet>
  );
}

function NewLabelForm({ initial, controller, onCreated, onClose, alert }: {
  initial: string;
  controller: DeckBoardController;
  onCreated(labelId: number): void;
  onClose(): void;
  alert: ReactNode;
}) {
  const { board } = controller.getSnapshot();
  const name = useNativeState(initial);
  const [title, setTitle] = useState(initial.trim());
  const [color, setColor] = useState(displayColor(board.color));
  const duplicate = labelIdsOf(board.labels, [title]).length > 0;
  const create = () => {
    if (!title || duplicate) return;
    const label = controller.createLabel(title, color);
    if (label !== undefined) onCreated(label);
  };
  return (
    <VStack spacing={0} modifiers={[tint(displayColor(board.color)), presentationDetents(['large'])]}>
      <SheetHeader title="New Tag" dirty={false} onCancel={onClose} onDone={create} doneDisabled={!title || duplicate}
        testIDs={{ cancel: 'cancel-new-label', done: 'create-card-label', discard: 'new-label-discard', keep: 'new-label-keep' }} />
      <Form>
        <Section>
          <VStack spacing={14} modifiers={rowChrome(16)}>
            <Badge icon="tag.fill" color={color} size={88} glyphSize={44} />
            <TextField autoFocus testID="new-label-title" placeholder="Tag Name" text={name}
              onTextChange={(v) => setTitle(v.trim())}
              modifiers={[
                textFieldStyle('plain'), multilineTextAlignment('center'), font({ textStyle: 'title2', weight: 'bold' }),
                foregroundStyle(color), padding({ horizontal: 12, vertical: 12 }), fieldFill(12),
                textInputAutocapitalization('never'), accessibilityLabel('Tag name'),
              ]} />
            {duplicate ? (
              <Text modifiers={[font({ textStyle: 'footnote' }), secondaryText]}>A tag with this name already exists.</Text>
            ) : null}
          </VStack>
        </Section>
        <Section>
          <VStack spacing={8} modifiers={rowChrome(10)}>
            {[0, 6].map((start) => (
              <HStack key={start} spacing={0}>
                {TAG_SWATCHES.slice(start, start + 6).map(([label, hex]) => (
                  <Swatch key={hex} label={label} hex={hex} selected={color.toUpperCase() === hex} onPress={() => setColor(hex)} />
                ))}
              </HStack>
            ))}
          </VStack>
          <ColorPicker label="Custom Colour" testID="new-label-color" selection={color} supportsOpacity={false}
            modifiers={[...rowChrome(10), accessibilityLabel('Custom tag colour')]} onSelectionChange={setColor} />
        </Section>
      </Form>
      {alert}
    </VStack>
  );
}

/** A round colour swatch; the selected one has a grey ring around it, as in Reminders. */
function Swatch({ label, hex, selected, onPress }: { label: string; hex: string; selected: boolean; onPress(): void }) {
  return (
    <Button testID={'new-label-swatch-' + label} onPress={onPress}
      modifiers={[buttonStyle('plain'), frame({ maxWidth: Infinity, minHeight: 48 }),
        accessibilityLabel(label + (selected ? ', selected' : ''))]}>
      <Image systemName="circle.fill" size={32} color={hex} modifiers={[
        frame({ width: 38, height: 38 }),
        background(PlatformColor('secondarySystemGroupedBackground'), shapes.circle()),
        frame({ width: 44, height: 44 }),
        background(selected ? PlatformColor('systemGray3') : 'clear', shapes.circle()),
      ]} />
    </Button>
  );
}
