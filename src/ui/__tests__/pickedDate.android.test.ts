import { restoreTimeZone, setTimeZone } from '../../__tests__/helpers/timeZone';
import { dayOfPicker, pickerDay, pickerTime, timeOfPicker } from '../pickedDate';

afterEach(restoreTimeZone);

/** West and east of UTC, half hours, and both ends of the date line. */
const ZONES = [
  'America/Los_Angeles', 'Pacific/Auckland', 'UTC', 'Europe/Berlin', 'Asia/Kolkata', 'America/St_Johns', 'Pacific/Kiritimati', 'Pacific/Pago_Pago',
];
/** Ordinary days, the ends of a year, a leap day, and days on which clocks change (in the US, Europe, New Zealand). */
const DAYS = ['2026-07-15', '2026-12-31', '2027-01-01', '2028-02-29', '2026-03-08', '2026-11-01', '2026-03-29', '2026-10-25', '2026-04-05', '2026-09-27'];

describe.each(ZONES)('in %s', (zone) => {
  beforeEach(() => setTimeZone(zone));

  test.each(DAYS)('%s goes to the calendar and back', (day) => {
    expect(new Date(pickerDay(day)).getTime()).toBe(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8)));
    expect(dayOfPicker(new Date(pickerDay(day)))).toBe(day);
  });

  test('every time of day goes to the clock and back', () => {
    for (let hour = 0; hour < 24; hour++) {
      for (const minute of [0, 1, 30, 59]) {
        const date = new Date(pickerTime({ hour, minute }));
        // The clock works in the device's own time.
        expect([date.getHours(), date.getMinutes()]).toEqual([hour, minute]);
        expect(timeOfPicker(date)).toEqual({ hour, minute });
      }
    }
  });
});
