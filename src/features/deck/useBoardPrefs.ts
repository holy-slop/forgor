import { useEffect, useState } from 'react';

import type { BoardPrefs, LocalMeta } from '../../data/local';
import type { BoardSession, ColumnView } from '../../data/store/boardSession';
import { boardSelection, knownSelection, loadSelection, rememberSelection } from './board';

/**
 * The board's view (List or Columns) and selected column: from what the workspace loaded at launch,
 * else read from the device when the screen opens, and remembered again (the column by its id)
 * whenever they change. `prefs` stays undefined until it is known.
 */
export function useBoardPrefs(session: BoardSession, meta: LocalMeta, columns: readonly ColumnView[],
  notify: (message: string) => void) {
  const [prefs, setPrefs] = useState<BoardPrefs | undefined>(() => knownSelection(meta, session));
  const view = prefs?.view ?? 'list';
  const selected = boardSelection(prefs?.currentColumnId, columns.map(c => c.id));

  useEffect(() => {
    // Known at once (the first state; a session made again is the same board's): nothing to read.
    if (knownSelection(meta, session)) return;
    let live = true;
    loadSelection(meta, session).then(value => {
      if (live) setPrefs(value ?? { view: 'list' });
    }).catch(() => {
      if (live) {
        setPrefs({ view: 'list' });
        notify('Could not load the board view.');
      }
    });
    return () => { live = false; };
  }, [session, meta, notify]);

  useEffect(() => {
    // The device has just forgotten a board that is gone.
    if (!prefs || session.getSnapshot().gone) return;
    rememberSelection(meta, session, view, selected).catch(() => notify('Could not remember the board view.'));
  }, [session, meta, prefs, selected, view, notify]);

  return { prefs, setPrefs, view, selected };
}
