import { APP_USER_AGENT } from '../data/config';
import { DEVICE_NAME, DEVICE_NOUN } from '../data/deviceName';
import { DEVICE } from '../data/engine/containers';

test('Android calls itself a device, not an iPhone', () => {
  expect(DEVICE_NAME).toBe('Device');
  expect(DEVICE_NOUN).toBe('device');
  expect(APP_USER_AGENT).toBe('Forgor (Android)');
  expect(DEVICE.label).toBe('Keep on This Device');
});
