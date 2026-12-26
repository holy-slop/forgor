import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { DescriptionEditor } from '../DescriptionEditor';
import type { DescriptionEditorDomProps } from '../DescriptionEditorDom';

jest.mock('@expo/ui/swift-ui', () => ({ RNHostView: ({ children }: React.PropsWithChildren) => children }));
const mockPreview = jest.fn();
/** The `onLayout` of the native views, by testID: the editor's container reports its layout. */
const mockLayout = new Map<string, (event: { nativeEvent: { layout: { width: number; height: number } } }) => void>();
jest.mock('react-native', () => ({
  PlatformColor: String, StyleSheet: { create: Object }, Text: (props: React.PropsWithChildren) => {
    mockPreview(props);
    return <span>{props.children}</span>;
  },
  View: ({ children, testID, onLayout }: React.PropsWithChildren<{ testID?: string; onLayout?: never }>) => {
    if (testID && onLayout) mockLayout.set(testID, onLayout);
    return children;
  },
}));
const laidOut = (width: number) => act(async () => mockLayout.get('doc')?.({ nativeEvent: { layout: { width, height: 44 } } }));
const mockOpen = jest.fn(async (_href: string) => {});
jest.mock('../links', () => ({ openLinkNatively: (href: string) => mockOpen(href) }));
let mockDom: DescriptionEditorDomProps | undefined;
let mockDomRenders = 0;
jest.mock('../DescriptionEditorDom', () => ({
  __esModule: true,
  default: (props: DescriptionEditorDomProps) => { mockDom = props; mockDomRenders++; return null; },
}));
beforeEach(() => {
  mockDom = undefined;
  mockDomRenders = 0;
  mockLayout.clear();
});
/** The WebView's props (it has rendered). */
const dom = () => mockDom!;

it('shows the text natively until the WebView is ready, and again while it reloads', async () => {
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const host = window.document.createElement('div');
  const root = createRoot(host);
  const press = jest.fn();
  try {
    mockPreview.mockClear();
    await act(async () => root.render(<DescriptionEditor docKey="A" markdown="**Plan**" onPress={press} testID="doc" />));
    await laidOut(320);
    expect(mockPreview).toHaveBeenCalledWith(expect.objectContaining({
      dynamicTypeRamp: 'body',
      style: expect.objectContaining({ fontSize: 17, lineHeight: 22 }),
    }));
    expect(host.querySelector('span')?.textContent).toBe('Plan');
    expect(dom()).toMatchObject({ docKey: 'A', markdown: '**Plan**' });
    // A stale key changes nothing; the current one swaps the preview for the WebView.
    await act(async () => dom().onReady('old'));
    expect(host.querySelector('span')).not.toBeNull();
    await act(async () => dom().onReady('A'));
    expect(host.querySelector('span')).toBeNull();
    // Expo reloads a WebView whose content process died: the preview covers the reload.
    await act(async () => dom().onLoading('A'));
    expect(host.querySelector('span')).not.toBeNull();
    await act(async () => dom().onReady('A'));
    expect(host.querySelector('span')).toBeNull();
    // Taps: a link opens natively, anything else is `onPress`.
    await act(async () => dom().onOpenLink('https://example.com'));
    expect(mockOpen).toHaveBeenCalledWith('https://example.com');
    await act(async () => dom().onPressText());
    expect(press).toHaveBeenCalledTimes(1);
    // A new document starts over with the preview.
    await act(async () => root.render(<DescriptionEditor docKey="B" markdown="Next" onPress={press} testID="doc" />));
    expect(host.querySelector('span')?.textContent).toBe('Next');
  } finally {
    act(() => root.unmount());
    window.close();
  }
});

it('mounts the WebView only once its container is laid out, and keeps it through unrelated renders', async () => {
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const host = window.document.createElement('div');
  const root = createRoot(host);
  try {
    const render = (onPress: () => void) => act(async () => root.render(
      <DescriptionEditor docKey="A" markdown="**Plan**" onPress={onPress} testID="doc" />));
    await render(() => {});
    // Expo sends the WebView its props as soon as it renders, and the call fails ("Unable to find the
    // 'DomWebView' view") while SwiftUI hasn't placed it yet: the native preview shows meanwhile.
    expect(mockDom).toBeUndefined();
    expect(host.querySelector('span')?.textContent).toBe('Plan');
    await laidOut(0);
    expect(mockDom).toBeUndefined();
    await laidOut(320);
    expect(dom()).toMatchObject({ docKey: 'A', markdown: '**Plan**' });
    expect(host.querySelector('span')?.textContent).toBe('Plan');
    // Every render of the WebView sends its props again: a parent's render with a new `onPress`
    // (the card sheet renders on each keystroke elsewhere) or another layout doesn't render it.
    const renders = mockDomRenders;
    const press = jest.fn();
    await render(press);
    await laidOut(300);
    expect(mockDomRenders).toBe(renders);
    await act(async () => dom().onPressText());
    expect(press).toHaveBeenCalledTimes(1);
    // Its content height does.
    await act(async () => dom().onContentHeight(120));
    expect(mockDomRenders).toBe(renders + 1);
  } finally {
    act(() => root.unmount());
    window.close();
  }
});

it('mounts the WebView after a short wait when no layout with a width comes, so a tap still edits', async () => {
  jest.useFakeTimers();
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const host = window.document.createElement('div');
  const root = createRoot(host);
  const press = jest.fn();
  try {
    await act(async () => root.render(<DescriptionEditor docKey="A" markdown="**Plan**" onPress={press} testID="doc" />));
    await laidOut(0);
    await act(async () => jest.advanceTimersByTime(499));
    expect(mockDom).toBeUndefined();
    await act(async () => jest.advanceTimersByTime(1));
    expect(dom()).toMatchObject({ docKey: 'A', markdown: '**Plan**' });
    await act(async () => dom().onReady('A'));
    await act(async () => dom().onPressText());
    expect(press).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    window.close();
    jest.useRealTimers();
  }
});
