import { authHeader, HttpError, type NextcloudAccount } from '../account';

/**
 * Nextcloud Deck, read-only, via the REST API v1.0
 * (https://deck.readthedocs.io/en/latest/API/): boards -> stacks (with their cards).
 * Shown in the app as plain lists: board = list, stack = section, card = row.
 */

export interface DeckLabel {
  title: string;
  color: string;
}

export interface DeckCard {
  id: number;
  title: string;
  description: string;
  duedate: string | null;
  done: string | null;
  order: number;
  labels: DeckLabel[];
}

export interface DeckStack {
  id: number;
  title: string;
  order: number;
  cards: DeckCard[];
}

export interface DeckBoard {
  id: number;
  title: string;
  color: string;
}

interface RawBoard {
  id: number;
  title: string;
  color?: string;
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
  labels?: { title: string; color: string }[] | null;
}

interface RawStack {
  id: number;
  title: string;
  order?: number;
  deletedAt?: number;
  cards?: RawCard[] | null;
}

async function deckGet<T>(account: NextcloudAccount, path: string): Promise<T> {
  const res = await fetch(`${account.server}/index.php/apps/deck/api/v1.0${path}`, {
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
  const raw = await deckGet<RawBoard[]>(account, '/boards');
  return raw
    .filter((b) => !b.archived && !b.deletedAt)
    .map((b) => ({ id: b.id, title: b.title, color: b.color ?? '' }))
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
          labels: (c.labels ?? []).map((l) => ({ title: l.title, color: l.color })),
        })),
    }));
}
