import {
  BottomSheet, Button, Group, HStack, Image, List, Menu, Picker, Spacer, Text, Toolbar, ToolbarItem, VStack, ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityElement, accessibilityLabel, Animation, animation, disabled, buttonStyle, fixedSize, font, foregroundStyle, frame,
  glassEffect, hidden, lineLimit, listStyle, navigationTitle, padding, pickerStyle, refreshable, scrollDismissesKeyboard, tag, tint,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { Fragment, useMemo, type ComponentProps, type ReactElement } from 'react';

import { dragContainer, dropZone } from '../../../modules/native-drag';
import type { ColumnView } from '../../data/store/boardSession';
import { AddBubble, AddBubbleInset } from '../../ui/components/AddBubble';
import { BottomSearchField } from '../../ui/components/BottomSearchField';
import { GoneNotice } from '../../ui/components/GoneNotice';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { EmptyState, LoadingState } from '../../ui/components/States';
import { rowChrome, secondaryText } from '../../ui/theme';
import { pageDots } from './board';
import type { BoardProps } from './boardProps';
import { BoardSettings } from './BoardSettings';
import { BoardSheet } from './BoardSheet';
import { Cards, Column } from './Cards';
import { ColumnPager } from './ColumnPager';
import { useBoardScreen } from './useBoardScreen';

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

/**
 * A column's title, like a task list's section heading: no card count, no menu (both in Settings).
 * As a row of the List view (`row`) it takes drops: the card becomes the column's first.
 */
function Header({ column, accent, row = true }: { column: ColumnView; accent: string; row?: boolean }) {
  return (
    <Text modifiers={[
      ...(row ? rowChrome(10) : []), font({ textStyle: 'title2', weight: 'bold' }), foregroundStyle(accent), lineLimit(2),
      ...(row ? [dropZone(column.id)] : []),
    ]}>
      {column.title}
    </Text>
  );
}

const JUMP_ICON = { systemName: 'rectangle.stack', size: 22 } as const;

/**
 * The line above a column's cards in Columns: its title and, at the right, Jump. A page shows the
 * title and moves with its column, Jump stays above the pages. Each keeps the other's place free,
 * so the two lie on each other like one line, however large the text is.
 */
function TitleLine({ column, accent, jump }: { column: ColumnView; accent: string; jump?: ReactElement }) {
  return (
    <HStack modifiers={[padding({ horizontal: 16, bottom: 6 })]}>
      <Group modifiers={[hidden(!!jump)]}><Header column={column} accent={accent} row={false} /></Group>
      <Spacer />
      {jump ?? <Image {...JUMP_ICON} modifiers={[hidden()]} />}
    </HStack>
  );
}

function BoardMenu({ off, settings, refresh }: { off: boolean; settings: () => void; refresh: () => void }) {
  return (
    <Menu label="Board options" systemImage="ellipsis" testID="board-menu"
      modifiers={[accessibilityLabel('Board options'), disabled(off)]}>
      <Button label="Board Settings" systemImage="gearshape" testID="board-settings"
        modifiers={[accessibilityLabel('Board Settings')]} onPress={settings} />
      <Button label="Refresh" systemImage="arrow.clockwise" testID="board-refresh"
        modifiers={[accessibilityLabel('Refresh')]} onPress={refresh} />
    </Menu>
  );
}

export function DeckBoardScreen(props: BoardProps) {
  const { session, active, deleteBoard } = props;
  const {
    board, columns, accent, removed, gone, typed, panel, show, settings, setSettings, openSettings, search, setSearch, searchKey, openSearch,
    filtering, shown, cardCount, alert, removal, entry, editing, view, setView, select, current, target, refresh, actions, ready,
    showBubble, drops, addCard,
  } = useBoardScreen(props);
  const { titleInBar, onHeadingGeometry } = useTitleInBar();

  // The empty board's button opens Board Settings on its Add Column page.
  const addColumn = (
    <EmptyState symbol="rectangle.stack.badge.plus" title="Add Column" message="Create a column to hold cards."
      color={accent} action={{ label: 'Add Column', testID: 'add-column', onPress: () => openSettings('Add Column') }} />
  );
  // Dragging the list lowers the keyboard, as on a task list.
  const listModifiers = [listStyle('plain'), scrollDismissesKeyboard('interactively'), refreshable(refresh)];
  // Off where a drop has no clear place, or under a sheet. Always there: adding or removing it would
  // reset the content of the list or the pages.
  const draggable = active && board.canEdit && !removed && !gone && !entry.active && search === undefined && !panel && !settings;
  const drag = dragContainer({ enabled: draggable, onMove: drops.onMove });
  // One element while it stays: a new one would render every Columns page again (`Column`).
  const insetShown = showBubble || search !== undefined;
  const inset = useMemo(() => insetShown ? <AddBubbleInset /> : null, [insetShown]);
  const jump = (
    <Menu label={<Image {...JUMP_ICON} color={accent} />} testID="jump-menu"
      modifiers={[buttonStyle('borderless'), tint(accent), accessibilityLabel('Jump to column')]}>
      {columns.map(c => (
        <Button key={c.id} label={c.title} testID={`jump-${c.id}`}
          modifiers={[accessibilityLabel('Go to ' + c.title)]} onPress={() => select(c.id)} />
      ))}
    </Menu>
  );
  return (
    <Toolbar modifiers={[navigationTitle((view === 'columns' && !gone) || titleInBar ? board.title : ''), toolbarTitleDisplayMode('inline')]}>
      <ZStack alignment="bottomTrailing" modifiers={[disabled(removed && !gone)]}>
        <VStack spacing={0} modifiers={[frame({ maxWidth: Infinity, maxHeight: Infinity })]}>
          {gone ? (
            <List modifiers={listModifiers}>
              <ListHeading title={board.title} color={accent} onGeometry={onHeadingGeometry} />
              <GoneNotice what="board" gone typed={typed} />
            </List>
          ) : !ready ? (
            <LoadingState color={accent} />
          ) : view === 'list' ? (
            <List modifiers={[...listModifiers, animation(Animation.easeOut({ duration: 0.2 }), cardCount + entry.draftRows()), drag]}>
              <ListHeading title={board.title} color={accent} onGeometry={onHeadingGeometry} />
              {!columns.length ? addColumn : null}
              {shown.map(column => filtering && !column.cards.length ? null : (
                <Fragment key={column.id}>
                  <Header column={column} accent={accent} />
                  <Cards column={column} actions={actions} entry={entry} filtering={filtering} />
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
            // The space above is outside the pages, so that they don't reach under the navigation bar.
            <ZStack alignment="top" modifiers={[padding({ top: 6 })]}>
              <ColumnPager columns={shown} current={current.id} onSelect={select} onSwipeStart={drops.onSwipeStart}
                onRest={drops.onRest} modifiers={[drag]} page={column => (
                  <VStack spacing={0} modifiers={[dropZone(column.id)]}>
                    <TitleLine column={column} accent={accent} />
                    <Column column={column} actions={actions} entry={entry} filtering={filtering} inset={inset} />
                  </VStack>
                )} />
              <TitleLine column={current} accent={accent} jump={jump} />
            </ZStack>
          )}
        </VStack>
        {/* Hidden while typing, like the + bubble: the keyboard would lift them over the entry row. */}
        {ready && view === 'columns' && current && columns.length > 1 && !editing && search === undefined ? (
          <PageDots count={columns.length} current={columns.indexOf(current)} modifiers={[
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
            onPress={addCard} />
        ) : null}
        <BoardSheet panel={panel} show={show} actions={actions} select={select} alert={active ? alert : null} />
        <BottomSheet isPresented={!!settings} onIsPresentedChange={shown => { if (!shown) setSettings(undefined); }}>
          {settings ? (
            <BoardSettings session={session} start={settings === 'main' ? undefined : settings} deleteBoard={deleteBoard}
              onClose={() => setSettings(undefined)} alert={active ? alert : null} />
          ) : null}
        </BottomSheet>
        {active && !panel && !settings ? alert : null}
        {gone ? null : removal.alert}
      </ZStack>
      <Toolbar.Content>
        <ToolbarItem placement="principal">
          <Picker testID="view-switch" selection={view} onSelectionChange={setView}
            modifiers={[pickerStyle('segmented'), disabled(gone), frame({ width: 178 }), accessibilityLabel('Board view')]}>
            <Text modifiers={[tag('list')]}>List</Text>
            <Text modifiers={[tag('columns')]}>Columns</Text>
          </Picker>
        </ToolbarItem>
        <ToolbarItem placement="topBarTrailing">
          <Button label="Search" systemImage="magnifyingglass" testID="board-search"
            modifiers={[accessibilityLabel('Search this board'), disabled(!ready || gone)]} onPress={openSearch} />
        </ToolbarItem>
        <ToolbarItem placement="topBarTrailing">
          <BoardMenu off={gone} settings={() => openSettings('main')} refresh={() => void refresh()} />
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}
