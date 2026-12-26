import {
  Alert, BottomSheet, Button, Divider, List, Menu, Section, SwipeActions,
  Text, Toolbar, ToolbarItem, ZStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, environment, font, navigationTitle, refreshable, searchable,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { SmartEditor } from '../smart/SmartEditor';
import { SearchResults, useResultDelete } from '../smart/Results';
import { TaskDetailsSheet, type DetailsTarget } from '../tasks/details/TaskDetailsSheet';
import { useMemo, useState } from 'react';
import { useWindowDimensions } from 'react-native';

import type { AccountConnection } from '../../data/account/connection';
import type { DemoFaults } from '../../data/demo';
import { AccountSheet, failureText } from '../account/AccountSheet';
import type { BoardSession } from '../../data/store/boardSession';
import { selectBoards } from '../../data/store/selectors';
import { BoardSettings } from '../deck/BoardSettings';
import { useDeckNotices } from '../deck/useDeckNotices';
import { useBoardLabels } from '../deck/useBoardLabels';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { EmptyState, ErrorBanner } from '../../ui/components/States';
import { useEditingActivity } from '../../ui/editingActivity';
import { useQuery } from '../../ui/useQuery';
import { rowChrome } from '../../ui/theme';
import { Heading, Row, Tiles } from './HomeRows';
import { DemoMenu } from './DemoMenu';
import { ConfirmDelete, HomeEditor } from './Editor';
import { tagConfirmText, tagScope } from './tagEdit';
import { TagSettings } from './TagSettings';
import { myTags } from './home';
import { useHome, type Editor, type HomeServices } from './useHome';

export type { HomeServices } from './useHome';

/**
 * Home: the smart tiles, My Lists (with groups and custom smart lists), My Decks and My Tags, and
 * search. Lists and reminders come from `services.account`; boards and their labels from the store
 * (`useQuery`), so Home needs a `WorkspaceContext` provider.
 */
export function HomeScreen({
  services, navigate, active, conflicts, faults, nextcloud, log,
}: {
  services: HomeServices;
  navigate: (value: string) => void;
  active: boolean;
  /** The account's unresolved conflicts: while any exist the ••• menu opens the conflict editor. */
  conflicts?: { count: number; open(): void };
  /** The connected demo server's faults: the ••• menu shows the Demo submenu while given. */
  faults?: DemoFaults;
  /**
   * The account: the ••• menu's Nextcloud… opens its sheet, and Sign In Again… shows while the
   * server refused the sign-in (`expired`; sync waits meanwhile, editing doesn't).
   */
  nextcloud?: { connection: AccountConnection; expired: boolean };
  /** Categories only. */
  log?: (message: string) => void;
}) {
  const {
    home, rows, lists, tasks, tagging, refresh, reload, save, remove, move, editTag: queueTagEdit,
  } = useHome(services, active);
  const boards = useQuery(selectBoards);
  const labels = useBoardLabels();
  const [editing, setEditing] = useState(false);
  // RN iOS font scales jump from 1.353 (XXXL) to 1.786 (Accessibility Medium).
  const { fontScale } = useWindowDimensions();
  const rowLayout = { editing, accessibilitySize: fontScale >= 1.786 };
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [editor, setEditor] = useState<Editor>();
  const [boardSettings, setBoardSettings] = useState<BoardSession>();
  const [deletion, setDeletion] = useState<Editor>();
  // Why the open settings sheet could not save or delete.
  const [sheetError, setSheetError] = useState('');
  // A one-off message (the details sheet's list went away).
  const [notice, setNotice] = useState<string>();
  const [accountSheet, setAccountSheet] = useState(false);
  // A message about the account (Sign In Again refused) or the demo server (Simulate Cloud Edits).
  const [accountNotice, setAccountNotice] = useState<{ title: string; message: string }>();
  function signInAgain() {
    nextcloud?.connection.renew().catch((error) => {
      const message = failureText(error);
      if (message) setAccountNotice({ title: 'Nextcloud', message });
    });
  }
  const search = useNativeState('');
  const [query, setQuery] = useState('');
  // `searchable` doesn't report focus: a typed search counts as editing (the conflict editor waits).
  useEditingActivity(query !== '');
  const [creating, setCreating] = useState(false);
  const resultDelete = useResultDelete(services.account);
  const [details, setDetails] = useState<DetailsTarget | null>(null);
  const [tagSettings, setTagSettings] = useState<{ tag: string; color: string }>();
  // The last tag rename or deletion that did not reach every list and board. Its banner's Retry,
  // and pull-to-refresh while it shows, ask again (`tagRetry`) before repeating it (R15).
  const [tagEdit, setTagEdit] = useState<{ from: string; to: string | null; message: string }>();
  const [tagRetry, setTagRetry] = useState(false);
  const account = { tasks, lists };
  // One at a time (`useHome.editTag`).
  async function editTag(from: string, to: string | null) {
    setTagSettings(undefined);
    setTagEdit(undefined);
    const failure = await queueTagEdit(from, to);
    setTagEdit(failure ? { from, to, message: failure } : undefined);
  }
  const pull = async () => {
    if (tagEdit) setTagRetry(true);
    else await refresh();
  };
  function cancelTagRetry() {
    setTagRetry(false);
    setTagEdit(undefined);
    void refresh();
  }
  function confirmTagRetry() {
    setTagRetry(false);
    if (tagEdit) void editTag(tagEdit.from, tagEdit.to);
  }
  function open(target: Editor) {
    setSheetError('');
    setEditor(target);
  }
  /** Closes the settings sheet, or keeps it open with why it failed. */
  function finish(failure: string | undefined) {
    if (failure) setSheetError(failure);
    else setEditor(undefined);
  }
  const tags = useMemo(() => myTags(home.tags, labels), [home.tags, labels]);
  const visible = rows.filter(r => editing || r.kind === 'group' || !r.parent || !collapsed.includes(r.parent));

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
                <Button key={kind} label={'New ' + kind} testID={'new-' + kind.toLowerCase()}
                  modifiers={[accessibilityLabel('New ' + kind)]} onPress={() => open({ kind })} />
              ))}
              <Button label="New Smart List" testID="new-smart" modifiers={[accessibilityLabel('New Smart List')]}
                onPress={() => setCreating(true)} />
              <Divider />
              {conflicts?.count ? (
                <Button label={`Resolve Conflicts (${conflicts.count})`} testID="home-resolve-conflicts"
                  systemImage="exclamationmark.triangle"
                  modifiers={[accessibilityLabel(`Resolve ${conflicts.count} conflict${conflicts.count === 1 ? '' : 's'}`)]}
                  onPress={conflicts.open} />
              ) : null}
              {nextcloud?.expired ? (
                <Button label="Sign In Again…" testID="home-sign-in-again" systemImage="person.crop.circle.badge.exclamationmark"
                  modifiers={[accessibilityLabel('Sign In Again')]} onPress={signInAgain} />
              ) : null}
              <Button label="Edit" testID="home-edit-start" onPress={() => setEditing(true)}
                modifiers={[accessibilityLabel('Edit lists and boards')]} />
              {nextcloud ? (
                <Button label="Nextcloud…" testID="home-account" systemImage="person.crop.circle"
                  modifiers={[accessibilityLabel('Nextcloud')]} onPress={() => setAccountSheet(true)} />
              ) : null}
              {faults ? <Divider /> : null}
              {faults ? (
                <DemoMenu faults={faults} log={log} onChange={() => void services.sync?.run().catch(() => undefined)}
                  onNotice={message => setAccountNotice({ title: 'Simulate Cloud Edits', message })} />
              ) : null}
            </Menu>
          )}
        </ToolbarItem>
      </Toolbar.Content>
      {/* Exactly one view beside Toolbar.Content: @expo/ui's ToolbarView adds every item to each
          such view, so a second one (a sheet beside it) showed "Edit Edit" and "+ +". */}
      <ZStack>
        <BottomSheet isPresented={!!editor || creating || !!boardSettings || !!tagSettings || accountSheet} onIsPresentedChange={shown => {
          if (!shown) { setEditor(undefined); setCreating(false); setBoardSettings(undefined); setTagSettings(undefined); setAccountSheet(false); }
        }}
          anchor={
            <ConfirmDelete kind={deletion?.kind ?? 'List'} visible={!!deletion}
              setVisible={shown => { if (!shown) setDeletion(undefined); }}
              confirm={() => { if (deletion) void remove(deletion).then(setNotice); setDeletion(undefined); }}>
              <List testID="home-list" modifiers={[
                refreshable(pull), font({ textStyle: 'body' }), environment('editMode', editing && !query.trim() ? 'active' : 'inactive'),
                textInputAutocapitalization('never'),
                searchable(search, { placement: 'navigationBarDrawer', prompt: 'Search', onChange: setQuery }),
              ]}>
                {tagEdit ? (
                  <ErrorBanner testID="tag-edit-failure" message={tagEdit.message} onRetry={() => setTagRetry(true)}
                    onDismiss={() => setTagEdit(undefined)} />
                ) : null}
                {query.trim() ? <SearchResults remove={resultDelete.remove} key={query} query={query} services={services} details={setDetails} /> : <>
                <Tiles counts={home.counts} navigate={navigate} />
                <Section header={<Heading>My Lists</Heading>}>
                  {!rows.length && !home.smart.length ? (
                    <EmptyState title="No lists" symbol="list.bullet" message="Use the ••• menu to create your first list." />
                  ) : null}
                  <List.ForEach data={visible} keyExtractor={row => row.key} recycling={false}
                    onMove={editing ? (from, to) => {
                      // A read-only list's order is not ours to change: say so instead of snapping back silently.
                      const refused = move(from, to);
                      if (refused) setNotice(refused);
                    } : undefined}>
                    {({ item: row, index: i }) => {
                      const group = row.kind === 'group' ? row.group : undefined;
                      const list = row.kind === 'list' ? row.list : undefined;
                      const target: Editor = group ? { kind: 'Group', item: group } : { kind: 'List', item: list };
                      const expanded = group ? !collapsed.includes(group.id) : undefined;
                      const title = row.kind === 'group' ? row.group.name : row.list.name;
                      const id = (group ? 'group-' : 'list-') + i;
                      const content = (
                        <Row {...rowLayout} key={row.key} id={id} title={title} count={row.count} edit={editing}
                          icon={group ? 'folder.fill' : list?.icon || 'list.bullet'} color={list?.color}
                          expanded={expanded} indent={row.kind === 'list' && !!row.parent}
                          inactive={editing && list?.readOnly}
                          action={() => {
                            if (editing) open(target);
                            else if (group) setCollapsed(expanded ? [...collapsed, group.id] : collapsed.filter(v => v !== group.id));
                            else if (list) navigate('tasks:' + list.id);
                          }} />
                      );
                      if (!editing || list?.readOnly) return content;
                      return (
                        <SwipeActions key={row.key} modifiers={rowChrome(10)}>
                          {content}
                          <SwipeActions.Actions allowsFullSwipe={false}>
                            <Button role="destructive" label="Delete" testID={'delete-' + id}
                              modifiers={[accessibilityLabel('Delete ' + title)]} onPress={() => setDeletion(target)} />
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
                <Section header={<Heading>My Decks</Heading>}>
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
                        edit={editing} inactive={editing && tagging}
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
              deleteBoard={() => { services.boards.delete(boardSettings.boardId).catch(() => undefined); }} />
          ) : tagSettings ? (
            <TagSettings key={tagSettings.tag} tag={tagSettings.tag} color={tagSettings.color} disabled={tagging}
              scope={tagScope(tagSettings.tag, account, boards, labels)}
              others={tags.map(t => t.tag).filter(t => t !== tagSettings.tag)}
              onRename={to => void editTag(tagSettings.tag, to)} onDelete={() => void editTag(tagSettings.tag, null)}
              onClose={() => setTagSettings(undefined)} />
          ) : editor ? (
            <HomeEditor editor={editor} lists={lists} blocked={false} error={sheetError}
              close={() => setEditor(undefined)} save={draft => void save(editor, draft).then(finish)}
              remove={() => void remove(editor).then(finish)} />
          ) : null}
        </BottomSheet>
        {resultDelete.alert}
        {tagEdit && tagRetry ? (
          // The same question as Tag Settings asks, counted again from the current lists and boards.
          <Alert isPresented onIsPresentedChange={shown => { if (!shown) setTagRetry(false); }}
            title={tagConfirmText(tagEdit.to === null ? 'delete' : 'rename', tagEdit.from, tagScope(tagEdit.from, account, boards, labels),
              tagEdit.to ?? undefined)}>
            <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
            <Alert.Actions>
              <Button label="Cancel" role="cancel" testID="tag-retry-cancel" onPress={cancelTagRetry}
                modifiers={[accessibilityLabel('Cancel')]} />
              <Button label={tagEdit.to === null ? 'Delete' : 'Rename'} role={tagEdit.to === null ? 'destructive' : undefined}
                testID="tag-retry-confirm" onPress={confirmTagRetry}
                modifiers={[accessibilityLabel((tagEdit.to === null ? 'Delete' : 'Rename') + ' Tag')]} />
            </Alert.Actions>
          </Alert>
        ) : null}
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
