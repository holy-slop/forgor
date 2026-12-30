import { useEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';

import type { ReorderableListHandle } from '../../../../modules/forgor-compose';

/** The keyboard takes about this long to slide in, and the list gets lower with it. */
const KEYBOARD_MS = 350;

/** How soon after a key the list looks. Long enough to have drawn a new line or a date suggestion. */
const TYPED_MS = 100;

/**
 * Keeps the whole edited row in view, with its notes and date, when editing starts, when the keyboard is
 * up and while typing (`onType`): by itself the list follows only the caret, and not from far away.
 * Once the user has scrolled (`onUserScroll`), the list stays there until they type or edit another row.
 */
export function useRevealed(key: string | undefined) {
  const list = useRef<ReorderableListHandle>(null);
  const typed = useRef<() => void>(undefined);
  const [onType] = useState(() => () => typed.current?.());
  const isScrolled = useRef(false);
  const [onUserScroll] = useState(() => () => { isScrolled.current = true; });
  useEffect(() => {
    if (key === undefined) return;
    isScrolled.current = false;
    const reveal = () => { if (!isScrolled.current) void list.current?.scrollToKey(key); };
    let looking: ReturnType<typeof setTimeout> | undefined;
    typed.current = () => {
      isScrolled.current = false;
      looking ??= setTimeout(() => {
        looking = undefined;
        reveal();
      }, TYPED_MS);
    };
    reveal();
    let timer = setTimeout(reveal, KEYBOARD_MS);
    const shown = Keyboard.addListener('keyboardDidShow', () => {
      clearTimeout(timer);
      timer = setTimeout(reveal, KEYBOARD_MS);
    });
    return () => {
      clearTimeout(timer);
      clearTimeout(looking);
      typed.current = undefined;
      shown.remove();
    };
  }, [key]);
  return { list, onType, onUserScroll };
}
