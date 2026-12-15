import { accountFetch } from '../session';
import { authHeader, HttpError, type NextcloudAccount } from '../account';

/**
 * Nextcloud Deck, read-only, via the REST API v1.0
 * (https://deck.readthedocs.io/en/latest/API/): boards -> stacks (with their cards).
 * Shown in the app as plain lists: board = list, stack = section, card = row.
 */

import type { DeckBoard, DeckLabel, DeckStack } from './types';
export type * from './types';

interface RawBoard {
  id: number;
  title: string;
  color?: string;
  labels?: DeckLabel[] | null;
  archived?: boolean;
  deletedAt?: number;
}

interface RawCard {
  id: number;
  title: string;
  description?: string | null;
  duedate?: string | null;
  done?: string | null;
  order?: number;
  archived?: boolean;
  deletedAt?: number;
  labels?: DeckLabel[] | null;
  owner: { uid: string };
  lastModified: number;
  commentsCount: number;
  ETag?: string;
}

interface RawStack {
  id: number;
  title: string;
  order?: number;
  deletedAt?: number;
  cards?: RawCard[] | null;
}

async function deckGet<T>(account: NextcloudAccount, path: string): Promise<T> {
  const res = await accountFetch(account)(`${account.server}/index.php/apps/deck/api/v1.0${path}`, {
    headers: {
      Authorization: authHeader(account),
      'OCS-APIRequest': 'true',
      Accept: 'application/json',
    },
  });
  if (res.status === 404) throw new HttpError('Deck is not installed or the board does not exist (HTTP 404)', 404);
  if (!res.ok) throw new HttpError(`Deck request failed (HTTP ${res.status})`, res.status);
  return (await res.json()) as T;
}

/** Active boards (not archived, not deleted), sorted by title. */
export async function fetchBoards(account: NextcloudAccount): Promise<DeckBoard[]> {
  const raw = await deckGet<RawBoard[]>(account, '/boards?details=true');
  return raw
    .filter((b) => !b.archived && !b.deletedAt)
    .map((b) => {
      if (!Array.isArray(b.labels)) throw new Error('Deck board details missing labels');
      return { id: b.id, title: b.title, color: b.color ?? '', archived: false, labels: b.labels };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** Stacks in board order, each with its active cards in card order. */
export async function fetchStacks(account: NextcloudAccount, boardId: number): Promise<DeckStack[]> {
  const raw = await deckGet<RawStack[]>(account, `/boards/${boardId}/stacks`);
  return raw
    .filter((s) => !s.deletedAt)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((s) => ({
      id: s.id,
      title: s.title,
      order: s.order ?? 0,
      cards: (s.cards ?? [])
        .filter((c) => !c.archived && !c.deletedAt)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map((c) => ({
          id: c.id,
          title: c.title,
          description: c.description ?? '',
          duedate: c.duedate ?? null,
          done: c.done ?? null,
          order: c.order ?? 0,
          labels: c.labels ?? [],
          stackId: s.id,
          archived: false,
          commentsCount: c.commentsCount,
          lastModified: c.lastModified,
          etag: c.ETag,
          ownerUid: c.owner?.uid ?? '',
        })),
    }));
}
