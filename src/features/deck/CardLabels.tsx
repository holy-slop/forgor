import { BottomSheet, Section } from '@expo/ui/swift-ui';

import { TagCombobox } from '../../ui/details/TagCombobox';
import type { CardLabelsProps, NewLabelProps } from './cardLabelProps';
import { labelColorOf, labelIdsOf, labelOptions, labelTitles } from './details';
import { LabelForm, useLabelPage } from './LabelForm';

/**
 * The card's Tags section: the shared tag combobox over the board's labels, which the UI
 * calls tags. Labels are strings there, so ids and titles are mapped through `labels` (ruling R3;
 * exact titles first, so labels that differ only in case keep their own ids). A new name goes to
 * `onCreate`, which opens the New Tag page (`NewLabelSheet`): a Deck label needs a colour first.
 */
export function CardLabels({ labels, cards, applied, current = () => applied, recent, accent, onChange, onCreate }: CardLabelsProps) {
  const titles = labelTitles(labels, applied);
  return (
    <Section title="Tags">
      <TagCombobox
        testID="card-labels"
        applied={titles}
        current={() => labelTitles(labels, current())}
        onChange={(next) => onChange(labelIdsOf(labels, next, current()))}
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
 * gets its id, for the card's draft.
 */
export function NewLabelSheet({ name, session, onCreated, onClose, onDismiss, alert }: NewLabelProps) {
  const shown = useLabelPage(name);
  const close = () => onClose(shown.name);
  return (
    <BottomSheet isPresented={name !== undefined} onIsPresentedChange={(open) => { if (!open) close(); }} onDismiss={onDismiss}>
      <LabelForm key={shown.seq} initial={shown.name} session={session} onClose={close}
        alert={name !== undefined ? alert : null}
        onDone={(id) => {
          onCreated(id);
          close();
        }} />
    </BottomSheet>
  );
}
