import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { DescriptionEditor } from '../DescriptionEditor';
import type { DescriptionEditorDomProps } from '../DescriptionEditorDom';

jest.mock('@expo/ui/swift-ui', () => ({ RNHostView: ({ children }: React.PropsWithChildren) => children }));
let mockPressText: (() => void) | undefined;
jest.mock('react-native', () => ({
  PlatformColor: String, StyleSheet: { create: Object },
  Text: ({ children, onPress }: React.PropsWithChildren<{ onPress?: () => void }>) => {
    mockPressText = onPress;
    return <span>{children}</span>;
  },
  View: ({ children }: React.PropsWithChildren) => children,
}));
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
});
/** The WebView's props (it has rendered). */
const dom = () => mockDom!;

it('shows the raw Markdown until the WebView is ready, and again while it reloads', async () => {
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const host = window.document.createElement('div');
  const root = createRoot(host);
  const press = jest.fn();
  try {
    const markdown = '# Plan\n\n- [ ] **ship**\n- ' + 'long '.repeat(100);
    await act(async () => root.render(<DescriptionEditor docKey="A" markdown={markdown} onPress={press} testID="doc" />));
    expect(host.querySelector('span')?.textContent).toBe(markdown);
    expect(dom()).toMatchObject({ docKey: 'A', markdown });
    // A tap edits without waiting for the WebView.
    await act(async () => mockPressText!());
    expect(press).toHaveBeenCalledTimes(1);
    press.mockClear();
    // A stale key changes nothing; the current one swaps the raw text for the WebView.
    await act(async () => dom().onReady('old'));
    expect(host.querySelector('span')).not.toBeNull();
    await act(async () => dom().onReady('A'));
    expect(host.querySelector('span')).toBeNull();
    // Expo reloads a WebView whose content process died: the raw text covers the reload.
    await act(async () => dom().onLoading('A'));
    expect(host.querySelector('span')).not.toBeNull();
    await act(async () => dom().onReady('A'));
    expect(host.querySelector('span')).toBeNull();
    // Taps: a link opens natively, anything else is `onPress`.
    await act(async () => dom().onOpenLink('https://example.com'));
    expect(mockOpen).toHaveBeenCalledWith('https://example.com');
    await act(async () => dom().onPressText());
    expect(press).toHaveBeenCalledTimes(1);
    // A new document starts over with the raw text.
    await act(async () => root.render(<DescriptionEditor docKey="B" markdown="Next" onPress={press} testID="doc" />));
    expect(host.querySelector('span')?.textContent).toBe('Next');
  } finally {
    act(() => root.unmount());
    window.close();
  }
});

it('renders the WebView again only when what it shows changes', async () => {
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const host = window.document.createElement('div');
  const root = createRoot(host);
  try {
    const render = (onPress: () => void) => act(async () => root.render(
      <DescriptionEditor docKey="A" markdown="**Plan**" onPress={onPress} testID="doc" />));
    await render(() => {});
    // Every render of the WebView sends its props again: a parent's render with a new `onPress`
    // (the card sheet renders on each keystroke elsewhere) doesn't render it.
    const renders = mockDomRenders;
    const press = jest.fn();
    await render(press);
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
