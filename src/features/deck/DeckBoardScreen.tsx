import {
  Button, HStack, Image, List, Menu, Picker, Spacer, TabView, Text, Toolbar, ToolbarItem, VStack, ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityElement, accessibilityLabel, disabled, buttonStyle, fixedSize, font, foregroundStyle, frame, lineLimit, listStyle, navigationTitle, padding,
  pickerStyle, refreshable, tabViewStyle, tag, toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { Fragment, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import type { DeckBoardController, DeckStack } from '../../data/deck';
import type { BoardPrefs, LocalMeta } from '../../data/local';
import { AddBubble } from '../../ui/components/AddBubble';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { EmptyState, ErrorBanner, LoadingState } from '../../ui/components/States';
import { rowChrome, secondaryText } from '../../ui/theme';
import { boardSelection, displayColor, loadSelection, pageDots, rememberSelection } from './board';
import { BoardSheet, type Panel } from './BoardSheet';
import { Cards, Column, type Actions } from './Cards';

interface BoardProps {
  active: boolean;
  controller: DeckBoardController;
  meta: LocalMeta;
  onOpen: (board: number, card: number) => void;
}

type Show = (panel: Panel) => void;

export function PageDots({ count, current }: { count: number; current: number }) {
  const dots = pageDots(count, current);
  const position = `${current + 1} of ${count + 1}`;
  return (
    <HStack spacing={4} modifiers={[fixedSize(), accessibilityElement('ignore'), accessibilityLabel('Page ' + position)]}>
      {dots.length < count + 1 && <Text modifiers={[font({ textStyle: 'caption2' })]}>{position}</Text>}
      {dots.map(index => (
        <Image key={index} systemName={index === current ? 'circle.fill' : 'circle'} size={7} />
      ))}
    </HStack>
  );
}

function Header({ stack, accent, show, dots }: {
  stack: DeckStack; accent: string; show: Show; dots?: React.ReactNode;
}) {
  const count = stack.cards.length;
  return (
    <HStack modifiers={dots ? [] : rowChrome(10)}>
      <Text modifiers={[font({ textStyle: 'title2', weight: 'bold' }), foregroundStyle(accent), lineLimit(2)]}>
        {stack.title}
      </Text>
      <Text modifiers={[secondaryText, accessibilityLabel(count + (count === 1 ? ' card' : ' cards'))]}>{String(count)}</Text>
      {dots}
      <Spacer />
      <Menu label={<Image systemName="ellipsis.circle" size={22} color={accent} />} testID={`column-menu-${stack.id}`}
        modifiers={[buttonStyle('borderless'), accessibilityLabel('Column actions for ' + stack.title)]}>
        <Button label="Rename Column" testID={`rename-column-${stack.id}`} modifiers={[accessibilityLabel('Rename column')]}
          onPress={() => show({ kind: 'Rename Column', stack })} />
        <Button label="Delete Column" testID={`delete-column-${stack.id}`} role="destructive"
          modifiers={[accessibilityLabel('Delete column')]} onPress={() => show({ kind: 'Delete Column', stack })} />
      </Menu>
    </HStack>
  );
}

function BoardMenu({ show }: { show: Show }) {
  const commands = ['Rename/Recolour', 'Labels', 'Add Column', 'Reorder Columns', 'Archive Board', 'Delete Board'] as const;
  return (
    <Menu label="Board options" systemImage="ellipsis" testID="board-menu" modifiers={[accessibilityLabel('Board options')]}>
      {commands.map(kind => (
        <Button key={kind} label={kind} testID={'board-' + kind.toLowerCase().replace(/[ /]/g, '-')}
          role={kind === 'Delete Board' ? 'destructive' : undefined}
          modifiers={[accessibilityLabel(kind)]} onPress={() => show({ kind })} />
      ))}
    </Menu>
  );
}

export function DeckBoardScreen({ controller, meta, onOpen, active }: BoardProps) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { board, stacks, error, notice, loadedOnce, loading } = snapshot;
  const accent = displayColor(board.color);
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  const [prefs, setPrefs] = useState<BoardPrefs>();
  const [addPage, setAddPage] = useState(false);
  const [entry, setEntry] = useState<number>();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [message, setMessage] = useState<string>();
  const view = prefs?.view ?? 'list';
  const selected = boardSelection(prefs?.currentStackId, stacks.map(s => s.id), id => controller.resolveId(id));
  const current = addPage ? undefined : stacks.find(s => s.id === selected);
  const dots = <PageDots count={stacks.length} current={current ? stacks.indexOf(current) : stacks.length} />;
  const target = view === 'list' ? stacks[0] : current;
  const editing = entry === undefined ? undefined : stacks.find(s => s.id === controller.resolveId(entry));

  // Keep the editing section mounted if a temporary column resolves during input.
  const stackKey = (stack: DeckStack) => editing === stack ? entry : stack.id;

  const refresh = useCallback(async () => {
    await controller.flush();
    // The controller publishes the failure in the snapshot.
    await controller.refresh().catch(() => {});
  }, [controller]);

  useEffect(() => {
    let live = true;
    loadSelection(meta, controller).then(value => {
      if (live) setPrefs(value ?? { view: 'list' });
    }).catch(() => {
      if (live) {
        setPrefs({ view: 'list' });
        setMessage('Could not load the board view.');
      }
    });
    refresh();
    return () => { live = false; };
  }, [controller, meta, refresh]);

  useEffect(() => {
    if (!prefs || !loadedOnce) return;
    rememberSelection(meta, controller, view, selected).catch(() => setMessage('Could not remember the board view.'));
  }, [controller, loadedOnce, meta, prefs, selected, view]);

  function show(next: Panel | null) {
    setEntry(undefined);
    // Anchor an implicit first page by ID before its position can change.
    if (next?.kind === 'Reorder Columns' && selected !== undefined) {
      setPrefs({ view, currentStackId: selected });
    }
    setPanel(next);
  }
  function select(id?: number) {
    setEntry(undefined);
    setAddPage(id === undefined);
    if (id !== undefined) setPrefs(prev => ({ view: prev?.view ?? 'list', currentStackId: id }));
  }
  const closeEntry = useCallback(() => setEntry(undefined), []);
  const actions = useMemo<Actions>(() => ({
    controller, accent, refresh,
    open(id) {
      setEntry(undefined);
      onOpen(controller.boardId, id);
    },
    move(card) {
      setEntry(undefined);
      setPanel({ kind: 'Move to', card });
    },
  }), [controller, accent, refresh, onOpen]);

  const addColumn = (
    <EmptyState symbol="rectangle.stack.badge.plus" title="Add Column" message="Create a column to hold cards."
      color={accent} action={{ label: 'Add Column', testID: 'add-column', onPress: () => show({ kind: 'Add Column' }) }} />
  );
  const listModifiers = [listStyle('plain'), refreshable(refresh)];
  const ready = prefs && loadedOnce;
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
            <List modifiers={listModifiers}>
              <ListHeading title={board.title} color={accent} onGeometry={onHeadingGeometry} />
              {!stacks.length ? addColumn : null}
              {stacks.map(stack => (
                <Fragment key={stackKey(stack)}>
                  <Header stack={stack} accent={accent} show={show} />
                  <Cards stack={stack} actions={actions} entry={editing === stack ? entry : undefined} close={closeEntry} />
                </Fragment>
              ))}
              <Text modifiers={[...rowChrome(10), frame({ height: 64 })]}>{' '}</Text>
            </List>
          ) : (
            <VStack spacing={0}>
              <HStack modifiers={[padding({ horizontal: 16, vertical: 6 })]}>
                {current ? <Header stack={current} accent={accent} show={show} dots={dots} /> : <><Spacer />{dots}<Spacer /></>}
                <Menu label="Jump" systemImage="rectangle.stack" testID="jump-menu"
                  modifiers={[accessibilityLabel('Jump to column')]}>
                  {stacks.map(s => (
                    <Button key={s.id} label={s.title} testID={`jump-${s.id}`}
                      modifiers={[accessibilityLabel('Go to ' + s.title)]} onPress={() => select(s.id)} />
                  ))}
                  <Button label="Add Column" testID="jump-add" modifiers={[accessibilityLabel('Go to Add Column')]}
                    onPress={() => select()} />
                </Menu>
              </HStack>
              <TabView selection={String(current?.id ?? 'add')}
                onSelectionChange={v => select(v === 'add' ? undefined : Number(v))}
                modifiers={[tabViewStyle({ type: 'page', indexDisplayMode: 'never' }), frame({ maxHeight: Infinity })]}>
                {[...stacks, undefined].map(stack => stack ? (
                  <TabView.Tab key={stackKey(stack)} value={String(stack.id)} label={stack.title}>
                    <Column stack={stack} actions={actions} entry={editing === stack ? entry : undefined} close={closeEntry} />
                  </TabView.Tab>
                ) : (
                  <TabView.Tab key="add" value="add" label="Add Column">
                    <List modifiers={listModifiers}>{addColumn}</List>
                  </TabView.Tab>
                ))}
              </TabView>
            </VStack>
          )}
        </VStack>
        {ready && target && !editing ? (
          <AddBubble testID="add-card" label={'New card in ' + target.title} color={accent}
            onPress={() => setEntry(target.id)} />
        ) : null}
        <BoardSheet panel={panel} show={show} actions={actions} select={select} />
        <NoticeAlert title="Deck" message={panel || !active ? undefined : notice ?? message}
          onDismiss={() => { if (notice) controller.clearNotice(); else setMessage(undefined); }} />
      </ZStack>
      <Toolbar.Content>
        <ToolbarItem placement="principal">
          <Picker testID="view-switch" selection={view} onSelectionChange={(next: BoardPrefs['view']) => {
            setEntry(undefined);
            setAddPage(false);
            setPrefs({ view: next, currentStackId: selected });
          }} modifiers={[pickerStyle('segmented'), frame({ width: 178 }), accessibilityLabel('Board view')]}>
            <Text modifiers={[tag('list')]}>List</Text>
            <Text modifiers={[tag('columns')]}>Columns</Text>
          </Picker>
        </ToolbarItem>
        <ToolbarItem placement="topBarTrailing">
          <BoardMenu show={show} />
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}
