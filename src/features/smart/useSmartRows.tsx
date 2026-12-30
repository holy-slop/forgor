import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { taskKey, updateTask, type Task, type VisibleRow, type TaskItem } from '../../model';
import { DEFAULT_LIST_COLOR } from '../../ui/theme';
import type { AccountSource, ListSource } from '../sources';
import { useKeyboardHandoff, type TitleEditing } from '../tasks/useKeyboardHandoff';
import { useRowActions, type RowActions } from '../tasks/useRowActions';
import type { Section, Pin } from './sections';
import { pinRows } from './sections';
import { useLingeringCompletion } from '../tasks/useLingeringCompletion';

type Binding = { editingUid?: string; editing: TitleEditing; actions: RowActions; retiring?: string; snapshot?: Task };
type Register = (listId: string, binding?: Binding) => void;
type ListSnapshot = ReturnType<ListSource['getSnapshot']>;

/** One external store over the account's list sources; the snapshot array changes only with them. */
function sourcesStore(sources: readonly ListSource[]) {
  let last: ListSnapshot[] = [];
  return {
    subscribe(listener: () => void) {
      const stops = sources.map((s) => s.subscribe(listener));
      return () => stops.forEach((stop) => stop());
    },
    getSnapshot() {
      const next = sources.map((s) => s.getSnapshot());
      if (next.length !== last.length || next.some((s, i) => s !== last[i])) last = next;
      return last;
    },
  };
}

/**
 * Follows every list's own state (drafts, the edited row, collapsed rows, notices): a list's view
 * state changes without the account's tasks changing.
 */
function useListSources(account: AccountSource) {
  const lists = useSyncExternalStore(account.subscribe, account.lists);
  const sources = useMemo(() => lists.map((l) => account.listSource(l.id)), [account, lists]);
  const store = useMemo(() => sourcesStore(sources), [sources]);
  useSyncExternalStore(store.subscribe, store.getSnapshot);
  return lists;
}

// A date section interleaves many lists. Keep one keyboard session per owning
// list, independent of how often the same UID occurs on other lists.
function Session({
  controller,
  rows,
  register,
  accent,
}: {
  controller: ListSource;
  rows: VisibleRow[];
  register: Register;
  accent: string;
}) {
  const { ui: state, readOnly, refusedEdit } = controller.getSnapshot();
  const latest = useRef({ state, rows });
  useLayoutEffect(() => {
    latest.current = { state, rows };
  }, [state, rows]);
  const { editing, drafts, retiringUid, retiring: snapshot } = useKeyboardHandoff(controller, latest);
  // An in-place edit the list refused because it became read-only: the list's notice says so, and
  // with nowhere here to keep the typed text the row shows the stored value again. Its typed title
  // goes too, so leaving the screen does not try it again; other rows' typed titles stay.
  // This drops whatever refused edit the list holds, also one the list screen left for its own way
  // out: it relies on a list screen and a smart view never being mounted together (a smart view
  // opens from Home, never over a list).
  useLayoutEffect(() => {
    if (!refusedEdit || !readOnly) return;
    drafts.delete(refusedEdit.uid);
    controller.discardRefusedEdit(refusedEdit);
  }, [controller, drafts, readOnly, refusedEdit]);
  const actions = useRowActions({
    controller,
    latest,
    editing,
    drafts,
    linger: noop,
    readOnly,
    accent,
  });
  useLayoutEffect(() => {
    register(controller.listId, { editingUid: state.editingUid, editing, actions, retiring: retiringUid, snapshot });
    return () => register(controller.listId);
  }, [register, actions, controller, editing, retiringUid, snapshot, state.editingUid]);
  return null;
}
function noop() {}

function keysTo(items: Section['items'], after?: string) {
  return items.slice(0, items.findIndex(({ key }) => key === after) + 1).map(({ key }) => key);
}

/** Once `view` is another one, rows that only linger in the last one go. Undefined, as on iOS: always the same. */
export function useSmartRows(
  account: AccountSource,
  source: Section[] | { tree: (keys: ReadonlySet<string>) => Section[] },
  view?: string,
) {
  const lists = useListSources(account);
  const ui = (listId: string) => account.listSource(listId).getSnapshot().ui;
  const [sessions, setSessions] = useState(() => new Map<string, Binding>());
  const register = useCallback<Register>(
    (listId, binding) =>
      setSessions((prev) => {
        const next = new Map(prev);
        if (binding) next.set(listId, binding);
        else next.delete(listId);
        return next;
      }),
    [],
  );
  const [pins, setPins] = useState<Pin[]>([]);
  const [pinnedView, setPinnedView] = useState(view);
  if (view !== pinnedView) setPinnedView(view);
  const [lingering, linger] = useLingeringCompletion();
  // All keeps completing rows in their tree. Only flat screens need positional completion pins.
  const hierarchical = !Array.isArray(source);
  const sections = hierarchical ? source.tree(lingering) : source;
  const active = (view === pinnedView ? pins : []).filter(({ item }) => {
    const listId = item.listId;
    // A deleted list never comes back through a pin.
    if (!lists.some((l) => l.id === listId)) return false;
    if (hierarchical && lingering.has(item.key)) return false;
    return (
      lingering.has(item.key) ||
      // Bridge the render before Session publishes the retiring UID in layout.
      sessions.get(listId)?.editingUid === item.task.uid ||
      sessions.get(listId)?.retiring === item.task.uid ||
      ui(listId).editingUid === item.task.uid
    );
  });

  // A pinned draft is not stored until it has a title: the list's own state has it.
  const groups = pinRows(sections, active, (listId, uid) => {
    const task = ui(listId).tasks[uid];
    const snapshot = sessions.get(listId)?.snapshot;
    return task ?? (snapshot?.uid === uid ? snapshot : undefined);
  }).map((g) => ({ ...g }));
  const rows = new Map<string, VisibleRow[]>();
  const visible = new Map<string, VisibleRow>();
  for (const g of groups) {
    let hiddenBelow = Infinity;
    g.items = g.items.filter((item, index) => {
      if (item.kind === 'deck') return true;
      const { task, depth, listId, hasChildren } = item;
      if (depth > hiddenBelow) return false;
      const isCollapsed = !!hasChildren && ui(listId).collapsed.has(task.uid);
      hiddenBelow = isCollapsed ? depth : Infinity;
      const row = { task, uid: task.uid, depth, isCollapsed, hasChildren: !!hasChildren };
      // Tap and keyboard entry both pin the first visible position of this edit.
      if (!hierarchical && ui(listId).editingUid === task.uid &&
          !active.some(p => p.item.key === item.key)) {
        active.push(makePin(g, item, g.items[index - 1]?.key ?? ''));
      }
      visible.set(item.key, row);
      const list = rows.get(listId) ?? [];
      list.push(row);
      rows.set(listId, list);
      return true;
    });
  }
  if (active.length !== pins.length || active.some((p, i) => p !== pins[i])) setPins(active);

  function makePin(section: Section, item: TaskItem, after?: string): Pin {
    const index = groups.findIndex(group => group.id === section.id);
    return {
      precedingSections: index < 0 ? undefined : new Set(groups.slice(0, index).map(group => group.id)),
      section: { id: section.id, title: section.title, day: section.day, listId: section.listId },
      item,
      after,
      // On iOS the row goes to the end of the section then.
      above: Platform.OS === 'android' ? keysTo(groups[index]?.items ?? section.items, after) : undefined,
    };
  }
  function pin(section: Section, item: TaskItem, after?: string) {
    const next = makePin(section, item, after);
    setPins(now => [...now.filter(p => p.item.key !== item.key), next]);
  }
  /** Pins the new draft after `after` (Return), or first in its section (`after` = '', +). */
  function position(listId: string, section: Section, after: TaskItem | '') {
    const { tasks, editingUid: uid } = ui(listId);
    if (!uid || (after && uid === after.task.uid) || tasks[uid]?.title !== '') return;
    if (section.day)
      account.dispatch(listId, { type: 'setTasks', tasks: updateTask(tasks, uid, { due: section.day }) });
    pin(
      section,
      { kind: 'task', key: taskKey(listId, uid), task: tasks[uid], listId, depth: after ? after.depth : 0 },
      after ? after.key : '',
    );
  }
  function add(listId: string, section: Section) {
    const session = sessions.get(listId);
    const snapshot = session?.editing.handOffToNewRow();
    // Keep the removed editor in this render, before Session's layout effect.
    if (session && snapshot) register(listId, { ...session, snapshot });
    // QA2 #1: the native List only builds rows near the screen, and a draft whose field never
    // appears is dropped after the hand-off deadline. At the end of a long section the + seemed
    // to do nothing, so the draft goes first, right under the section's header.
    if (account.dispatch(listId, { type: 'addAtEnd' })) position(listId, section, '');
  }
  function props(item: TaskItem, g: Section) {
    const listId = item.listId;
    const session = sessions.get(listId);
    if (!session) return;
    const { actions } = session;
    const uid = item.task.uid;
    function pinCurrentPosition() {
      if (hierarchical) return;
      const index = g.items.indexOf(item);
      pin(g, item, g.items[index - 1]?.key ?? '');
    }
    return {
      row: visible.get(item.key)!,
      isEditing: uid === ui(listId).editingUid || uid === session.retiring,
      actions: {
        ...actions,
        submitTitle(id: string, title: string, orAdd?: boolean) {
          const next = actions.submitTitle(id, title, orAdd);
          // On Android a new row can end with Return before it has been rendered.
          const ended = id === item.task.uid ? item : { ...item, key: taskKey(listId, id), task: { ...item.task, uid: id } };
          if (title.trim()) position(listId, g, ended);
          return next;
        },
        toggleCompleted(id: string, completed: boolean) {
          actions.toggleCompleted(id, completed);
          if (completed && account.task(listId, id)?.completed) {
            pinCurrentPosition();
            linger(item.key);
          }
        },
      },
    };
  }
  /** Ends every edit in progress (saving typed titles); false if one could not be ended. */
  async function finish() {
    for (const [listId, { editing }] of sessions) {
      if (!ui(listId).editingUid) continue;
      if (!(await editing.suspend())) return false;
      editing.resume();
    }
    return true;
  }
  const bindings = lists.map((l) => (
    <Session
      key={l.id}
      controller={account.listSource(l.id)}
      rows={rows.get(l.id) ?? []}
      register={register}
      accent={l.color || DEFAULT_LIST_COLOR}
    />
  ));
  return {
    groups, bindings, props, add, finish, rows, hierarchical,
    /** A list's own row actions, the same ones for as long as it doesn't change. `props` has them for one row. */
    actionsOf: (listId: string) => sessions.get(listId)?.actions,
    /**
     * The title of a row that is shown is being edited. A list still names a reminder that a sync has
     * deleted or that a folded one hides, but has no field for it.
     */
    isEditing: groups.some(g => g.items.some(i => i.kind === 'task' && ui(i.listId).editingUid === i.task.uid)),
  };
}
