import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { MarkdownDescriptionField } from '../MarkdownDescriptionField';

const mockTextField = jest.fn();
jest.mock('@expo/ui/swift-ui', () => ({
  TextField: (props: object) => { mockTextField(props); return null; }, useNativeState: String,
}));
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

it('reports every change as typed, and focus, without a submit', () => {
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const root = createRoot(window.document.createElement('div'));
  const change = jest.fn();
  const focus = jest.fn();
  act(() => root.render(<MarkdownDescriptionField docKey="a" markdown="base" onChange={change} onFocusChange={focus} />));
  const field = mockTextField.mock.calls.at(-1)![0];
  expect(field).toMatchObject({ axis: 'vertical', onFocusChange: focus });
  expect(field.onSubmit).toBeUndefined();
  field.onTextChange('line\r\n  ');
  expect(change).toHaveBeenCalledWith('line\r\n  ');
  act(() => root.unmount());
});
