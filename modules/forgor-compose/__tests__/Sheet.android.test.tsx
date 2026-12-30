import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';

import { Sheet, useSheetBack, useSheetGuard, type SheetProps } from '../index';

const mockHide = jest.fn();
jest.mock('expo', () => {
  const { createElement, useImperativeHandle } = jest.requireActual('react');
  return {
    ...jest.requireActual('expo'),
    requireNativeView: (_module: string, view: string) => view !== 'SheetView' ? view : function NativeSheet({ ref, ...props }: any) {
      useImperativeHandle(ref, () => ({ hide: mockHide }));
      return createElement('SheetView', props);
    },
  };
});

beforeEach(() => mockHide.mockReset().mockResolvedValue(undefined));

function Content({ name = 'content', guard, back }: { name?: string; guard?: () => void; back?: () => void }) {
  useSheetGuard(guard !== undefined, guard ?? (() => {}));
  useSheetBack(back !== undefined, back ?? (() => {}));
  return createElement('Content', { name });
}

async function open(first: Partial<SheetProps> = {}) {
  const root = createRoot();
  let props: SheetProps = { isPresented: true, onClose: jest.fn(), onDismiss: jest.fn(), children: <Content />, ...first };
  const update = (next: Partial<SheetProps>) => act(async () => {
    props = { ...props, ...next };
    root.render(<Sheet {...props} />);
  });
  await update({});
  const all = (type: string) => root.container.queryAll(i => i.type === type);
  return { update, props: () => props, sheet: () => all('SheetView')[0]?.props, content: () => all('Content')[0]?.props };
}

test('a closed sheet is not there', async () => {
  expect((await open({ isPresented: false })).sheet()).toBeUndefined();
});

test('the user closes it: the app is told once, and it is gone', async () => {
  const { sheet, props, update } = await open();
  const onClose = jest.fn(() => { void update({ isPresented: false }); });
  await update({ onClose });
  await act(async () => sheet().onHidden());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(props().onDismiss).toHaveBeenCalledTimes(1);
  expect(mockHide).not.toHaveBeenCalled();
  expect(sheet()).toBeUndefined();
});

test('the app closes it: it slides out with its last content, then goes', async () => {
  let hidden = () => {};
  mockHide.mockReturnValue(new Promise<void>(resolve => { hidden = resolve; }));
  const { sheet, content, props, update } = await open({ children: <Content name="draft" /> });
  await update({ isPresented: false, children: null });
  expect(mockHide).toHaveBeenCalledTimes(1);
  expect(content().name).toBe('draft');
  expect(props().onDismiss).not.toHaveBeenCalled();
  await act(async () => hidden());
  expect(sheet()).toBeUndefined();
  expect(props().onDismiss).toHaveBeenCalledTimes(1);
  expect(props().onClose).not.toHaveBeenCalled();
});

test('closed by the user and the app at once, it goes once', async () => {
  let hidden = () => {};
  mockHide.mockReturnValue(new Promise<void>(resolve => { hidden = resolve; }));
  const { sheet, props, update } = await open();
  const { onHidden } = sheet();
  await update({ isPresented: false });
  await act(async () => { onHidden(); hidden(); });
  expect(props().onDismiss).toHaveBeenCalledTimes(1);
});

test('opened again while it still slides out, it is a new one with the new content', async () => {
  let hidden = () => {};
  mockHide.mockReturnValue(new Promise<void>(resolve => { hidden = resolve; }));
  const { sheet, content, update } = await open({ children: <Content name="first" /> });
  await update({ isPresented: false });
  await update({ isPresented: true, children: <Content name="second" /> });
  expect(content().name).toBe('second');
  await act(async () => hidden());
  expect(sheet()).toBeDefined();
});

test('an app that keeps it presented gets it back', async () => {
  const { sheet } = await open();
  await act(async () => sheet().onHidden());
  expect(sheet()).toBeDefined();
});

test('while content guards it, an attempt to close asks, and so does Back', async () => {
  const guard = jest.fn();
  const { sheet, props, update } = await open({ children: <Content guard={guard} /> });
  expect(sheet()).toMatchObject({ blocked: true, handlesBack: false });
  await act(async () => sheet().onBlocked());
  await act(async () => sheet().onBack());
  expect(guard).toHaveBeenCalledTimes(2);
  expect(props().onClose).not.toHaveBeenCalled();
  await update({ children: <Content /> });
  expect(sheet().blocked).toBe(false);
});

test('Back within the sheet goes to the last handler, before the guard', async () => {
  const guard = jest.fn();
  const [first, last] = [jest.fn(), jest.fn()];
  const { sheet, update } = await open({ children: <><Content guard={guard} back={first} /><Content back={last} /></> });
  expect(sheet().handlesBack).toBe(true);
  await act(async () => sheet().onBack());
  expect(last).toHaveBeenCalledTimes(1);
  await update({ children: <><Content guard={guard} back={first} /><Content /></> });
  await act(async () => sheet().onBack());
  expect(first).toHaveBeenCalledTimes(1);
  expect(guard).not.toHaveBeenCalled();
});
