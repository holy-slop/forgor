import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { AccountStore } from '../../data/accountStore';
import type { TaskListController } from '../../data/taskListController';
import { taskKey, updateTask, type Task, type VisibleRow, type TaskItem } from '../../model';
import { DEFAULT_LIST_COLOR } from '../../ui/theme';
import { useKeyboardHandoff, type TitleEditing } from '../tasks/useKeyboardHandoff';
import { useRowActions, type RowActions } from '../tasks/useRowActions';
import type { Section, Pin } from './sections';
import { pinRows } from './sections';
import { useLingeringCompletion } from '../tasks/useLingeringCompletion';

type Binding = { editingUid?: string; editing: TitleEditing; actions: RowActions; retiring?: string; snapshot?: Task };
type Register = (url: string, binding?: Binding) => void;

// A date section interleaves many lists. Keep one keyboard session per owning
// controller, independent of how often the same UID occurs on other calendars.
function Session({
  controller,
  rows,
  register,
  accent,
}: {
  controller: TaskListController;
  rows: VisibleRow[];
  register: Register;
  accent: string;
}) {
  const { ui: state, readOnly, reserved } = controller.getSnapshot();
  const latest = useRef({ state, rows });
  useLayoutEffect(() => {
    latest.current = { state, rows };
  }, [state, rows]);
  const { editing, drafts, retiringUid, retiring: snapshot } = useKeyboardHandoff(controller, latest);
  const actions = useRowActions({
    controller,
    latest,
    editing,
    drafts,
    linger: noop,
    readOnly: readOnly || reserved,
    accent,
  });
  useLayoutEffect(() => {
    register(controller.listUrl, { editingUid: state.editingUid, editing, actions, retiring: retiringUid, snapshot });
    return () => register(controller.listUrl);
  }, [register, actions, controller, editing, retiringUid, snapshot, state.editingUid]);
  return null;
}
function noop() {}

export function useSmartRows(store: AccountStore, source: Section[] | { tree: (keys: ReadonlySet<string>) => Section[] }) {
  const [sessions, setSessions] = useState(() => new Map<string, Binding>());
  const register = useCallback<Register>(
    (url, binding) =>
      setSessions((prev) => {
        const next = new Map(prev);
        if (binding) next.set(url, binding);
        else next.delete(url);
        return next;
      }),
    [],
  );
  const [pins, setPins] = useState<Pin[]>([]);
  const [lingering, linger] = useLingeringCompletion();
  // All keeps completing rows in their tree. Only flat screens need positional completion pins.
  const hierarchical = !Array.isArray(source);
  const sections = hierarchical ? source.tree(lingering) : source;
  const active = pins.filter(({ item }) => {
    const url = item.listUrl;
    // FX6 I1: a list kept only for recovery never comes back through a pin.
    if (!store.isBrowseable(url)) return false;
    if (hierarchical && lingering.has(item.key)) return false;
    return (
      lingering.has(item.key) ||
      // Bridge the render before Session publishes the retiring UID in layout.
      sessions.get(url)?.editingUid === item.task.uid ||
      sessions.get(url)?.retiring === item.task.uid ||
      store.controllerFor(url).getSnapshot().ui.editingUid === item.task.uid
    );
  });

  const groups = pinRows(sections, active, (url, uid) => {
    const task = store.task(url, uid);
    const snapshot = sessions.get(url)?.snapshot;
    return task ?? (snapshot?.uid === uid ? snapshot : undefined);
  }).map((g) => ({ ...g }));
  const rows = new Map<string, VisibleRow[]>();
  const visible = new Map<string, VisibleRow>();
  for (const g of groups) {
    let hiddenBelow = Infinity;
    g.items = g.items.filter((item, index) => {
      if (item.kind === 'deck') return true;
      const { task, depth, listUrl, hasChildren } = item;
      if (depth > hiddenBelow) return false;
      const isCollapsed =
        !!hasChildren && store.controllerFor(listUrl).getSnapshot().ui.collapsed.has(task.uid);
      hiddenBelow = isCollapsed ? depth : Infinity;
      const row = { task, uid: task.uid, depth, isCollapsed, hasChildren: !!hasChildren };
      // Tap and keyboard entry both pin the first visible position of this edit.
      if (!hierarchical && store.controllerFor(listUrl).getSnapshot().ui.editingUid === task.uid &&
          !active.some(p => p.item.key === item.key)) {
        active.push(makePin(g, item, g.items[index - 1]?.key ?? ''));
      }
      visible.set(item.key, row);
      const list = rows.get(listUrl) ?? [];
      list.push(row);
      rows.set(listUrl, list);
      return true;
    });
  }
  if (active.length !== pins.length || active.some((p, i) => p !== pins[i])) setPins(active);

  function makePin(section: Section, item: TaskItem, after?: string): Pin {
    const index = groups.findIndex(group => group.id === section.id);
    return {
      precedingSections: index < 0 ? undefined : new Set(groups.slice(0, index).map(group => group.id)),
      section: { id: section.id, title: section.title, day: section.day, listUrl: section.listUrl },
      item,
      after,
    };
  }
  function pin(section: Section, item: TaskItem, after?: string) {
    setPins([...active.filter(p => p.item.key !== item.key), makePin(section, item, after)]);
  }
  /** Pins the new draft after `after` (Return), or first in its section (`after` = '', +). */
  function position(url: string, section: Section, after: TaskItem | '') {
    const { tasks, editingUid: uid } = store.controllerFor(url).getSnapshot().ui;
    if (!uid || (after && uid === after.task.uid) || tasks[uid]?.title !== '') return;
    if (section.day)
      store.dispatch(url, { type: 'setTasks', tasks: updateTask(tasks, uid, { due: section.day }) });
    pin(
      section,
      { kind: 'task', key: taskKey(url, uid), task: tasks[uid], listUrl: url, depth: after ? after.depth : 0 },
      after ? after.key : '',
    );
  }
  function add(url: string, section: Section) {
    if (store.getSnapshot().moving) return;
    const session = sessions.get(url);
    const snapshot = session?.editing.handOffToNewRow();
    // Keep the removed editor in this render, before Session's layout effect.
    if (session && snapshot) register(url, { ...session, snapshot });
    // QA2 #1: the native List only builds rows near the screen, and a draft whose field never
    // appears is dropped after the hand-off deadline. At the end of a long section the + seemed
    // to do nothing, so the draft goes first, right under the section's header.
    if (store.dispatch(url, { type: 'addAtEnd' })) position(url, section, '');
  }
  function props(item: TaskItem, g: Section) {
    const url = item.listUrl;
    const session = sessions.get(url);
    if (!session) return;
    const { actions } = session;
    const { ui } = store.controllerFor(url).getSnapshot();
    const uid = item.task.uid;
    function pinCurrentPosition() {
      if (hierarchical) return;
      const index = g.items.indexOf(item);
      pin(g, item, g.items[index - 1]?.key ?? '');
    }
    return {
      row: visible.get(item.key)!,
      isEditing: uid === ui.editingUid || uid === session.retiring,
      actions: {
        ...actions,
        submitTitle(id: string, title: string) {
          actions.submitTitle(id, title);
          if (title.trim()) position(url, g, item);
        },
        toggleCompleted(id: string, completed: boolean) {
          if (store.getSnapshot().moving) return;
          actions.toggleCompleted(id, completed);
          if (completed && store.task(url, id)?.completed) {
            pinCurrentPosition();
            linger(item.key);
          }
        },
      },
    };
  }
  async function finish() {
    for (const [url, { editing }] of sessions) {
      if (!store.controllerFor(url).getSnapshot().ui.editingUid) continue;
      if (!(await editing.suspend())) return false;
      editing.resume();
    }
    return !store.getSnapshot().moving;
  }
  const bindings = store
    .getSnapshot()
    .lists.map((l) => (
      <Session
        key={l.url}
        controller={store.controllerFor(l.url)}
        rows={rows.get(l.url) ?? []}
        register={register}
        accent={l.color || DEFAULT_LIST_COLOR}
      />
    ));
  return { groups, bindings, props, add, finish, rows };
}
