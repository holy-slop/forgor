import { Button, Section, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, disabled, padding } from '@expo/ui/swift-ui/modifiers';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { DetailsSession, type DetailsEnv, type DetailsTarget } from './session';
import { childrenOf, tagIndex } from '../../../model';
import { NoticeAlert } from '../../../ui/components/NoticeAlert';
import { DetailsSheetFrame } from '../../../ui/details/DetailsSheetFrame';
import { TagCombobox } from '../../../ui/details/TagCombobox';
import { useTagColor } from '../../../ui/TagColorContext';
import { DEFAULT_LIST_COLOR, rowChrome, secondaryText } from '../../../ui/theme';
import { LIST_UNAVAILABLE } from '../listLogic';
import { isDraftDirty, tagOptions, type TaskDraft } from './draft';
import { DueDatePicker } from './DueDatePicker';
import { FieldText } from './FieldText';
import { ListPicker } from './ListPicker';
import { RepeatPicker } from './RepeatPicker';
import { SubtaskList } from './SubtaskList';
import { useRecentTags } from './useRecentTags';

export type { DetailsEnv, DetailsTarget } from './session';

interface SheetProps {
  env: DetailsEnv;
  target: DetailsTarget | null;
  onClose: () => void;
  /**
   * The task's list left the browseable inventory: the sheet closes itself (its draft can't be
   * saved) and reports why, for the screen to show.
   */
  onUnavailable?: (message: string) => void;
}

export function TaskDetailsSheet({ env, target, onClose, onUnavailable }: SheetProps) {
  return target ? (
    <Presentation key={JSON.stringify(target)} env={env} target={target} onClose={onClose} onUnavailable={onUnavailable} />
  ) : null;
}

function Presentation({ env, target, onClose, onUnavailable }: SheetProps & { target: DetailsTarget }) {
  const [presented, setPresented] = useState(true);
  const [session] = useState(() => new DetailsSession(env, target, () => setPresented(false)));
  const f = useSyncExternalStore(session.subscribe, session.snapshot);
  const { store, meta } = env;
  const recentTags = useRecentTags(meta);
  const tagColor = useTagColor();
  const account = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const knownTags = tagIndex(account.tasks);
  const controller = store.controllerFor(f.owner);
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { uid, chosen, draft, retry } = f;
  const locked = snap.reserved || account.moving || f.busy;
  const available = account.lists.some(l => l.url === f.owner);
  const disabledForm = locked || snap.readOnly || !!retry || !available;
  const accent = account.lists.find(l => l.url === chosen)?.color || DEFAULT_LIST_COLOR;
  // Native events can arrive after a child has replaced the displayed form.
  const active = () => session.snapshot().uid === uid;
  const patch = (change: Partial<TaskDraft>) => { if (active()) session.patch(change); };
  const cancel = () => { if (active()) session.cancel(); };

  // W8g I1: dismiss, once, when the owning list is deleted or unshared.
  const reported = useRef(false);
  useEffect(() => {
    if (available || reported.current) return;
    reported.current = true;
    setPresented(false);
    onUnavailable?.(LIST_UNAVAILABLE);
  }, [available, onUnavailable]);

  const missing = !draft || (!snap.ui.tasks[uid] && !retry);
  // The move to another list counts as a change too, until it has happened.
  const dirty = !missing && (isDraftDirty(draft) || chosen !== f.owner);

  return (
    <DetailsSheetFrame
      testIDPrefix="details"
      isPresented={presented}
      onCancel={cancel}
      onDone={() => { if (active()) void session.done(); }}
      onDismiss={onClose}
      dirty={dirty}
      dismissDisabled={locked || f.nested}
      cancelDisabled={locked}
      doneDisabled={missing || locked || snap.readOnly || !available}
      formDisabled={missing ? locked : disabledForm}
      tint={accent}
      contentKey={uid}
      footer={missing ? null : (
        <NoticeAlert title="Note" message={f.message}
          eventKey={String(f.messageId ?? 'none')}
          onDismiss={key => session.clearMessage(Number(key))} />
      )}>
      {missing ? (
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
              onChange={(tags) => patch({ tags })}
              options={(typed) => tagOptions({
                known: knownTags, recent: recentTags, applied: draft.tags, typed,
              })}
              known={[...recentTags, ...knownTags.map((e) => e.tag)]}
              color={tagColor}
              placeholder="Add Tag"
            />
          </Section>
          <SubtaskList
            subtasks={childrenOf(snap.ui.tasks, uid)}
            pending={draft.newSubtasks}
            accent={accent}
            onOpen={child => { if (active()) session.open(child); }}
            onAdd={(title) => patch({ newSubtasks: [...draft.newSubtasks, title] })}
          />
          <ListPicker
            value={chosen}
            lists={account.lists}
            onChange={url => { if (active()) session.choose(url); }}
          />
          {snap.readOnly ? (
            <Section>
              <Text modifiers={[...rowChrome(10), secondaryText]}>This list is read-only.</Text>
            </Section>
          ) : null}
        </>
      )}
    </DetailsSheetFrame>
  );
}
