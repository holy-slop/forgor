import {
  BottomSheet, Button, HStack, Image, List, Menu, Picker, Spacer, TabView, Text, Toolbar, ToolbarItem, VStack, ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityElement, accessibilityLabel, Animation, animation, disabled, buttonStyle, fixedSize, font, foregroundStyle, frame,
  glassEffect, lineLimit, listStyle, navigationTitle, padding, pickerStyle, refreshable, scrollDismissesKeyboard, tabViewStyle,
  tag, tint,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { Fragment, useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ComponentProps } from 'react';

import type { DeckBoardController, DeckStack } from '../../data/deck';
import type { BoardPrefs, LocalMeta } from '../../data/local';
import { AddBubble, AddBubbleInset } from '../../ui/components/AddBubble';
import { BottomSearchField } from '../../ui/components/BottomSearchField';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { RefusedBanners, useDeckNotices } from './useDeckNotices';
import { EmptyState, ErrorBanner, LoadingState, StatusLine } from '../../ui/components/States';
import { statusLines } from '../../ui/statusLine';
import { rowChrome, secondaryText } from '../../ui/theme';
import { displayColor, filterCards, hasDoneColumn, pageDots, refreshBoard, runLeading } from './board';
import { BoardSettings } from './BoardSettings';
import { BoardSheet, type Panel } from './BoardSheet';
import { useCardEntry } from './CardEntry';
import { Cards, Column, type Actions } from './Cards';
import { useBoardPrefs } from './useBoardPrefs';
import { useCardRemoval } from './useCardRemoval';
import { useColumnPages } from './useColumnPages';

interface AccountStatus {
  subscribe(listener: () => void): () => void;
  getSnapshot(): { offline: boolean; waitingCount: number };
}

const ONLINE = { offline: false, waitingCount: 0 };
const idle = () => () => {};

interface BoardProps {
  active: boolean;
  controller: DeckBoardController;
  meta: LocalMeta;
  onOpen: (board: number, card: number) => void;
  /** Pull-to-refresh's full sync pass (the account's scheduler), before the board is read again. */
  sync?: () => Promise<void>;
  /** The account's offline state and changes waiting (the status line); none: never offline. */
  account?: AccountStatus;
}

/** Lifts the page dots level with the centre of the + bubble, clear of it to the left. */
const DOTS_BOTTOM = 34;

export function PageDots({ count, current, modifiers = [] }: {
  count: number; current: number; modifiers?: ComponentProps<typeof HStack>['modifiers'];
}) {
  const dots = pageDots(count, current);
  const position = `${current + 1} of ${count}`;
  return (
    <HStack spacing={4} modifiers={[fixedSize(), accessibilityElement('ignore'), accessibilityLabel('Page ' + position), ...modifiers]}>
      {dots.length < count ? <Text modifiers={[font({ textStyle: 'caption2' })]}>{position}</Text> : null}
      {dots.map(index => (
        <Image key={index} systemName={index === current ? 'circle.fill' : 'circle'} size={7} />
      ))}
    </HStack>
  );
}

/** A column's title, like a task list's section heading: no card count, no menu (both in Settings). */
function Header({ stack, accent, chrome = true }: { stack: DeckStack; accent: string; chrome?: boolean }) {
  return (
    <Text modifiers={[
      ...(chrome ? rowChrome(10) : []), font({ textStyle: 'title2', weight: 'bold' }), foregroundStyle(accent), lineLimit(2),
    ]}>
      {stack.title}
    </Text>
  );
}

function BoardMenu({ settings, refresh }: { settings: () => void; refresh: () => void }) {
  return (
    <Menu label="Board options" systemImage="ellipsis" testID="board-menu" modifiers={[accessibilityLabel('Board options')]}>
      <Button label="Board Settings" systemImage="gearshape" testID="board-settings"
        modifiers={[accessibilityLabel('Board Settings')]} onPress={settings} />
      <Button label="Refresh" systemImage="arrow.clockwise" testID="board-refresh"
        modifiers={[accessibilityLabel('Refresh')]} onPress={refresh} />
    </Menu>
  );
}

export function DeckBoardScreen({ controller, meta, onOpen, active, sync, account }: BoardProps) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  // Offline the board shows no error (its reads are quiet): the account's status line says so.
  const { offline, waitingCount } = useSyncExternalStore(account?.subscribe ?? idle, account?.getSnapshot ?? (() => ONLINE));
  const status = statusLines({ offline, waiting: waitingCount, storage: snapshot.storage });
  const { board, stacks, error, loadedOnce, loading } = snapshot;
  const accent = displayColor(board.color);
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  const [panel, setPanel] = useState<Panel | null>(null);
  // Board Settings: closed, or open on its main page or on Add Column (the empty board's button).
  const [settings, setSettings] = useState<'main' | 'Add Column'>();
  // Search this board: undefined while the bottom search field is closed. Bumping the key
  // refocuses an open field (as on the list screen).
  const [search, setSearch] = useState<string>();
  const [searchKey, setSearchKey] = useState(0);
  const { alert, notify } = useDeckNotices(controller);
  const removal = useCardRemoval(controller);
  // A title tapped during a search: the search field keeps the keyboard until the title's field has
  // it, then the search closes (the rows it narrowed would misplace a new card).
  const entry = useCardEntry(controller, {
    accent, onActiveFocus: () => setSearch(undefined), onInfo: id => onOpen(controller.boardId, id),
  });
  const { prefs, setPrefs, view, selected } = useBoardPrefs(controller, meta, stacks, loadedOnce, notify);
  const { current, target, layout } = useColumnPages(stacks, view, selected);
  const entryStack = entry.active?.stack;
  const editing = entryStack === undefined ? undefined : stacks.find(s => s.id === controller.resolveId(entryStack));
  const doneColumn = hasDoneColumn(stacks);
  const filtering = !!search?.trim();
  const shown = useMemo(() => filtering && search
    ? stacks.map(stack => ({ ...stack, cards: filterCards(stack.cards, search) }))
    : stacks, [filtering, search, stacks]);
  const cardCount = shown.reduce((sum, stack) => sum + stack.cards.length, 0);

  // Keep the editing section, and a retiring editor's, mounted if a temporary column resolves.
  const stackKey = (stack: DeckStack) => entry.sectionKey(stack.id);

  const refresh = useCallback(() => refreshBoard(controller, notify), [controller, notify]);
  // Pull-to-refresh: the account's full pass (it never rejects), then this board's own read.
  const pull = useCallback(async () => {
    await sync?.();
    await refresh();
  }, [sync, refresh]);

  // `meta` only feeds the prefs load (useBoardPrefs); a refresh does not depend on it.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  function show(next: Panel | null) {
    entry.close();
    setPanel(next);
  }
  function openSettings(page: 'main' | 'Add Column') {
    entry.close();
    // Anchor an implicit first page by ID before a column drag can change its position.
    if (selected !== undefined) setPrefs({ view, currentStackId: selected });
    setSettings(page);
  }
  function select(id: number) {
    entry.close();
    setPrefs(prev => ({ view: prev?.view ?? 'list', currentStackId: id }));
  }
  function openSearch() {
    // The search field takes the keyboard; an open card entry ends (and keeps its draft) first.
    entry.close();
    if (search === undefined) setSearch('');
    else setSearchKey(key => key + 1);
  }
  const ask = removal.ask;
  const { edit, close } = entry;
  const held = snapshot.held;
  const actions = useMemo<Actions>(() => ({
    controller, accent, refresh, doneColumn, layout, held,
    open(id) {
      close();
      onOpen(controller.boardId, id);
    },
    move(card) {
      close();
      setPanel({ kind: 'Move to', card });
    },
    edit,
    remove(id, action) {
      close();
      ask(id, action);
    },
    lead(id, action) {
      // Like Move to…: an open entry ends (and saves) before a card leaves its column.
      if (action.kind === 'move') close();
      runLeading(controller, id, action);
    },
  }), [controller, accent, refresh, onOpen, doneColumn, layout, held, ask, edit, close]);

  // The empty board's button opens Board Settings on its Add Column page.
  const addColumn = (
    <EmptyState symbol="rectangle.stack.badge.plus" title="Add Column" message="Create a column to hold cards."
      color={accent} action={{ label: 'Add Column', testID: 'add-column', onPress: () => openSettings('Add Column') }} />
  );
  // Dragging the list lowers the keyboard, as on a task list.
  const listModifiers = [listStyle('plain'), scrollDismissesKeyboard('interactively'), refreshable(pull)];
  const ready = prefs && loadedOnce;
  const showBubble = !!(ready && target && !editing && search === undefined);
  const inset = showBubble || search !== undefined ? <AddBubbleInset /> : null;
  const jump = (
    <Menu label={<Image systemName="rectangle.stack" size={22} color={accent} />} testID="jump-menu"
      modifiers={[buttonStyle('borderless'), tint(accent), accessibilityLabel('Jump to column')]}>
      {stacks.map(s => (
        <Button key={s.id} label={s.title} testID={`jump-${s.id}`}
          modifiers={[accessibilityLabel('Go to ' + s.title)]} onPress={() => select(s.id)} />
      ))}
    </Menu>
  );
  return (
    <Toolbar modifiers={[navigationTitle(view === 'columns' || titleInBar ? board.title : ''), toolbarTitleDisplayMode('inline')]}>
      <ZStack alignment="bottomTrailing" modifiers={[disabled(!!snapshot.removed)]}>
        <VStack spacing={0} modifiers={[frame({ maxWidth: Infinity, maxHeight: Infinity })]}>
          {status.length ? <StatusLine lines={status} /> : null}
          {error && loadedOnce ? (
            <ErrorBanner message={error} onRetry={refresh} onDismiss={() => controller.clearError()} />
          ) : null}
          <RefusedBanners controller={controller} refused={snapshot.refused} color={accent} />
          {!ready ? (
            loading || !error ? <LoadingState color={accent} /> : (
              <EmptyState symbol="exclamationmark.triangle" title="Couldn’t load board" message={error}
                action={{ label: 'Retry', testID: 'retry-board', onPress: refresh }} color={accent} />
            )
          ) : view === 'list' ? (
            <List modifiers={[...listModifiers, animation(Animation.easeOut({ duration: 0.2 }), cardCount + entry.draftRows())]}>
              <ListHeading title={board.title} color={accent} onGeometry={onHeadingGeometry} />
              {!stacks.length ? addColumn : null}
              {shown.map(stack => filtering && !stack.cards.length ? null : (
                <Fragment key={stackKey(stack)}>
                  <Header stack={stack} accent={accent} />
                  <Cards stack={stack} actions={actions} entry={entry} filtering={filtering} />
                </Fragment>
              ))}
              {filtering && !cardCount ? (
                <Text modifiers={[...rowChrome(10), secondaryText]}>No matching cards</Text>
              ) : null}
              {inset}
            </List>
          ) : !current ? (
            <List modifiers={listModifiers}>{addColumn}</List>
          ) : (
            <VStack spacing={0}>
              <HStack modifiers={[padding({ horizontal: 16, vertical: 6 })]}>
                <Header stack={current} accent={accent} chrome={false} />
                <Spacer />
                {jump}
              </HStack>
              <TabView selection={String(current.id)} onSelectionChange={v => select(Number(v))}
                modifiers={[tabViewStyle({ type: 'page', indexDisplayMode: 'never' }), frame({ maxHeight: Infinity })]}>
                {shown.map(stack => (
                  <TabView.Tab key={stackKey(stack)} value={String(stack.id)} label={stack.title}>
                    <Column stack={stack} actions={actions} entry={entry} filtering={filtering} inset={inset} />
                  </TabView.Tab>
                ))}
              </TabView>
            </VStack>
          )}
        </VStack>
        {/* Hidden while typing, like the + bubble: the keyboard would lift them over the entry row. */}
        {ready && view === 'columns' && current && stacks.length > 1 && !editing && search === undefined ? (
          <PageDots count={stacks.length} current={stacks.indexOf(current)} modifiers={[
            padding({ horizontal: 10, vertical: 6 }), glassEffect({ glass: { variant: 'regular' }, shape: 'capsule' }),
            frame({ maxWidth: Infinity, alignment: 'bottom' }), padding({ bottom: DOTS_BOTTOM }),
          ]} />
        ) : null}
        {search !== undefined ? (
          <BottomSearchField key={searchKey} query={search} placeholder={'Search ' + board.title}
            onChange={setSearch} onCancel={() => setSearch(undefined)} />
        ) : null}
        {showBubble && target ? (
          <AddBubble testID="add-card" label={'New card in ' + target.title} color={accent}
            onPress={() => entry.start(target.id)} />
        ) : null}
        <BoardSheet panel={panel} show={show} actions={actions} select={select} alert={active ? alert : null} />
        <BottomSheet isPresented={!!settings} onIsPresentedChange={shown => { if (!shown) setSettings(undefined); }}>
          {settings ? (
            <BoardSettings controller={controller} start={settings === 'main' ? undefined : settings}
              onClose={() => setSettings(undefined)} alert={active ? alert : null} />
          ) : null}
        </BottomSheet>
        {active && !panel && !settings ? alert : null}
        {removal.alert}
      </ZStack>
      <Toolbar.Content>
        <ToolbarItem placement="principal">
          <Picker testID="view-switch" selection={view} onSelectionChange={(next: BoardPrefs['view']) => {
            entry.close();
            setPrefs({ view: next, currentStackId: selected });
          }} modifiers={[pickerStyle('segmented'), frame({ width: 178 }), accessibilityLabel('Board view')]}>
            <Text modifiers={[tag('list')]}>List</Text>
            <Text modifiers={[tag('columns')]}>Columns</Text>
          </Picker>
        </ToolbarItem>
        <ToolbarItem placement="topBarTrailing">
          <Button label="Search" systemImage="magnifyingglass" testID="board-search"
            modifiers={[accessibilityLabel('Search this board'), disabled(!ready)]} onPress={openSearch} />
        </ToolbarItem>
        <ToolbarItem placement="topBarTrailing">
          <BoardMenu settings={() => openSettings('main')} refresh={() => void refresh()} />
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}
