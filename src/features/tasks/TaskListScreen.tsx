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
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { dragContainer } from '../../../modules/native-drag';
import type { LocalMeta } from '../../data/local';
import type { VisibleRow } from '../../model';
import { AddBubble, AddBubbleInset } from '../../ui/components/AddBubble';
import { BottomSearchField } from '../../ui/components/BottomSearchField';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { useNoticeQueue } from '../../ui/components/useNoticeQueue';
import { DEFAULT_LIST_COLOR } from '../../ui/theme';
import type { Draft } from '../home/useHome';
import type { AccountSource, ListSource } from '../sources';
import { TaskDetailsSheet, type DetailsTarget } from './details/TaskDetailsSheet';
import { dropTask } from './list/dropTask';
import { ListRowsSection } from './list/ListRowsSection';
import { ListSettingsGate } from './list/ListSettingsGate';
import { useListRows } from './list/useListRows';
import { useMoveBatch } from './list/useMoveBatch';
import { useBulkApply, useSelection } from './list/useSelection';
import { activePosition, type DraftPosition } from './listLogic';
import { ListPanel, type Panel } from './ListPanel';
import { TaskListToolbar } from './TaskListToolbar';
import { useKeyboardHandoff } from './useKeyboardHandoff';
import { useLingeringCompletion } from './useLingeringCompletion';
import { useListMeta } from './useListMeta';
import { useRowActions } from './useRowActions';

const keyExtractor = (row: VisibleRow) => row.uid;

export function TaskListScreen({
  source,
  account,
  meta,
  sync,
  saveList,
  title,
  color,
  deleteList,
  onDeleted,
}: {
  source: ListSource;
  account: AccountSource;
  meta: LocalMeta;
  /** Pull to refresh and More → Refresh: a sync pass, when there is one; otherwise they do nothing. */
  sync?: () => Promise<void>;
  /** List Settings' Save: the list's name, colour and icon. */
  saveList: (draft: Draft) => Promise<void>;
  /** Shown while the list is not (or no longer) among the account's lists. */
  title: string;
  color?: string;
  /** Delete List in List Settings: resolves with the message to show, or undefined once deleted. */
  deleteList?: () => Promise<string | undefined>;
  /** The list was deleted and its settings sheet has closed: leave the screen. */
  onDeleted?: () => void;
}) {
  const lists = useSyncExternalStore(account.subscribe, () => account.lists());
  const listId = source.listId;
  const info = lists.find((l) => l.id === listId);
  const name = info?.name ?? title;
  const accent = info?.color || color || DEFAULT_LIST_COLOR;
  const snap = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const state = snap.ui;
  const { readOnly } = snap;
  const dispatch = source.dispatch;
  const local = useListMeta(meta, source);
  const { sort, flush } = local;
  const notices = useNoticeQueue([
    { key: 'local', notice: local.notices[0], acknowledge: local.dismissNotice },
    {
      key: 'list',
      notice: snap.notice !== undefined && snap.noticeId !== undefined ? { id: snap.noticeId, message: snap.notice } : undefined,
      acknowledge: (id) => source.clearNotice(id),
    },
  ]);
  const env = useMemo(() => ({ account, meta }), [account, meta]);
  const [details, setDetails] = useState<DetailsTarget | null>(null);
  const [panel, setPanel] = useState<Panel>();
  const [icon, setIcon] = useState<string>();
  const { selection, setSelection, toggle } = useSelection();
  const [position, setPosition] = useState<DraftPosition>();
  // Search this list: undefined while the bottom search field is closed. Bumping the key
  // remounts an open field, which focuses it again.
  const [search, setSearch] = useState<string>();
  const [searchKey, setSearchKey] = useState(0);
  const { batch, setBatch, moving, run: runMove, running: moveRunning } = useMoveBatch(source, account);
  // A batch is kept for Retry only while its sheet is open (a native dismissal can close it mid-move).
  if (batch && !panel && !moving) setBatch(undefined);
  const latest = useRef({ state, rows: [] as VisibleRow[], locked: false });
  const { drafts, retiringUid, retiring, editing } = useKeyboardHandoff(source, latest);
  const draft = activePosition(position, state.editingUid, retiringUid);
  // A later edit of a saved reminder must use the current sort.
  if (position && !draft) setPosition(undefined);
  const [lingering, linger] = useLingeringCompletion();
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  const refresh = () => sync?.().catch(() => {});
  const { rows, targets, shown } = useListRows({
    state, retiring, retiringUid, lingering, sort, draft, ready: local.ready, search,
  });
  const actions = useRowActions({ controller: source, latest, editing, drafts, linger, readOnly, accent });
  // The rows' callbacks keep their identity, or every row of the list would render on each change.
  const rowActions = useMemo(() => ({
    ...actions,
    submitTitle(uid: string, title: string) {
      const order = sort === 'manual' ? undefined : latest.current.rows.map(keyExtractor);
      actions.submitTitle(uid, title);
      const { tasks, editingUid } = source.getSnapshot().ui;
      if (title.trim() && editingUid && editingUid !== uid && tasks[editingUid]?.title === '')
        setPosition({ uid: editingUid, after: uid, order });
    },
  }), [actions, source, sort]);
  const apply = useBulkApply(source, linger);
  const ids = selection ? [...selection].filter((id) => state.tasks[id]) : [];
  const locked = !local.ready || moving || !!details || !!panel;
  useLayoutEffect(() => {
    latest.current = { state, rows, locked };
  }, [state, rows, locked]);
  async function open(next: Panel) {
    if (
      locked ||
      moveRunning() ||
      (!selection && !(await editing.suspend()))
    )
      return;
    await flush();
    if (next.kind === 'info') setIcon((await meta.getIcon(listId).catch(() => undefined)) ?? undefined);
    setPanel(next);
  }
  const openDetails = useCallback(async (uid: string) => {
    const typed = drafts.get(uid) ?? latest.current.state.tasks[uid]?.title ?? '';
    if (latest.current.locked || (!readOnly && !typed.trim()) || !(await editing.suspend())) return;
    await flush();
    setDetails({ listId, uid });
  }, [drafts, editing, flush, listId, readOnly]);
  function finish() {
    editing.resume();
    setSelection(undefined);
  }
  if (!local.ready) return <ListSettingsGate error={local.error} retry={local.retry} />;
  const showBubble = !readOnly && !locked && !selection && search === undefined;
  const editable = !readOnly && !selection && !locked;
  // A drop goes between the rows as drawn: in another order or a search result that is no place in the list.
  const draggable = editable && sort === 'manual' && search === undefined && !state.editingUid && !retiringUid;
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
            refreshable(async () => { await refresh(); }),
            // SwiftUI otherwise leaves a removed row on screen ~0.7 s (e.g. Backspace on an empty
            // row); a short ease-out when the row count changes removes it promptly (owner-approved).
            animation(Animation.easeOut({ duration: 0.2 }), shown.length),
            // Always there: adding or removing it would reset the list's content.
            dragContainer({ nesting: true, enabled: draggable, onMove: (move) => dropTask(source, rows, move) }),
          ]}
        >
          <ListHeading title={name} color={accent} onGeometry={onHeadingGeometry} />
          <ListRowsSection
            controller={source}
            shown={shown}
            targets={targets}
            editable={editable}
            editingUid={state.editingUid}
            retiringUid={retiringUid}
            actions={rowActions}
            onInfo={openDetails}
            selection={selection}
            onSelect={toggle}
          />
          {showBubble || search !== undefined ? <AddBubbleInset /> : null}
        </List>
        {/* One-off notices, one after another. */}
        <NoticeAlert title="Note" {...notices} />
        <TaskDetailsSheet
          env={env}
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
            source={source}
            account={account}
            meta={meta}
            saveList={saveList}
            ids={ids}
            accent={accent}
            icon={icon}
            apply={apply}
            deleteList={deleteList && (() => deleteList().catch(() => 'Could not delete the list. Try again.'))}
            onDeleted={onDeleted}
            onClose={(success) => {
              setPanel(undefined);
              if (success || !selection) finish();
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
                const uid = source.getSnapshot().ui.editingUid;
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
        onRefresh={() => void refresh()}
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
        selected={selection ? ids.length : undefined}
      />
    </Toolbar>
  );
}
