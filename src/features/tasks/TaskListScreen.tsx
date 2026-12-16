import { Button, HStack, Image, List, Menu, Spacer, Text, Toolbar, VStack, ZStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  disabled,
  font,
  listStyle,
  navigationTitle,
  refreshable,
  scrollDismissesKeyboard,
  tint,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Clipboard } from 'react-native';
import type { TaskListController } from '../../data/taskListController';
import { applyFlatMove, type VisibleRow } from '../../model';
import { AddBubble, AddBubbleInset } from '../../ui/components/AddBubble';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { EmptyState, ErrorBanner } from '../../ui/components/States';
import { DEFAULT_LIST_COLOR, rowChrome, secondaryText } from '../../ui/theme';
import type { HomeServices } from '../home/useHome';
import { TaskDetailsSheet, type DetailsTarget } from './details/TaskDetailsSheet';
import {
  bulkEdit,
  clearVerified,
  blocksMove,
  moveBatch,
  groupsFor,
  activePosition,
  visibleList,
  type MoveBatch,
  type Bulk,
  type DraftPosition,
  LIST_UNAVAILABLE,
} from './listLogic';
import { ListPanel, type Panel } from './ListPanel';
import { syncStatus, TaskListToolbar } from './TaskListToolbar';
import { TaskRow } from './TaskRow';
import { useKeyboardHandoff } from './useKeyboardHandoff';
import { useLingeringCompletion } from './useLingeringCompletion';
import { useListMeta } from './useListMeta';
import { useRowActions } from './useRowActions';

const keyExtractor = (row: VisibleRow) => row.uid;

/**
 * FX6 C1: titles typed but not committed when the list went away. They are never sent: the user
 * copies or discards each one (several for one task each get a row).
 */
function KeptRows({ controller }: { controller: TaskListController }) {
  const { kept } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return kept.map(({ id, title }) => (
    <VStack key={id} alignment="leading" spacing={6} modifiers={rowChrome(10)}>
      <Text testID={'kept-' + id}>{'Unsaved title: ' + title}</Text>
      <HStack spacing={16}>
        <Button label="Copy" testID={'kept-copy-' + id} modifiers={[buttonStyle('borderless'), accessibilityLabel('Copy unsaved title')]}
          onPress={() => Clipboard.setString(title)} />
        <Button label="Discard" role="destructive" testID={'kept-discard-' + id}
          modifiers={[buttonStyle('borderless'), accessibilityLabel('Discard unsaved title')]} onPress={() => controller.discardKept(id)} />
      </HStack>
    </VStack>
  ));
}

/** The next one-off notice to present: list-settings notices, then the controller's queue. */
function nextNotice(
  local: readonly { id: number; message: string }[],
  snap: { notice?: string; noticeId?: number },
): { message: string | undefined; eventKey?: string } {
  if (local[0]) return { message: local[0].message, eventKey: 'local:' + local[0].id };
  if (snap.notice !== undefined) return { message: snap.notice, eventKey: 'list:' + snap.noticeId };
  return { message: undefined };
}
export function TaskListScreen({
  controller,
  title,
  color,
  services,
}: {
  controller: TaskListController;
  title: string;
  color?: string;
  services: HomeServices;
}) {
  const { store, meta } = services;
  const account = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const url = controller.listUrl;
  const info = account.lists.find((l) => l.url === url);
  // W8g I1: once the list leaves the browseable inventory, this screen stays unavailable until
  // the user goes back (a list that returns is opened again from Home).
  const [gone, setGone] = useState(false);
  if (!info && !gone) setGone(true);
  const name = info?.displayName ?? title;
  const accent = info?.color || color || DEFAULT_LIST_COLOR;
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const state = snap.ui;
  const readOnly = snap.readOnly || snap.reserved;
  const dispatch = controller.dispatch;
  const local = useListMeta(meta, controller);
  const { sections, membership, sort } = local;
  const [details, setDetails] = useState<DetailsTarget | null>(null);
  const [panel, setPanel] = useState<Panel>();
  const [icon, setIcon] = useState<string>();
  const [selection, setSelection] = useState<Set<string>>();
  const [position, setPosition] = useState<DraftPosition>();
  const [batch, setBatch] = useState<MoveBatch>();
  const moveOwner = useRef(false);
  const [moving, setMoving] = useState(false);
  const latest = useRef({ state, rows: [] as VisibleRow[] });
  const { drafts, retiringUid, retiring, editing } = useKeyboardHandoff(controller, latest);
  const draft = activePosition(position, state.editingUid, retiringUid);
  // A later edit of a saved reminder must use the current sort.
  if (position && !draft) setPosition(undefined);
  const [lingering, linger] = useLingeringCompletion();
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  useEffect(() => {
    controller.refresh().catch(() => {});
  }, [controller]);
  // Retry, More → Refresh and pull-to-refresh: send pending writes, then read.
  const sync = () => controller.sync().then(() => {}, () => {});

  const groups = useMemo(
    () =>
      groupsFor(
        retiring && !state.tasks[retiring.uid] ? { ...state.tasks, [retiring.uid]: retiring } : state.tasks,
        { collapsed: state.collapsed, showCompleted: state.showCompleted, keepVisible: lingering },
        sort,
        sections,
        membership,
        draft,
      ),
    [retiring, state.tasks, state.collapsed, state.showCompleted, lingering, sort, sections, membership, draft],
  );
  const { rows, targets } = useMemo(() => visibleList(groups, local.ready), [groups, local.ready]);
  useLayoutEffect(() => {
    latest.current = { state, rows };
  }, [state, rows]);
  const actions = useRowActions({ controller, latest, targets, editing, drafts, linger, readOnly, accent });
  const ids = selection ? [...selection].filter((id) => state.tasks[id]) : [];
  const locked = !local.ready || moving || !!details || !!panel || snap.reserved || account.moving;
  async function runMove(plan: MoveBatch) {
    if (moveOwner.current) return;
    moveOwner.current = true;
    setMoving(true);
    setBatch(plan);
    try {
      const result = await moveBatch(
        plan,
        async (from, uid, to) => {
          const current = controller.getSnapshot();
          if (blocksMove(plan, current.ui.tasks, current.refusedEdit?.uid) || store.getSnapshot().moving)
            return {
              placement: 'none',
              remaining: [uid],
              moved: [],
              failed: { message: 'Resolve unsaved changes before moving.' },
            };
          const response = await store.moveTask(from, uid, to);
          const notice = store.getSnapshot().notice;
          if (notice && (response.failed || response.remaining.length || response.placement !== 'done')) {
            store.clearNotice();
            return { ...response, failed: { message: notice } };
          }
          return response;
        },
        local.removeMoved,
        () => controller.getSnapshot().ui.tasks,
        () => store.controllerFor(plan.to).getSnapshot().ui.tasks,
      );
      setBatch(result);
    } finally {
      moveOwner.current = false;
      setMoving(false);
    }
  }
  async function open(next: Panel) {
    if (
      locked ||
      moveOwner.current ||
      (local.saving && (next.kind === 'section' || next.kind === 'move')) ||
      (!selection && !(await editing.suspend()))
    )
      return;
    await local.flush();
    if (next.kind === 'info') setIcon((await meta.getIcon(url).catch(() => undefined)) ?? undefined);
    setPanel(next);
  }
  async function openDetails(uid: string) {
    const typed = drafts.get(uid) ?? latest.current.state.tasks[uid]?.title ?? '';
    if (locked || local.saving || (!snap.readOnly && !typed.trim()) || !(await editing.suspend())) return;
    await local.flush();
    setDetails({ listUrl: url, uid });
  }
  function finish() {
    editing.resume();
    setSelection(undefined);
  }
  function apply(targets: string[], action: Bulk) {
    if (action === 'clear') {
      void clearVerified(controller, targets, local.notify);
      return true;
    }
    const tasks = bulkEdit(controller.getSnapshot().ui.tasks, targets, action, new Date());
    if (!dispatch({ type: 'setTasks', tasks })) return false;
    if (action === 'complete' && !state.showCompleted)
      for (const id of targets) if (tasks[id]?.completed) linger(id);
    return true;
  }
  function toggle(uid: string) {
    setSelection((prev) => {
      if (!prev) return prev;
      const next = new Set(prev);
      if (!next.delete(uid)) next.add(uid);
      return next;
    });
  }
  if (gone)
    return (
      <Toolbar modifiers={[navigationTitle(titleInBar ? name : ''), toolbarTitleDisplayMode('inline')]}>
        <ZStack>
          <List testID="task-list" modifiers={[listStyle('plain')]}>
            <ListHeading title={name} color={accent} onGeometry={onHeadingGeometry} />
            <EmptyState symbol="exclamationmark.triangle" title="List Unavailable" message={LIST_UNAVAILABLE} />
            {account.blockedLists
              .filter((b) => b.url === url)
              .map(({ pending }) => (
                // The F3 notice: unsaved work is never hidden.
                <VStack key="blocked" alignment="leading" spacing={6} modifiers={rowChrome(10)}>
                  <Text testID="unavailable-pending">
                    {`${pending} change${pending === 1 ? '' : 's'} to this list can't be saved.`}
                  </Text>
                  <Button
                    label="Discard All"
                    role="destructive"
                    testID="discard-blocked"
                    modifiers={[accessibilityLabel(`Discard ${pending} unsaved change${pending === 1 ? '' : 's'}`)]}
                    onPress={() => store.discardBlocked(url)}
                  />
                </VStack>
              ))}
            <KeptRows controller={controller} />
          </List>
          {/* An open details sheet closes itself (the list it would save to is gone). */}
          <TaskDetailsSheet env={services} target={details} onClose={() => setDetails(null)} />
        </ZStack>
      </Toolbar>
    );
  if (!local.ready)
    return local.error ? (
      <Button
        testID="retry-list-settings"
        label="Retry loading list settings"
        modifiers={[accessibilityLabel('Retry loading list settings')]}
        onPress={local.retry}
      />
    ) : (
      <Text>Loading list settings…</Text>
    );
  const showBubble = !readOnly && !locked && !local.saving && !selection;
  return (
    <Toolbar
      modifiers={[
        navigationTitle(selection ? ids.length + ' Selected' : titleInBar ? name : ''),
        toolbarTitleDisplayMode('inline'),
      ]}
    >
      <ZStack alignment="bottomTrailing">
        <List
          testID="task-list"
          modifiers={[
            disabled(locked),
            listStyle('plain'),
            scrollDismissesKeyboard('interactively'),
            refreshable(sync),
          ]}
        >
          <ListHeading title={name} color={accent} onGeometry={onHeadingGeometry} />
          {snap.error ? (
            <ErrorBanner testID="sync-error" message={snap.error} color={accent} onRetry={sync}
              onDismiss={() => controller.dismissError()} />
          ) : null}
          {snap.refused.map((r) => (
            <ErrorBanner key={r.uid} testID={'refused-' + r.uid} message={r.message} color={accent} onRetry={sync}
              action={{
                label: r.onServer ? 'Revert' : 'Discard',
                accessibilityLabel: r.onServer ? 'Revert to server version' : 'Discard unsaved reminder',
                onPress: () => void controller.revert(r.uid).catch(() => {}),
              }} />
          ))}
          <KeptRows controller={controller} />
          {snap.refusedEdit ? (
            <HStack modifiers={rowChrome(10)}>
              <Text>{'Unsaved title: ' + snap.refusedEdit.title}</Text>
              <Button
                label="Discard"
                testID="discard-title"
                modifiers={[buttonStyle('borderless'), accessibilityLabel('Discard unsaved title')]}
                onPress={() => {
                  if (snap.refusedEdit) controller.discardRefusedEdit(snap.refusedEdit);
                }}
              />
            </HStack>
          ) : null}
          {batch ? (
            <HStack modifiers={rowChrome(10)}>
              <Button
                label={batch.message ? 'Retry Move' : 'Move Results'}
                testID="move-results"
                modifiers={[buttonStyle('borderless'), accessibilityLabel(batch.message ? 'Retry Move' : 'Move Results')]}
                onPress={() => void open({ kind: 'move' })}
              />
              <Spacer />
              <Button
                label="Dismiss"
                testID="dismiss-move"
                modifiers={[buttonStyle('borderless'), accessibilityLabel('Dismiss move results and forget retry')]}
                onPress={() => setBatch(undefined)}
              />
            </HStack>
          ) : null}
          {groups.map(({ rows, section }) => {
            // Each ForEach reports gaps relative to its own section. Preserve the section on outdent.
            const rowActions = {
              ...actions,
              submitTitle(uid: string, title: string) {
                const order = sort === 'manual' ? undefined : latest.current.rows.map(keyExtractor);
                actions.submitTitle(uid, title);
                const { tasks, editingUid } = controller.getSnapshot().ui;
                if (title.trim() && editingUid && editingUid !== uid && tasks[editingUid]?.title === '') {
                  setPosition({ uid: editingUid, after: uid, order });
                  if (section && !tasks[editingUid].parentUid) local.assign(editingUid, section.id);
                }
              },
              outdent(uid: string) {
                actions.outdent(uid);
                if (!controller.getSnapshot().ui.tasks[uid]?.parentUid) local.assign(uid, section?.id);
              },
            };
            const editable = !readOnly && !selection && !locked;
            return (
              <Fragment key={section?.id ?? ''}>
                {section ? (
                  <HStack modifiers={rowChrome(10)}>
                    <Text modifiers={[font({ textStyle: 'title3', weight: 'bold' })]}>{section.name}</Text>
                    <Spacer />
                    {editable && !local.saving ? (
                      <Button
                        label="Add Section"
                        testID={'add-section-' + section.id}
                        modifiers={[buttonStyle('borderless'), tint(accent), accessibilityLabel('Add Section')]}
                        onPress={() => void open({ kind: 'section' })}
                      />
                    ) : null}
                    {editable && !local.saving ? (
                      <Menu
                        label={<Image systemName="ellipsis" color={accent} />}
                        testID={'section-' + section.id}
                        modifiers={[tint(accent), accessibilityLabel(section.name + ' options')]}
                      >
                        <Button
                          label="Rename Section"
                          testID={'rename-' + section.id}
                          modifiers={[accessibilityLabel('Rename ' + section.name)]}
                          onPress={() => void open({ kind: 'section', section })}
                        />
                        <Button
                          label="Delete Section"
                          role="destructive"
                          testID={'delete-' + section.id}
                          modifiers={[accessibilityLabel('Delete ' + section.name + ' and keep reminders')]}
                          onPress={async () => {
                            const active = controller.getSnapshot().ui.editingUid;
                            const endEdit = rows.some(({ uid }) => uid === active || uid === retiringUid);
                            if (endEdit && !(await editing.suspend())) return;
                            local.save((items) => items.filter((s) => s.id !== section.id));
                            if (endEdit) editing.resume();
                          }}
                        />
                      </Menu>
                    ) : null}
                  </HStack>
                ) : null}
                {section && !rows.length ? (
                  <Text testID={'empty-' + section.id}
                    modifiers={[...rowChrome(6), secondaryText, font({ textStyle: 'footnote' })]}>
                    No Reminders
                  </Text>
                ) : null}
                <List.ForEach
                  data={rows}
                  keyExtractor={keyExtractor}
                  estimatedItemSize={50}
                  onMove={
                    editable && !local.saving && sort === 'manual'
                      ? ([i], destination) => {
                          const current = controller.getSnapshot().ui.tasks;
                          const tasks = applyFlatMove(current, rows, i, destination, 'reparent');
                          if (tasks === current) return;
                          const uid = rows[i].uid;
                          if (dispatch({ type: 'setTasks', tasks }) && !tasks[uid].parentUid)
                            local.assign(uid, section?.id);
                        }
                      : undefined
                  }
                  onDelete={
                    editable
                      ? (indices) => {
                          for (const i of indices) if (rows[i]) actions.remove(rows[i].uid);
                        }
                      : undefined
                  }
                >
                  {({ item }) => (
                    <TaskRow
                      row={item}
                      isEditing={editable && (item.uid === state.editingUid || item.uid === retiringUid)}
                      canIndent={targets.has(item.uid)}
                      actions={rowActions}
                      onInfo={openDetails}
                      collapsedCount={item.collapsedCount}
                      selected={selection?.has(item.uid)}
                      onSelect={selection ? toggle : undefined}
                    />
                  )}
                </List.ForEach>
              </Fragment>
            );
          })}
          {showBubble ? <AddBubbleInset /> : null}
        </List>
        {/* One-off notices, one after another; sync failures are the banners above. */}
        <NoticeAlert
          title="Note"
          {...nextNotice(local.notices, snap)}
          onDismiss={(key) => {
            const [source, id] = key.split(':');
            if (source === 'local') local.dismissNotice(Number(id));
            else if (source === 'list') controller.clearNotice(Number(id));
          }}
        />
        <TaskDetailsSheet
          env={services}
          target={details}
          onClose={() => {
            void local.reload().then(() => {
              editing.resume();
              setDetails(null);
            });
          }}
        />
        {panel ? (
          <ListPanel
            panel={panel}
            batch={panel.kind === 'move' ? batch : undefined}
            runMove={runMove}
            moving={moving}
            services={services}
            controller={controller}
            ids={ids}
            accent={accent}
            icon={icon}
            apply={apply}
            saveSection={(name, section) => {
              const id = String(Date.now());
              local.save((sections) =>
                section
                  ? sections.map((s) => (s.id === section.id ? { ...s, name } : s))
                  : [
                      ...sections,
                      {
                        id,
                        name,
                        order: Math.max(-1, ...sections.map((s) => s.order)) + 1,
                      },
                    ],
              );
            }}
            onClose={(success) => {
              setPanel(undefined);
              if (panel.kind === 'move' && !moveOwner.current && batch && !batch.message) setBatch(undefined);
              if (success || !selection || (panel.kind === 'move' && batch)) finish();
            }}
          />
        ) : null}
        {!showBubble ? null : (
          <AddBubble
            color={accent}
            label="New Reminder"
            testID="add-task"
            onPress={() => {
              if (editing.blocked()) return;
              editing.handOffToNewRow();
              if (dispatch({ type: 'addAtEnd' })) {
                const uid = controller.getSnapshot().ui.editingUid;
                if (uid) setPosition({ uid });
                if (uid && sections.length) local.assign(uid, groups.at(-1)?.section?.id);
              }
            }}
          />
        )}
      </ZStack>
      <TaskListToolbar
        sort={sort}
        showCompleted={state.showCompleted}
        preferences={(sort, showCompleted) => local.preferences({ sort, showCompleted })}
        locked={locked}
        savingSections={local.saving}
        readOnly={readOnly}
        status={syncStatus(snap)}
        onRefresh={sync}
        open={open}
        select={async (active) => {
          if (!active) finish();
          else if (await editing.suspend()) setSelection(new Set());
        }}
        all={() => setSelection(new Set(rows.map(keyExtractor)))}
        complete={() => {
          if (apply(ids, 'complete')) finish();
        }}
        pendingMove={!!batch}
        selected={selection ? ids.length : undefined}
      />
    </Toolbar>
  );
}
