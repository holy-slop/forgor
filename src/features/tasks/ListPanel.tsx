import { BottomSheet, Button, Form, HStack, Spacer, Text, VStack } from '@expo/ui/swift-ui';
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
import type { Section } from '../../data/local';
import type { TaskListController } from '../../data/taskListController';
import { isAllDay, tagIndex } from '../../model';
import { HomeEditor } from '../home/Editor';
import { saveList } from '../home/operations';
import type { HomeServices } from '../home/useHome';
import { DueDatePicker } from './details/DueDatePicker';
import { FieldText } from './details/FieldText';
import { ListPicker } from './details/ListPicker';
import { TagEditor } from './details/TagEditor';
import { planMove, blocksMove, datePatch, type MoveBatch, clearIds, type Bulk } from './listLogic';

export type Panel =
  | { kind: 'clear'; months: number }
  | { kind: 'section'; section?: Section }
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
  apply,
  saveSection,
  onClose,
  icon,
}: {
  panel: Panel;
  batch?: MoveBatch;
  runMove: (plan: MoveBatch) => Promise<void>;
  moving: boolean;
  controller: TaskListController;
  services: HomeServices;
  accent: string;
  ids: string[];
  apply: (ids: string[], action: Bulk) => boolean;
  saveSection: (name: string, section?: Section) => void;
  onClose: (success: boolean) => void;
  icon?: string;
}) {
  const { store } = services;
  const account = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const url = controller.listUrl;
  const item = account.lists.find((l) => l.url === url);
  const [presented, setPresented] = useState(true);
  const success = useRef(false);
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState(panel.kind === 'section' ? (panel.section?.name ?? '') : '');
  const [due, setDue] = useState<string | null>();
  const patch = datePatch(due);
  const [tags, setTags] = useState<string[]>([]);
  const [list, setList] = useState(url);
  const plan = panel.kind === 'move' ? (batch ?? planMove(snap.ui.tasks, ids, url, list)) : undefined;
  const refused = plan && blocksMove(plan, snap.ui.tasks, snap.refusedEdit?.uid);
  const complete = !moving && !!batch && !batch.message;
  const [now] = useState(() => new Date());
  const locked = moving || busy || snap.reserved || account.moving;
  const destructive = panel.kind === 'delete' || panel.kind === 'clear';
  const targets = panel.kind === 'clear' ? clearIds(snap.ui.tasks, panel.months, now) : ids;
  const title =
    panel.kind === 'section'
      ? panel.section
        ? 'Rename Section'
        : 'Add Section'
      : panel.kind === 'move'
        ? 'Move to List'
        : panel.kind === 'date'
          ? 'Date'
          : panel.kind === 'tag'
            ? 'Add Tags'
            : panel.kind === 'clear'
              ? 'Clear Completed'
              : targets.length === 1 ? 'Delete Reminder' : 'Delete Reminders';
  const reminderCount = targets.length === 1 ? '1 reminder' : `${targets.length} reminders`;
  const subtasks = targets.length === 1 ? ' and its subtasks' : ' and their subtasks';
  const invalid =
    panel.kind === 'section'
      ? !name.trim()
      : panel.kind === 'move'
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
      setError(e instanceof Error ? e.message : 'Could not save. Try again.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  async function submit() {
    if (panel.kind === 'section') saveSection(name.trim(), panel.section);
    else if (panel.kind === 'move') {
      if (!plan) return;
      await runMove(plan);
      return;
    } else if (destructive && controller.getSnapshot().ui.tasks !== snap.ui.tasks) {
      throw new Error('Reminders changed. Check the selection and try again.');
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
  }
  const done = destructive ? 'Delete' : batch && !complete ? 'Retry' : 'Done';
  return (
    <BottomSheet
      isPresented={presented}
      onIsPresentedChange={(shown) => {
        if (!shown) close();
      }}
      onDismiss={() => onClose(success.current)}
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
            save={(draft) =>
              void run(async () => {
                try {
                  await saveList(services, draft, url);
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
              {destructive ? (
                <Text>
                  {targets.length
                    ? `Permanently delete ${reminderCount}${panel.kind === 'delete' ? subtasks : ''}?`
                    : 'No eligible completed reminders.'}
                </Text>
              ) : null}
              {panel.kind === 'section' ? (
                <FieldText
                  initial={name}
                  autoFocus={!panel.section}
                  placeholder="Section Name"
                  testID="section-name"
                  label="Section Name"
                  onChange={setName}
                />
              ) : null}
              {panel.kind === 'tag' ? (
                <TagEditor value={tags} index={tagIndex(account.tasks)} accent={accent} onChange={setTags} />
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
                <ListPicker lists={account.lists} value={list} onChange={setList} accent={accent} />
              ) : null}
              {batch ? (
                <Text>
                  {'Destination: ' +
                    (account.lists.find((l) => l.url === batch.to)?.displayName ?? 'Unavailable')}
                </Text>
              ) : null}
              {batch ? (
                <Text>
                  {batch.items.filter((i) => i.status === 'Moved' || i.status === 'Section pending').length +
                    ' moved · ' +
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
