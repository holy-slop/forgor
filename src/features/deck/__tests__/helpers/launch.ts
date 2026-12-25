import { FIXED_NOW, makeWorkspace } from '../../../../data/store/__tests__/fixtures';

export const ANNOUNCEMENT = `## Goal
Tell everyone what is new, on **one page**.

### Checklist
- [x] Collect screenshots
- [ ] Write the intro

Style guide: [Writing tips](https://example.com/writing-tips)`;

const PRICING = `Check the page before it goes live.

> Prices must include tax.`;

/** Which labels each card carries, by title. */
const LABELLED: Record<string, string[]> = {
  'Draft the announcement': ['Action needed'],
  'Order team T-shirts': ['Later'],
  'Plan the Q1 roadmap': ['Later', 'Design'],
  'Review the pricing page': ['To review', 'Design'],
  'Pick a venue': ['Finished'],
};

/**
 * The Deck screens' test board on a workspace, like the old demo's "Launch Plan" (colour #0082C9): three columns
 * (To do, In progress, Done), five labels, seven cards with descriptions, due dates and labels, and
 * two comments on the announcement (Alex's and one written on this device). `ids` maps every
 * title to its id. `doneColumn` makes Done the board's done column; `readOnly` takes away the
 * rights to edit and manage it; `synced` gives the board a sync backend (so it may be archived).
 */
export async function launchPlan({ doneColumn = false, readOnly = false, synced = false } = {}) {
  const { workspace, ids } = await makeWorkspace({
    boards: [{
      title: 'Launch Plan',
      labels: [
        { title: 'Finished', color: '#31CC7C' }, { title: 'To review', color: '#317CCC' },
        { title: 'Action needed', color: '#FF7A66' }, { title: 'Later', color: '#F1DB50' }, { title: 'Design', color: '#9B59B6' },
      ],
      columns: [
        { title: 'To do', cards: [
          { title: 'Draft the announcement', description: ANNOUNCEMENT, due: '2026-01-01' },
          { title: 'Order team T-shirts', due: '2025-12-31T10:00:00.000Z' },
          { title: 'Book a photographer', description: 'Ask **two** studios for a quote.' },
          { title: 'Plan the Q1 roadmap', due: '2026-01-06' },
        ] },
        { title: 'In progress', cards: [
          { title: 'Review the pricing page', description: PRICING, due: '2026-01-02T15:00:00.000Z' },
          { title: 'Set up analytics' },
        ] },
        { title: 'Done', cards: [{ title: 'Pick a venue', due: '2025-12-29', done: '2025-12-31T16:00:00.000Z' }] },
      ],
    }],
  });
  const board = ids['Launch Plan'];
  const announcement = ids['Draft the announcement'];
  workspace.store.transact((tx) => {
    for (const [card, names] of Object.entries(LABELLED)) {
      tx.put('cards', ids[card], { ...tx.get('cards', ids[card])!.data, labelIds: names.map((name) => ids[name]) });
    }
    tx.put('boards', board, { ...tx.get('boards', board)!.data, color: '#0082C9' });
    if (doneColumn) tx.put('columns', ids.Done, { ...tx.get('columns', ids.Done)!.data, isDoneColumn: true });
    if (readOnly) tx.put('boards', board, { ...tx.get('boards', board)!.data, canEdit: false, canManage: false });
    tx.put('comments', 'alex', {
      id: 'alex', cardId: announcement, message: 'Can we mention the new sync?', author: 'Alex Example',
      createdAt: '2025-12-30T09:30:00.000Z', mine: false,
    });
    tx.put('comments', 'mine', {
      id: 'mine', cardId: announcement, message: 'Yes, it is in the outline now.', author: '', createdAt: FIXED_NOW, mine: true,
    });
  });
  if (synced) workspace.store.setSync('boards', board, { backend: 'deck' });
  const session = workspace.boardSession(board);
  // The old demo board's names for its cards, columns and labels.
  const cards = {
    announcement, tshirts: ids['Order team T-shirts'], photographer: ids['Book a photographer'],
    roadmap: ids['Plan the Q1 roadmap'], pricing: ids['Review the pricing page'], analytics: ids['Set up analytics'],
    venue: ids['Pick a venue'],
  };
  const columns = { todo: ids['To do'], doing: ids['In progress'], done: ids.Done };
  const labels = {
    finished: ids.Finished, review: ids['To review'], action: ids['Action needed'], later: ids.Later, design: ids.Design,
  };
  return { workspace, ids, board, session, meta: workspace.meta, cards, columns, labels };
}
