import { act } from 'react';
import { createRoot } from 'test-renderer';
import type { AccountSource } from '../../sources';
import type { NoticeQueue } from '../../../ui/components/useNoticeQueue';
import { useSmartNotices } from '../useSmartNotices';

function controller(notice?: string, noticeId?: number) {
  return { getSnapshot: () => ({ notice, noticeId }), clearNotice: jest.fn() };
}

test('a replaced list source under the same id keeps its notice when the old id is acknowledged', async () => {
  const id = 'list';
  const oldOne = controller('old', 1);
  const next = controller('new', 1);
  let current = oldOne;
  const account = { listSource: () => current } as unknown as AccountSource;
  const lists = [{ id, name: 'List', color: '#007AFF', order: 0, readOnly: false }];
  let queue!: NoticeQueue;
  function Probe() {
    queue = useSmartNotices([], jest.fn(), account, lists, false);
    return null;
  }
  const root = createRoot();
  await act(async () => root.render(<Probe />));
  expect(queue.message).toBe('old');
  const oldKey = queue.eventKey;
  current = next;
  await act(async () => root.render(<Probe />));
  expect(queue.message).toBe('new');
  expect(queue.eventKey).not.toBe(oldKey);
  // The alert still showing the old event is acknowledged: nothing of the new source clears.
  queue.onDismiss(oldKey);
  expect(next.clearNotice).not.toHaveBeenCalled();
  expect(oldOne.clearNotice).not.toHaveBeenCalled();
  queue.onDismiss(queue.eventKey);
  expect(next.clearNotice).toHaveBeenCalledWith(1);
  await act(async () => root.unmount());
});
