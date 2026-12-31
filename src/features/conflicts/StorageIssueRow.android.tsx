import type { StorageIssue } from '../../data/store/localStore';
import { MenuItem } from '../../ui/components/Menu';
import { STORAGE_DETAIL, STORAGE_HEADER } from './conflictText';
import { IssueRow } from './IssueRow';

/** A storage issue in Sync Issues (see iOS's): a failed save has nothing to choose, the others Discard. */
export function StorageIssueRow({ issue, discard, onDiscard, error }: {
  issue: StorageIssue;
  /** Discard is chosen. */
  discard: boolean;
  /** Choosing Discard (not for a failed save). */
  onDiscard?: () => void;
  /** Why discarding failed last time. */
  error?: string;
}) {
  const { kind, message } = issue;
  return (
    <IssueRow status={discard ? 'Chosen' : onDiscard ? 'Needs a choice' : 'Waiting'} testID={'storage-issue-' + kind} title={message}
      subtitle={STORAGE_DETAIL[kind]} error={error} menu={onDiscard && kind !== 'saving' ? {
        testID: 'storage-option-' + kind, chosen: discard ? 'Discard' : undefined, header: STORAGE_HEADER[kind],
        items: (
          <MenuItem testID={`storage-option-${kind}-discard`} label="Discard" accessibilityLabel={'Discard for ' + message} role="destructive"
            selected={discard} onPress={onDiscard} />
        ),
      } : undefined} />
  );
}
