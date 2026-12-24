import {
  Alert, BottomSheet, Button, Divider, List, Menu, Section, SwipeActions,
  Text, Toolbar, ToolbarItem, VStack, ZStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, environment, font, navigationTitle, refreshable, searchable,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { SmartEditor } from '../smart/SmartEditor';
import { SearchResults, useResultDelete } from '../smart/Results';
import { TaskDetailsSheet, type DetailsTarget } from '../tasks/details/TaskDetailsSheet';
import { useCallback, useMemo, useState } from 'react';
import { useWindowDimensions } from 'react-native';

import type { DeckBoard, DeckBoardController } from '../../data/deck';
import type { DemoFaults } from '../../data/demo';
import { BoardSettings } from '../deck/BoardSettings';
import { EmptyState, ErrorBanner, LoadingState, StatusLine } from '../../ui/components/States';
import { useEditingActivity } from '../../ui/editingActivity';
import { statusLines } from '../../ui/statusLine';
import { rowChrome } from '../../ui/theme';
import { Heading, Row, Tiles } from './HomeRows';
import { ConfirmDelete, HomeEditor } from './Editor';
import { DemoMenu } from './DemoMenu';
import { KeptSheet, type KeptTarget } from './KeptSheet';
import { tagConfirmText, tagScope } from './tagEdit';
import { TagSettings } from './TagSettings';
import { myTags } from './home';
import { useHome, type Editor, type HomeServices } from './useHome';

export type { HomeServices } from './useHome';

export function HomeScreen({
  services, boards, boardController, onTagEdited, navigate, active, signOutLabel, onSignOut, conflicts, demo,
}: {
  services: HomeServices;
  /** The board list's boards (`services.boards`), created here ones included. */
  boards: DeckBoard[];
  /** The account's board controllers: Board Settings from the gear, and tag edits everywhere. */
  boardController: (board: DeckBoard) => DeckBoardController;
  /** A tag was renamed or deleted everywhere: open boards load their labels and cards again. */
  onTagEdited?: () => void;
  navigate: (value: string) => void;
  active: boolean;
  signOutLabel: string;
  onSignOut: () => void;
  /** The account's unresolved conflicts: while any exist the ••• menu opens the conflict editor. */
  conflicts?: { count: number; open(): void };
  /** Demo mode's network switch and fault hooks: the ••• menu gets a Demo submenu. */
  demo?: DemoFaults;
}) {
  const {
    home, rows, loaded, snapshot, calendars, busy, blocked, tagging, pendingUrl, error, setError, refresh, save, remove, move,
    editTag: queueTagEdit,
  } = useHome(services, active, boardController);
  const [editing, setEditing] = useState(false);
  // RN iOS font scales jump from 1.353 (XXXL) to 1.786 (Accessibility Medium).
  const { fontScale } = useWindowDimensions();
  const rowLayout = { editing, accessibilitySize: fontScale >= 1.786 };
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [editor, setEditor] = useState<Editor>();
  const [boardSettings, setBoardSettings] = useState<DeckBoardController>();
  const [deletion, setDeletion] = useState<Editor>();
  const [dismissed, setDismissed] = useState('');
  const search = useNativeState('');
  const [query, setQuery] = useState('');
  // `searchable` doesn't report focus: a typed search counts as editing (the conflict editor waits).
  useEditingActivity(query !== '');
  const [creating, setCreating] = useState(false);
  const resultDelete = useResultDelete(services.store);
  const [details, setDetails] = useState<DetailsTarget | null>(null);
  const [kept, setKept] = useState<KeptTarget>();
  const closeKept = useCallback(() => setKept(undefined), []);
  const [tagSettings, setTagSettings] = useState<{ tag: string; color: string }>();
  // The last tag rename or deletion that did not reach every list and board. Its banner's Retry,
  // and pull-to-refresh while it shows, ask again (`tagRetry`) before repeating it (R15).
  const [tagEdit, setTagEdit] = useState<{ from: string; to: string | null; message: string }>();
  const [tagRetry, setTagRetry] = useState(false);
  const loadError = error || snapshot.error || snapshot.dueItemsError || Object.values(snapshot.listErrors)[0];
  // Moves made offline that can't be read rank last and never hide the empty states.
  const message = loadError || snapshot.movesError;
  // The lists' storage trouble stays said (their changes wait for it); it is not dismissed.
  const status = statusLines({ offline: snapshot.offline, waiting: snapshot.waitingCount, storage: snapshot.storageError });
  // Queued with Home's other writes; Home reloads once its writes are done (`useHome.editTag`).
  async function editTag(from: string, to: string | null) {
    setTagSettings(undefined);
    setTagEdit(undefined);
    const failure = await queueTagEdit(from, to, boards);
    onTagEdited?.();
    setTagEdit(failure ? { from, to, message: failure } : undefined);
  }
  // Every banner but the tag edit's: a plain refresh that never repeats the tag edit.
  const retry = () => {
    setDismissed('');
    return refresh();
  };
  const pull = async () => {
    if (tagEdit) setTagRetry(true);
    else await retry();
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
    setError('');
    setDismissed('');
    setEditor(target);
  }
  function finish(ok: boolean) {
    if (ok) setEditor(undefined);
  }
  const tags = useMemo(() => myTags(home.tags, boards), [home.tags, boards]);
  const visible = rows.filter(r => editing || r.kind === 'group' || !r.parent || !collapsed.includes(r.parent));

  return (
    <Toolbar modifiers={[navigationTitle('Lists')]}>
      <Toolbar.Content>
        <ToolbarItem placement="topBarTrailing">
          {editing ? (
            <Button label="Done" testID="home-edit-done" onPress={() => setEditing(false)}
              modifiers={[accessibilityLabel('Done')]} />
          ) : (
            // Only the items that change lists wait while Home is busy: Resolve Conflicts stays open.
            <Menu label="More" systemImage="ellipsis" testID="home-menu" modifiers={[accessibilityLabel('More')]}>
              {(['List', 'Group', 'Board'] as const).map(kind => (
                <Button key={kind} label={'New ' + kind} testID={'new-' + kind.toLowerCase()}
                  modifiers={[accessibilityLabel('New ' + kind), disabled(blocked)]} onPress={() => open({ kind })} />
              ))}
              <Button label="New Smart List" testID="new-smart" modifiers={[accessibilityLabel('New Smart List'), disabled(blocked)]}
                onPress={() => setCreating(true)} />
              <Divider />
              {conflicts?.count ? (
                <Button label={`Resolve Conflicts (${conflicts.count})`} testID="home-resolve-conflicts"
                  systemImage="exclamationmark.triangle"
                  modifiers={[accessibilityLabel(`Resolve ${conflicts.count} conflict${conflicts.count === 1 ? '' : 's'}`)]}
                  onPress={conflicts.open} />
              ) : null}
              <Button label="Edit" testID="home-edit-start" onPress={() => setEditing(true)}
                modifiers={[accessibilityLabel('Edit lists and boards'), disabled(blocked)]} />
              {demo ? <Divider /> : null}
              {demo ? <DemoMenu faults={demo} /> : null}
            </Menu>
          )}
        </ToolbarItem>
      </Toolbar.Content>
      {/* Exactly one view beside Toolbar.Content: @expo/ui's ToolbarView adds every item to each
          such view, so a second one (KeptSheet's BottomSheet) showed "Edit Edit" and "+ +". */}
      <ZStack>
        <BottomSheet isPresented={!!editor || creating || !!boardSettings || !!tagSettings} onIsPresentedChange={shown => {
          if (!shown) { setEditor(undefined); setCreating(false); setBoardSettings(undefined); setTagSettings(undefined); }
        }}
          anchor={
            <ConfirmDelete kind={deletion?.kind ?? 'List'} visible={!!deletion}
              setVisible={shown => { if (!shown) setDeletion(undefined); }}
              confirm={() => { if (deletion) void remove(deletion); setDeletion(undefined); }}>
              {!loaded ? <LoadingState /> : <List modifiers={[
                refreshable(pull), font({ textStyle: 'body' }), environment('editMode', editing && !query.trim() ? 'active' : 'inactive'),
                textInputAutocapitalization('never'),
                searchable(search, { placement: 'navigationBarDrawer', prompt: 'Search', onChange: setQuery }),
              ]}>
                {status.length ? <StatusLine lines={status} /> : null}
                {message && message !== dismissed ? (
                  <ErrorBanner message={message} onRetry={retry} onDismiss={() => { setDismissed(message); setError(''); }} />
                ) : null}
                {/* Titles kept from a list that is gone; its unsent changes wait in its conflict. */}
                {snapshot.keptLists.map(({ url, name, count }) => (
                  <VStack key={url} alignment="leading" spacing={6}>
                    <Text>{`${count} unsaved title${count === 1 ? '' : 's'} from ‘${name}’ ${count === 1 ? 'is' : 'are'} kept on this device.`}</Text>
                    <Button label="Show Unsaved Titles" testID={'kept-show-' + url}
                      modifiers={[buttonStyle('borderless')]} onPress={() => setKept({ url, name })} />
                  </VStack>
                ))}
                {tagEdit ? (
                  <ErrorBanner testID="tag-edit-failure" message={tagEdit.message} onRetry={() => setTagRetry(true)}
                    onDismiss={() => setTagEdit(undefined)} />
                ) : null}
                {snapshot.notice ? (
                  <ErrorBanner testID="move-notice" message={snapshot.notice} onRetry={retry}
                    onDismiss={() => services.store.clearNotice()} />
                ) : null}
                {query.trim() ? <SearchResults remove={resultDelete.remove} key={query} query={query} services={services} details={setDetails} /> : <>
                <Tiles counts={home.counts} navigate={navigate} />
                <Section header={<Heading>My Lists</Heading>}>
                  {loaded && !loadError && !rows.length && !home.smart.length ? (
                    <EmptyState title="No lists" symbol="list.bullet" message="Use the ••• menu to create your first list." />
                  ) : null}
                  <List.ForEach data={visible} keyExtractor={row => row.key} recycling={false}
                    onMove={editing && !blocked ? move : undefined}>
                    {({ item: row, index: i }) => {
                      const group = row.kind === 'group' ? row.group : undefined;
                      const list = row.kind === 'list' ? row.list : undefined;
                      const target: Editor = group ? { kind: 'Group', item: group } : { kind: 'List', item: list };
                      const expanded = group ? !collapsed.includes(group.id) : undefined;
                      const title = row.kind === 'group' ? row.group.name : row.list.displayName;
                      const id = (group ? 'group-' : 'list-') + i;
                      const content = (
                        <Row {...rowLayout} key={row.key} id={id} title={title} count={row.count} edit={editing}
                          icon={group ? 'folder.fill' : list?.icon || 'list.bullet'} color={list?.color}
                          expanded={expanded} indent={row.kind === 'list' && !!row.parent}
                          inactive={editing && (blocked || list?.readOnly)}
                          action={() => {
                            if (editing) open(target);
                            else if (group) setCollapsed(expanded ? [...collapsed, group.id] : collapsed.filter(v => v !== group.id));
                            else if (list) navigate('tasks:' + list.url);
                          }} />
                      );
                      if (!editing || list?.readOnly) return content;
                      return (
                        <SwipeActions key={row.key} modifiers={rowChrome(10)}>
                          {content}
                          <SwipeActions.Actions allowsFullSwipe={false}>
                            <Button role="destructive" label="Delete" testID={'delete-' + id}
                              modifiers={[disabled(blocked), accessibilityLabel('Delete ' + title)]} onPress={() => setDeletion(target)} />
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
                  {loaded && !loadError && !boards.length ? (
                    <EmptyState title="No boards" symbol="rectangle.stack" message="Use the ••• menu to create a board." />
                  ) : null}
                  {boards.map(b => (
                    <Row {...rowLayout} key={b.id} id={'deck-' + b.id} title={b.title} icon="rectangle.stack.fill" color={b.color ? '#' + b.color.replace(/^#/, '') : undefined}
                      edit={editing} inactive={editing && blocked}
                      action={() => {
                        if (!editing) navigate('deck:' + b.id);
                        else setBoardSettings(boardController(b));
                      }} />
                  ))}
                </Section>
                {tags.length ? (
                  <Section header={<Heading>My Tags</Heading>}>
                    {tags.map(({ key, tag, color }, i) => (
                      <Row {...rowLayout} key={key} id={'tag-' + i} title={tag} icon="tag.fill" color={color} glyphSize={18}
                        edit={editing} inactive={editing && (blocked || tagging)}
                        action={() => {
                          if (!editing) navigate('tag:' + tag);
                          else setTagSettings({ tag, color });
                        }} />
                    ))}
                  </Section>
                ) : null}
                <Section>
                  <Button label={signOutLabel} role="destructive" onPress={onSignOut} testID="sign-out"
                    modifiers={[...rowChrome(10), accessibilityLabel(signOutLabel)]} />
                </Section>
                </>}
              </List>}
            </ConfirmDelete>
          }>
          {creating ? <SmartEditor services={services} close={() => setCreating(false)}
            saved={() => { setCreating(false); void refresh(); }} /> : boardSettings ? (
            <BoardSettings controller={boardSettings} onClose={() => setBoardSettings(undefined)} />
          ) : tagSettings ? (
            <TagSettings key={tagSettings.tag} tag={tagSettings.tag} color={tagSettings.color} disabled={blocked || tagging}
              scope={tagScope(tagSettings.tag, snapshot, boards)}
              others={tags.map(t => t.tag).filter(t => t !== tagSettings.tag)}
              onRename={to => void editTag(tagSettings.tag, to)} onDelete={() => void editTag(tagSettings.tag, null)}
              onClose={() => setTagSettings(undefined)} />
          ) : editor ? (
            <HomeEditor editor={editor} lists={calendars} blocked={blocked}
              retryCleanup={!busy && editor.kind === 'List' && !!pendingUrl && editor.item?.url === pendingUrl} error={error}
              close={() => setEditor(undefined)} save={draft => void save(editor, draft).then(finish)}
              remove={() => void remove(editor).then(finish)} />
          ) : null}
        </BottomSheet>
        {resultDelete.alert}
        {tagEdit && tagRetry ? (
          // The same question as Tag Settings asks, counted again from the current lists and boards.
          <Alert isPresented onIsPresentedChange={shown => { if (!shown) setTagRetry(false); }}
            title={tagConfirmText(tagEdit.to === null ? 'delete' : 'rename', tagEdit.from, tagScope(tagEdit.from, snapshot, boards),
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
        <TaskDetailsSheet env={services} target={details} onClose={() => setDetails(null)} onUnavailable={setError} />
        <KeptSheet store={services.store} target={kept} onClose={closeKept} />
      </ZStack>
    </Toolbar>
  );
}
