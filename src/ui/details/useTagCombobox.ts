import { useLayoutEffect, useRef, useState } from 'react';

import { addTag, findTag } from '../../model';

export interface TagComboboxProps {
  applied: string[];
  /** The tags as of the last event, when that is newer than what is drawn. */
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
  { applied, current, onChange, options, onCreate, known = [] }: Pick<TagComboboxProps, 'applied' | 'current' | 'onChange' | 'options' | 'onCreate' | 'known'>,
  field: { clear(): void; blur(): void },
) {
  // The next tag can come before the render that shows the last one.
  const latest = useRef(applied);
  useLayoutEffect(() => { latest.current = applied; });
  const now = current ?? (() => latest.current);
  const change = (tags: string[]) => {
    latest.current = tags;
    onChange(tags);
  };

  const [typed, setTyped] = useState('');
  const [focused, setFocused] = useState(false);
  const shown = focused ? options(typed) : [];

  // An option row: the field still holds what was typed, so clear it natively too.
  const apply = (tag: string) => {
    change(addTag(now(), tag, true));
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
    const applied = now();
    const existing = findTag([...applied, ...known, ...options(name)], name);
    if (existing && applied.includes(existing)) return;
    if (existing) return change(addTag(applied, existing, true));
    if (onCreate) onCreate(name);
    else change(addTag(applied, name));
  };
  const remove = (tag: string) => change(now().filter(t => t !== tag));
  return { shown, setTyped, setFocused, apply, submit, remove };
}
