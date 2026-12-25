import type { TaskList } from '../../model';
import { useNoticeQueue } from '../../ui/components/useNoticeQueue';
import type { AccountSource } from '../sources';

// List sources get ids: a list source replaced under the same id starts its notice ids over, so
// the id and notice id alone are ambiguous (FX6 I3).
const instances = new WeakMap<object, number>();
let instanceSeq = 0;
function instanceOf(source: object) {
  let id = instances.get(source);
  if (id === undefined) instances.set(source, (id = ++instanceSeq));
  return id;
}

/**
 * The next one-off notice: this screen's own messages, then each list's queued notice; none while
 * the details sheet is open.
 */
export function useSmartNotices(
  local: readonly { id: number; message: string }[],
  clearLocal: (id: number) => void,
  account: AccountSource,
  lists: readonly TaskList[],
  paused: boolean,
) {
  return useNoticeQueue([
    { key: 'local', notice: local[0], acknowledge: clearLocal },
    ...lists.map(({ id: listId }) => {
      const source = account.listSource(listId);
      const { notice, noticeId } = source.getSnapshot();
      return {
        key: 'list:' + listId + ':' + instanceOf(source),
        notice: notice !== undefined && noticeId !== undefined ? { id: noticeId, message: notice } : undefined,
        // Only the source that raised the notice; a replacement's notices stay unseen.
        acknowledge: (id: number) => source.clearNotice(id),
      };
    }),
  ], { paused });
}
