import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { DescriptionEditor } from '../DescriptionEditor';
import type { DescriptionEditorDomProps } from '../DescriptionEditorDom';

jest.mock('@expo/ui/swift-ui', () => ({ RNHostView: ({ children }: React.PropsWithChildren) => children }));
const mockPreview = jest.fn();
jest.mock('react-native', () => ({
  PlatformColor: String, StyleSheet: { create: Object }, Text: (props: React.PropsWithChildren) => {
    mockPreview(props);
    return <span>{props.children}</span>;
  },
  View: ({ children }: React.PropsWithChildren) => children,
}));
const mockOpen = jest.fn(async (_href: string) => {});
jest.mock('../links', () => ({ openLinkNatively: (href: string) => mockOpen(href) }));
let mockDom: DescriptionEditorDomProps;
jest.mock('../DescriptionEditorDom', () => ({
  __esModule: true,
  default: (props: DescriptionEditorDomProps) => { mockDom = props; return null; },
}));

it('shows the text natively until the WebView is ready, and again while it reloads', async () => {
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const host = window.document.createElement('div');
  const root = createRoot(host);
  const press = jest.fn();
  try {
    mockPreview.mockClear();
    await act(async () => root.render(<DescriptionEditor docKey="A" markdown="**Plan**" onPress={press} />));
    expect(mockPreview).toHaveBeenCalledWith(expect.objectContaining({
      dynamicTypeRamp: 'body',
      style: expect.objectContaining({ fontSize: 17, lineHeight: 22 }),
    }));
    expect(host.querySelector('span')?.textContent).toBe('Plan');
    expect(mockDom).toMatchObject({ docKey: 'A', markdown: '**Plan**' });
    // A stale key changes nothing; the current one swaps the preview for the WebView.
    await act(async () => mockDom.onReady('old'));
    expect(host.querySelector('span')).not.toBeNull();
    await act(async () => mockDom.onReady('A'));
    expect(host.querySelector('span')).toBeNull();
    // Expo reloads a WebView whose content process died: the preview covers the reload.
    await act(async () => mockDom.onLoading('A'));
    expect(host.querySelector('span')).not.toBeNull();
    await act(async () => mockDom.onReady('A'));
    expect(host.querySelector('span')).toBeNull();
    // Taps: a link opens natively, anything else is `onPress`.
    await act(async () => mockDom.onOpenLink('https://example.com'));
    expect(mockOpen).toHaveBeenCalledWith('https://example.com');
    await act(async () => mockDom.onPressText());
    expect(press).toHaveBeenCalledTimes(1);
    // A new document starts over with the preview.
    await act(async () => root.render(<DescriptionEditor docKey="B" markdown="Next" onPress={press} />));
    expect(host.querySelector('span')?.textContent).toBe('Next');
  } finally {
    act(() => root.unmount());
    window.close();
  }
});
