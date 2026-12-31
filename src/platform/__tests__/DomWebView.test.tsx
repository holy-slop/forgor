import type { DomWebViewRef } from '@expo/dom-webview';
import { act, createRef } from 'react';
import { createRoot } from 'test-renderer';

import { WebView } from '../DomWebView';

const mockInject = jest.fn<Promise<void>, [string]>();
jest.mock('@expo/dom-webview', () => ({
  WebView: ({ ref }: { ref: React.Ref<object> }) => {
    jest.requireActual('react').useImperativeHandle(ref, () => ({ injectJavaScript: mockInject }));
    return null;
  },
}));

it('passes scripts on, and a missing native view is no unhandled rejection', async () => {
  const ref = createRef<DomWebViewRef>();
  const root = createRoot();
  await act(async () => root.render(<WebView ref={ref} source={{ uri: 'about:blank' }} />));
  mockInject.mockResolvedValueOnce();
  await ref.current!.injectJavaScript('one');
  mockInject.mockRejectedValueOnce(new Error("Unable to find the 'DomWebView' view with tag '1'"));
  await expect(ref.current!.injectJavaScript('two')).resolves.toBeUndefined();
  expect(mockInject.mock.calls).toEqual([['one'], ['two']]);
  await act(async () => root.unmount());
});
