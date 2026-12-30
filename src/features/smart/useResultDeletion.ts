import { useState } from 'react';

import { READ_ONLY_NOTICE } from '../../data/store/listSession';
import { descendantsOf } from '../../model';
import type { AccountSource } from '../sources';

/** Deleting a reminder from the results: it asks first if there are subtasks. `useResultDelete` shows the question. */
export function useResultDeletion(account: AccountSource) {
  const [pending, setPending] = useState<{
    listId: string;
    uid: string;
    descendants: ReadonlySet<string>;
  }>();
  const [changed, setChanged] = useState(false);
  function remove(listId: string, uid: string, confirmed?: ReadonlySet<string>) {
    setPending(undefined);
    if (!account.lists().some((l) => l.id === listId) || !account.task(listId, uid)) {
      if (confirmed) setChanged(true);
      return;
    }
    const source = account.listSource(listId);
    const { ui, readOnly } = source.getSnapshot();
    // A refresh can replace a child without changing the number disclosed by the alert.
    const ids = descendantsOf(ui.tasks, uid);
    if (confirmed && (ids.length !== confirmed.size || ids.some((id) => !confirmed.has(id)))) {
      setChanged(true);
      return;
    }
    // Like the list screen: say why nothing was deleted (the list became read-only meanwhile).
    if (readOnly) return source.note(READ_ONLY_NOTICE);
    if (!confirmed && ids.length) {
      setPending({ listId, uid, descendants: new Set(ids) });
      return;
    }
    // Not a plain delete: the write skips a task the server reopened meanwhile (#24).
    source.deleteTasks([uid, ...ids], 'clear');
  }
  return {
    remove,
    /** The question that is open. */
    question: pending && {
      count: pending.descendants.size,
      cancel: () => setPending(undefined),
      confirm: () => remove(pending.listId, pending.uid, pending.descendants),
    },
    /** The reminder or its subtasks changed while the question was open. */
    changed,
    dismissChanged: () => setChanged(false),
  };
}
