import type { ReactNode } from 'react';

import { NotYet } from '../../ui/components/NotYet';
import type { HomeServices } from '../home/useHome';
import type { AccountSource } from '../sources';
import type { DetailsTarget } from '../tasks/details/session';

/* Stand-ins until search and the smart results have their Android views; the props are iOS's. */

type Remove = (listId: string, uid: string) => void;

export function useResultDelete(_account: AccountSource): { remove: Remove; alert: ReactNode } {
  return { remove() {}, alert: null };
}

/** Fills the screen below the search field. */
export function SearchResults(_props: {
  remove: Remove;
  query: string;
  services: HomeServices;
  details: (target: DetailsTarget) => void;
}) {
  return <NotYet />;
}
