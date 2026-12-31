import { useEffect, useState } from 'react';

import type { DragMove } from '../../../modules/native-drag';
import type { BoardPrefs } from '../../data/local';
import type { BoardSession } from '../../data/store/boardSession';
import { cardDrop } from './board';

/** How long after a drop its page surely stopped turning. Selecting it earlier makes it jump. */
const TURN_MS = 500;

/** A column that is on screen but selected only later, and what may come in between. */
function lateColumn() {
  let column: string | undefined;
  let select: (id: string) => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    column = undefined;
  }
  function settle(id: string) {
    cancel();
    select(id);
  }
  return {
    cancel,
    get: () => column,
    start(id: string, onSelect: (id: string) => void) {
      cancel();
      column = id;
      select = onSelect;
      timer = setTimeout(() => settle(id), TURN_MS);
    },
    /** A swipe begins: where it ends counts. */
    hold() {
      clearTimeout(timer);
      timer = undefined;
    },
    /** The pages rest on column `id`. Only the end of a swipe is of interest. */
    rest(id: string) {
      if (column !== undefined && timer === undefined) settle(id);
    },
  };
}

/**
 * Drops on a board, and the column selected in Columns.
 *
 * While a card is held at the screen's edge the add-on turns the pages, which SwiftUI's scroll
 * position doesn't notice. The drop's column is then on screen, also if the card couldn't move
 * there, but it isn't the selected one. It is selected once the page rests, unless a swipe, Jump or
 * another drop was quicker. (Without a drop the add-on turns back by itself.)
 */
export function useCardDrop({ session, view, selected, remember }: {
  session: BoardSession;
  view: BoardPrefs['view'];
  /** The selected column. */
  selected: string | undefined;
  /** Selects a column, and nothing else: a card entry opened since the drop stays open. */
  remember: (columnId: string) => void;
}) {
  const [late] = useState(lateColumn);
  useEffect(() => late.cancel, [late]);

  const exists = (id: string) => session.getSnapshot().columns.some(column => column.id === id);
  const rememberExisting = (id: string) => {
    if (exists(id)) remember(id);
  };
  /** The column on screen, if it isn't the selected one yet. */
  function unselected() {
    const column = late.get();
    return column !== undefined && exists(column) ? column : undefined;
  }

  return {
    onMove(move: DragMove) {
      const to = cardDrop(session.getSnapshot().columns, move);
      if (to) session.moveCard(to.cardId, to.columnId, to.index);
      if (view !== 'columns') return;
      if (move.collection === selected) late.cancel();
      else late.start(move.collection, rememberExisting);
    },
    /** A swipe or Jump goes to this column. */
    goTo(id: string) {
      const shown = unselected();
      late.cancel();
      if (shown !== undefined && id === selected) {
        // SwiftUI thinks it is still there and wouldn't scroll: first select what is on screen.
        remember(shown);
        late.start(id, rememberExisting);
      } else remember(id);
    },
    /** Ends the wait; returns the column on screen, if it isn't the selected one yet. */
    take() {
      const shown = unselected();
      late.cancel();
      return shown;
    },
    unselected,
    onSwipeStart: late.hold,
    onRest: late.rest,
  };
}
