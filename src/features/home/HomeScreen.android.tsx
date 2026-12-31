import { Box, Text, TextButton } from '@expo/ui/jetpack-compose';
import { fillMaxSize, testID } from '@expo/ui/jetpack-compose/modifiers';
import { useState } from 'react';

import { ReorderableList, Sheet, SwipeRow } from '../../../modules/forgor-compose';
import type { BoardSession } from '../../data/store/boardSession';
import { BarButton } from '../../ui/components/BarButton';
import { BottomSearchField } from '../../ui/components/BottomSearchField';
import { Menu, MenuDivider, MenuItem } from '../../ui/components/Menu';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { Refreshable } from '../../ui/components/Refreshable';
import { EmptyState } from '../../ui/components/States';
import { Screen, ScreenEnd } from '../../ui/Screen';
import { symbol } from '../../ui/symbols';
import { DELETE_COLOR, ROW_HEIGHT, useColors } from '../../ui/theme';
import { useBack } from '../../ui/useBack';
import { AccountSheet } from '../account/AccountSheet';
import { BoardSettings } from '../deck/BoardSettings';
import { useDeckNotices } from '../deck/useDeckNotices';
import { SearchResults, useResultDelete } from '../smart/Results';
import { SmartEditor } from '../smart/SmartEditor';
import { TaskDetailsSheet } from '../tasks/details/TaskDetailsSheet';
import { DemoMenu } from './DemoMenu';
import { ConfirmDelete, HomeEditor } from './Editor';
import { Heading, Row, SearchPill, Tiles } from './HomeRows';
import { tagScope } from './tagEdit';
import { TagSettings } from './TagSettings';
import { NEW_ICONS, useHomeScreen, type HomeScreenProps } from './useHomeScreen';

export type { HomeServices } from './useHome';

type HomeState = ReturnType<typeof useHomeScreen>;

/** One row of the screen. The keys have a prefix per kind: a list and a board could share an id. */
type HomeRow =
  | { kind: 'search' | 'tiles' | 'no-lists' | 'no-boards' | 'end'; key: string }
  | { kind: 'heading'; key: string; title: string }
  | { kind: 'list'; key: string; index: number; row: HomeState['visible'][number] }
  | { kind: 'smart'; key: string; index: number; smart: HomeState['home']['smart'][number] }
  | { kind: 'board'; key: string; board: HomeState['boards'][number] }
  | { kind: 'tag'; key: string; index: number; tag: HomeState['tags'][number] };

function homeRows({ rows, visible, home, boards, tags }: HomeState, searching: boolean): HomeRow[] {
  return [
    ...(searching ? [] : [{ kind: 'search', key: 'search' } as const]),
    { kind: 'tiles', key: 'tiles' },
    { kind: 'heading', key: 'heading:lists', title: 'My Lists' },
    ...(rows.length || home.smart.length ? [] : [{ kind: 'no-lists', key: 'no-lists' } as const]),
    ...visible.map((row, index) => ({ kind: 'list', key: row.key, index, row }) as const),
    ...home.smart.map((smart, index) => ({ kind: 'smart', key: 'smart:' + smart.id, index, smart }) as const),
    { kind: 'heading', key: 'heading:boards', title: 'My Boards' },
    ...(boards.length ? [] : [{ kind: 'no-boards', key: 'no-boards' } as const]),
    ...boards.map(board => ({ kind: 'board', key: 'board:' + board.id, board }) as const),
    ...(tags.length ? [{ kind: 'heading', key: 'heading:tags', title: 'My Tags' } as const] : []),
    ...tags.map((tag, index) => ({ kind: 'tag', key: 'tag:' + tag.key, index, tag }) as const),
    { kind: 'end', key: 'end' },
  ];
}

/**
 * Home: search, the smart tiles, My Lists (with groups and custom smart lists), My Boards and My Tags, all
 * rows of one list so that lists can be dragged in Edit mode. Lists and reminders come from
 * `services.account`; boards and their labels from the store (`useQuery`), so Home needs a
 * `WorkspaceContext` provider.
 */
export function HomeScreen({ services, navigate, active, issues, faults, nextcloud, log }: HomeScreenProps) {
  const state = useHomeScreen({ services, active, nextcloud, log });
  const {
    lists, boards, tags, labels, account, refresh, reload, editing, setEditing, collapsed, toggleGroup, home,
    editor, closeEditor, isChecking, waiting, open, sheetError, deletion, setDeletion, creating, setCreating, boardSettings, setBoardSettings,
    tagSettings, setTagSettings, editTag, details, setDetails, notice, setNotice, accountSheet, setAccountSheet,
    query, setQuery, sheetShown, closeSheets, confirmDeletion, saveEditor,
    removeEditor, editorTargetOf, deleteBoard, drop,
  } = state;
  // Sign In Again… is in the account sheet, where it can be cancelled: nothing tells that the browser was closed.
  const [renewing, setRenewing] = useState(false);
  const openAccount = (renew: boolean) => {
    setRenewing(renew);
    setAccountSheet(true);
  };
  const { surfaceContainer } = useColors();
  const [searching, setSearching] = useState(false);
  const resultDelete = useResultDelete(services.account);
  useBack(editing, () => setEditing(false));

  const data = homeRows(state, searching);
  const firstList = data.findIndex(row => row.kind === 'list');

  const renderRow = (item: HomeRow) => {
    switch (item.kind) {
      case 'search': return <SearchPill onPress={() => setSearching(true)} />;
      case 'tiles': return <Tiles counts={home.counts} navigate={navigate} />;
      case 'heading': return <Heading>{item.title}</Heading>;
      case 'no-lists': return <EmptyState title="No lists" symbol="list.bullet" message="Use the ⋮ menu to create your first list." />;
      case 'no-boards': return <EmptyState title="No boards" symbol="rectangle.stack" message="Use the ⋮ menu to create a board." />;
      case 'end': return <ScreenEnd />;
      case 'list': {
        const { row, index } = item;
        const group = row.kind === 'group' ? row.group : undefined;
        const list = row.kind === 'list' ? row.list : undefined;
        const target = editorTargetOf(row);
        const deleting = isChecking(target);
        const title = row.kind === 'group' ? row.group.name : row.list.name;
        const id = (group ? 'group-' : 'list-') + index;
        return (
          <SwipeRow enabled={editing && !list?.readOnly && !deleting} end={[{
            id: 'delete', label: 'Delete', accessibilityLabel: 'Delete ' + title, icon: symbol('trash'), color: DELETE_COLOR,
            testID: 'delete-' + id, onPress: () => setDeletion(target),
          }]}>
            <Row id={id} title={title} count={row.count} edit={editing} editing={editing}
              icon={group ? 'folder.fill' : list?.icon || 'list.bullet'} color={list?.color}
              expanded={group && !collapsed.includes(group.id)} indent={row.kind === 'list' && !!row.parent}
              inactive={editing && (list?.readOnly || deleting)} status={deleting ? 'Checking…' : undefined}
              action={() => {
                if (editing) open(target);
                else if (group) toggleGroup(group.id);
                else if (list) navigate('tasks:' + list.id);
              }} />
          </SwipeRow>
        );
      }
      case 'smart': {
        const { smart, index } = item;
        return (
          <Row id={'custom-' + index} title={smart.name} icon={smart.icon} color={smart.color} count={smart.count} editing={editing}
            action={() => navigate('custom:' + smart.id)} />
        );
      }
      case 'board': {
        const { board } = item;
        return (
          <Row id={'deck-' + board.id} title={board.title} icon="rectangle.stack.fill" edit={editing} editing={editing}
            color={board.color}
            action={() => {
              if (!editing) navigate('deck:' + board.id);
              else setBoardSettings(services.boards.session(board.id));
            }} />
        );
      }
      case 'tag': {
        const { tag: { tag, color }, index } = item;
        return (
          <Row id={'tag-' + index} title={tag} icon="tag.fill" color={color} glyphSize={20} edit={editing} editing={editing}
            action={() => {
              if (!editing) navigate('tag:' + tag);
              else setTagSettings({ tag, color });
            }} />
        );
      }
    }
  };

  return (
    <Screen title="Lists"
      actions={editing ? (
        <TextButton onClick={() => setEditing(false)} modifiers={[testID('home-edit-done')]}>
          <Text style={{ typography: 'labelLarge', fontWeight: 'bold' }}>Done</Text>
        </TextButton>
      ) : (
        <HomeMenu state={state} openAccount={openAccount} services={services} issues={issues} faults={faults} nextcloud={nextcloud} />
      )}
      search={searching ? (
        <BottomSearchField query={query} onChange={setQuery} testIDPrefix="home-search" isEditor={false}
          onCancel={() => { setQuery(''); setSearching(false); }} />
      ) : undefined}>
      {query.trim() ? (
        <Box modifiers={[fillMaxSize()]}>
          {/* Without a key, unlike iOS: a list made anew with every letter would flicker. */}
          <SearchResults remove={resultDelete.remove} query={query} services={services} details={setDetails} />
        </Box>
      ) : (
        <Refreshable onRefresh={refresh}>
          <ReorderableList data={data} keyExtractor={row => row.key} renderItem={renderRow} estimatedItemSize={ROW_HEIGHT}
            sectionOf={row => row.kind === 'list' ? 'lists' : undefined}
            isDraggable={row => row.kind === 'list' && !(row.row.kind === 'list' && row.row.list.readOnly)}
            onMove={editing ? (from, to) => drop([from - firstList], to - firstList) : undefined}
            modifiers={[testID('home-list'), fillMaxSize()]} />
        </Refreshable>
      )}
      <Sheet isPresented={sheetShown} onClose={closeSheets} containerColor={surfaceContainer}>
        {accountSheet && nextcloud ? (
          <AccountSheet connection={nextcloud.connection} renew={renewing} onClose={() => setAccountSheet(false)} />
        ) : creating ? (
          <SmartEditor services={services} close={() => setCreating(false)}
            saved={() => { setCreating(false); void reload().catch(() => {}); }} />
        ) : boardSettings ? (
          <HomeBoardSettings session={boardSettings} onClose={() => setBoardSettings(undefined)}
            deleteBoard={() => deleteBoard(boardSettings)} />
        ) : tagSettings ? (
          <TagSettings key={tagSettings.tag} tag={tagSettings.tag} color={tagSettings.color}
            scope={tagScope(tagSettings.tag, account, boards, labels)}
            others={tags.map(t => t.tag).filter(t => t !== tagSettings.tag)}
            onRename={to => editTag(tagSettings.tag, to)} onDelete={() => editTag(tagSettings.tag, null)}
            onClose={() => setTagSettings(undefined)} />
        ) : editor ? (
          <HomeEditor editor={editor} lists={lists} blocked={false} waiting={waiting} error={sheetError}
            close={closeEditor} save={saveEditor} remove={removeEditor} />
        ) : null}
      </Sheet>
      <ConfirmDelete kind={deletion?.kind ?? 'List'} visible={!!deletion}
        setVisible={shown => { if (!shown) setDeletion(undefined); }} confirm={confirmDeletion} />
      {resultDelete.alert}
      <TaskDetailsSheet env={services} target={details} onClose={() => setDetails(null)} onUnavailable={setNotice} />
      <NoticeAlert title="Reminders" message={notice} onDismiss={() => setNotice(undefined)} />
    </Screen>
  );
}

function HomeMenu({ state: { open, setCreating, setEditing }, openAccount, services, issues, faults, nextcloud }:
Pick<HomeScreenProps, 'services' | 'issues' | 'faults' | 'nextcloud'> & { state: HomeState; openAccount(renew: boolean): void }) {
  return (
    <Menu trigger={show => <BarButton icon="ellipsis" label="More" testID="home-menu" onPress={show} />}>
      {(['List', 'Group', 'Board'] as const).map(kind => (
        <MenuItem key={kind} label={'New ' + kind} testID={'new-' + kind.toLowerCase()} icon={NEW_ICONS[kind]} onPress={() => open({ kind })} />
      ))}
      <MenuItem label="New Smart List" testID="new-smart" icon="line.3.horizontal.decrease.circle" onPress={() => setCreating(true)} />
      <MenuDivider />
      {issues?.count ? (
        <MenuItem label={`Resolve Issues (${issues.count})`} testID="home-resolve-conflicts" icon="exclamationmark.triangle"
          accessibilityLabel={`Resolve ${issues.count} issue${issues.count === 1 ? '' : 's'}`} onPress={issues.open} />
      ) : null}
      {nextcloud?.expired ? (
        <MenuItem label="Sign In Again…" testID="home-sign-in-again" icon="person.crop.circle.badge.exclamationmark"
          accessibilityLabel="Sign In Again" onPress={() => openAccount(true)} />
      ) : null}
      <MenuItem label="Edit" testID="home-edit-start" icon="pencil" accessibilityLabel="Edit lists and boards" onPress={() => setEditing(true)} />
      {nextcloud ? (
        <MenuItem label="Nextcloud…" testID="home-account" icon="person.crop.circle" accessibilityLabel="Nextcloud"
          onPress={() => openAccount(false)} />
      ) : null}
      {faults ? <MenuDivider /> : null}
      {faults ? <DemoMenu faults={faults} onChange={() => void services.sync?.run().catch(() => undefined)} /> : null}
    </Menu>
  );
}

/** Board Settings over Home, saying why a change was refused (the board's notices) as the board screen does. */
function HomeBoardSettings({ session, onClose, deleteBoard }: { session: BoardSession; onClose(): void; deleteBoard(): void }) {
  const { alert } = useDeckNotices(session);
  return <BoardSettings session={session} onClose={onClose} deleteBoard={deleteBoard} alert={alert} />;
}
