import { useState, type ReactNode } from 'react';

import { RefreshBox } from '../../../modules/forgor-compose';
import { useColors } from '../theme';

/** Material leaves its indicator hanging if a refresh is over before it has settled. */
const SHORTEST_MS = 600;

/** Pull to refresh around a screen's `ReorderableList`; the indicator shows until `onRefresh` is done. */
export function Refreshable({ onRefresh, children }: { onRefresh(): Promise<unknown>; children: ReactNode }) {
  const [refreshing, setRefreshing] = useState(false);
  const { primary, surfaceContainerHigh } = useColors();
  const refresh = () => {
    setRefreshing(true);
    const shown = new Promise(resolve => setTimeout(resolve, SHORTEST_MS));
    void Promise.allSettled([onRefresh(), shown]).then(() => setRefreshing(false));
  };
  return (
    <RefreshBox isRefreshing={refreshing} onRefresh={refresh} color={primary} containerColor={surfaceContainerHigh}>
      {children}
    </RefreshBox>
  );
}
