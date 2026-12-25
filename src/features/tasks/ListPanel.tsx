import { BottomSheet, Button, Form, HStack, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  disabled,
  font,
  interactiveDismissDisabled,
  padding,
  presentationDetents,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { useRef, useState, useSyncExternalStore } from 'react';
import { errorCategory } from '../../data/errorText';
import { STILL_MOVING, withoutMoving } from '../../data/movingLocks';
import type { TaskListController } from '../../data/taskListController';
import { isAllDay, tagIndex, type TaskMap } from '../../model';
import { HomeEditor } from '../home/Editor';
import { saveList } from '../home/operations';
import type { HomeServices } from '../home/useHome';
import { deleteTitle, destructivePrompt } from '../../ui/components/confirm';
import { useEditingActivity } from '../../ui/editingActivity';
import { TagCombobox } from '../../ui/details/TagCombobox';
import { useTagColor } from '../../ui/TagColorContext';
import { DueDatePicker } from './details/DueDatePicker';
import { tagOptions } from './details/draft';
import { ListPicker } from './details/ListPicker';
import { useRecentTags } from './details/useRecentTags';
import { planMove, blocksMove, datePatch, type MoveBatch, clearIds, type Bulk } from './listLogic';

const NONE: TaskMap = {};

export type Panel =
  | { kind: 'clear'; months: number }
  | { kind: 'info' | 'delete' | 'tag' | 'date' | 'move' };
export function ListPanel({
  panel,
  batch,
  runMove,
  moving,
  controller,
  services,
  accent,
  ids,
  arriving = NONE,
  apply,
  onClose,
  icon,
  deleteList,
  onDeleted,
}: {
  panel: Panel;
  batch?: MoveBatch;
  runMove: (plan: MoveBatch) => Promise<void>;
  moving: boolean;
  controller: TaskListController;
  services: HomeServices;
  accent: string;
  ids: string[];
  /** Selected rows a queued move brings here (still in their source list): they can only be moved. */
  arriving?: TaskMap;
  apply: (ids: string[], action: Bulk) => boolean;
  onClose: (success: boolean) => void;
  icon?: string;
  /** Delete List: resolves with the message to show, or undefined once deleted. */
  deleteList?: () => Promise<string | undefined>;
  /** After a deletion, once the sheet has closed. */
  onDeleted?: () => void;
}) {
  const { store, meta } = services;
  const recentTags = useRecentTags(meta);
  const tagColor = useTagColor();
  const account = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const knownTags = panel.kind === 'tag' ? tagIndex(account.tasks) : [];
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const url = controller.listUrl;
  // Keep showing the list's settings while the sheet closes after Delete List removed it.
  const [kept, setKept] = useState(account.lists.find((l) => l.url === url));
  const found = account.lists.find((l) => l.url === url);
  if (found && found !== kept) setKept(found);
  const item = found ?? kept;
  const [presented, setPresented] = useState(true);
  // An open panel holds a draft: the conflict editor waits for it.
  useEditingActivity(presented);
  const success = useRef(false);
  const deleted = useRef(false);
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [due, setDue] = useState<string | null>();
  const patch = datePatch(due);
  const [tags, setTags] = useState<string[]>([]);
  const [list, setList] = useState(url);
  const plan = panel.kind === 'move' ? (batch ?? planMove({ ...snap.ui.tasks, ...arriving }, ids, url, list)) : undefined;
  const refused = plan && blocksMove(plan, snap.ui.tasks, snap.refusedEdit?.uid);
  const complete = !moving && !!batch && !batch.message;
  const [now] = useState(() => new Date());
  const locked = moving || busy || snap.reserved || account.moving;
  const destructive = panel.kind === 'delete' || panel.kind === 'clear';
  // A subtree a queued move takes away is not this list's to clear.
  const targets = panel.kind === 'clear' ? clearIds(withoutMoving(snap.ui.tasks, snap.movingTo), panel.months, now) : ids;
  const title =
    panel.kind === 'move'
      ? 'Move to List'
      : panel.kind === 'date'
        ? 'Date'
        : panel.kind === 'tag'
          ? 'Add Tags'
          : panel.kind === 'clear'
            ? 'Clear Completed'
            : deleteTitle(targets.length);
  const invalid =
    panel.kind === 'move'
      ? !plan?.items.length || plan.to === url || !!refused
      : panel.kind === 'date'
        ? !patch
        : panel.kind === 'tag'
          ? !tags.length
          : destructive && !targets.length;
  function close() {
    if (!working.current) setPresented(false);
  }
  async function run(operation: () => Promise<void>) {
    if (working.current || store.getSnapshot().moving || controller.getSnapshot().reserved || snap.readOnly)
      return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      await operation();
      if (panel.kind === 'move') return;
      success.current = true;
      setPresented(false);
    } catch (e) {
      // Offline is silent: the change waits and syncs once back online.
      if (errorCategory(e) !== 'offline') setError(e instanceof Error ? e.message : 'Could not save. Try again.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  async function submit() {
    if (panel.kind === 'move') {
      if (!plan) return;
      await runMove(plan);
      return;
    } else if (destructive && controller.getSnapshot().ui.tasks !== snap.ui.tasks) {
      throw new Error('Reminders changed. Check the selection and try again.');
    } else if (targets.some((id) => arriving[id])) {
      throw new Error(STILL_MOVING);
    } else if (
      panel.kind === 'info' ||
      !apply(
        targets,
        panel.kind === 'clear'
          ? 'clear'
          : destructive
            ? 'delete'
            : panel.kind === 'tag'
              ? { tags }
              : (patch ?? {}),
      )
    )
      throw new Error('Changes could not be saved.');
    // Best effort: a failed write only loses the recency hint.
    if (panel.kind === 'tag') meta.noteTagsUsed(tags).catch(() => {});
  }
  const done = destructive ? 'Delete' : batch && !complete ? 'Retry' : 'Done';
  return (
    <BottomSheet
      isPresented={presented}
      onIsPresentedChange={(shown) => {
        if (!shown) close();
      }}
      onDismiss={() => {
        onClose(success.current);
        if (deleted.current) onDeleted?.();
      }}
    >
      <VStack
        modifiers={[
          presentationDetents([destructive ? 'medium' : 'large']),
          interactiveDismissDisabled(locked),
          tint(accent),
        ]}
      >
        {panel.kind === 'info' && item ? (
          <HomeEditor
            editor={{ kind: 'List', item: { ...item, icon: item.icon || icon } }}
            lists={account.lists}
            blocked={locked || snap.readOnly}
            error={error}
            retryCleanup={false}
            close={close}
            remove={deleteList && !item.readOnly && !snap.readOnly ? () => void run(async () => {
              const failure = await deleteList();
              if (failure) throw new Error(failure);
              deleted.current = true;
            }) : undefined}
            save={(draft) =>
              void run(async () => {
                try {
                  await saveList({ collections: store.collections, meta }, draft, url);
                  await store.refresh({ full: true });
                } catch {
                  throw new Error('Could not update list information. Try again.');
                }
              })
            }
          />
        ) : (
          <>
            <HStack modifiers={[padding({ all: 16 })]}>
              {!complete ? (
                <Button
                  label="Cancel"
                  testID="panel-cancel"
                  modifiers={[buttonStyle('borderless'), accessibilityLabel('Cancel'), disabled(locked)]}
                  onPress={close}
                />
              ) : null}
              <Spacer />
              <Text modifiers={[font({ textStyle: 'headline' })]}>{title}</Text>
              <Spacer />
              <Button
                label={done}
                role={destructive ? 'destructive' : undefined}
                testID="panel-done"
                modifiers={[buttonStyle('borderless'),
                  accessibilityLabel(complete ? done : done + ' ' + title),
                  disabled(locked || (!complete && (snap.readOnly || invalid))),
                ]}
                onPress={() => {
                  if (complete) close();
                  else if (!invalid) void run(submit);
                }}
              />
            </HStack>
            {error ? <Text>{error}</Text> : null}
            <Form modifiers={[disabled(locked)]}>
              {destructive ? <Text>{destructivePrompt(panel.kind === 'delete' ? 'delete' : 'clear', targets.length)}</Text> : null}
              {panel.kind === 'tag' ? (
                <Section title="Tags">
                  <TagCombobox
                    testID="tag"
                    applied={tags}
                    onChange={setTags}
                    options={(typed) => tagOptions({
                      known: knownTags, recent: recentTags, applied: tags, typed,
                    })}
                    known={[...recentTags, ...knownTags.map((e) => e.tag)]}
                    color={tagColor}
                    placeholder="Add Tag"
                  />
                </Section>
              ) : null}
              {panel.kind === 'date' && !due ? (
                <Button
                  label={
                    due === null
                      ? 'Will remove due dates and their repeats'
                      : 'Remove Due Dates and Their Repeats'
                  }
                  testID="clear-due"
                  modifiers={[accessibilityLabel('Remove due dates and their repeats')]}
                  onPress={() => setDue(null)}
                />
              ) : null}
              {panel.kind === 'date' ? (
                <>
                  {due && isAllDay(due) ? <Text>Leave Time off to keep individual reminder times.</Text> : null}
                  <DueDatePicker value={due ?? undefined} onChange={setDue} accent={accent} />
                </>
              ) : null}
              {panel.kind === 'move' && !batch ? (
                <ListPicker lists={account.lists} value={list} onChange={setList} />
              ) : null}
              {batch ? (
                <Text>
                  {'Destination: ' +
                    (account.lists.find((l) => l.url === batch.to)?.displayName ?? 'Unavailable')}
                </Text>
              ) : null}
              {batch ? (
                <Text>
                  {batch.items.filter((i) => i.status === 'Moved').length +
                    ' moved · ' +
                    (batch.items.some((i) => i.status === 'Pending')
                      ? batch.items.filter((i) => i.status === 'Pending').length + ' pending (offline) · '
                      : '') +
                    batch.items.filter((i) => i.status === 'Waiting').length +
                    ' waiting'}
                </Text>
              ) : null}
              {batch?.message ? <Text>{batch.message}</Text> : null}
              {batch?.items.map((i) => (
                <Text key={i.uid}>{i.title + ' — ' + i.status}</Text>
              ))}
              {refused ? <Text>Resolve the unsaved title edit before moving.</Text> : null}
            </Form>
          </>
        )}
      </VStack>
    </BottomSheet>
  );
}
