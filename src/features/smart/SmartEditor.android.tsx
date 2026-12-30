import type { SmartListDefinition } from '../../data/local';
import { NotYetPage } from '../../ui/components/NotYet';
import type { HomeServices } from '../home/useHome';

/** Stands in until the smart list editor has its Android view; the props are iOS's. */
export function SmartEditor({ item, close }: {
  services: HomeServices;
  item?: SmartListDefinition;
  close: () => void;
  saved: (s: SmartListDefinition) => void;
}) {
  return <NotYetPage title={item ? 'Smart List Settings' : 'New Smart List'} onClose={close} />;
}
