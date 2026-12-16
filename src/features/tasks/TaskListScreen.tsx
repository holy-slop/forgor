import { Button, HStack, List, Menu, Spacer, Text, Toolbar, ZStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  disabled,
  font,
  listStyle,
  navigationTitle,
  refreshable,
  scrollDismissesKeyboard,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { TaskListController } from '../../data/taskListController';
import { applyFlatMove, childrenOf, indentTargets, type VisibleRow } from '../../model';
import { AddBubble } from '../../ui/components/AddBubble';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { DEFAULT_LIST_COLOR, rowChrome } from '../../ui/theme';
import type { HomeServices } from '../home/useHome';
import { TaskDetailsSheet, type DetailsTarget } from './details/TaskDetailsSheet';
import { bulkEdit, groupsFor, type Bulk, type DraftPosition } from './listLogic';
import { ListPanel, type Panel } from './ListPanel';
import { syncStatus, TaskListToolbar } from './TaskListToolbar';
import { TaskRow } from './TaskRow';
import { useKeyboardHandoff } from './useKeyboardHandoff';
import { useLingeringCompletion } from './useLingeringCompletion';
import { useListMeta } from './useListMeta';
import { useRowActions } from './useRowActions';

const keyExtractor = (row: VisibleRow) => row.uid;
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
  const draft = position?.uid === state.editingUid ? position : undefined;
  const [lingering, linger] = useLingeringCompletion();
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  useEffect(() => {
    controller.refresh().catch(() => {});
  }, [controller]);

  const groups = useMemo(
    () =>
      groupsFor(
        state.tasks,
        { collapsed: state.collapsed, showCompleted: state.showCompleted, keepVisible: lingering },
        sort,
        sections,
        membership,
        draft,
      ),
    [state.tasks, state.collapsed, state.showCompleted, lingering, sort, sections, membership, draft],
  );
  const rows = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const latest = useRef({ state, rows });
  useLayoutEffect(() => {
    latest.current = { state, rows };
  }, [state, rows]);
  const { drafts, retiringUid, editing } = useKeyboardHandoff(controller, latest);
  const actions = useRowActions({ controller, latest, editing, drafts, linger, readOnly, accent });
  const ids = selection ? [...selection].filter((id) => state.tasks[id]) : [];
  const locked = !!details || !!panel || snap.reserved || account.moving;
  async function open(next: Panel) {
    if (locked || (!selection && !(await editing.suspend()))) return;
    await local.flush();
    if (next.kind === 'info') setIcon((await meta.getIcon(url).catch(() => undefined)) ?? undefined);
    setPanel(next);
  }
  async function openDetails(uid: string) {
    const typed = drafts.get(uid) ?? latest.current.state.tasks[uid]?.title ?? '';
    if (locked || (!snap.readOnly && !typed.trim()) || !(await editing.suspend())) return;
    await local.flush();
    setDetails({ listUrl: url, uid });
  }
  function finish() {
    editing.resume();
    setSelection(undefined);
  }
  function apply(targets: string[], action: Bulk) {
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
            refreshable(async () => {
              await controller.flush();
              await controller.refresh().catch(() => {});
            }),
          ]}
        >
          <ListHeading title={name} color={accent} onGeometry={onHeadingGeometry} />
          {groups.map(({ rows, section }) => {
            const canIndent = indentTargets(rows);
            // Each ForEach reports gaps relative to its own section. Preserve the section on outdent.
            const rowActions = {
              ...actions,
              submitTitle(uid: string, title: string) {
                actions.submitTitle(uid, title);
                const { tasks, editingUid } = controller.getSnapshot().ui;
                if (title.trim() && editingUid && editingUid !== uid && tasks[editingUid]?.title === '') {
                  setPosition({ uid: editingUid, after: uid });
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
                    {editable ? (
                      <Menu
                        label="Section"
                        systemImage="ellipsis"
                        testID={'section-' + section.id}
                        modifiers={[accessibilityLabel(section.name + ' options')]}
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
                          onPress={() => local.save(sections.filter((s) => s.id !== section.id))}
                        />
                      </Menu>
                    ) : null}
                  </HStack>
                ) : null}
                <List.ForEach
                  data={rows}
                  keyExtractor={keyExtractor}
                  estimatedItemSize={50}
                  onMove={
                    editable && sort === 'manual'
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
                      canIndent={canIndent.has(item.uid)}
                      actions={rowActions}
                      onInfo={openDetails}
                      collapsedCount={
                        item.isCollapsed
                          ? childrenOf(state.tasks, item.uid).filter((t) => state.showCompleted || !t.completed)
                              .length
                          : undefined
                      }
                      selected={selection?.has(item.uid)}
                      onSelect={selection ? toggle : undefined}
                    />
                  )}
                </List.ForEach>
              </Fragment>
            );
          })}
        </List>
        <NoticeAlert
          title={snap.error ? 'Could not sync' : 'Note'}
          message={local.error ?? snap.error ?? snap.notice}
          onDismiss={() => {
            if (local.error) local.setError(undefined);
            else controller.clearNotice();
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
            services={services}
            controller={controller}
            ids={ids}
            accent={accent}
            icon={icon}
            apply={apply}
            saveSection={(name, section) =>
              local.save(
                section
                  ? sections.map((s) => (s.id === section.id ? { ...s, name } : s))
                  : [
                      ...sections,
                      { id: String(Date.now()), name, order: Math.max(-1, ...sections.map((s) => s.order)) + 1 },
                    ],
              )
            }
            onClose={(success) => {
              setPanel(undefined);
              if (success || !selection) finish();
            }}
          />
        ) : null}
        {readOnly || locked || selection ? null : (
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
        locked={locked || !local.ready}
        readOnly={readOnly}
        status={syncStatus(snap)}
        onRefresh={() => {
          controller.refresh().catch(() => {});
        }}
        open={open}
        select={async (active) => {
          if (!active) finish();
          else if (await editing.suspend()) setSelection(new Set());
        }}
        all={() => setSelection(new Set(rows.map(keyExtractor)))}
        complete={() => {
          if (apply(ids, 'complete')) finish();
        }}
        selected={selection ? ids.length : undefined}
      />
    </Toolbar>
  );
}
