import { compareById } from '../entities';

describe('compareById', () => {
  it('orders numbers numerically and strings by code unit', () => {
    const ids = [{ id: 'b' }, { id: 10 }, { id: 'a' }, { id: 2 }].sort(compareById).map((x) => x.id);
    expect(ids).toEqual([2, 10, 'a', 'b']);
  });
});
