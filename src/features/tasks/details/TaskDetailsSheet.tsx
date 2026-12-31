import { Button, Section, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, disabled, padding } from '@expo/ui/swift-ui/modifiers';

import { NoticeAlert } from '../../../ui/components/NoticeAlert';
import { DetailsSheetFrame } from '../../../ui/details/DetailsSheetFrame';
import { TagCombobox } from '../../../ui/details/TagCombobox';
import { rowChrome, secondaryText } from '../../../ui/theme';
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
    presented, uid, chosen, lists, accent, locked, dirty, cancel, patch, nested, readOnly, draft, latestDraft, done, doneDisabled, formDisabled,
    notice, tags, subtasks, openSubtask, addSubtask, chooseList,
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
      {!draft ? (
        <Section>
          <VStack alignment="leading" spacing={12} modifiers={[padding({ vertical: 8 })]}>
            <Text>This task is no longer in the list.</Text>
            <Button label="Close" testID="details-close" onPress={cancel}
              modifiers={[buttonStyle('borderless'), disabled(locked), accessibilityLabel('Close')]} />
          </VStack>
        </Section>
      ) : (
        <>
          <Section>
            <FieldText
              testID="details-title"
              label="Title"
              initial={draft.title}
              placeholder="Title"
              onChange={(title) => patch({ title })}
            />
            <FieldText
              testID="details-notes"
              label="Notes"
              initial={draft.notes}
              placeholder="Notes"
              multiline
              onChange={(notes) => patch({ notes })}
            />
            <FieldText
              testID="details-url"
              label="URL"
              initial={draft.url}
              placeholder="URL"
              url
              onChange={(url) => patch({ url })}
            />
          </Section>
          <DueDatePicker value={draft.due} accent={accent} onChange={(due) => patch({ due })} />
          {draft.due ? (
            <RepeatPicker
              value={draft.recurrence}
              due={draft.due}
              accent={accent}
              onChange={(recurrence) => patch({ recurrence })}
            />
          ) : null}
          <Section title="Tags">
            <TagCombobox
              testID="tag"
              applied={draft.tags}
              current={() => latestDraft()?.tags ?? []}
              onChange={(tags) => patch({ tags })}
              placeholder="Add Tag"
              {...tags}
            />
          </Section>
          <SubtaskList
            subtasks={subtasks}
            pending={draft.newSubtasks}
            typed={draft.typedSubtask}
            accent={accent}
            onOpen={openSubtask}
            onAdd={addSubtask}
            onType={(typedSubtask) => patch({ typedSubtask })}
          />
          <ListPicker
            value={chosen}
            lists={lists}
            onChange={chooseList}
          />
          {readOnly ? (
            <Section>
              <Text modifiers={[...rowChrome(10), secondaryText]}>This list is read-only.</Text>
            </Section>
          ) : null}
        </>
      )}
    </DetailsSheetFrame>
  );
}
