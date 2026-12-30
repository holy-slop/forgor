import { createContext, useContext } from 'react';

/** Closes the open screen, as Back does when nothing else wants it. `Root` provides it. */
export const NavigationContext = createContext<() => void>(() => {});

/** For a screen's back arrow: `<Screen onBack={useGoBack()} …>`. */
export function useGoBack(): () => void {
  return useContext(NavigationContext);
}
