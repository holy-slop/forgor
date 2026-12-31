import { act } from 'react';
import { createRoot } from 'test-renderer';

import { DescriptionEditor } from '../DescriptionEditor';
import type { DescriptionEditorDomProps } from '../DescriptionEditorDom';

jest.mock('../../../../../modules/forgor-compose');
jest.mock('@expo/ui/jetpack-compose', () => ({
  RNHostView: 'RNHostView',
  useMaterialColors: () => ({ onSurfaceVariant: '#444444' }),
}));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 360, height: 800, scale: 2, fontScale: 1.5 }),
}));
const mockOpen = jest.fn(async (_href: string) => {});
jest.mock('../links', () => ({ openLinkNatively: (href: string) => mockOpen(href) }));
let mockDom: DescriptionEditorDomProps | undefined;
jest.mock('../DescriptionEditorDom', () => ({
  __esModule: true,
  default: (props: DescriptionEditorDomProps) => { mockDom = props; return null; },
}));
const dom = () => mockDom!;

it('shows the text until the WebView is ready, then passes on its links, taps and height', async () => {
  const root = createRoot();
  const press = jest.fn();
  await act(async () => root.render(<DescriptionEditor docKey="A" markdown="**Plan**" onPress={press} testID="doc" />));
  const find = (type: string) => root.container.queryAll(node => node.type === type);
  expect(find('Text')).toHaveLength(1);
  const [host] = find('RNHostView');
  expect(host.props.matchContents).toEqual({ vertical: true });
  const [view] = root.container.queryAll(node => node.props.testID === 'doc');
  await act(async () => view.props.onLayout({ nativeEvent: { layout: { width: 320, height: 44 } } }));

  // Android's WebView enlarges its text by itself, but not what is sized in `em`: the page does that.
  expect(dom()).toMatchObject({ docKey: 'A', markdown: '**Plan**', textZoom: 1.5 });
  await act(async () => dom().onReady('A'));
  expect(find('Text')).toHaveLength(0);
  await act(async () => dom().onContentHeight(120));
  // `nestedScrollEnabled`: it would keep every touch, and a finger on the text couldn't scroll the sheet.
  expect(dom().dom).toMatchObject({ style: { height: 120 }, scrollEnabled: false, nestedScrollEnabled: false });
  await act(async () => dom().onOpenLink('https://example.com'));
  expect(mockOpen).toHaveBeenCalledWith('https://example.com');
  expect(press).not.toHaveBeenCalled();
  await act(async () => dom().onPressText());
  expect(press).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

it('shows the whole text, in its lines, when no WebView comes', async () => {
  jest.useFakeTimers();
  try {
    const root = createRoot();
    const press = jest.fn();
    const markdown = '## Goal\n\n' + '- One more point of a long list\n'.repeat(30) + '\nThe **end**';
    await act(async () => root.render(<DescriptionEditor docKey="A" markdown={markdown} testID="doc" onPress={press} />));
    const text = () => String(root.container.queryAll(node => node.type === 'Text')[0]?.children[0] ?? '');
    expect(text()).toMatch(/^Goal One more .*…$/);
    await act(async () => jest.advanceTimersByTime(4000));
    expect(text()).toMatch(/^Goal\n+One more point of a long list\n[^]*The end$/);
    // Without a WebView nobody else would pass the tap on.
    const [shown] = root.container.queryAll(node => node.type === 'Text');
    expect(shown.props.pointerEvents).not.toBe('none');
    await act(async () => (shown.props.onClick ?? shown.props.onPress)({ nativeEvent: {} }));
    expect(press).toHaveBeenCalledTimes(1);
    // Nor will one come for the next text, after an edit.
    await act(async () => root.render(<DescriptionEditor docKey="B" markdown={markdown} testID="doc" onPress={press} />));
    expect(text()).toMatch(/The end$/);
    // A slow one may still come. Then the next is worth waiting for again.
    await act(async () => jest.advanceTimersByTime(500));
    await act(async () => dom().onReady('B'));
    expect(text()).toBe('');
    await act(async () => root.render(<DescriptionEditor docKey="C" markdown={markdown} testID="doc" />));
    expect(text()).toMatch(/…$/);
    await act(async () => root.render(<DescriptionEditor docKey="D" markdown="![](a.png)" testID="doc" />));
    await act(async () => jest.advanceTimersByTime(4000));
    expect(text()).toBe('![](a.png)');
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
});
