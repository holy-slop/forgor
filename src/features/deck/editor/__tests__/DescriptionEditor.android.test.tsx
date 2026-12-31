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
