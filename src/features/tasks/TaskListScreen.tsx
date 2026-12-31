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
import { dragContainer } from '../../../modules/native-drag';
import { AddBubble, AddBubbleInset } from '../../ui/components/AddBubble';
import { BottomSearchField } from '../../ui/components/BottomSearchField';
import { GoneNotice } from '../../ui/components/GoneNotice';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { TaskDetailsSheet } from './details/TaskDetailsSheet';
import { dropTask } from './list/dropTask';
import { ListRowsSection } from './list/ListRowsSection';
import { ListSettingsGate } from './list/ListSettingsGate';
import { ListPanel } from './ListPanel';
import { TaskListToolbar } from './TaskListToolbar';
import { useTaskListScreen, type TaskListScreenProps } from './useTaskListScreen';

export function TaskListScreen(props: TaskListScreenProps) {
  const { source, account, meta, saveList, deleteList, onDeleted } = props;
  const {
    name, accent, state, readOnly, gone, typed, local, sort, notices, env, details, openDetails, closeDetails, panel, open, closePanel, icon,
    selection, toggle, select, selectAll, completeSelected, ids, apply, search, setSearch, searchKey, openSearch,
    batch, runMove, moving, retiringUid, refresh, rows, targets, shown, locked, showBubble, editable,
    rowActions, addTask, setPreferences,
  } = useTaskListScreen(props);
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  if (!local.ready) return <ListSettingsGate error={local.error} retry={local.retry} />;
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
            // What was typed can still be copied.
            disabled(locked && !gone),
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
          <GoneNotice what="list" gone={gone} typed={typed} />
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
        <TaskDetailsSheet env={env} target={details} onClose={closeDetails} />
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
            onClose={closePanel}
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
          <AddBubble color={accent} label="New Reminder" testID="add-task" onPress={addTask} />
        )}
      </ZStack>
      <TaskListToolbar
        sort={sort}
        showCompleted={state.showCompleted}
        preferences={setPreferences}
        locked={locked}
        readOnly={readOnly}
        onRefresh={() => void refresh()}
        onSearch={openSearch}
        open={open}
        select={select}
        all={selectAll}
        complete={completeSelected}
        selected={selection ? ids.length : undefined}
      />
    </Toolbar>
  );
}
