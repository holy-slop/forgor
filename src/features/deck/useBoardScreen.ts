import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

import type { BoardPrefs } from '../../data/local';
import { displayColor, filterCards, hasDoneColumn, runLeading } from './board';
import type { Actions, BoardProps, Panel } from './boardProps';
import { useCardEntry } from './CardEntry';
import { useBoardPrefs } from './useBoardPrefs';
import { useCardDrop } from './useCardDrop';
import { useCardRemoval } from './useCardRemoval';
import { useColumnPages } from './useColumnPages';
import { useDeckNotices } from './useDeckNotices';

/** The state and the commands of a board's screen; both systems' `DeckBoardScreen` draw it. */
export function useBoardScreen({ session, meta, onOpen, sync }: BoardProps) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { board, columns, labels, archivable } = snapshot;
  const gone = !!snapshot.gone;
  const accent = displayColor(board.color);
  const [panel, setPanel] = useState<Panel | null>(null);
  // Board Settings: closed, or open on its main page or on Add Column (the empty board's button).
  const [settings, setSettings] = useState<'main' | 'Add Column'>();
  // Search this board: undefined while the bottom search field is closed. Bumping the key
  // refocuses an open field (as on the list screen).
  const [search, setSearch] = useState<string>();
  const [searchKey, setSearchKey] = useState(0);
  const { alert, notify } = useDeckNotices(session);
  const removal = useCardRemoval(session);
  // A title tapped during a search: the search field keeps the keyboard until the title's field has
  // it, then the search closes (the rows it narrowed would misplace a new card).
  const entry = useCardEntry(session, {
    accent, labels, onActiveFocus: () => setSearch(undefined), onInfo: id => onOpen(session.boardId, id),
    onDelete: id => removal.ask(id, 'Delete'),
  });
  const { prefs, setPrefs, view, selected } = useBoardPrefs(session, meta, columns, notify);
  const { current, target, layout } = useColumnPages(columns, view, selected);
  const remember = (id: string) => setPrefs(prev => ({ view: prev?.view ?? 'list', currentColumnId: id }));
  // Only iOS drags cards to other columns. Without a drop this just selects.
  const drops = useCardDrop({ session, view, selected, remember });
  const entryColumn = entry.active?.column;
  const editing = entryColumn === undefined ? undefined : columns.find(c => c.id === entryColumn);
  const doneColumn = hasDoneColumn(columns);
  const filtering = !!search?.trim();
  const shown = useMemo(() => filtering && search
    ? columns.map(column => ({ ...column, cards: filterCards(column.cards, search) }))
    : columns, [filtering, search, columns]);
  const cardCount = shown.reduce((sum, column) => sum + column.cards.length, 0);

  // Pull to refresh and Refresh: the sync pass, if any (it never rejects); the board itself is already current.
  const refresh = useCallback(async () => {
    await sync?.().catch(() => {});
  }, [sync]);

  function show(next: Panel | null) {
    entry.close();
    setPanel(next);
  }
  function openSettings(page: 'main' | 'Add Column') {
    entry.close();
    // Anchor an implicit first page by ID before a column drag can change its position.
    if (selected !== undefined) setPrefs({ view, currentColumnId: selected });
    setSettings(page);
  }
  function select(id: string) {
    entry.close();
    drops.goTo(id);
  }
  function setView(next: BoardPrefs['view']) {
    entry.close();
    setPrefs({ view: next, currentColumnId: drops.take() ?? selected });
  }
  function openSearch() {
    // The search field takes the keyboard; an open card entry ends (and keeps its draft) first.
    entry.close();
    if (search === undefined) setSearch('');
    else setSearchKey(key => key + 1);
  }
  // Nothing on a board that is gone can be searched or set.
  if (gone) {
    if (panel) setPanel(null);
    if (settings) setSettings(undefined);
    if (search !== undefined) setSearch(undefined);
  }
  const ask = removal.ask;
  const { edit, close } = entry;
  const actions = useMemo<Actions>(() => ({
    session, labels, accent, refresh, doneColumn, layout, archivable,
    open(id) {
      close();
      onOpen(session.boardId, id);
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
      runLeading(session, id, action);
    },
  }), [session, labels, accent, refresh, onOpen, doneColumn, layout, archivable, ask, edit, close]);

  // The view preference is read from the device first (a moment at most).
  const ready = !!prefs;
  const showBubble = !!(ready && !gone && target && !editing && search === undefined);

  /** The + button. */
  function addCard() {
    const column = drops.unselected() ?? target?.id;
    if (column !== undefined) entry.start(column);
  }

  return {
    board, columns, accent, removed: !!snapshot.removed, gone, typed: gone ? snapshot.recoveredTitle : undefined, panel, show, settings, setSettings, openSettings,
    search, setSearch, searchKey, openSearch, filtering, shown, cardCount, alert, removal, entry, editing,
    view, setView, select, current, target, refresh, actions, ready, showBubble, drops, addCard,
  };
}
