import { act } from 'react';
import { createRoot } from 'test-renderer';

import { useFontScale } from '../src/fontScale';

let mockScale = 1;
const mockListeners = new Set<() => void>();
jest.mock('expo', () => ({
  requireNativeModule: () => ({
    fontScale: () => mockScale,
    addListener: (_: 'onFontScale', listener: () => void) => {
      mockListeners.add(listener);
      return { remove: () => mockListeners.delete(listener) };
    },
  }),
}));

test('follows a font size changed over the open app', async () => {
  let shown = 0;
  function Probe() {
    shown = useFontScale();
    return null;
  }
  const root = createRoot();
  await act(async () => root.render(<Probe />));
  expect(shown).toBe(1);
  mockScale = 1.5;
  await act(async () => mockListeners.forEach(listener => listener()));
  expect(shown).toBe(1.5);
  await act(async () => root.unmount());
  expect(mockListeners.size).toBe(0);
});
