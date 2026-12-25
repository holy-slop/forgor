import { byOrder, endIndex, moveInList, nextOrder, reorderValues } from '../order';

const items = (spec: string) =>
  spec.split(' ').map((s) => ({ id: s.charCodeAt(0), name: s[0], order: Number(s.slice(1)) }));
const render = (list: { id: number; order: number }[], values: Map<number, number>) =>
  list
    .map((i) => ({ ...i, order: values.get(i.id) ?? i.order }))
    .sort(byOrder)
    .map((i) => `${String.fromCharCode(i.id)}${i.order}`)
    .join(' ');

describe('byOrder', () => {
  it('sorts by order, then id (orders have gaps and ties)', () => {
    const list = [{ id: 5, order: 1 }, { id: 2, order: 1 }, { id: 9, order: -3 }];
    expect([...list].sort(byOrder).map((i) => i.id)).toEqual([9, 2, 5]);
  });
});

describe('reorderValues (Deck CardService::reorder)', () => {
  const abc = items('A0 B1 C2');
  it.each([
    ['C', 0, 'C0 A1 B2'],
    ['A', 2, 'B0 C1 A2'],
    ['B', 1, 'A0 B1 C2'],
    ['A', 5, 'B0 C1 A5'],
  ])('moving %s to %i gives %s', (name, order, expected) => {
    const moved = abc.find((i) => i.name === name)!;
    expect(render(abc, reorderValues(abc, moved.id, order))).toBe(expected);
  });

  it('renumbers a stack with gaps and negative orders densely around the moved card', () => {
    const gappy = items('A-3 B-1 C4 D9');
    expect(render(gappy, reorderValues(gappy, 'D'.charCodeAt(0), 1))).toBe('A0 D1 B2 C3');
  });

  it('accepts a card coming from another stack (not yet in the list)', () => {
    const target = items('U0 V1');
    const values = reorderValues(target, 'X'.charCodeAt(0), 1);
    expect(values.get('X'.charCodeAt(0))).toBe(1);
    expect(render([...target, { id: 'X'.charCodeAt(0), order: 7 }], values)).toBe('U0 X1 V2');
  });
});

describe('endIndex and nextOrder', () => {
  it('endIndex counts the other cards of the target (the index after the last one)', () => {
    const list = items('A0 B5 C9');
    expect(endIndex(list, 'B'.charCodeAt(0))).toBe(2);
    expect(endIndex(list, 999)).toBe(3);
    expect(endIndex([], 1)).toBe(0);
  });

  it('nextOrder is one past the largest order (a new card lands at the bottom despite gaps)', () => {
    expect(nextOrder(items('A0 B5 C2'))).toBe(6);
    expect(nextOrder(items('A-3 B-2'))).toBe(-1);
    expect(nextOrder([])).toBe(0);
  });
});

describe('moveInList', () => {
  it('moves an item to its final index, clamped', () => {
    const list = items('A0 B1 C2 D3');
    const names = (l: typeof list) => l.map((i) => i.name).join('');
    expect(names(moveInList(list, 'D'.charCodeAt(0), 0))).toBe('DABC');
    expect(names(moveInList(list, 'A'.charCodeAt(0), 2))).toBe('BCAD');
    expect(names(moveInList(list, 'A'.charCodeAt(0), 99))).toBe('BCDA');
    expect(names(moveInList(list, 'A'.charCodeAt(0), -5))).toBe('ABCD');
    expect(moveInList(list, 12345, 0)).toBe(list);
  });
});

describe('byOrder with string ids', () => {
  it('breaks ties by id for string ids', () => {
    const list = [{ id: 'b', order: 1 }, { id: 'a', order: 1 }, { id: 'c', order: 0 }];
    expect([...list].sort(byOrder).map((i) => i.id)).toEqual(['c', 'a', 'b']);
  });
});
