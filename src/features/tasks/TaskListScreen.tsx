import { List, Toolbar, ZStack } from '@expo/ui/swift-ui';
import {
  Animation,
  animation,
  disabled,
  listStyle,
  navigationTitle,
  refreshable,
  scrollDismissesKeyboard,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { STILL_MOVING, withoutMoving } from '../../data/movingLocks';
import type { TaskListController } from '../../data/taskListController';
import type { TaskMap, VisibleRow } from '../../model';
import { AddBubble, AddBubbleInset } from '../../ui/components/AddBubble';
import { BottomSearchField } from '../../ui/components/BottomSearchField';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { useNoticeQueue } from '../../ui/components/useNoticeQueue';
import { DEFAULT_LIST_COLOR } from '../../ui/theme';
import { useHeldItems } from '../conflicts/useHeldItems';
import type { HomeServices } from '../home/useHome';
import { TaskDetailsSheet, type DetailsTarget } from './details/TaskDetailsSheet';
import { ListBanners } from './list/ListBanners';
import { ListRowsSection } from './list/ListRowsSection';
import { ListSettingsGate } from './list/ListSettingsGate';
import { UnavailableList } from './list/UnavailableList';
import { useListRows } from './list/useListRows';
import { useMoveBatch } from './list/useMoveBatch';
import { useBulkApply, useSelection } from './list/useSelection';
import { activePosition, arrivingRows, type Bulk, type DraftPosition } from './listLogic';
import { ListPanel, type Panel } from './ListPanel';
import { TaskListToolbar } from './TaskListToolbar';
import { TaskRow } from './TaskRow';
import { useKeyboardHandoff } from './useKeyboardHandoff';
import { useLingeringCompletion } from './useLingeringCompletion';
import { useListMeta } from './useListMeta';
import { stillMoving, useRowActions } from './useRowActions';

const keyExtractor = (row: VisibleRow) => row.uid;

export function TaskListScreen({
  controller,
  title,
  color,
  services,
  deleteList,
  onDeleted,
}: {
  controller: TaskListController;
  title: string;
  color?: string;
  services: HomeServices;
  /** Delete List in List Settings: resolves with the message to show, or undefined once deleted. */
  deleteList?: () => Promise<string | undefined>;
  /** The list was deleted and its settings sheet has closed: leave the screen. */
  onDeleted?: () => void;
}) {
  const { store, meta } = services;
  const account = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const url = controller.listUrl;
  const info = account.lists.find((l) => l.url === url);
  // W8g I1: once the list leaves the browseable inventory, this screen stays unavailable until
  // the user goes back (a list that returns is opened again from Home).
  const [gone, setGone] = useState(false);
  // While this screen deletes its own list, the settings sheet stays until it has closed and the
  // screen is left (no "List Unavailable" in between).
  const [deleting, setDeleting] = useState(false);
  if (!info && !gone && !deleting) setGone(true);
  const name = info?.displayName ?? title;
  const accent = info?.color || color || DEFAULT_LIST_COLOR;
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const state = snap.ui;
  const readOnly = snap.readOnly || snap.reserved;
  const dispatch = controller.dispatch;
  const local = useListMeta(meta, controller);
  const { sort } = local;
  const notices = useNoticeQueue([
    { key: 'local', notice: local.notices[0], acknowledge: local.dismissNotice },
    {
      key: 'list',
      notice: snap.notice !== undefined && snap.noticeId !== undefined ? { id: snap.noticeId, message: snap.notice } : undefined,
      acknowledge: (id) => controller.clearNotice(id),
    },
  ]);
  const [details, setDetails] = useState<DetailsTarget | null>(null);
  const [panel, setPanel] = useState<Panel>();
  const [icon, setIcon] = useState<string>();
  const { selection, setSelection, toggle } = useSelection();
  const [position, setPosition] = useState<DraftPosition>();
  // Search this list: undefined while the bottom search field is closed. Bumping the key
  // remounts an open field, which focuses it again.
  const [search, setSearch] = useState<string>();
  const [searchKey, setSearchKey] = useState(0);
  const { batch, setBatch, moving, run: runMove, running: moveRunning } = useMoveBatch(controller, store);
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
  // Retry, More → Refresh and pull-to-refresh: a full sync pass (each list read, then its pending
  // writes sent), then this list's refused writes are sent again.
  const sync = () => services.sync.run({ full: true }).then(() => controller.retry()).then(() => {}, () => {});

  // A subtree a queued move takes away is shown at the end of its target instead (dimmed there).
  const { movingTo } = snap;
  const staying = useMemo(() => {
    const tasks = withoutMoving(state.tasks, movingTo);
    return tasks === state.tasks ? state : { ...state, tasks };
  }, [state, movingTo]);
  const arriving = useMemo(
    () => arrivingRows(account.tasks, url, state.showCompleted),
    [account.tasks, url, state.showCompleted],
  );
  // A queued move waiting on a conflict (the transfer queue's) marks its arriving rows.
  const held = useHeldItems(store.conflicts);
  const arrivals = useMemo((): TaskMap => Object.fromEntries(arriving.map((row) => [row.uid, row.task])), [arriving]);
  const { rows, targets, shown, filtering } = useListRows({
    state: staying, retiring, retiringUid, lingering, sort, draft, ready: local.ready, search,
  });
  useLayoutEffect(() => {
    latest.current = { state, rows };
  }, [state, rows]);
  const actions = useRowActions({ controller, latest, targets, editing, drafts, linger, readOnly, accent });
  const applyBulk = useBulkApply(controller, local.notify, linger);
  // Arriving rows can be selected to move them on (or back); other bulk edits say they are moving.
  const apply = (targets: string[], action: Bulk) => {
    if (!targets.some((id) => arrivals[id])) return applyBulk(targets, action);
    controller.note(STILL_MOVING);
    return false;
  };
  const ids = selection ? [...selection].filter((id) => state.tasks[id] || arrivals[id]) : [];
  const locked = !local.ready || moving || !!details || !!panel || snap.reserved || account.moving;
  async function open(next: Panel) {
    if (
      locked ||
      moveRunning() ||
      (!selection && !(await editing.suspend()))
    )
      return;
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
  if (gone)
    return (
      <UnavailableList
        controller={controller}
        services={services}
        name={name}
        accent={accent}
        titleInBar={titleInBar}
        onGeometry={onHeadingGeometry}
        details={details}
        onCloseDetails={() => setDetails(null)}
      />
    );
  if (!local.ready) return <ListSettingsGate error={local.error} retry={local.retry} />;
  const showBubble = !readOnly && !locked && !selection && search === undefined;
  const editable = !readOnly && !selection && !locked;
  const rowActions = {
    ...actions,
    submitTitle(uid: string, title: string) {
      const order = sort === 'manual' ? undefined : latest.current.rows.map(keyExtractor);
      actions.submitTitle(uid, title);
      const { tasks, editingUid } = controller.getSnapshot().ui;
      if (title.trim() && editingUid && editingUid !== uid && tasks[editingUid]?.title === '')
        setPosition({ uid: editingUid, after: uid, order });
    },
  };
  const movingActions = { ...rowActions, ...stillMoving(() => controller.note(STILL_MOVING)) };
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
            // SwiftUI otherwise leaves a removed row on screen ~0.7 s (e.g. Backspace on an empty
            // row); a short ease-out when the row count changes removes it promptly (owner-approved).
            animation(Animation.easeOut({ duration: 0.2 }), shown.length),
          ]}
        >
          <ListHeading title={name} color={accent} onGeometry={onHeadingGeometry} />
          <ListBanners
            controller={controller}
            snap={snap}
            offline={account.offline}
            accent={accent}
            batch={batch}
            sync={sync}
            openPanel={(next) => void open(next)}
            dismissBatch={() => setBatch(undefined)}
          />
          <ListRowsSection
            controller={controller}
            shown={shown}
            rows={rows}
            targets={targets}
            editable={editable}
            reorderable={sort === 'manual' && !filtering}
            editingUid={state.editingUid}
            retiringUid={retiringUid}
            actions={rowActions}
            onInfo={openDetails}
            selection={selection}
            onSelect={toggle}
          />
          {filtering
            ? null
            : arriving.map((row) => (
                <TaskRow
                  key={'moving ' + row.uid}
                  row={row}
                  moving
                  held={held.moving(row.uid)}
                  isEditing={false}
                  canIndent={false}
                  actions={movingActions}
                  selected={selection?.has(row.uid)}
                  onSelect={selection ? toggle : undefined}
                />
              ))}
          {showBubble || search !== undefined ? <AddBubbleInset /> : null}
        </List>
        {/* One-off notices, one after another; sync failures are the banners above. */}
        <NoticeAlert title="Note" {...notices} />
        <TaskDetailsSheet
          env={services}
          target={details}
          onClose={() => {
            editing.resume();
            setDetails(null);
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
            arriving={arrivals}
            accent={accent}
            icon={icon}
            apply={apply}
            deleteList={deleteList && (async () => {
              setDeleting(true);
              const failure = await deleteList().catch(() => 'Could not delete the list. Try again.');
              if (failure) setDeleting(false);
              return failure;
            })}
            onDeleted={onDeleted}
            onClose={(success) => {
              setPanel(undefined);
              if (panel.kind === 'move' && !moveRunning() && batch && !batch.message) setBatch(undefined);
              if (success || !selection || (panel.kind === 'move' && batch)) finish();
            }}
          />
        ) : null}
        {search !== undefined ? (
          <BottomSearchField
            key={searchKey}
            query={search}
            placeholder={'Search ' + name}
            onChange={setSearch}
            onCancel={() => setSearch(undefined)}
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
        readOnly={readOnly}
        onRefresh={sync}
        onSearch={async () => {
          if (locked || selection) return;
          // Commit the row being edited first: the search field takes the keyboard.
          if (!(await editing.suspend())) return;
          editing.resume();
          if (search === undefined) setSearch('');
          else setSearchKey((key) => key + 1);
        }}
        open={open}
        select={async (active) => {
          if (!active) finish();
          else if (await editing.suspend()) {
            setSearch(undefined);
            setSelection(new Set());
          }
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
