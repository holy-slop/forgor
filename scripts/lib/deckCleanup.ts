import type { CardRef, DeckApi } from '../../src/data/deck/types';

/** Wrap the plain API returned by testScopedDeck, including writes from the sync engine. */
export function trackDeckRun(scoped: DeckApi, boardId: number) {
  const stacks: number[] = [];
  const labels: number[] = [];
  const cards = new Map<number, CardRef>();
  const comments = new Map<number, CardRef>();

  async function refOf(cardId: number): Promise<CardRef> {
    const current = await scoped.listStacks(boardId);
    const stack = current.find(s => s.cards.some(c => c.id === cardId));
    const ref = { boardId, stackId: stack?.id ?? cards.get(cardId)!.stackId, cardId };
    cards.set(cardId, ref);
    return ref;
  }

  const deck: DeckApi = {
    ...scoped,
    async createStack(...args) {
      const stack = await scoped.createStack(...args);
      stacks.push(stack.id);
      return stack;
    },
    async createLabel(...args) {
      const label = await scoped.createLabel(...args);
      labels.push(label.id);
      return label;
    },
    async createCard(...args) {
      const card = await scoped.createCard(...args);
      cards.set(card.id, { boardId, stackId: args[1], cardId: card.id });
      return card;
    },
    async createComment(ref, message) {
      const comment = await scoped.createComment(ref, message);
      comments.set(comment.id, ref);
      return comment;
    },
    async deleteComment(ref, id) {
      await scoped.deleteComment(ref, id);
      comments.delete(id);
    },
    async deleteCard(ref) {
      await scoped.deleteCard(ref);
      cards.delete(ref.cardId);
    },
  };

  async function cleanup() {
    const errors: { kind: string; error: unknown }[] = [];
    async function attempt(kind: string, remove: () => Promise<void>) {
      try {
        await remove();
      } catch (error) {
        errors.push({ kind, error });
      }
    }
    for (const [id, ref] of comments) await attempt('comment', () => deck.deleteComment(ref, id));
    for (const ref of cards.values()) {
      await attempt('card', async () => deck.deleteCard(await refOf(ref.cardId).catch(() => ref)));
    }
    for (const id of labels) await attempt('label', () => deck.deleteLabel(boardId, id));
    for (const id of stacks) await attempt('stack', () => deck.deleteStack(boardId, id));
    return errors;
  }

  return { deck, refOf, cleanup };
}
