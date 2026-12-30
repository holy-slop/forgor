import { useState } from 'react';

import { Sheet } from '../../../modules/forgor-compose';
import { NotYetPage } from '../../ui/components/NotYet';
import { useEditingActivity } from '../../ui/editingActivity';
import { useColors } from '../../ui/theme';
import type { ListPanelProps } from './panelProps';

const TITLES = { info: 'List Settings', clear: 'Clear Completed', move: 'Move to List', date: 'Date', tag: 'Add Tags', delete: 'Delete' } as const;

/** Stands in until the list's sheets have their Android view; the props are iOS's. */
export function ListPanel({ panel, onClose }: ListPanelProps) {
  const [presented, setPresented] = useState(true);
  const { surfaceContainer } = useColors();
  useEditingActivity(presented);
  const close = () => setPresented(false);
  return (
    <Sheet isPresented={presented} onClose={close} onDismiss={() => onClose(false)} containerColor={surfaceContainer}>
      <NotYetPage title={TITLES[panel.kind]} onClose={close} />
    </Sheet>
  );
}
