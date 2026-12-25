import { mk } from '../../model/__tests__/helpers';
import { liveFields } from '../taskConflicts';

it('liveFields reads "mine" from the task as it is now', () => {
  const [f] = liveFields(
    [{ field: 'title', label: 'Title', type: 'text', base: 'a b c', mine: 'old', cloud: 'a Y c' }],
    mk('t1', { title: 'a X c' }),
  );
  expect(f).toEqual({ field: 'title', label: 'Title', type: 'text', base: 'a b c', mine: 'a X c', cloud: 'a Y c' });
});
