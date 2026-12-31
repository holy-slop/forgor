import { FormRow, FormSection } from '../../../ui/components/Form';
import { NoticeAlert } from '../../../ui/components/NoticeAlert';
import { DetailsSheetFrame } from '../../../ui/details/DetailsSheetFrame';
import { TagCombobox } from '../../../ui/details/TagCombobox';
import { DueDatePicker } from './DueDatePicker';
import { FieldText } from './FieldText';
import { ListPicker } from './ListPicker';
import { RepeatPicker } from './RepeatPicker';
import type { DetailsTarget } from './session';
import { SubtaskList } from './SubtaskList';
import { useTaskDetails, type TaskDetailsProps } from './useTaskDetails';

export type { DetailsEnv, DetailsTarget } from './session';

export function TaskDetailsSheet({ env, target, onClose, onUnavailable }: TaskDetailsProps) {
  return target ? (
    <Presentation key={JSON.stringify(target)} env={env} target={target} onClose={onClose} onUnavailable={onUnavailable} />
  ) : null;
}

function Presentation({ env, target, onClose, onUnavailable }: TaskDetailsProps & { target: DetailsTarget }) {
  const {
    presented, uid, chosen, lists, accent, locked, dirty, isDirty, cancel, patch, nested, readOnly, draft, latestDraft, done, doneDisabled, formDisabled,
    notice, tags, subtasks, openSubtask, chooseList,
  } = useTaskDetails({ env, target, onUnavailable });
  return (
    <DetailsSheetFrame
      testIDPrefix="details"
      isPresented={presented}
      onCancel={cancel}
      onDone={done}
      onDismiss={onClose}
      dirty={dirty}
      isDirty={isDirty}
      dismissDisabled={locked || nested}
      cancelDisabled={locked}
      doneDisabled={doneDisabled}
      formDisabled={formDisabled}
      tint={accent}
      contentKey={uid}
      footer={draft ? <NoticeAlert title="Note" {...notice} /> : null}>
      {!draft ? (
        <FormSection>
          <FormRow label="This task is no longer in the list." />
          <FormRow label="Close" labelColor={accent} testID="details-close" disabled={locked} onPress={cancel} />
        </FormSection>
      ) : (
        <>
          <FormSection>
            <FieldText testID="details-title" label="Title" initial={draft.title} placeholder="Title" onChange={title => patch({ title })} />
            <FieldText testID="details-notes" label="Notes" initial={draft.notes} placeholder="Notes" multiline onChange={notes => patch({ notes })} />
            <FieldText testID="details-url" label="URL" initial={draft.url} placeholder="URL" url onChange={url => patch({ url })} />
          </FormSection>
          <DueDatePicker value={draft.due} accent={accent} onChange={due => patch({ due })} />
          {draft.due ? (
            <RepeatPicker value={draft.recurrence} due={draft.due} accent={accent} onChange={recurrence => patch({ recurrence })} />
          ) : null}
          <FormSection title="Tags">
            <TagCombobox testID="tag" applied={draft.tags} current={() => latestDraft()?.tags ?? []}
              onChange={applied => patch({ tags: applied })} placeholder="Add Tag" {...tags} />
          </FormSection>
          <SubtaskList subtasks={subtasks} pending={draft.newSubtasks} accent={accent} onOpen={openSubtask}
            onAdd={title => patch({ newSubtasks: [...(latestDraft()?.newSubtasks ?? []), title] })} />
          <ListPicker value={chosen} lists={lists} onChange={chooseList} />
          {readOnly ? <FormSection><FormRow label="This list is read-only." /></FormSection> : null}
        </>
      )}
    </DetailsSheetFrame>
  );
}
