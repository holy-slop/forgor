import { JSDOM } from 'jsdom';
import { act, createRef, type RefObject, useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';

import { DescriptionEditor, type DescriptionEditorRef } from '../DescriptionEditor';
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
jest.mock('../links', () => ({}));
jest.mock('../DescriptionEditorDom', () => ({
  __esModule: true,
  default: (props: DescriptionEditorDomProps) => <MockBridge {...props} />,
}));

let edit: (text: string) => Promise<void>;
let early: boolean;

// Expo 58's webview-wrapper installs a proxy only on an empty object ref.
// Unmount detaches its WebView but leaves the proxy on the ref.
function installProxy(ref: DescriptionEditorDomProps['ref'], flush: (id: number) => void) {
  const target = ref as RefObject<{ flush(id: number): void } | null>;
  target.current ??= { flush };
}

function MockBridge(props: DescriptionEditorDomProps) {
  const initial = useRef(props);
  useLayoutEffect(() => {
    const { docKey, markdown, ref, onRequestDraft, onReady, onChange } = initial.current;
    let live = true;
    let sequence = 0;
    let text = markdown;
    let loadId: number | undefined;
    const send = async (requestId: number | null) => {
      if (live && loadId !== undefined) {
        await onChange({ docKey, markdown: text, loadId, sequence: ++sequence, requestId });
      }
    };
    installProxy(ref, (id) => void send(id));
    edit = async (next) => {
      if (loadId === undefined) throw new Error('Editing disabled');
      text = next;
      await send(null);
    };
    async function load() {
      if (!early) await Promise.resolve();
      const restore = await onRequestDraft(docKey);
      if (!live || !restore) return;
      text = restore.draft ?? markdown;
      if (await onReady({ docKey, loadId: restore.loadId, baseline: markdown, markdown: text })) {
        loadId = restore.loadId;
      }
    }
    void load();
    return () => { live = false; };
  }, []);
  return null;
}

it.each([false, true])('opens B for editing and Save after a key bump (saved A = %s)', async (saved) => {
  // Exercise both an immediate mount request and a later bridge round trip.
  early = !saved;
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const host = window.document.createElement('div');
  const root = createRoot(host);
  const ref = createRef<DescriptionEditorRef>();
  const dirty = jest.fn();
  const open = (docKey: string, markdown: string) => act(async () => {
    root.render(<DescriptionEditor ref={ref} docKey={docKey} markdown={markdown} layout="fullscreen"
      onDirtyChange={dirty} />);
  });
  const save = () => ref.current!.decideSave();
  try {
    mockPreview.mockClear();
    await open('A', 'original');
    expect(mockPreview).toHaveBeenCalledWith(expect.objectContaining({
      dynamicTypeRamp: 'body',
      style: expect.arrayContaining([expect.objectContaining({ fontSize: 17, lineHeight: 22 })]),
    }));
    expect(host.querySelector('span')).toBeNull();
    const next = saved ? 'saved' : 'original';
    if (saved) {
      await edit(next);
      expect(await save()).toEqual({ write: true, reason: 'edited', markdown: next });
    }
    await open('B', next);
    expect(await save()).toEqual({ write: false, reason: 'untouched', markdown: next });
    expect(host.querySelector('span')).toBeNull();
    if (saved) expect(dirty).toHaveBeenLastCalledWith(false);
    await edit('new edit');
    expect(dirty).toHaveBeenLastCalledWith(true);
    expect(await save()).toEqual({ write: true, reason: 'edited', markdown: 'new edit' });
  } finally {
    act(() => root.unmount());
    window.close();
  }
});
