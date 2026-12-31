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
jest.mock('../../../../../modules/native-drag');

it('shows the draft, and a new key starts over from its text', () => {
  const { window } = new JSDOM();
  Object.assign(globalThis, { document: window.document });
  const root = createRoot(window.document.createElement('div'));
  act(() => root.render(<MarkdownDescriptionField docKey="a" markdown="base" draft="edit" />));
  expect(mockTextField.mock.calls.at(-1)![0].text).toBe('edit');
  act(() => root.render(<MarkdownDescriptionField docKey="b" markdown="other" />));
  expect(mockTextField.mock.calls.at(-1)![0].text).toBe('other');
  act(() => root.unmount());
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
  expect(field.modifiers).toContainEqual({ endEditingOnTapOutside: true });
  field.onTextChange('line\r\n  ');
  expect(change).toHaveBeenCalledWith('line\r\n  ');
  act(() => root.unmount());
});
