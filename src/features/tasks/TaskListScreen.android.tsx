import type { LocalMeta } from '../../data/local';
import { NotYetScreen } from '../../ui/components/NotYet';
import type { Draft } from '../home/useHome';
import type { AccountSource, ListSource } from '../sources';

/** Stands in until the list screen has its Android view; the props are iOS's. */
export function TaskListScreen({ title }: {
  source: ListSource;
  account: AccountSource;
  meta: LocalMeta;
  sync?: () => Promise<void>;
  saveList: (draft: Draft) => Promise<void>;
  title: string;
  color?: string;
  deleteList?: () => Promise<string | undefined>;
  onDeleted?: () => void;
}) {
  return <NotYetScreen title={title} />;
}
