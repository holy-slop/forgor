import { useEffect, useState } from 'react';

import type { DeckBoardController, DeckStack } from '../../data/deck';
import { errorCategory } from '../../data/errorText';
import type { BoardPrefs, LocalMeta } from '../../data/local';
import { boardSelection, loadSelection, rememberSelection } from './board';

/**
 * The board's view (List or Columns) and selected column: loaded from the device when the screen
 * opens, and remembered again whenever they change once the board has loaded. `prefs` stays
 * undefined until the load finished.
 */
export function useBoardPrefs(controller: DeckBoardController, meta: LocalMeta, stacks: DeckStack[],
  loadedOnce: boolean, notify: (message: string) => void) {
  const [prefs, setPrefs] = useState<BoardPrefs>();
  const view = prefs?.view ?? 'list';
  // TODO(Task 12): string column ids once BoardPrefs.currentColumnId lands
  const selected = boardSelection(typeof prefs?.currentStackId === 'number' ? prefs.currentStackId : undefined, stacks.map(s => s.id), id => controller.resolveId(id));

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
    return () => { live = false; };
  }, [controller, meta, notify]);

  useEffect(() => {
    if (!prefs || !loadedOnce) return;
    rememberSelection(meta, controller, view, selected).catch((err: unknown) => {
      // A new column's id waits for the network: offline is silent.
      if (errorCategory(err) !== 'offline') notify('Could not remember the board view.');
    });
  }, [controller, loadedOnce, meta, prefs, selected, view, notify]);

  return { prefs, setPrefs, view, selected };
}
