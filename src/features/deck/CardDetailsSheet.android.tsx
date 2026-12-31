import { useRef } from 'react';

import { copyText } from '../../platform/clipboard';
import { Badge } from '../../ui/components/Badge';
import { FormRow, FormSection } from '../../ui/components/Form';
import { MenuItem } from '../../ui/components/Menu';
import { DetailsSheetFrame } from '../../ui/details/DetailsSheetFrame';
import { PickerRow } from '../../ui/details/PickerRow';
import { DueDatePicker } from '../tasks/details/DueDatePicker';
import { FieldText } from '../tasks/details/FieldText';
import { CompletionCircle } from '../tasks/TaskRowControls';
import { hasDoneColumn } from './board';
import { Comments } from './CardComments';
import { CardDescriptionField } from './CardDescriptionField';
import { CardLabels, NewLabelSheet } from './CardLabels';
import { cardDueToPicker, pickerToCardDue } from './details';
import { useCardDetails, type CardDetailsProps } from './useCardDetails';

/** A card's details, in the same sheet as a reminder's. What it does is in `useCardDetails`. */
export function CardDetailsSheet({ session, cardId, onClose, meta }: CardDetailsProps) {
  return cardId === null ? null : (
    <Presentation key={session.boardId + ':' + cardId} session={session} id={cardId} onClose={onClose} meta={meta} />
  );
}

function Presentation({ session, id, onClose, meta }: Omit<CardDetailsProps, 'cardId'> & { id: string }) {
  const {
    closed, card, columns, labels, archivable, accent, draft, dirty, isDirty, column, discussion, recentLabels, unsent, patch, close, done,
    remove, removal, alert, newLabel, setNewLabel, addLabel, latestLabels,
  } = useCardDetails({ session, id, meta });
  // The new tags waiting for their New Tag page. The next one may be typed before the first one's page is open.
  const newLabels = useRef<string[]>([]);
  const create = (name: string) => {
    if (newLabels.current.includes(name)) return;
    newLabels.current.push(name);
    if (newLabels.current.length === 1) setNewLabel(name);
  };
  const next = () => {
    newLabels.current.shift();
    if (newLabels.current.length) setNewLabel(newLabels.current[0]);
  };
  // The sheet stays for them, also when Done or Cancel was tapped before Return was heard.
  const unlessCreating = (leave: () => void) => () => { if (!newLabels.current.length) leave(); };
  // With changes this is a confirmed Discard, which goes for the new tags too.
  const cancel = () => {
    if (isDirty()) {
      newLabels.current = [];
      setNewLabel(undefined);
      close();
    } else unlessCreating(close)();
  };
  return (
    <>
      <DetailsSheetFrame
        testIDPrefix="card"
        isPresented={!closed}
        onCancel={cancel}
        onDone={unlessCreating(done)}
        onDismiss={onClose}
        dirty={dirty}
        isDirty={isDirty}
        doneDisabled={!draft}
        tint={accent}
        footer={<NewLabelSheet name={newLabel} session={session} alert={alert} onClose={() => setNewLabel(undefined)} onDismiss={next} onCreated={addLabel} />}>
        {!card || !draft ? (
          <FormSection>
            <FormRow label="This card is no longer on the board." />
            {unsent ? (
              <>
                <FormRow label={unsent} subtitle="Unsent comment" />
                <FormRow label="Copy" labelColor={accent} testID="copy-unsent-comment" accessibilityLabel="Copy unsent comment"
                  onPress={() => void copyText(unsent)} />
              </>
            ) : null}
            <FormRow label="Close" labelColor={accent} testID="card-close" onPress={close} />
          </FormSection>
        ) : (
          <>
            <FormSection>
              <FieldText testID="card-title" label="Card title" initial={draft.title} placeholder="Title" joins onChange={title => patch({ title })}
                leading={hasDoneColumn(columns) ? null : (
                  <CompletionCircle uid={'card-' + id} testID="card-complete" title={draft.title} completed={draft.done} color={accent}
                    label={draft.done ? 'Mark as Not Done' : 'Mark as Done'} onToggle={() => patch({ done: !draft.done })} />
                )} />
              <CardDescriptionField markdown={card.description} draft={draft.description} docKey={session.boardId + ':' + id}
                onChange={description => patch({ description })} />
            </FormSection>
            <DueDatePicker value={cardDueToPicker(draft.due)} accent={accent} onChange={due => patch({ due: pickerToCardDue(due) })} />
            <CardLabels labels={labels} cards={columns.flatMap(c => c.cards)} accent={accent} applied={draft.labelIds} current={latestLabels}
              recent={recentLabels} onChange={labelIds => patch({ labelIds })} onCreate={create} />
            {discussion ? <FormSection title="Comments"><Comments accent={accent} discussion={discussion} /></FormSection> : null}
            <FormSection>
              <PickerRow label="Column" value={column?.title ?? 'Choose'} icon="rectangle.stack" color={accent} testID="card-column">
                {columns.map(({ id: columnId, title }) => (
                  <MenuItem key={columnId} testID={'card-column-' + columnId} label={title} selected={columnId === column?.id}
                    onPress={() => patch({ columnId })} />
                ))}
              </PickerRow>
              {archivable ? (
                <FormRow label="Archive Card" accessibilityLabel="Archive card" testID="archive-card" onPress={() => remove('Archive')}
                  leading={<Badge icon="archivebox" color="#FF9500" size={32} glyphSize={18} />} />
              ) : null}
              <FormRow label="Delete Card" accessibilityLabel="Delete card" testID="delete-card" role="destructive" onPress={() => remove('Delete')}
                leading={<Badge icon="trash" color="#FF3B30" size={32} glyphSize={18} />} />
            </FormSection>
          </>
        )}
      </DetailsSheetFrame>
      {/* Not in the sheet, which keeps showing what it had when it slides out: here the question goes at once. */}
      {newLabel === undefined && !removal.asking ? alert : null}
      {removal.alert}
    </>
  );
}
