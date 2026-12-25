import { mergeListFields, sameListFields, type ListFields } from '../listMerge';

const base: ListFields = { name: 'Work', color: '#007AFF', icon: 'briefcase', order: 2 };

describe('mergeListFields', () => {
  it('different fields merge', () => {
    const mine = { ...base, name: 'Office' };
    const cloud = { ...base, color: '#FF2D55', icon: 'star' };
    expect(mergeListFields(base, mine, cloud)).toEqual({
      value: { name: 'Office', color: '#FF2D55', icon: 'star', order: 2 },
      conflicts: [],
    });
  });

  it('same field to different values conflicts', () => {
    const r = mergeListFields(base, { ...base, name: 'Office', icon: 'house' }, { ...base, name: 'Job', icon: 'star' });
    expect(r.conflicts).toEqual([
      { field: 'name', label: 'Name', type: 'scalar', base: 'Work', mine: 'Office', cloud: 'Job' },
      { field: 'icon', label: 'Icon', type: 'scalar', base: 'briefcase', mine: 'house', cloud: 'star' },
    ]);
    expect(r.value).toEqual({ ...base, name: 'Office', icon: 'house' }); // conflicted fields hold mine

    const colour = mergeListFields(base, { ...base, color: '#34C759' }, { ...base, color: '#FF9500' });
    expect(colour.conflicts).toEqual([{ field: 'color', label: 'Colour', type: 'scalar', base: '#007AFF', mine: '#34C759', cloud: '#FF9500' }]);
  });

  it('same new value is no conflict', () => {
    const r = mergeListFields(base, { ...base, name: 'Office', color: '#ff2d55' }, { ...base, name: 'Office', color: '#FF2D55FF' });
    expect(r).toEqual({ value: { ...base, name: 'Office', color: '#FF2D55FF' }, conflicts: [] });
    // No icon and an empty one are the same; so are two empty colours.
    const empty = mergeListFields({ name: 'A', color: '', icon: '' }, { name: 'A', color: '' }, { name: 'A', color: '', icon: 'star' });
    expect(empty).toEqual({ value: { name: 'A', color: '', icon: 'star' }, conflicts: [] });
    expect(mergeListFields({ name: 'A', color: '' }, { name: 'A', color: '', icon: '' }, { name: 'A', color: '' }).conflicts).toEqual([]);
  });

  it('order is mine when changed', () => {
    expect(mergeListFields(base, { ...base, order: 5 }, { ...base, order: 9 })).toEqual({ value: { ...base, order: 5 }, conflicts: [] });
    expect(mergeListFields(base, base, { ...base, order: 9 }).value.order).toBe(9);
    expect(mergeListFields({ ...base, order: undefined }, { ...base, order: 1 }, { ...base, order: undefined }).value.order).toBe(1);
  });
});

describe('sameListFields', () => {
  it('compares colours by sameColor, icons with none as empty, and order exactly', () => {
    expect(sameListFields(base, { ...base, color: '#007aff' })).toBe(true);
    expect(sameListFields({ name: 'A', color: '', icon: '' }, { name: 'A', color: '' })).toBe(true);
    expect(sameListFields(base, { ...base, name: 'Office' })).toBe(false);
    expect(sameListFields(base, { ...base, order: 3 })).toBe(false);
  });
});
