import { BottomSheet, Button, Form, HStack, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  bold,
  disabled,
  font,
  padding,
  presentationDetents,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { useEffect, useState, useSyncExternalStore } from 'react';

import type { AccountStore } from '../../../data/accountStore';
import type { LocalMeta, Section as ListSection } from '../../../data/local';
import { childrenOf, tagIndex } from '../../../model';
import { NoticeAlert } from '../../../ui/components/NoticeAlert';
import { DEFAULT_LIST_COLOR, secondaryText } from '../../../ui/theme';
import { applyDraft, draftFromTask, type TaskDraft } from './draft';
import { DueDatePicker } from './DueDatePicker';
import { FieldText } from './FieldText';
import { ListPicker } from './ListPicker';
import { RepeatPicker } from './RepeatPicker';
import { SectionPicker } from './SectionPicker';
import { SubtaskList } from './SubtaskList';
import { TagEditor } from './TagEditor';

/** What the sheet needs from the app: the account store and (when available) the local metadata. */
export interface DetailsEnv {
  store: AccountStore;
  /** Sections live here; without it the Section row is not offered. */
  meta?: LocalMeta;
}

export interface DetailsTarget {
  listUrl: string;
  uid: string;
}

/**
 * Apple Reminders' "Details" screen as a sheet over any list (or, later, a smart list: pass the
 * owning list's URL and the task's uid). Cancel (or swiping the sheet down) discards the draft;
 * Done applies every edit in one controller update, then moves the task to another list through
 * the account store when the List picker was changed.
 */
export function TaskDetailsSheet({
  env,
  target,
  onClose,
  onOpenTask,
}: {
  env: DetailsEnv;
  /** The task to show; null keeps the sheet closed. */
  target: DetailsTarget | null;
  onClose: () => void;
  /** A subtask was tapped: the host switches the target. */
  onOpenTask: (target: DetailsTarget) => void;
}) {
  return (
    <BottomSheet isPresented={!!target} onIsPresentedChange={(shown) => { if (!shown) onClose(); }}>
      {target ? (
        <DetailsForm key={`${target.listUrl}\n${target.uid}`} env={env} target={target} onClose={onClose} onOpenTask={onOpenTask} />
      ) : null}
    </BottomSheet>
  );
}

function DetailsForm({
  env,
  target,
  onClose,
  onOpenTask,
}: {
  env: DetailsEnv;
  target: DetailsTarget;
  onClose: () => void;
  onOpenTask: (target: DetailsTarget) => void;
}) {
  const { store, meta } = env;
  const { uid } = target;
  const account = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [listUrl, setListUrl] = useState(target.listUrl);
  const controller = store.controllerFor(listUrl);
  const controllerSnap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const tasks = controllerSnap.ui.tasks;
  const task = tasks[uid];

  const [draft, setDraft] = useState<TaskDraft | undefined>(() => (task ? draftFromTask(task) : undefined));
  const patch = (change: Partial<TaskDraft>) => setDraft((d) => (d ? { ...d, ...change } : d));

  // The list picked in the sheet, and the section within it (sections are local to each list).
  const [chosenList, setChosenList] = useState(target.listUrl);
  const [sectionId, setSectionId] = useState<string | undefined>(undefined);
  const [savedSection, setSavedSection] = useState<string | undefined>(undefined);
  const [sections, setSections] = useState<readonly ListSection[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!meta) return;
    let live = true;
    Promise.all([meta.getSections(chosenList), meta.getMembership(chosenList)])
      .then(([list, membership]) => {
        if (!live) return;
        setSections(list);
        // Only the task's own list has a saved section; another list starts at None.
        const current = chosenList === listUrl ? membership[uid] : undefined;
        setSectionId(current);
        if (chosenList === listUrl) setSavedSection(current);
      })
      .catch(() => live && setSections([]));
    return () => {
      live = false;
    };
  }, [meta, chosenList, listUrl, uid]);

  if (!task || !draft) {
    return (
      <VStack spacing={12} modifiers={[padding({ all: 24 })]}>
        <Text>This task is no longer in the list.</Text>
        <Button label="Close" testID="details-close" onPress={onClose} modifiers={[accessibilityLabel('Close')]} />
      </VStack>
    );
  }

  const info = account.lists.find((l) => l.url === chosenList) ?? account.lists.find((l) => l.url === listUrl);
  const accent = info?.color || DEFAULT_LIST_COLOR;
  const locked = controllerSnap.readOnly || controllerSnap.reserved || account.moving || busy;
  const subtasks = childrenOf(tasks, uid);

  /** Step 1 of Done: the task's own edits, one controller update. False when refused. */
  const applyEdits = (): boolean => {
    const next = applyDraft(tasks, uid, draft, new Date().toISOString());
    if (next !== tasks && !controller.dispatch({ type: 'setTasks', tasks: next })) {
      // Refused (read-only list, a move holds it): keep the draft and say why.
      setMessage(controllerSnap.notice ?? controller.getSnapshot().notice ?? 'Your changes could not be saved.');
      controller.clearNotice();
      return false;
    }
    patch({ newSubtasks: [] });
    return true;
  };

  const saveSection = async (to: string) => {
    if (!meta) return;
    const membership = { ...(await meta.getMembership(to)) };
    if (sectionId) membership[uid] = sectionId;
    else delete membership[uid];
    await meta.setMembership(to, membership);
    if (to !== listUrl) {
      const old = { ...(await meta.getMembership(listUrl)) };
      delete old[uid];
      await meta.setMembership(listUrl, old);
    }
  };

  const done = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!applyEdits()) return;
      let owner = listUrl;
      if (chosenList !== listUrl) {
        const result = await store.moveTask(listUrl, uid, chosenList);
        const complete = result.placement === 'done' && result.remaining.length === 0 && !result.failed;
        if (!complete) {
          // Stay open: say what happened; the task may be in either list now.
          const where = store.task(chosenList, uid) ? chosenList : listUrl;
          setMessage(store.getSnapshot().notice ?? result.failed?.message ?? 'The task could not be moved.');
          store.clearNotice();
          if (where !== listUrl) setListUrl(where);
          setChosenList(where);
          return;
        }
        owner = chosenList;
      }
      if (meta && (sectionId !== savedSection || owner !== listUrl)) await saveSection(owner);
      onClose();
    } catch {
      setMessage('Your changes could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const openSubtask = (child: string) => {
    if (busy || !applyEdits()) return;
    onOpenTask({ listUrl, uid: child });
  };

  return (
    <VStack spacing={0} modifiers={[tint(accent), presentationDetents(['large'])]}>
      <HStack modifiers={[padding({ horizontal: 20, top: 18, bottom: 8 })]}>
        <Button label="Cancel" testID="details-cancel" onPress={onClose} modifiers={[accessibilityLabel('Cancel')]} />
        <Spacer />
        <Text modifiers={[font({ textStyle: 'headline' })]}>Details</Text>
        <Spacer />
        <Button
          label="Done"
          testID="details-done"
          onPress={() => void done()}
          modifiers={[bold(), disabled(locked), accessibilityLabel('Done')]}
        />
      </HStack>
      <Form modifiers={[disabled(controllerSnap.readOnly)]}>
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
        <DueDatePicker value={draft.due} accent={accent} onChange={(due) => patch({ due, recurrence: due ? draft.recurrence : undefined })} />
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
          value={chosenList}
          lists={account.lists}
          accent={accent}
          onChange={(url) => {
            setChosenList(url);
            setSectionId(undefined);
          }}
        />
        {meta ? <SectionPicker value={sectionId} sections={sections} accent={accent} onChange={setSectionId} /> : null}
        <SubtaskList
          subtasks={subtasks}
          pending={draft.newSubtasks}
          accent={accent}
          onOpen={openSubtask}
          onAdd={(title) => patch({ newSubtasks: [...draft.newSubtasks, title] })}
        />
        {controllerSnap.readOnly ? (
          <Section>
            <Text modifiers={[secondaryText]}>This list is read-only.</Text>
          </Section>
        ) : null}
      </Form>
      <NoticeAlert title="Note" message={message} onDismiss={() => setMessage(undefined)} />
    </VStack>
  );
}
