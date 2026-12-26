import { toDeckDate } from '../deck/dates';
import { MemoryDeckServer, type MemoryDeckOptions } from '../deck/memoryServer';
import { MemoryDeckStore } from '../deck/memoryStore';

/** Stable ids of the demo Deck board, so UI tests can address stacks and cards. */
export const DEMO_DECK = {
  board: 1,
  labels: { finished: 11, review: 12, action: 13, later: 14, design: 15 },
  stacks: { todo: 21, doing: 22, done: 23 },
  cards: {
    announcement: 101,
    tshirts: 102,
    photographer: 103,
    roadmap: 104,
    pricing: 105,
    analytics: 106,
    venue: 107,
  },
} as const;

const ANNOUNCEMENT = `## Goal
Tell everyone what is new, on **one page**.

### Outline
- What changed
- Who it helps
- How to try it

### Checklist
- [x] Collect screenshots
- [ ] Write the intro
- [ ] Ask for a review

Style guide: [Writing tips](https://example.com/writing-tips)`;

const PRICING = `Check the page before it goes live.

1. Compare the plans with the *old* page
2. Check the currency symbols
3. Test the sign-up link

> Prices must include tax.

Draft: [pricing page](https://example.com/pricing)`;

const ANALYTICS = `### Events
- [x] Page views
- [ ] Sign-ups
- [ ] Upgrades

Use \`launch_\` as the event prefix.`;

/**
 * A fresh in-memory Deck with the demo server's sample board (when it has no saved state): one board ("Launch Plan") with three stacks,
 * labelled cards, Markdown descriptions, comments and due dates around `now` (today, overdue,
 * tomorrow, next week). It runs the real Deck client over the memory server, so demo edits follow
 * the server's rules. `clock` is the server's clock for new timestamps (comments, done).
 */
export function createDemoDeckStore(
  now = new Date(),
  clock: () => Date = () => new Date(),
  /** The server's request seam; tests plug in a `DeckGate`. */
  beforeRequest?: MemoryDeckOptions['beforeRequest']
): MemoryDeckStore {
  const server = new MemoryDeckServer({ user: { uid: 'demo', displayName: 'You' }, now: clock, beforeRequest });
  const day = (offset: number, hours?: number, minutes = 0) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    if (hours === undefined) {
      const pad = (n: number) => String(n).padStart(2, '0');
      return toDeckDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
    }
    d.setHours(hours, minutes);
    return d.toISOString();
  };
  const { labels, stacks, cards } = DEMO_DECK;

  server.addBoard({
    id: DEMO_DECK.board,
    title: 'Launch Plan',
    color: '0082C9',
    labels: [
      { id: labels.finished, title: 'Finished', color: '31CC7C' },
      { id: labels.review, title: 'To review', color: '317CCC' },
      { id: labels.action, title: 'Action needed', color: 'FF7A66' },
      { id: labels.later, title: 'Later', color: 'F1DB50' },
      { id: labels.design, title: 'Design', color: '9B59B6' },
    ],
  });
  server.addStack(DEMO_DECK.board, { id: stacks.todo, title: 'To do', order: 0 });
  server.addStack(DEMO_DECK.board, { id: stacks.doing, title: 'In progress', order: 1 });
  server.addStack(DEMO_DECK.board, { id: stacks.done, title: 'Done', order: 2 });

  server.addCard(stacks.todo, {
    id: cards.announcement, title: 'Draft the announcement', order: 0, description: ANNOUNCEMENT,
    duedate: day(0), labelIds: [labels.action],
  });
  server.addCard(stacks.todo, {
    id: cards.tshirts, title: 'Order team T-shirts', order: 1, duedate: day(-1, 10), labelIds: [labels.later],
  });
  server.addCard(stacks.todo, {
    id: cards.photographer, title: 'Book a photographer', order: 2, description: 'Ask **two** studios for a quote.',
  });
  server.addCard(stacks.todo, {
    id: cards.roadmap, title: 'Plan the Q1 roadmap', order: 3, duedate: day(5), labelIds: [labels.later, labels.design],
  });
  server.addCard(stacks.doing, {
    id: cards.pricing, title: 'Review the pricing page', order: 0, description: PRICING, duedate: day(1, 15),
    labelIds: [labels.review, labels.design],
  });
  server.addCard(stacks.doing, {
    id: cards.analytics, title: 'Set up analytics', order: 1, description: ANALYTICS,
  });
  server.addCard(stacks.done, {
    id: cards.venue, title: 'Pick a venue', order: 0, duedate: day(-3), done: day(-1, 16), labelIds: [labels.finished],
  });

  server.addComment(cards.announcement, {
    id: 201, message: 'Can we mention the new sync?', actorId: 'alex', actorDisplayName: 'Alex Example', created: day(-2, 9, 30),
  });
  server.addComment(cards.announcement, { id: 202, message: 'Yes, it is in the outline now.', created: day(-1, 11) });
  server.addComment(cards.pricing, {
    id: 203, message: 'Looks good to me.', actorId: 'alex', actorDisplayName: 'Alex Example', created: day(-1, 14),
  });

  return new MemoryDeckStore(server);
}
