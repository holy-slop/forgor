import { act } from 'react';
import { createRoot } from 'test-renderer';

import { CardDescription } from '../CardDescription';

const mockActions = new Map<string, () => void>();
const mockDecision = jest.fn();
const mockMode = jest.fn();
const mockFields = jest.fn();
let mockDirty: (dirty: boolean) => void;

jest.mock('../../../ui/theme', () => ({ rowChrome: () => [] }));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, { get: () => jest.fn() }));
jest.mock('@expo/ui/swift-ui', () => {
  const passthrough = ({ children }: { children: React.ReactNode }) => children;
  return {
    Button: ({ testID, onPress }: { testID: string; onPress: () => void }) => {
      mockActions.set(testID, onPress);
      return null;
    },
    Alert: Object.assign(({ isPresented, children }: { isPresented: boolean; children: React.ReactNode }) =>
      isPresented ? children : null, { Trigger: passthrough, Actions: passthrough }),
    Toolbar: Object.assign(passthrough, { Content: passthrough }),
    BottomSheet: passthrough, NavigationStack: passthrough, ToolbarItem: passthrough,
    ScrollView: passthrough, HStack: passthrough, Text: passthrough, Spacer: () => null,
    VStack: passthrough, ZStack: passthrough,
  };
});
jest.mock('../editor', () => {
  const field = (mode: string) => (props: {
    ref?: React.Ref<unknown>; onDirtyChange: typeof mockDirty; markdown: string;
  }) => {
    const { useImperativeHandle } = jest.requireActual('react');
    useImperativeHandle(props.ref, () => ({ decideSave: mockDecision }));
    mockFields(mode, props.markdown);
    mockDirty = props.onDirtyChange;
    return null;
  };
  return {
    chooseEditorMode: (value: string) => mockMode(value),
    DescriptionEditor: field('rich'), MarkdownDescriptionField: field('markdown'),
  };
});

async function press(id: string) {
  await act(async () => mockActions.get(id)!());
}

beforeEach(() => {
  mockActions.clear();
  mockFields.mockClear();
  mockMode.mockReturnValue('rich');
});

test('Cancel checks even before dirty arrives, Save retries unavailable flush with the same baseline', async () => {
  const root = createRoot();
  const save = jest.fn();
  const show = (markdown: string) => act(async () => {
    root.render(<CardDescription docKey="1:2" markdown={markdown} save={save} />);
  });
  await show('original');
  await press('edit-description');
  mockDecision.mockResolvedValueOnce({ write: true, reason: 'edited', markdown: 'pending' });
  await press('cancel-description');
  await press('keep-description');
  await act(async () => mockDirty(true));
  await show('new server text');
  mockDecision.mockResolvedValueOnce({ write: false, reason: 'not-loaded' });
  await press('save-description');
  expect(save).not.toHaveBeenCalled();
  expect(mockFields).toHaveBeenLastCalledWith('rich', 'original');
  mockDecision.mockResolvedValueOnce({ write: true, reason: 'edited', markdown: 'confirmed' });
  await press('save-description');
  expect(save.mock.calls).toEqual([['confirmed']]);
  await act(async () => root.unmount());
});

test.each(['edit-description', 'edit-markdown'])('%s can use plain text and leave untouched source alone', async id => {
  mockMode.mockReturnValue(id === 'edit-description' ? 'markdown' : 'rich');
  const root = createRoot();
  const save = jest.fn();
  await act(async () => root.render(<CardDescription docKey="1:2" markdown="source" save={save} />));
  await press(id);
  expect(mockFields).toHaveBeenLastCalledWith('markdown', 'source');
  mockDecision.mockReturnValueOnce({ write: false, reason: 'untouched' });
  await press('cancel-description');
  expect(mockActions.has('discard-description')).toBe(false);
  expect(save).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
