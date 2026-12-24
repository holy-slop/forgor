import { mergeText } from '../../model';
import { mk } from '../../model/__tests__/helpers';
import { liveFields } from '../taskConflicts';

it('liveFields re-plans a text field with its stored unit, not one inferred from the field name', () => {
  const [f] = liveFields(
    [{ field: 'title', label: 'Title', type: 'text', unit: 'lines', base: 'a b c', mine: 'old', cloud: 'a Y c' }],
    mk('t1', { title: 'a X c' }),
  );
  expect(f.unit).toBe('lines');
  expect(f.mine).toBe('a X c');
  expect(f.hunks).toEqual(mergeText('a b c', 'a X c', 'a Y c', 'lines').hunks);
});
