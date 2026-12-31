import { useState } from 'react';

import { Sheet } from '../../../modules/forgor-compose';
import { FormSection } from '../../ui/components/Form';
import { TagCombobox } from '../../ui/details/TagCombobox';
import { useColors } from '../../ui/theme';
import type { CardLabelsProps, NewLabelProps } from './cardLabelProps';
import { labelColorOf, labelIdsOf, labelOptions, labelTitles } from './details';
import { LabelForm } from './LabelForm';

/** The card's Tags: the board's labels in the shared tag field. A new name goes to `onCreate`, because a label needs a colour. */
export function CardLabels({ labels, cards, applied, current = () => applied, recent, accent, onChange, onCreate }: CardLabelsProps) {
  const titles = labelTitles(labels, applied);
  return (
    <FormSection title="Tags">
      <TagCombobox
        testID="card-labels"
        applied={titles}
        current={() => labelTitles(labels, current())}
        onChange={next => onChange(labelIdsOf(labels, next, current()))}
        options={typed => labelOptions(labels, cards, titles, typed, recent)}
        known={labels.map(label => label.title)}
        color={title => labelColorOf(labels, title) ?? accent}
        placeholder="Add Tag"
        onCreate={onCreate}
      />
    </FormSection>
  );
}

/** The New Tag page over the card's sheet, shown while `name` is set. Done creates the label at once. */
export function NewLabelSheet({ name, session, onCreated, onClose, onDismiss, alert }: NewLabelProps) {
  // What the page keeps showing while it slides away. Another name can follow at once, without a closed page between.
  const [shown, setShown] = useState(name);
  if (name !== undefined && name !== shown) setShown(name);
  const { surfaceContainer } = useColors();
  const close = () => onClose(shown ?? '');
  return (
    <Sheet isPresented={name !== undefined} onClose={close} onDismiss={onDismiss} containerColor={surfaceContainer}>
      <LabelForm key={shown} initial={shown ?? ''} session={session} onClose={close} alert={name !== undefined ? alert : null}
        onDone={id => {
          onCreated(id);
          close();
        }} />
    </Sheet>
  );
}
