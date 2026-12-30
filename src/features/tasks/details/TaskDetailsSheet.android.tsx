import { FormRow, FormSection } from '../../../ui/components/Form';
import { NoticeAlert } from '../../../ui/components/NoticeAlert';
import { DetailsSheetFrame } from '../../../ui/details/DetailsSheetFrame';
import { TagCombobox } from '../../../ui/details/TagCombobox';
import { useBack } from '../../../ui/useBack';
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
    presented, uid, chosen, lists, accent, locked, dirty, cancel, patch, nested, readOnly, draft, done, doneDisabled, formDisabled,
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
      dismissDisabled={locked || nested}
      cancelDisabled={locked}
      doneDisabled={doneDisabled}
      formDisabled={formDisabled}
      tint={accent}
      contentKey={uid}
      footer={draft ? <NoticeAlert title="Note" {...notice} /> : null}>
      {/* With changes the frame asks instead. */}
      <BackToParent enabled={nested && !dirty && !locked} onBack={cancel} />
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
            <TagCombobox testID="tag" applied={draft.tags} onChange={applied => patch({ tags: applied })} placeholder="Add Tag" {...tags} />
          </FormSection>
          <SubtaskList subtasks={subtasks} pending={draft.newSubtasks} accent={accent} onOpen={openSubtask}
            onAdd={title => patch({ newSubtasks: [...draft.newSubtasks, title] })} />
          <ListPicker value={chosen} lists={lists} onChange={chooseList} />
          {readOnly ? <FormSection><FormRow label="This list is read-only." /></FormSection> : null}
        </>
      )}
    </DetailsSheetFrame>
  );
}

/** Back in a subtask's page. It has to be inside the sheet, whose window gets Back. */
function BackToParent({ enabled, onBack }: { enabled: boolean; onBack(): void }) {
  useBack(enabled, onBack);
  return null;
}
