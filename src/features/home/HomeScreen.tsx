import {
  BottomSheet, Button, Divider, List, Menu, Section, SwipeActions,
  Toolbar, ToolbarItem, VStack, ZStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, disabled, environment, font, interactiveDismissDisabled, navigationTitle, refreshable, searchable,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { SmartEditor } from '../smart/SmartEditor';
import { SearchResults, useResultDelete } from '../smart/Results';
import { TaskDetailsSheet } from '../tasks/details/TaskDetailsSheet';
import { useWindowDimensions } from 'react-native';

import { AccountSheet } from '../account/AccountSheet';
import type { BoardSession } from '../../data/store/boardSession';
import { BoardSettings } from '../deck/BoardSettings';
import { useDeckNotices } from '../deck/useDeckNotices';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { EmptyState } from '../../ui/components/States';
import { rowChrome } from '../../ui/theme';
import { Heading, Row, Tiles } from './HomeRows';
import { DemoMenu } from './DemoMenu';
import { ConfirmDelete, HomeEditor } from './Editor';
import { tagScope } from './tagEdit';
import { TagSettings } from './TagSettings';
import { NEW_ICONS, useHomeScreen, type HomeScreenProps } from './useHomeScreen';

export type { HomeServices } from './useHome';

/**
 * Home: the smart tiles, My Lists (with groups and custom smart lists), My Boards and My Tags, and
 * search. Lists and reminders come from `services.account`; boards and their labels from the store
 * (`useQuery`), so Home needs a `WorkspaceContext` provider.
 */
export function HomeScreen({ services, navigate, active, issues, faults, nextcloud, log }: HomeScreenProps) {
  const {
    home, rows, visible, lists, boards, tags, labels, account, refresh, reload, editing, setEditing, collapsed, toggleGroup,
    editor, closeEditor, isChecking, waiting, open, sheetError, deletion, setDeletion, creating, setCreating, boardSettings, setBoardSettings,
    tagSettings, setTagSettings, editTag, details, setDetails, notice, setNotice, accountSheet, setAccountSheet,
    accountNotice, setAccountNotice, signInAgain, query, setQuery, sheetShown, closeSheets, confirmDeletion, saveEditor,
    removeEditor, editorTargetOf, deleteBoard, drop,
  } = useHomeScreen({ services, active, nextcloud, log });
  // RN iOS font scales jump from 1.353 (XXXL) to 1.786 (Accessibility Medium).
  const { fontScale } = useWindowDimensions();
  const rowLayout = { editing, accessibilitySize: fontScale >= 1.786 };
  const search = useNativeState('');
  const resultDelete = useResultDelete(services.account);

  return (
    <Toolbar modifiers={[navigationTitle('Lists')]}>
      <Toolbar.Content>
        <ToolbarItem placement="topBarTrailing">
          {editing ? (
            <Button label="Done" testID="home-edit-done" onPress={() => setEditing(false)}
              modifiers={[accessibilityLabel('Done')]} />
          ) : (
            <Menu label="More" systemImage="ellipsis" testID="home-menu" modifiers={[accessibilityLabel('More')]}>
              {(['List', 'Group', 'Board'] as const).map(kind => (
                <Button key={kind} label={'New ' + kind} testID={'new-' + kind.toLowerCase()} systemImage={NEW_ICONS[kind]}
                  modifiers={[accessibilityLabel('New ' + kind)]} onPress={() => open({ kind })} />
              ))}
              <Button label="New Smart List" testID="new-smart" systemImage="line.3.horizontal.decrease.circle"
                modifiers={[accessibilityLabel('New Smart List')]} onPress={() => setCreating(true)} />
              <Divider />
              {issues?.count ? (
                <Button label={`Resolve Issues (${issues.count})`} testID="home-resolve-conflicts"
                  systemImage="exclamationmark.triangle"
                  modifiers={[accessibilityLabel(`Resolve ${issues.count} issue${issues.count === 1 ? '' : 's'}`)]}
                  onPress={issues.open} />
              ) : null}
              {nextcloud?.expired ? (
                <Button label="Sign In Again…" testID="home-sign-in-again" systemImage="person.crop.circle.badge.exclamationmark"
                  modifiers={[accessibilityLabel('Sign In Again')]} onPress={signInAgain} />
              ) : null}
              <Button label="Edit" testID="home-edit-start" systemImage="pencil" onPress={() => setEditing(true)}
                modifiers={[accessibilityLabel('Edit lists and boards')]} />
              {nextcloud ? (
                <Button label="Nextcloud…" testID="home-account" systemImage="person.crop.circle"
                  modifiers={[accessibilityLabel('Nextcloud')]} onPress={() => setAccountSheet(true)} />
              ) : null}
              {faults ? <Divider /> : null}
              {faults ? (
                <DemoMenu faults={faults} onChange={() => void services.sync?.run().catch(() => undefined)} />
              ) : null}
            </Menu>
          )}
        </ToolbarItem>
      </Toolbar.Content>
      {/* Exactly one view beside Toolbar.Content: @expo/ui's ToolbarView adds every item to each
          such view, so a second one (a sheet beside it) showed "Edit Edit" and "+ +". */}
      <ZStack>
        <BottomSheet isPresented={sheetShown} onIsPresentedChange={shown => { if (!shown) closeSheets(); }}
          anchor={
            <ConfirmDelete kind={deletion?.kind ?? 'List'} visible={!!deletion}
              setVisible={shown => { if (!shown) setDeletion(undefined); }}
              confirm={confirmDeletion}>
              <List testID="home-list" modifiers={[
                refreshable(refresh), font({ textStyle: 'body' }), environment('editMode', editing && !query.trim() ? 'active' : 'inactive'),
                textInputAutocapitalization('never'),
                searchable(search, { placement: 'navigationBarDrawer', prompt: 'Search', onChange: setQuery }),
              ]}>
                {query.trim() ? <SearchResults remove={resultDelete.remove} key={query} query={query} services={services} details={setDetails} /> : <>
                <Tiles counts={home.counts} navigate={navigate} />
                <Section header={<Heading>My Lists</Heading>}>
                  {!rows.length && !home.smart.length ? (
                    <EmptyState title="No lists" symbol="list.bullet" message="Use the ••• menu to create your first list." />
                  ) : null}
                  <List.ForEach data={visible} keyExtractor={row => row.key} recycling={false}
                    onMove={editing ? drop : undefined}>
                    {({ item: row, index: i }) => {
                      const group = row.kind === 'group' ? row.group : undefined;
                      const list = row.kind === 'list' ? row.list : undefined;
                      const target = editorTargetOf(row);
                      const deleting = isChecking(target);
                      const expanded = group ? !collapsed.includes(group.id) : undefined;
                      const title = row.kind === 'group' ? row.group.name : row.list.name;
                      const id = (group ? 'group-' : 'list-') + i;
                      const content = (
                        <Row {...rowLayout} key={row.key} id={id} title={title} count={row.count} edit={editing}
                          icon={group ? 'folder.fill' : list?.icon || 'list.bullet'} color={list?.color}
                          expanded={expanded} indent={row.kind === 'list' && !!row.parent}
                          inactive={editing && (list?.readOnly || deleting)} status={deleting ? 'Checking…' : undefined}
                          action={() => {
                            if (editing) open(target);
                            else if (group) toggleGroup(group.id);
                            else if (list) navigate('tasks:' + list.id);
                          }} />
                      );
                      if (!editing || list?.readOnly) return content;
                      return (
                        <SwipeActions key={row.key} modifiers={rowChrome(10)}>
                          {content}
                          <SwipeActions.Actions allowsFullSwipe={false}>
                            <Button role="destructive" label="Delete" testID={'delete-' + id}
                              modifiers={[accessibilityLabel('Delete ' + title), disabled(deleting)]} onPress={() => setDeletion(target)} />
                          </SwipeActions.Actions>
                        </SwipeActions>
                      );
                    }}
                  </List.ForEach>
                  {home.smart.map((s, i) => (
                    <Row {...rowLayout} key={s.id} id={'custom-' + i} title={s.name} icon={s.icon} color={s.color} count={s.count}
                      action={() => navigate('custom:' + s.id)} />
                  ))}
                </Section>
                <Section header={<Heading>My Boards</Heading>}>
                  {!boards.length ? (
                    <EmptyState title="No boards" symbol="rectangle.stack" message="Use the ••• menu to create a board." />
                  ) : null}
                  {boards.map(b => (
                    <Row {...rowLayout} key={b.id} id={'deck-' + b.id} title={b.title} icon="rectangle.stack.fill" color={b.color ? '#' + b.color.replace(/^#/, '') : undefined}
                      edit={editing}
                      action={() => {
                        if (!editing) navigate('deck:' + b.id);
                        else setBoardSettings(services.boards.session(b.id));
                      }} />
                  ))}
                </Section>
                {tags.length ? (
                  <Section header={<Heading>My Tags</Heading>}>
                    {tags.map(({ key, tag, color }, i) => (
                      <Row {...rowLayout} key={key} id={'tag-' + i} title={tag} icon="tag.fill" color={color} glyphSize={18}
                        edit={editing}
                        action={() => {
                          if (!editing) navigate('tag:' + tag);
                          else setTagSettings({ tag, color });
                        }} />
                    ))}
                  </Section>
                ) : null}
                </>}
              </List>
            </ConfirmDelete>
          }>
          {accountSheet && nextcloud ? (
            <AccountSheet connection={nextcloud.connection} onClose={() => setAccountSheet(false)} />
          ) : creating ? <SmartEditor services={services} close={() => setCreating(false)}
            saved={() => { setCreating(false); void reload().catch(() => {}); }} /> : boardSettings ? (
            <HomeBoardSettings session={boardSettings} onClose={() => setBoardSettings(undefined)}
              deleteBoard={() => deleteBoard(boardSettings)} />
          ) : tagSettings ? (
            <TagSettings key={tagSettings.tag} tag={tagSettings.tag} color={tagSettings.color}
              scope={tagScope(tagSettings.tag, account, boards, labels)}
              others={tags.map(t => t.tag).filter(t => t !== tagSettings.tag)}
              onRename={to => editTag(tagSettings.tag, to)} onDelete={() => editTag(tagSettings.tag, null)}
              onClose={() => setTagSettings(undefined)} />
          ) : editor ? (
            <VStack modifiers={[interactiveDismissDisabled(waiting)]}>
              <HomeEditor editor={editor} lists={lists} blocked={false} waiting={waiting} error={sheetError}
                close={closeEditor} save={saveEditor}
                remove={removeEditor} />
            </VStack>
          ) : null}
        </BottomSheet>
        {resultDelete.alert}
        <TaskDetailsSheet env={services} target={details} onClose={() => setDetails(null)} onUnavailable={setNotice} />
        <NoticeAlert title="Reminders" message={notice} onDismiss={() => setNotice(undefined)} />
        <NoticeAlert title={accountNotice?.title ?? ''} message={accountNotice?.message} onDismiss={() => setAccountNotice(undefined)} />
      </ZStack>
    </Toolbar>
  );
}

/** Board Settings over Home, saying why a change was refused (the board's notices) as the board screen does. */
function HomeBoardSettings({ session, onClose, deleteBoard }: { session: BoardSession; onClose(): void; deleteBoard(): void }) {
  const { alert } = useDeckNotices(session);
  return <BoardSettings session={session} onClose={onClose} deleteBoard={deleteBoard} alert={alert} />;
}
