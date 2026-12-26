import { createContext } from 'react';

type Remove = (listId: string) => Promise<string | undefined>;

/**
 * Home's list removal, for List Settings opened inside a list: the same path as the Home gear
 * sheet (the read-only check, the groups placed among the lists that stay). Root provides one;
 * `useHome` registers its removal while Home is mounted (always, under the navigation stack).
 */
export interface ListDeletion {
  /** Resolves with the message to show, or undefined once the list is deleted. */
  remove: Remove;
  /** Used by `useHome`; returns the unregister function. */
  register(remove: Remove): () => void;
}

export function createListDeletion(): ListDeletion {
  let current: Remove | undefined;
  return {
    remove: listId => current ? current(listId) : Promise.resolve('Could not delete the list. Try again.'),
    register(remove) {
      current = remove;
      return () => { if (current === remove) current = undefined; };
    },
  };
}

export const ListDeletionContext = createContext<ListDeletion | undefined>(undefined);
