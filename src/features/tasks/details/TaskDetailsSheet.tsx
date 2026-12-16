import { BottomSheet, Button, Form, HStack, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  bold,
  buttonStyle,
  disabled,
  font,
  interactiveDismissDisabled,
  padding,
  presentationDetents,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { DetailsSession, type DetailsEnv, type DetailsTarget } from './session';
import { childrenOf, tagIndex } from '../../../model';
import { NoticeAlert } from '../../../ui/components/NoticeAlert';
import { DEFAULT_LIST_COLOR, rowChrome, secondaryText } from '../../../ui/theme';
import { LIST_UNAVAILABLE } from '../listLogic';
import type { TaskDraft } from './draft';
import { DueDatePicker } from './DueDatePicker';
import { FieldText } from './FieldText';
import { ListPicker } from './ListPicker';
import { RepeatPicker } from './RepeatPicker';
import { SectionPicker } from './SectionPicker';
import { SubtaskList } from './SubtaskList';
import { TagEditor } from './TagEditor';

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
  const account = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const controller = store.controllerFor(f.owner);
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { uid, chosen, draft, sections, section, status, retry } = f;
  const locked = snap.reserved || account.moving || f.busy;
  const available = account.lists.some(l => l.url === f.owner);
  const disabledForm = locked || snap.readOnly || !!retry || !available;
  const accent = account.lists.find(l => l.url === chosen)?.color || DEFAULT_LIST_COLOR;
  // Native events can arrive after a child has replaced the displayed form.
  const active = () => session.snapshot().uid === uid;
  const patch = (change: Partial<TaskDraft>) => { if (active()) session.patch(change); };
  const cancel = () => { if (active()) session.cancel(); };

  useEffect(() => { void session.load(target.listUrl); }, [session, target.listUrl]);
  // W8g I1: dismiss, once, when the owning list is deleted or unshared.
  const reported = useRef(false);
  useEffect(() => {
    if (available || reported.current) return;
    reported.current = true;
    setPresented(false);
    onUnavailable?.(LIST_UNAVAILABLE);
  }, [available, onUnavailable]);

  return (
    <BottomSheet
      isPresented={presented}
      onIsPresentedChange={shown => { if (!shown) session.cancel(); }}
      onDismiss={onClose}>
      <VStack key={uid} spacing={0} modifiers={[
        tint(accent), presentationDetents(['large']), interactiveDismissDisabled(locked || f.nested),
      ]}>
        {!draft || (!snap.ui.tasks[uid] && !retry) ? (
          <VStack spacing={12} modifiers={[padding({ all: 24 })]}>
            <Text>This task is no longer in the list.</Text>
            <Button label="Close" testID="details-close" onPress={cancel}
              modifiers={[buttonStyle('borderless'), disabled(locked), accessibilityLabel('Close')]} />
          </VStack>
        ) : (
          <>
            <HStack modifiers={[padding({ horizontal: 20, top: 18, bottom: 8 })]}>
              <Button label="Cancel" testID="details-cancel" onPress={cancel} modifiers={[buttonStyle('borderless'), disabled(locked), accessibilityLabel('Cancel')]} />
              <Spacer />
              <Text modifiers={[font({ textStyle: 'headline' })]}>Details</Text>
              <Spacer />
              <Button
                label="Done"
                testID="details-done"
                onPress={() => { if (active()) void session.done(); }}
                modifiers={[buttonStyle('borderless'), bold(), disabled(locked || snap.readOnly || !available || status !== 'ready'), accessibilityLabel('Done')]}
              />
            </HStack>
            <Form modifiers={[disabled(disabledForm)]}>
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
              <TagEditor
                value={draft.tags}
                index={tagIndex(account.tasks)}
                accent={accent}
                onChange={(tags) => patch({ tags })}
              />
              <ListPicker
                value={chosen}
                lists={account.lists}
                accent={accent}
                onChange={url => { if (active() && url !== chosen) void session.load(url); }}
              />
              {status === 'loading' ? <Text modifiers={rowChrome(10)}>Loading sections…</Text> : null}
              {status === 'error' ? (
                <Button testID="retry-sections" label="Could not load sections. Retry"
                  modifiers={[...rowChrome(10), accessibilityLabel('Retry loading sections')]}
                  onPress={() => { if (active()) void session.load(chosen); }} />
              ) : null}
              {meta && (!snap.ui.tasks[uid]?.parentUid || chosen !== f.owner) ? <SectionPicker value={section} sections={sections} accent={accent}
                onChange={id => { if (active()) session.select(chosen, id); }} /> : null}
              <SubtaskList
                subtasks={childrenOf(snap.ui.tasks, uid)}
                pending={draft.newSubtasks}
                accent={accent}
                onOpen={child => { if (active()) session.open(child); }}
                onAdd={(title) => patch({ newSubtasks: [...draft.newSubtasks, title] })}
              />
              {snap.readOnly ? (
                <Section>
                  <Text modifiers={[...rowChrome(10), secondaryText]}>This list is read-only.</Text>
                </Section>
              ) : null}
            </Form>
            <NoticeAlert title="Note" message={f.message}
              eventKey={String(f.messageId ?? 'none')}
              onDismiss={key => session.clearMessage(Number(key))} />
          </>
        )}
      </VStack>
    </BottomSheet>
  );
}
