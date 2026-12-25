import { useEffect, useState } from 'react';

import type { BoardPrefs, LocalMeta } from '../../data/local';
import type { BoardSession, ColumnView } from '../../data/store/boardSession';
import { boardSelection, loadSelection, rememberSelection } from './board';

/**
 * The board's view (List or Columns) and selected column: loaded from the device when the screen
 * opens, and remembered again (the column by its id) whenever they change. `prefs` stays undefined
 * until the load finished.
 */
export function useBoardPrefs(session: BoardSession, meta: LocalMeta, columns: readonly ColumnView[],
  notify: (message: string) => void) {
  const [prefs, setPrefs] = useState<BoardPrefs>();
  const view = prefs?.view ?? 'list';
  const selected = boardSelection(prefs?.currentColumnId, columns.map(c => c.id));

  useEffect(() => {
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
    if (!prefs) return;
    rememberSelection(meta, session, view, selected).catch(() => notify('Could not remember the board view.'));
  }, [session, meta, prefs, selected, view, notify]);

  return { prefs, setPrefs, view, selected };
}
