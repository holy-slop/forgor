import { BottomSheet, Button, Form, HStack, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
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
import { tagIndex } from '../../model';
import { HomeEditor } from '../home/Editor';
import { saveList } from '../home/operations';
import type { HomeServices } from '../home/useHome';
import { DueDatePicker } from './details/DueDatePicker';
import { FieldText } from './details/FieldText';
import { ListPicker } from './details/ListPicker';
import { TagEditor } from './details/TagEditor';
import { moveBatch, roots, clearIds, type Bulk } from './listLogic';

export type Panel =
  | { kind: 'clear'; months: number }
  | { kind: 'section'; section?: Section }
  | { kind: 'info' | 'delete' | 'tag' | 'date' | 'move' };
export function ListPanel({
  panel,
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
  const [due, setDue] = useState<string>();
  const [tags, setTags] = useState<string[]>([]);
  const [list, setList] = useState(url);
  const [moves, setMoves] = useState<string[]>();
  const [now] = useState(() => new Date());
  const locked = busy || snap.reserved || account.moving;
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
              : 'Delete Reminders';
  const invalid =
    panel.kind === 'section'
      ? !name.trim()
      : panel.kind === 'move'
        ? list === url || !!snap.refusedEdit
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
      const queue = moves ?? roots(controller.getSnapshot().ui.tasks, ids);
      const remaining = await moveBatch(queue, (uid) => {
        if (controller.getSnapshot().refusedEdit || store.getSnapshot().moving) throw new Error();
        return store.moveTask(url, uid, list);
      });
      if (remaining.length) {
        setMoves(remaining);
        const notice = store.getSnapshot().notice;
        store.clearNotice();
        throw new Error(notice || 'Move incomplete. Retry to finish.');
      }
    } else if (destructive && controller.getSnapshot().ui.tasks !== snap.ui.tasks) {
      throw new Error('Reminders changed. Check the selection and try again.');
    } else if (
      panel.kind === 'info' ||
      !apply(targets, destructive ? 'delete' : panel.kind === 'tag' ? { tags } : { due })
    )
      throw new Error('Changes could not be saved.');
  }
  const done = destructive ? 'Delete' : moves ? 'Retry' : 'Done';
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
              <Button
                label="Cancel"
                testID="panel-cancel"
                modifiers={[accessibilityLabel('Cancel'), disabled(locked)]}
                onPress={close}
              />
              <Spacer />
              <Text modifiers={[font({ textStyle: 'headline' })]}>{title}</Text>
              <Spacer />
              <Button
                label={done}
                role={destructive ? 'destructive' : undefined}
                testID="panel-done"
                modifiers={[accessibilityLabel(done + ' ' + title), disabled(locked || snap.readOnly || invalid)]}
                onPress={() => void run(submit)}
              />
            </HStack>
            {error ? <Text>{error}</Text> : null}
            <Form modifiers={[disabled(locked || !!moves)]}>
              {destructive ? (
                <Text>
                  {targets.length
                    ? 'Permanently delete ' +
                      targets.length +
                      ' reminders' +
                      (panel.kind === 'delete' ? ' and their subtasks' : '') +
                      '?'
                    : 'No eligible completed reminders.'}
                </Text>
              ) : null}
              {panel.kind === 'section' ? (
                <FieldText
                  initial={name}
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
                <Text>With Date off, Done removes due dates and repeats from the selected reminders.</Text>
              ) : null}
              {panel.kind === 'date' ? <DueDatePicker value={due} onChange={setDue} accent={accent} /> : null}
              {panel.kind === 'move' ? (
                <ListPicker lists={account.lists} value={list} onChange={setList} accent={accent} />
              ) : null}
              {panel.kind === 'move' && snap.refusedEdit ? (
                <Text>Resolve the unsaved title edit before moving.</Text>
              ) : null}
            </Form>
          </>
        )}
      </VStack>
    </BottomSheet>
  );
}
