import { BottomSheet, Section } from '@expo/ui/swift-ui';
import { useState, type ReactNode } from 'react';

import type { DeckBoardController, DeckCard, DeckLabel } from '../../data/deck';
import { sameColor } from '../../model/color';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { TagCombobox } from '../../ui/details/TagCombobox';
import { TAG_SWATCHES } from '../../ui/tagColor';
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
      <LabelForm key={shown.seq} initial={shown.name} controller={controller} onClose={onClose}
        alert={name !== undefined ? alert : null}
        onDone={(id) => {
          onCreated(id);
          onClose();
        }} />
    </BottomSheet>
  );
}

/**
 * The New Tag and Edit Tag page (a `SettingsSheet` with the tag swatches). Without `label` Done
 * creates a tag named as typed; with it Done renames and recolours that tag. Either way the board
 * changes at once and `onDone` gets the tag's id. A name another tag has keeps Done off.
 */
export function LabelForm({ initial, label, controller, onDone, onClose, alert }: {
  initial: string;
  label?: DeckLabel;
  controller: DeckBoardController;
  onDone(labelId: number): void;
  onClose(): void;
  alert?: ReactNode;
}) {
  const { board } = controller.getSnapshot();
  const [title, setTitle] = useState(initial.trim());
  const start = displayColor(label?.color ?? board.color);
  const duplicate = labelIdsOf(board.labels.filter((l) => l.id !== label?.id), [title]).length > 0;
  return (
    <SettingsSheet title={label ? 'Edit Tag' : 'New Tag'} name={initial} color={start} badge="tag.fill"
      placeholder="Tag Name" autoFocus swatches={TAG_SWATCHES} tint={displayColor(board.color)}
      saveDisabled={duplicate} note={duplicate ? 'A tag with this name already exists.' : undefined}
      footer={alert} onCancel={onClose} onChange={(draft) => setTitle(draft.name.trim())}
      testIDs={{
        name: 'new-label-title', color: 'new-label-color', swatch: 'new-label-swatch-',
        save: label ? 'save-label' : 'create-card-label', cancel: 'cancel-new-label',
      }}
      onSave={({ name, color }) => {
        if (label) {
          // Only what changed (byte-for-byte rule): a title with surrounding spaces or a lowercase
          // colour stays as the server has it unless edited.
          const renamed = name !== label.title.trim();
          const recoloured = !sameColor(color, displayColor(label.color));
          if (renamed || recoloured) {
            controller.updateLabel(label.id, { ...(renamed ? { title: name } : {}), ...(recoloured ? { color } : {}) });
          }
          onDone(label.id);
          return;
        }
        const id = controller.createLabel(name, color);
        if (id !== undefined) onDone(id);
      }} />
  );
}
