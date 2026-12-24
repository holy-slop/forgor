import type { AccountSnapshot, AccountStore } from '../../data/accountStore';
import { useNoticeQueue } from '../../ui/components/useNoticeQueue';

// Controller instances get ids: a list that leaves and returns under the same URL has a new
// controller whose notice ids start over, so the URL and notice id alone are ambiguous (FX6 I3).
const instances = new WeakMap<object, number>();
let instanceSeq = 0;
function instanceOf(controller: object) {
  let id = instances.get(controller);
  if (id === undefined) instances.set(controller, (id = ++instanceSeq));
  return id;
}

/**
 * The next one-off notice: this screen's own messages, then each list's queued notice, then the
 * account's (move) notice; none while the details sheet is open.
 */
export function useSmartNotices(
  local: readonly { id: number; message: string }[],
  clearLocal: (id: number) => void,
  store: AccountStore,
  account: AccountSnapshot,
  paused: boolean,
) {
  return useNoticeQueue([
    { key: 'local', notice: local[0], acknowledge: clearLocal },
    ...account.lists.map(({ url }) => {
      const controller = store.controllerFor(url);
      const { notice, noticeId } = controller.getSnapshot();
      return {
        key: 'list:' + url + ':' + instanceOf(controller),
        notice: notice !== undefined && noticeId !== undefined ? { id: noticeId, message: notice } : undefined,
        // Only the controller that raised the notice; a replacement's notices stay unseen.
        acknowledge: (id: number) => {
          if (store.isBrowseable(url)) controller.clearNotice(id);
        },
      };
    }),
    {
      key: 'account',
      notice: account.notice !== undefined && account.noticeId !== undefined
        ? { id: account.noticeId, message: account.notice } : undefined,
      acknowledge: (id: number) => store.clearNotice(id),
    },
  ], { paused });
}
