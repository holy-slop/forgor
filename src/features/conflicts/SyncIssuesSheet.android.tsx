import type { StorageIssues } from '../../data/store/localStore';
import type { ConflictCenter } from '../../data/sync/conflicts';
import { NotYetSheet } from '../../ui/components/NotYet';

/** Stands in until Sync Issues has its Android view; the props are iOS's. */
export function SyncIssuesSheet({ isPresented, onClose }: {
  center: Pick<ConflictCenter, 'subscribe' | 'getSnapshot' | 'resolve'>;
  storage?: StorageIssues;
  isPresented: boolean;
  onClose(): void;
  taskTitle?: (listId: string, uid: string) => string | undefined;
}) {
  return <NotYetSheet title="Sync Issues" isPresented={isPresented} onClose={onClose} />;
}
