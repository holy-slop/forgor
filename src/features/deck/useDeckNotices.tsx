import type { BoardSession } from '../../data/store/boardSession';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { useNoticeQueue } from './deckNotices';

/** The board's notices (the session's, e.g. "This board is read-only.", and the screen's own) as one alert queue. */
export function useDeckNotices(session: BoardSession) {
  const { event, notify, dismiss } = useNoticeQueue(session);
  const alert = <NoticeAlert title="Board" eventKey={event?.key} message={event?.message} onDismiss={dismiss} />;
  return { alert, notify };
}
