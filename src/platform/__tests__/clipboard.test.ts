import { setStringAsync } from 'expo-clipboard';
import { copyText } from '../clipboard';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));

test('copyText copies and reports success', async () => {
  (setStringAsync as jest.Mock).mockResolvedValueOnce(true);
  await expect(copyText('hello')).resolves.toBe(true);
  expect(setStringAsync).toHaveBeenCalledWith('hello');
});

test('copyText never rejects', async () => {
  (setStringAsync as jest.Mock).mockRejectedValueOnce(new Error('no clipboard'));
  await expect(copyText('hello')).resolves.toBe(false);
});
