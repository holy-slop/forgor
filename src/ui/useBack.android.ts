import { useEffect, useLayoutEffect, useRef } from 'react';
import { BackHandler } from 'react-native';

import { useSheetBack } from '../../modules/forgor-compose';

/**
 * Android's Back while `enabled`. The last one enabled wins, so whatever opens later closes first. In a
 * `Sheet` it is Back within that sheet. An open menu, dialog or swipe row gets Back before any of these.
 *
 * Effects of children run before their parents', so a parent that is to come after its children has to
 * call this in a component of its own, placed before them.
 */
export function useBack(enabled: boolean, onBack: () => void): void {
  const inSheet = useSheetBack(enabled, onBack);
  const latest = useRef(onBack);
  useLayoutEffect(() => { latest.current = onBack; });
  useEffect(() => {
    if (!enabled || inSheet) return;
    const { remove } = BackHandler.addEventListener('hardwareBackPress', () => {
      latest.current();
      return true;
    });
    return remove;
  }, [enabled, inSheet]);
}
