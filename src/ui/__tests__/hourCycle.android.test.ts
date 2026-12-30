import { is24HourFormat } from '../../../modules/forgor-compose';
import { formatTime } from '../dateFormat';

jest.mock('../../../modules/forgor-compose');

/** Local times, so that every zone agrees. */
const at = (hour: number) => new Date(2026, 4, 1, hour, 5).toISOString();

test.each(['en-US', 'de-DE'])('times follow the device\'s setting and not the habit of %s', (locale) => {
  jest.mocked(is24HourFormat).mockReturnValue(true);
  expect(formatTime(at(21), locale)).toBe('21:05');
  expect(formatTime(at(0), locale)).toMatch(/^0?0:05$/);
  jest.mocked(is24HourFormat).mockReturnValue(false);
  expect(formatTime(at(21), locale)).toMatch(/^9:05\sPM$/);
});
