import type { BoardSession } from '../../data/store/boardSession';
import type { DueCard } from '../../data/store/selectors';
import { NotYetScreen } from '../../ui/components/NotYet';
import type { HomeServices } from '../home/useHome';

/** Stands in until the smart results have their Android view; the props are iOS's. */
export function SmartScreen({ services, route }: {
  services: HomeServices;
  route: string;
  active: boolean;
  close: () => void;
  card: (item: DueCard, done: boolean) => void | Promise<void>;
  deck?: { session: (boardId: string) => BoardSession; open: (boardId: string, cardId: string) => void };
}) {
  const name = route.slice(route.indexOf(':') + 1);
  const title = route.startsWith('custom:') ? services.meta.smartLists()?.find(list => list.id === name)?.name : name;
  return <NotYetScreen title={title ?? 'Smart List'} />;
}
