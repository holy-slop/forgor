import { useEffect, useReducer } from 'react';

import type { DemoFaults } from '../../data/demo';

export interface DemoMenuProps {
  faults: DemoFaults;
  onChange: () => void;
}

export function useDemoMenu({ faults, onChange }: DemoMenuProps) {
  // The faults hold the switch and the hidden lists: the menu redraws on any change to them.
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => faults.subscribe(redraw), [faults]);
  const changed = () => {
    redraw();
    onChange();
  };
  const online = faults.online;
  const network = online ? 'Go Offline' : 'Go Online';
  const hideable = faults.lists();
  return { online, network, hideable, changed };
}
