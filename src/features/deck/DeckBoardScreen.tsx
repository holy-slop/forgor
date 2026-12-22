import {
  Button, HStack, Image, List, Menu, Picker, Spacer, TabView, Text, Toolbar, ToolbarItem, VStack, ZStack,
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
import { useDeckNotices } from './useDeckNotices';
import { EmptyState, ErrorBanner, LoadingState } from '../../ui/components/States';
import { rowChrome, secondaryText } from '../../ui/theme';
import {
  boardSelection, displayColor, filterCards, hasDoneColumn, loadSelection, pageDots, refreshBoard, rememberSelection,
  runLeading,
} from './board';
import { BoardSheet, panelTitle, type Panel } from './BoardSheet';
import { useCardEntry } from './CardEntry';
import { Cards, Column, type Actions } from './Cards';
import type { BoardColumn } from './RowLeading';
import { useCardRemoval } from './useCardRemoval';

interface BoardProps {
  active: boolean;
  controller: DeckBoardController;
  meta: LocalMeta;
  onOpen: (board: number, card: number) => void;
}

type Show = (panel: Panel) => void;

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

// Interim until Task 17's Board Settings sheet: the former board and column commands, one level down.
const boardCommands = ['Rename/Recolour', 'Labels', 'Add Column', 'Reorder Columns', 'Archive Board', 'Delete Board'] as const;

function BoardMenu({ show, stacks, refresh }: { show: Show; stacks: DeckStack[]; refresh: () => void }) {
  return (
    <Menu label="Board options" systemImage="ellipsis" testID="board-menu" modifiers={[accessibilityLabel('Board options')]}>
      <Menu label="Board Settings" systemImage="gearshape" testID="board-settings" modifiers={[accessibilityLabel('Board Settings')]}>
        {boardCommands.slice(0, 4).map(kind => (
          <Button key={kind} label={panelTitle(kind)} testID={'board-' + kind.toLowerCase().replace(/[ /]/g, '-')}
            modifiers={[accessibilityLabel(panelTitle(kind))]} onPress={() => show({ kind })} />
        ))}
        {stacks.length ? (['Rename Column', 'Delete Column'] as const).map(kind => (
          <Menu key={kind} label={kind} testID={kind === 'Rename Column' ? 'rename-column' : 'delete-column'}
            modifiers={[accessibilityLabel(kind)]}>
            {stacks.map(stack => (
              <Button key={stack.id} label={stack.title}
                testID={`${kind === 'Rename Column' ? 'rename' : 'delete'}-column-${stack.id}`}
                role={kind === 'Delete Column' ? 'destructive' : undefined}
                modifiers={[accessibilityLabel(`${kind} ${stack.title}`)]} onPress={() => show({ kind, stack })} />
            ))}
          </Menu>
        )) : null}
        {boardCommands.slice(4).map(kind => (
          <Button key={kind} label={panelTitle(kind)} testID={'board-' + kind.toLowerCase().replace(/[ /]/g, '-')}
            role={kind === 'Delete Board' ? 'destructive' : undefined}
            modifiers={[accessibilityLabel(panelTitle(kind))]} onPress={() => show({ kind })} />
        ))}
      </Menu>
      <Button label="Refresh" systemImage="arrow.clockwise" testID="board-refresh"
        modifiers={[accessibilityLabel('Refresh')]} onPress={refresh} />
    </Menu>
  );
}

export function DeckBoardScreen({ controller, meta, onOpen, active }: BoardProps) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { board, stacks, error, loadedOnce, loading } = snapshot;
  const accent = displayColor(board.color);
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  const [prefs, setPrefs] = useState<BoardPrefs>();
  const [panel, setPanel] = useState<Panel | null>(null);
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
  const view = prefs?.view ?? 'list';
  const selected = boardSelection(prefs?.currentStackId, stacks.map(s => s.id), id => controller.resolveId(id));
  const current = stacks.find(s => s.id === selected);
  const target = view === 'list' ? stacks[0] : current;
  const entryStack = entry.active?.stack;
  const editing = entryStack === undefined ? undefined : stacks.find(s => s.id === controller.resolveId(entryStack));
  const doneColumn = hasDoneColumn(stacks);
  // The columns without their cards, kept while only cards change: every row's actions use them.
  const layoutKey = JSON.stringify(stacks.map(s => [s.id, s.title, s.isDoneColumn === true]));
  const layout = useMemo(() => (JSON.parse(layoutKey) as [number, string, boolean][])
    .map(([id, title, isDoneColumn]): BoardColumn => ({ id, title, isDoneColumn })), [layoutKey]);
  const filtering = !!search?.trim();
  const shown = useMemo(() => filtering && search
    ? stacks.map(stack => ({ ...stack, cards: filterCards(stack.cards, search) }))
    : stacks, [filtering, search, stacks]);
  const cardCount = shown.reduce((sum, stack) => sum + stack.cards.length, 0);

  // Keep the editing section, and a retiring editor's, mounted if a temporary column resolves.
  const stackKey = (stack: DeckStack) => entry.sectionKey(stack.id);

  const refresh = useCallback(() => refreshBoard(controller, notify), [controller, notify]);

  useEffect(() => {
    let live = true;
    loadSelection(meta, controller).then(value => {
      if (live) setPrefs(value ?? { view: 'list' });
    }).catch(() => {
      if (live) {
        setPrefs({ view: 'list' });
        notify('Could not load the board view.');
      }
    });
    void refresh();
    return () => { live = false; };
  }, [controller, meta, refresh, notify]);

  useEffect(() => {
    if (!prefs || !loadedOnce) return;
    rememberSelection(meta, controller, view, selected).catch(() => notify('Could not remember the board view.'));
  }, [controller, loadedOnce, meta, prefs, selected, view, notify]);

  function show(next: Panel | null) {
    entry.close();
    // Anchor an implicit first page by ID before its position can change.
    if (next?.kind === 'Reorder Columns' && selected !== undefined) {
      setPrefs({ view, currentStackId: selected });
    }
    setPanel(next);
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
  const actions = useMemo<Actions>(() => ({
    controller, accent, refresh, doneColumn, layout,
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
  }), [controller, accent, refresh, onOpen, doneColumn, layout, ask, edit, close]);

  // Until Task 17's Board Settings sheet, the empty board's button opens Add Column directly.
  const addColumn = (
    <EmptyState symbol="rectangle.stack.badge.plus" title="Add Column" message="Create a column to hold cards."
      color={accent} action={{ label: 'Add Column', testID: 'add-column', onPress: () => show({ kind: 'Add Column' }) }} />
  );
  // Dragging the list lowers the keyboard, as on a task list.
  const listModifiers = [listStyle('plain'), scrollDismissesKeyboard('interactively'), refreshable(refresh)];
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
          {error && loadedOnce ? (
            <ErrorBanner message={error} onRetry={refresh} onDismiss={() => controller.clearError()} />
          ) : null}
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
        {active && !panel ? alert : null}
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
          <BoardMenu show={show} stacks={stacks} refresh={() => void refresh()} />
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}
