import { useCallback, useState, useSyncExternalStore } from 'react';

import type { AccountSource } from '../sources';

/** The list in which editing began last. */
function newestEdit(account: AccountSource) {
  const before = new Map<string, string | undefined>();
  let newest: string | undefined;
  const find = () => {
    for (const { id } of account.lists()) {
      const { editingUid } = account.listSource(id).getSnapshot().ui;
      if (editingUid !== undefined && editingUid !== before.get(id)) newest = id;
      before.set(id, editingUid);
    }
    return newest;
  };
  return { find, moveTo: (listId: string) => { newest = listId; } };
}

/**
 * The list that has the title field in a view of several lists. After a tap from a reminder of one list to
 * one of another both have an `editingUid`, until the first hears that the field has left it.
 */
export function useNewestEdit(account: AccountSource) {
  const lists = useSyncExternalStore(account.subscribe, account.lists);
  const [{ find, moveTo }] = useState(() => newestEdit(account));
  const subscribe = useCallback((listener: () => void) => {
    const stops = lists.map(({ id }) => account.listSource(id).subscribe(listener));
    return () => stops.forEach(stop => stop());
  }, [account, lists]);
  const listId = useSyncExternalStore(subscribe, find);
  return {
    listId,
    /** Also of a tap that was not drawn yet. */
    latest: find,
    /** Editing goes back to this list, where it has not ended yet. Tell its or another list something next, to have it drawn. */
    moveTo,
  };
}
