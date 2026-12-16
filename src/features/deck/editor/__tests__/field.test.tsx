import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { MarkdownDescriptionField } from '../MarkdownDescriptionField';

jest.mock('@expo/ui/swift-ui', () => ({ TextField: () => null, useNativeState: String }));
jest.mock('@expo/ui/swift-ui/modifiers', () => ({
  accessibilityLabel: jest.fn(), font: jest.fn(), autocorrectionDisabled: jest.fn(), textInputAutocapitalization: jest.fn(),
}));

it('publishes restored dirty state on mount and clean state for a new key', () => {
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const root = createRoot(window.document.createElement('div'));
  const dirty = jest.fn();
  act(() => root.render(<MarkdownDescriptionField docKey="a" markdown="base" draft="edit" onDirtyChange={dirty} />));
  act(() => root.render(<MarkdownDescriptionField docKey="b" markdown="base" onDirtyChange={dirty} />));
  act(() => root.unmount());
  expect(dirty.mock.calls).toEqual([[true], [false]]);
});
