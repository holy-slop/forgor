import { cardDraftOf, cardWrites, type CardDraft } from '../cardDraft';
import type { DeckCard } from '../types';

const d: CardDraft = {
  title: 'Card', description: 'Body\n', duedate: null, labelIds: [1, 2], stackId: 10, done: false,
};

describe('cardWrites', () => {
  it('no changes, no writes', () => {
    expect(cardWrites(d, { ...d })).toEqual([]);
  });

  it('cancel-equivalent draft with same labels in different order gives no label writes', () => {
    expect(cardWrites(d, { ...d, labelIds: [2, 1] })).toEqual([]);
  });

  it('orders writes fields, description, labels, done, move', () => {
    const draft: CardDraft = {
      title: ' New ', description: 'Changed', duedate: '2026-01-01', labelIds: [2, 3], stackId: 11, done: true,
    };
    expect(cardWrites(d, draft)).toEqual([
      { kind: 'fields', patch: { title: 'New', duedate: '2026-01-01' } },
      { kind: 'description', markdown: 'Changed' },
      { kind: 'label', labelId: 1, on: false },
      { kind: 'label', labelId: 3, on: true },
      { kind: 'done', done: true },
      { kind: 'move', stackId: 11 },
    ]);
  });

  it('blank title keeps base and emits nothing for title', () => {
    expect(cardWrites(d, { ...d, title: '   ' })).toEqual([]);
  });

  it('description identical by bytes emits nothing', () => {
    expect(cardWrites(d, { ...d, description: 'Body\n' })).toEqual([]);
  });
});

describe('cardDraftOf', () => {
  it('maps a card', () => {
    const card = {
      title: 'T', description: 'D', duedate: null, stackId: 4, done: '2026-01-01T00:00:00Z',
      labels: [{ id: 7, title: 'x', color: 'fff' }],
    } as unknown as DeckCard;
    expect(cardDraftOf(card)).toEqual({
      title: 'T', description: 'D', duedate: null, labelIds: [7], stackId: 4, done: true,
    });
  });
});
