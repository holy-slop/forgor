import { Box, Column, HorizontalPager, Row, Surface, Shape, Text, type HorizontalPagerHandle } from '@expo/ui/jetpack-compose';
import {
  align, background, clip, fillMaxSize, fillMaxWidth, padding, semantics, Shapes, size, testID, weight, type ModifierConfig,
} from '@expo/ui/jetpack-compose/modifiers';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

import { DragArea, Sheet, spoken, systemBarsPadding, turnedOff } from '../../../modules/forgor-compose';
import type { ColumnView } from '../../data/store/boardSession';
import { AddBubble, BUBBLE } from '../../ui/components/AddBubble';
import { BarButton } from '../../ui/components/BarButton';
import { BottomSearchField } from '../../ui/components/BottomSearchField';
import { GoneNotice } from '../../ui/components/GoneNotice';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { Menu, MenuItem } from '../../ui/components/Menu';
import { Refreshable } from '../../ui/components/Refreshable';
import { EmptyState, LoadingState } from '../../ui/components/States';
import type { DragMove } from '../../ui/dragMove';
import { useGoBack } from '../../ui/navigation';
import { Screen, ScreenEnd } from '../../ui/Screen';
import { ROW_SIDE_INSET, useColors } from '../../ui/theme';
import { useBack } from '../../ui/useBack';
import { pageDots } from './board';
import type { BoardProps } from './boardProps';
import { BoardSettings } from './BoardSettings';
import { BoardSheet } from './BoardSheet';
import { Cards, ColumnHeader } from './Cards';
import { useBoardScreen } from './useBoardScreen';

/** Lifts the page dots level with the centre of the + button. */
const DOTS_BOTTOM = 32;

/** Which column is shown: at most five dots, sliding along, then with the position in words. */
export function PageDots({ count, current, modifiers = [] }: { count: number; current: number; modifiers?: ModifierConfig[] }) {
  const { onSurface, outlineVariant, surfaceContainerHigh } = useColors();
  const dots = pageDots(count, current);
  const position = `${current + 1} of ${count}`;
  return (
    <Box modifiers={modifiers}>
      <Surface color={surfaceContainerHigh} contentColor={onSurface}
        shape={Shape.RoundedCorner({ cornerRadii: { topStart: 12, topEnd: 12, bottomStart: 12, bottomEnd: 12 } })}
        modifiers={[testID('board-pages'), semantics({ contentDescription: 'Page ' + position })]}>
        <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 6 }} modifiers={[padding(10, 6, 10, 6)]}>
          {dots.length < count ? <Text style={{ typography: 'labelSmall' }} modifiers={[spoken({ hidden: true })]}>{position}</Text> : null}
          {dots.map(index => (
            <Box key={index} modifiers={[size(8, 8), clip(Shapes.Circle), background(index === current ? onSurface : outlineVariant)]} />
          ))}
        </Row>
      </Surface>
    </Box>
  );
}

/**
 * One page per column. The board's selected column leads: a swipe selects the page it goes to as soon as that
 * is the nearer one, and another selection (Jump, a column added or deleted before it) moves the pager.
 */
function Pages({ columns, current, select, children }: {
  columns: readonly ColumnView[]; current: ColumnView; select(id: string): void; children(column: ColumnView): ReactNode;
}) {
  const pager = useRef<HorizontalPagerHandle>(null);
  const index = columns.findIndex(column => column.id === current.id);
  /** Where the pager is or is going, and the column there. */
  const at = useRef({ index, id: current.id });
  /** The page the pager really shows. */
  const page = useRef(index);
  /** Jumps under way: the pages the pager passes then are not the user's choice. */
  const jumps = useRef(0);
  /** `moving` until the pager rests after a jump, which a finger may have stopped on another page. */
  const jump = useRef<'none' | 'moving' | 'rests'>('none');
  const ended = useRef(() => {});
  /** Nothing comes after a failed scroll: the board goes back to the page on screen, unless a later jump is on its way. */
  const fail = () => {
    if (jumps.current <= 1) jump.current = 'rests';
  };
  useEffect(() => {
    const from = at.current;
    if (from.index === index && from.id === current.id) return;
    at.current = { index, id: current.id };
    if (from.index === index) return;
    // The same column in another place shows no movement.
    const isSame = from.id === current.id;
    if (isSame) {
      pager.current?.scrollToPage(index).catch(() => {
        fail();
        ended.current();
      });
      return;
    }
    jumps.current++;
    jump.current = 'moving';
    pager.current?.animateScrollToPage(index).catch(fail).finally(() => {
      jumps.current--;
      ended.current();
    });
  }, [index, current.id]);
  const settle = (to: number) => {
    const column = columns[to];
    if (!column || column.id === at.current.id) return;
    at.current = { index: to, id: column.id };
    select(column.id);
  };
  /** Of the call's end and the pager's rest either can come first. */
  const endJump = () => {
    if (jumps.current || jump.current !== 'rests') return;
    jump.current = 'none';
    settle(page.current);
  };
  useLayoutEffect(() => { ended.current = endJump; });
  const show = (to: number) => {
    page.current = to;
    if (!jumps.current) settle(to);
  };
  return (
    <HorizontalPager ref={pager} initialPage={index} modifiers={[testID('board-pager'), weight(1), fillMaxWidth()]}
      onCurrentPageChange={show}
      onSettledPageChange={show}
      onScrollInProgressChange={isScrolling => {
        if (jump.current === 'none') return;
        jump.current = isScrolling ? 'moving' : 'rests';
        endJump();
      }}>
      {columns.map(column => <Column key={column.id} modifiers={[fillMaxSize()]}>{children(column)}</Column>)}
    </HorizontalPager>
  );
}

/**
 * The pages during a drag: one held at the screen's edge turns them, and the one that it ends on is selected. A turn
 * and what follows it can both arrive before the board has been drawn again, so the column is kept here as well.
 */
function useDragPages({ columns, current, select, drops }: Pick<ReturnType<typeof useBoardScreen>, 'columns' | 'current' | 'select' | 'drops'>) {
  /** The column that was selected last, drawn or not. */
  const latest = useRef(current?.id);
  useLayoutEffect(() => { latest.current = current?.id; }, [current?.id]);
  /** The column that was selected before the first turn. */
  const home = useRef<string>(undefined);
  const show = (id: string | undefined) => {
    if (id === undefined || id === latest.current || !columns.some(column => column.id === id)) return;
    latest.current = id;
    select(id);
  };
  return {
    /** Every other way to another page. */
    select(id: string) {
      latest.current = id;
      select(id);
    },
    turn(by: number) {
      const from = columns.find(column => column.id === latest.current) ?? current;
      if (!from) return;
      home.current ??= from.id;
      show(columns[columns.indexOf(from) + by]?.id);
    },
    turnBack() {
      const id = home.current;
      home.current = undefined;
      show(id);
    },
    drop(move: DragMove) {
      home.current = undefined;
      drops.onMove(move);
      // The finger can let go over a page that is just leaving.
      show(move.collection);
    },
  };
}

export function DeckBoardScreen(props: BoardProps) {
  const { session, active, deleteBoard } = props;
  const {
    board, columns, accent, removed, gone, typed, panel, show, settings, setSettings, openSettings, search, setSearch, searchKey, openSearch,
    filtering, shown, alert, removal, entry, editing, view, setView, select, current, target, refresh, actions, ready, showBubble, drops,
  } = useBoardScreen(props);
  const { titleInBar, onFirstRowVisibleChange } = useTitleInBar();
  const { surfaceContainer } = useColors();
  const goBack = useGoBack();
  // The search field takes Back before.
  useBack(!!editing && search === undefined, entry.close);
  const { readOnly } = entry;
  const inColumns = view === 'columns' && !gone;
  const pages = useDragPages({ columns, current, select, drops });
  const draggable = active && board.canEdit && !removed && !gone && !entry.active && search === undefined && !panel && !settings;

  const addColumn = !board.canManage ? (
    <EmptyState symbol="rectangle.stack" title="No Columns" message="This board has no columns yet." />
  ) : (
    <EmptyState symbol="rectangle.stack.badge.plus" title="Add Column" message="Create a column to hold cards."
      color={accent} action={{ label: 'Add Column', testID: 'add-column', onPress: () => openSettings('Add Column') }} />
  );
  const list = { actions, entry, filtering, view, end: <ScreenEnd />, bottomInset: readOnly ? 0 : BUBBLE };
  return (
    <Screen
      title={board.title}
      titleVisible={inColumns || titleInBar}
      onBack={() => { entry.close(); goBack(); }}
      actions={
        <>
          <BarButton icon={inColumns ? 'list.bullet' : 'rectangle.split.3x1'} label={inColumns ? 'Show as List' : 'Show as Columns'}
            testID="view-switch" enabled={ready && !gone} onPress={() => setView(inColumns ? 'list' : 'columns')} />
          <BarButton icon="magnifyingglass" label="Search this board" testID="board-search" enabled={ready && !gone} onPress={openSearch} />
          <Menu trigger={open => <BarButton icon="ellipsis" label="Board options" testID="board-menu" enabled={!gone} onPress={open} />}>
            {board.canManage ? <MenuItem label="Board Settings" testID="board-settings" icon="gearshape" onPress={() => openSettings('main')} /> : null}
            <MenuItem label="Refresh" testID="board-refresh" icon="arrow.clockwise" onPress={() => void refresh()} />
          </Menu>
        </>
      }
      search={search !== undefined ? (
        <BottomSearchField key={searchKey} query={search} placeholder={'Search ' + board.title} onChange={setSearch} onCancel={() => setSearch(undefined)} />
      ) : undefined}
      floating={showBubble && target && !readOnly ? (
        <AddBubble testID="add-card" label={'New card in ' + target.title} color={accent} onPress={() => entry.start(target.id)} />
      ) : undefined}
    >
      <Box modifiers={[fillMaxSize(), ...(removed && !gone ? [turnedOff(true)] : [])]}>
        {!ready ? <LoadingState color={accent} fill /> : (
          <DragArea enabled={draggable} inset={ROW_SIDE_INSET} modifiers={[fillMaxSize()]} onMove={inColumns ? pages.drop : drops.onMove}
            onTurn={inColumns ? pages.turn : undefined} onCancel={pages.turnBack}>
            {inColumns && current ? (
              <Column modifiers={[fillMaxSize()]}>
                <Row verticalAlignment="center" modifiers={[fillMaxWidth(), padding(ROW_SIDE_INSET, 0, 4, 0)]}>
                  <Box modifiers={[weight(1)]}><ColumnHeader title={current.title} accent={accent} /></Box>
                  <Menu trigger={open => <BarButton icon="rectangle.stack" label="Jump to column" testID="jump-menu" tint={accent} onPress={open} />}>
                    {columns.map(({ id, title }) => (
                      <MenuItem key={id} label={title} testID={'jump-' + id} accessibilityLabel={'Go to ' + title} selected={id === current.id}
                        onPress={() => pages.select(id)} />
                    ))}
                  </Menu>
                </Row>
                <Pages columns={shown} current={current} select={pages.select}>
                  {column => <Refreshable onRefresh={refresh}><Cards {...list} columns={[column]} /></Refreshable>}
                </Pages>
              </Column>
            ) : (
              <Refreshable onRefresh={refresh}>
                <Cards {...list} view="list" columns={shown} heading={<ListHeading title={board.title} color={accent} />}
                  end={columns.length ? list.end : (
                    <Column>{gone ? <GoneNotice what="board" gone typed={typed} /> : addColumn}{list.end}</Column>
                  )} onFirstRowVisibleChange={onFirstRowVisibleChange} />
              </Refreshable>
            )}
          </DragArea>
        )}
      </Box>
      {/* Hidden while typing, like the + button: the keyboard would lift them over the row being edited. */}
      {ready && inColumns && current && columns.length > 1 && !editing && search === undefined ? (
        <PageDots count={columns.length} current={columns.indexOf(current)}
          modifiers={[align('bottomCenter'), systemBarsPadding({ bottom: true }), padding(0, 0, 0, DOTS_BOTTOM)]} />
      ) : null}
      <BoardSheet panel={panel} show={show} actions={actions} select={pages.select} alert={active ? alert : null} />
      <Sheet isPresented={!!settings} onClose={() => setSettings(undefined)} containerColor={surfaceContainer}>
        {settings ? (
          <BoardSettings session={session} start={settings === 'main' ? undefined : settings} deleteBoard={deleteBoard}
            onClose={() => setSettings(undefined)} alert={active ? alert : null} />
        ) : null}
      </Sheet>
      {active && !panel && !settings ? alert : null}
      {gone ? null : removal.alert}
    </Screen>
  );
}
