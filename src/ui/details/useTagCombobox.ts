import { useState } from 'react';

import { addTag, findTag } from '../../model';

export interface TagComboboxProps {
  applied: string[];
  /** The tags as of the last event, when that is newer than what is drawn (Android). */
  current?: () => string[];
  onChange: (tags: string[]) => void;
  options: (typed: string) => string[];
  color: (tag: string) => string;
  placeholder: string;
  onCreate?: (name: string) => void;
  /** Every existing tag, so Return finds one beyond the few `options` shown. */
  known?: readonly string[];
  testID: string;
}

/** What the add field does; `field` is the system's own text field. */
export function useTagCombobox(
  { applied, current = () => applied, onChange, options, onCreate, known = [] }: Pick<TagComboboxProps, 'applied' | 'current' | 'onChange' | 'options' | 'onCreate' | 'known'>,
  field: { clear(): void; blur(): void },
) {
  const [typed, setTyped] = useState('');
  const [focused, setFocused] = useState(false);
  const shown = focused ? options(typed) : [];

  // An option row: the field still holds what was typed, so clear it natively too.
  const apply = (tag: string) => {
    onChange(addTag(current(), tag, true));
    setTyped('');
    field.clear();
  };
  // Return: the field is already empty. A native `clear()` here would land a round
  // trip later and could wipe the first letter of the next tag, so only the JS state is reset.
  const submit = (input: string) => {
    setTyped('');
    const name = input.trim();
    if (!name) {
      field.blur();
      return;
    }
    const applied = current();
    const existing = findTag([...applied, ...known, ...options(name)], name);
    if (existing && applied.includes(existing)) return;
    if (existing) return onChange(addTag(applied, existing, true));
    if (onCreate) onCreate(name);
    else onChange(addTag(applied, name));
  };
  return { shown, setTyped, setFocused, apply, submit };
}
