import { AppState } from 'react-native';

/**
 * Calls `listener` each time the app comes back to the foreground from the background (the sync
 * scheduler's `foreground`). A brief `inactive` state (Control Center, an incoming call) is no
 * return. Returns the undo.
 */
export function onForeground(listener: () => void): () => void {
  let away = false;
  const subscription = AppState.addEventListener('change', (state) => {
    if (state === 'background') away = true;
    else if (state === 'active' && away) {
      away = false;
      listener();
    }
  });
  return () => subscription.remove();
}
