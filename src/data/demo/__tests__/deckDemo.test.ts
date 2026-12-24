import { isOverdue } from '../../../model';
import { writeCardFields } from '../../deck/client';
import { createDemoDeckStore, DEMO_DECK } from '..';

const NOW = new Date(2026, 11, 15, 12, 0); // local noon, so "today" is the same day in every zone
const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (offset: number) => {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function setup() {
  return createDemoDeckStore(NOW, () => NOW);
}

describe('demo Deck board', () => {
  it('has one board with labels in several colours', async () => {
    const boards = await setup().listBoards();
    expect(boards).toHaveLength(1);
    expect(boards[0].id).toBe(DEMO_DECK.board);
    expect(new Set(boards[0].labels.map((l) => l.color)).size).toBeGreaterThanOrEqual(4);
  });

  it('has three stacks with cards in order, using the stable ids', async () => {
    const stacks = await setup().listStacks(DEMO_DECK.board);
    expect(stacks.map((s) => s.id)).toEqual([DEMO_DECK.stacks.todo, DEMO_DECK.stacks.doing, DEMO_DECK.stacks.done]);
    expect(stacks.map((s) => s.cards.length)).toEqual([4, 2, 1]);
    expect(stacks[0].cards[0].id).toBe(DEMO_DECK.cards.announcement);
  });

  it('has cards due today (date only) and overdue, labelled, with Markdown descriptions', async () => {
    const deck = setup();
    const [todo] = await deck.listStacks(DEMO_DECK.board);
    const announcement = todo.cards.find((c) => c.id === DEMO_DECK.cards.announcement)!;
    expect(announcement.duedate).toBe(localDay(0));
    expect(announcement.labels.length).toBeGreaterThan(0);
    expect(announcement.description).toMatch(/^## /m);
    expect(announcement.description).toMatch(/^- \[x\] /m);
    expect(announcement.description).toMatch(/^- \[ \] /m);
    expect(announcement.description).toMatch(/\[[^\]]+\]\(https:\/\/[^)]+\)/);
    const tshirts = todo.cards.find((c) => c.id === DEMO_DECK.cards.tshirts)!;
    expect(isOverdue(tshirts.duedate!, NOW)).toBe(true);
    expect(tshirts.duedate).toMatch(/Z$/);
  });

  it('has comments by the user and a teammate', async () => {
    const deck = setup();
    const card = { boardId: DEMO_DECK.board, stackId: DEMO_DECK.stacks.todo, cardId: DEMO_DECK.cards.announcement };
    const comments = await deck.listComments(card);
    expect(comments.map((c) => c.isOwn)).toEqual([true, false]);
    expect(comments[1].authorDisplayName).toBe('Alex Example');
  });

  it('lists the open due cards for Today/Scheduled', async () => {
    const titles = (await setup().listUpcomingCards()).map((c) => c.id).sort();
    expect(titles).toEqual([
      DEMO_DECK.cards.announcement, DEMO_DECK.cards.tshirts, DEMO_DECK.cards.roadmap, DEMO_DECK.cards.pricing,
    ].sort());
  });

  it('is editable through the real client (full PUT, nothing wiped)', async () => {
    const deck = setup();
    const card = { boardId: DEMO_DECK.board, stackId: DEMO_DECK.stacks.todo, cardId: DEMO_DECK.cards.announcement };
    const before = await deck.getCard(card);
    await writeCardFields(deck, card, { title: 'Draft the launch post' });
    expect(await deck.getCard(card)).toMatchObject({ title: 'Draft the launch post', description: before.description, duedate: before.duedate });
  });

  it('starts fresh for every session', async () => {
    const a = setup();
    await a.deleteCard({ boardId: DEMO_DECK.board, stackId: DEMO_DECK.stacks.todo, cardId: DEMO_DECK.cards.photographer });
    expect((await setup().listStacks(DEMO_DECK.board))[0].cards).toHaveLength(4);
  });
});
