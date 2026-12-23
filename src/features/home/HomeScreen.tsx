import {
  Alert, BottomSheet, Button, Divider, HStack, Image, List, Menu, Section, Spacer, SwipeActions,
  Text, Toolbar, ToolbarItem, VStack, ZStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityElement, accessibilityHint, accessibilityLabel, accessibilityRemoveTraits, accessibilityValue,
  background, buttonStyle, disabled, environment,
  font, foregroundStyle, frame, hidden, lineLimit, minimumScaleFactor, listRowBackground, listRowInsets, moveDisabled, navigationTitle,
  listRowSeparator, listRowSeparatorTint, padding, refreshable, searchable, shapes, textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { SmartEditor } from '../smart/SmartEditor';
import { SearchResults, useResultDelete } from '../smart/Results';
import { TaskDetailsSheet, type DetailsTarget } from '../tasks/details/TaskDetailsSheet';
import { useCallback, useMemo, useState } from 'react';
import { errorText } from '../../data/errorText';
import { PlatformColor, useWindowDimensions } from 'react-native';

import type { DeckBoard, DeckBoardController } from '../../data/deck';
import { BoardSettings } from '../deck/BoardSettings';
import { Badge } from '../../ui/components/Badge';
import { EmptyState, ErrorBanner, LoadingState, OfflineBanner } from '../../ui/components/States';
import { rowChrome, rowHitShape, secondaryText } from '../../ui/theme';
import { ConfirmDelete, HomeEditor } from './Editor';
import { KeptSheet, type KeptTarget } from './KeptSheet';
import { editTagEverywhere, tagConfirmText, tagFailureText, tagScope } from './tagEdit';
import { TagSettings } from './TagSettings';
import { myTags } from './home';
import { useHome, type Editor, type HomeServices } from './useHome';

export type { HomeServices } from './useHome';

const tiles = [
  ['today', 'Today', 'calendar', '#007AFF'],
  ['scheduled', 'Scheduled', 'calendar', '#FF3B30'],
  ['all', 'All', 'tray.fill', '#48484A'],
  ['completed', 'Completed', 'checkmark', '#8E8E93'],
] as const;

// Reserve a full Dynamic Type line even when a long label or count scales down.
function TileText({ children, count = false }: { children: string; count?: boolean }) {
  return (
    <ZStack alignment={count ? 'trailing' : 'leading'} modifiers={[
      count ? font({ textStyle: 'title', weight: 'bold' }) : font({ textStyle: 'subheadline', weight: 'semibold' }),
    ]}>
      <Text modifiers={[hidden()]}>M</Text>
      <Text modifiers={[lineLimit(1), minimumScaleFactor(0.5), ...(count ? [] : [secondaryText])]}>{children}</Text>
    </ZStack>
  );
}

function Tiles({ counts, navigate }: {
  counts: Record<typeof tiles[number][0], number>;
  navigate: (value: string) => void;
}) {
  return (
    // No side insets: the grid's outer edges line up with the sections' edges. (`listRowInsets({})`
    // is a no-op, so the rowChrome 16 pt sides used to apply.)
    <VStack spacing={10} modifiers={[
      listRowSeparator('hidden'), listRowSeparatorTint('clear'),
      listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 }), listRowBackground('clear'),
    ]}>
      {[0, 2].map(start => (
        <HStack spacing={10} key={start}>
          {tiles.slice(start, start + 2).map(([key, title, icon, color]) => (
            <Button key={key} testID={'tile-' + key} onPress={() => navigate('smart:' + title)}
              modifiers={[buttonStyle('plain'), accessibilityElement('combine'), accessibilityRemoveTraits(['isSelected']),
                accessibilityLabel(title), accessibilityValue(String(counts[key]))]}>
              <VStack alignment="leading" spacing={8} modifiers={[
                frame({ maxWidth: Infinity, alignment: 'leading' }), padding({ all: 12 }),
                background(PlatformColor('secondarySystemGroupedBackground'), shapes.roundedRectangle({ cornerRadius: 16 })),
                rowHitShape(),
              ]}>
                <HStack>
                  <Badge icon={icon} color={color} size={30} glyphSize={17} />
                  <Spacer />
                  <TileText count>{String(counts[key])}</TileText>
                </HStack>
                <TileText>{title}</TileText>
              </VStack>
            </Button>
          ))}
        </HStack>
      ))}
    </VStack>
  );
}

function Heading({ children }: { children: string }) {
  return <Text modifiers={[font({ textStyle: 'title2', weight: 'bold' }), foregroundStyle('primary')]}>{children}</Text>;
}

function Row({ title, icon, color, count, id, action, indent, expanded, edit: opensEditor, editing, accessibilitySize, inactive, glyphSize }: {
  title: string; icon: string; color?: string; count?: number; id: string; action: () => void;
  indent?: boolean; expanded?: boolean; edit?: boolean; inactive?: boolean; glyphSize?: number;
  editing: boolean; accessibilitySize: boolean;
}) {
  const constrainTitle = editing && accessibilitySize;
  const fixedIcon = editing && !accessibilitySize;
  const hint = expanded === undefined ? '' : expanded ? 'Collapse ' : 'Expand ';
  // The same wrapper in and out of edit mode, so Edit and Done don't remount the rows. In edit mode
  // the gear is its own control beside the row's button (Task 3 carry-forward): a control inside the
  // row's button would share its accessibility element and testID.
  return (
    <HStack spacing={8} modifiers={[...rowChrome(0), moveDisabled(!!inactive)]}>
      <Button testID={id} onPress={action} modifiers={[
        frame({ maxWidth: Infinity, alignment: 'leading' }), buttonStyle('plain'), rowHitShape(), disabled(!!inactive),
        accessibilityElement('combine'), accessibilityLabel((opensEditor ? '' : hint) + title),
        ...(opensEditor ? [accessibilityHint('Edit ' + title)] : []),
        accessibilityValue(count === undefined || editing ? '' : String(count)),
      ]}>
        <HStack spacing={constrainTitle ? 8 : 12} modifiers={[
          padding({ top: 10, bottom: 10, leading: indent ? 26 : 0 }), frame({ maxWidth: Infinity, alignment: 'leading' }),
          rowHitShape(),
        ]}>
          <Badge icon={icon} color={color} glyphSize={glyphSize} />
          <Text modifiers={constrainTitle ? [
            lineLimit(1), minimumScaleFactor(0.5), frame({ maxWidth: Infinity, alignment: 'leading' }),
          ] : []}>{title}</Text>
          {!constrainTitle ? <Spacer /> : null}
          {count !== undefined && !editing ? <Text modifiers={[secondaryText]}>{String(count)}</Text> : null}
          {!opensEditor ? (
            <Image systemName={expanded ? 'chevron.down' : 'chevron.right'} size={fixedIcon ? 13 : undefined}
              modifiers={fixedIcon ? [secondaryText] : [secondaryText, font({ textStyle: 'footnote' })]} />
          ) : null}
        </HStack>
      </Button>
      {opensEditor ? (
        <Button testID={'settings-' + id} onPress={action}
          modifiers={[buttonStyle('plain'), disabled(!!inactive), accessibilityLabel(title + ' Settings')]}>
          <Image systemName="gearshape" size={fixedIcon ? 18 : undefined}
            modifiers={fixedIcon ? [secondaryText] : [secondaryText, font({ textStyle: 'body' })]} />
        </Button>
      ) : null}
    </HStack>
  );
}

export function HomeScreen({ services, boards, setBoards, boardController, onTagEdited, navigate, active, signOutLabel, onSignOut }: {
  services: HomeServices;
  boards: DeckBoard[];
  setBoards: (boards: DeckBoard[]) => void;
  /** The board's controller, for its full Board Settings from the gear (else only name and colour). */
  boardController?: (board: DeckBoard) => DeckBoardController;
  /** A tag was renamed or deleted everywhere: open boards load their labels and cards again. */
  onTagEdited?: () => void;
  navigate: (value: string) => void;
  active: boolean;
  signOutLabel: string;
  onSignOut: () => void;
}) {
  const { home, rows, loaded, snapshot, calendars, busy, blocked, pendingUrl, error, setError, refresh, save, remove, move } = useHome(services, setBoards, active);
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
  const message = error || snapshot.error || snapshot.dueItemsError || Object.values(snapshot.listErrors)[0];
  async function editTag(from: string, to: string | null) {
    setTagSettings(undefined);
    setTagEdit(undefined);
    let failure = '';
    try {
      const failed = await editTagEverywhere(services, boards, from, to);
      if (failed) failure = tagFailureText(failed);
    } catch (e) {
      failure = errorText(e);
    }
    onTagEdited?.();
    setTagEdit(failure ? { from, to, message: failure } : undefined);
    await refresh();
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
            <Menu label="More" systemImage="ellipsis" testID="home-menu" modifiers={[accessibilityLabel('More'), disabled(blocked)]}>
              {(['List', 'Group', 'Board'] as const).map(kind => (
                <Button key={kind} label={'New ' + kind} testID={'new-' + kind.toLowerCase()}
                  modifiers={[accessibilityLabel('New ' + kind)]} onPress={() => open({ kind })} />
              ))}
              <Button label="New Smart List" testID="new-smart" modifiers={[accessibilityLabel('New Smart List')]}
                onPress={() => setCreating(true)} />
              <Divider />
              <Button label="Edit" testID="home-edit-start" onPress={() => setEditing(true)}
                modifiers={[accessibilityLabel('Edit lists and boards')]} />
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
                {snapshot.offline ? <OfflineBanner onRetry={retry} /> : null}
                {message && message !== dismissed ? (
                  <ErrorBanner message={message} onRetry={retry} onDismiss={() => { setDismissed(message); setError(''); }} />
                ) : null}
                {snapshot.blockedLists.map(({ url, name, pending }) => (
                  <VStack key={url}>
                    <Text>{`‘${name}’ was removed or is read-only on the server — ${pending} change${pending === 1 ? '' : 's'} can't be saved.`}</Text>
                    <Button label="Discard" role="destructive" testID={'blocked-discard-' + url}
                      modifiers={[buttonStyle('borderless')]} onPress={() => services.store.discardBlocked(url)} />
                    {services.store.keptTitles(url).length ? (
                      <Button label="Show Unsaved Titles" testID={'blocked-show-' + url}
                        modifiers={[buttonStyle('borderless')]} onPress={() => setKept({ url, name })} />
                    ) : null}
                  </VStack>
                ))}
                {/* FX6 I4: every list with refused writes, persistent until resolved in the list. */}
                {snapshot.refusedLists.map(({ url, name, message: refusal }, i) => (
                  <ErrorBanner key={url} testID={'refused-list-' + i} message={refusal} onRetry={retry}
                    action={{ label: 'Open', accessibilityLabel: 'Open ' + name, onPress: () => navigate('tasks:' + url) }} />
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
                  {loaded && !message && !rows.length && !home.smart.length ? (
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
                  {loaded && !message && !boards.length ? (
                    <EmptyState title="No boards" symbol="rectangle.stack" message="Use the ••• menu to create a board." />
                  ) : null}
                  {boards.map(b => (
                    <Row {...rowLayout} key={b.id} id={'deck-' + b.id} title={b.title} icon="rectangle.stack.fill" color={b.color ? '#' + b.color.replace(/^#/, '') : undefined}
                      edit={editing} inactive={editing && blocked}
                      action={() => {
                        if (!editing) navigate('deck:' + b.id);
                        else if (boardController) setBoardSettings(boardController(b));
                        else open({ kind: 'Board', item: b });
                      }} />
                  ))}
                </Section>
                {tags.length ? (
                  <Section header={<Heading>My Tags</Heading>}>
                    {tags.map(({ key, tag, color }, i) => (
                      <Row {...rowLayout} key={key} id={'tag-' + i} title={tag} icon="tag.fill" color={color} glyphSize={18}
                        edit={editing} inactive={editing && blocked}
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
            <TagSettings key={tagSettings.tag} tag={tagSettings.tag} color={tagSettings.color} disabled={blocked}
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
            title={tagConfirmText(tagEdit.to === null ? 'delete' : 'rename', tagEdit.from, tagScope(tagEdit.from, snapshot, boards))}>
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
