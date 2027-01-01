import { Column } from '@expo/ui/jetpack-compose';
import { fillMaxSize, fillMaxWidth } from '@expo/ui/jetpack-compose/modifiers';

import { DragArea, useFontScale } from '../../../modules/forgor-compose';
import { AddBubble, BUBBLE } from '../../ui/components/AddBubble';
import { BottomSearchField } from '../../ui/components/BottomSearchField';
import { GoneNotice } from '../../ui/components/GoneNotice';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { Refreshable } from '../../ui/components/Refreshable';
import { useGoBack } from '../../ui/navigation';
import { Screen, ScreenEnd } from '../../ui/Screen';
import { ROW_SIDE_INSET } from '../../ui/theme';
import { useBack } from '../../ui/useBack';
import { TaskDetailsSheet } from './details/TaskDetailsSheet';
import { ListPanel } from './ListPanel';
import { dropTask } from './list/dropTask';
import { ListRowsSection } from './list/ListRowsSection';
import { ListSettingsGate } from './list/ListSettingsGate';
import { INDENT } from './rowProps';
import { SelectionBar, TaskListToolbar } from './TaskListToolbar';
import { useTaskListScreen, type TaskListScreenProps } from './useTaskListScreen';

export function TaskListScreen(props: TaskListScreenProps) {
  const { source, account, meta, saveList, deleteList, onDeleted } = props;
  const {
    name, accent, state, readOnly, gone, typed, local, sort, notices, env, details, openDetails, closeDetails, panel, open, closePanel, icon,
    selection, toggle, select, selectAll, completeSelected, ids, apply, search, setSearch, searchKey, openSearch,
    batch, runMove, moving, editing, refresh, rows, targets, shown, retiringUid, locked, showBubble, editable,
    rowActions, addTask, setPreferences,
  } = useTaskListScreen(props);
  const fontScale = useFontScale();
  const { titleInBar, onFirstRowVisibleChange } = useTitleInBar();
  const goBack = useGoBack();
  /** Saves the title being edited, or drops a blank row. */
  const endEditing = async () => { if (await editing.suspend()) editing.resume(); };
  // The list still names a reminder that a sync has deleted or that a folded one hides, but has no field for it.
  const editingUid = shown.some(({ uid }) => uid === state.editingUid) ? state.editingUid : undefined;
  const isEditing = editable && editingUid !== undefined;
  const draggable = editable && sort === 'manual' && search === undefined && !isEditing && !retiringUid;
  // The search field takes Back before either of these.
  useBack(isEditing && search === undefined, () => void endEditing());
  useBack(!!selection, () => void select(false));
  const leave = () => {
    if (isEditing) void endEditing();
    goBack();
  };

  if (!local.ready) return <Screen title={name} onBack={leave}><ListSettingsGate error={local.error} retry={local.retry} /></Screen>;
  const selected = selection && ids.length;
  return (
    <Screen
      // Beside Select All and Done there is only room for the number then.
      title={selected === undefined ? name : fontScale > 1.3 ? String(selected) : selected + ' Selected'}
      spokenTitle={selected === undefined ? undefined : selected + ' Selected'}
      titleVisible={selected !== undefined || titleInBar}
      onBack={selection ? () => void select(false) : leave}
      actions={
        <TaskListToolbar sort={sort} showCompleted={state.showCompleted} preferences={setPreferences} locked={locked} readOnly={readOnly}
          onRefresh={() => void refresh()} onSearch={openSearch} open={open} select={select} all={selectAll}
          complete={completeSelected} selected={selected} />
      }
      search={search !== undefined ? (
        <BottomSearchField key={searchKey} query={search} placeholder={'Search ' + name} onChange={setSearch} onCancel={() => setSearch(undefined)} />
      ) : undefined}
      floating={showBubble ? <AddBubble color={accent} label="New Reminder" testID="add-task" onPress={addTask} /> : undefined}
      bottom={selection ? <SelectionBar selected={selected} locked={locked} readOnly={readOnly} open={open} complete={completeSelected} /> : undefined}
    >
      <Refreshable onRefresh={async () => { await refresh(); }}>
        <DragArea enabled={draggable} indent={INDENT} inset={ROW_SIDE_INSET} modifiers={[fillMaxSize()]}
          onMove={move => dropTask(source, rows, move)}>
          <ListRowsSection
            controller={source}
            shown={shown}
            rows={rows}
            targets={targets}
            editable={editable}
            editingUid={editingUid}
            actions={rowActions}
            onInfo={openDetails}
            selection={selection}
            onSelect={toggle}
            heading={gone || typed !== undefined ? (
              <Column modifiers={[fillMaxWidth()]}>
                <ListHeading title={name} color={accent} />
                <GoneNotice what="list" gone={gone} typed={typed} />
              </Column>
            ) : <ListHeading title={name} color={accent} />}
            end={<ScreenEnd />}
            bottomInset={readOnly || selection ? 0 : BUBBLE}
            onFirstRowVisibleChange={onFirstRowVisibleChange}
          />
        </DragArea>
      </Refreshable>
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
    </Screen>
  );
}
