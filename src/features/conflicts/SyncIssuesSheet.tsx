import { Section, Text } from '@expo/ui/swift-ui';

import { DetailsSheetFrame } from '../../ui/details/DetailsSheetFrame';
import { ConflictRow } from './ConflictRow';
import { StorageIssueRow } from './StorageIssueRow';
import { formatFor, useSyncIssues, type SyncIssuesProps } from './useSyncIssues';

/**
 * Sync Issues (docs/behaviour-rules.md, "The editor gate"), mounted once over the navigation
 * stack: the conflicts of the account's `ConflictCenter` as rows (`ConflictRow`) in untitled
 * sections (`GROUPS`: conflicts, refused changes, containers gone in the cloud, the rest of
 * read-only), then the storage issues (`StorageIssueRow`: a failed save shows until saving
 * recovers; unreadable saved items offer Discard, which deletes them; a demo server reset offers
 * Discard, which dismisses it). Each row has a menu of its choices. Done applies every row that
 * has a choice; the others stay. Later closes the sheet and keeps the
 * choices made so far (a choice goes when its conflict changes).
 */
export function SyncIssuesSheet({ taskTitle, ...props }: SyncIssuesProps) {
  const { groups, issues, busy, canApply, done, rowOf, storageRowOf } = useSyncIssues(props);
  const { isPresented, onClose } = props;
  return (
    <DetailsSheetFrame isPresented={isPresented} onCancel={onClose} onDone={() => void done()} dirty={false}
      title="Sync Issues" cancelLabel="Later" testIDPrefix="conflict" cancelTestID="conflict-later" editing={false}
      doneDisabled={!canApply} dismissDisabled={busy} formDisabled={busy}>
      {groups.map((group) => (
        <Section key={group.id} testID={`sync-issues-${group.id}`}>
          {group.rows.map((conflict) => {
            const { key, ...row } = rowOf(conflict);
            return <ConflictRow key={key} conflict={conflict} format={formatFor(conflict, taskTitle)} {...row} />;
          })}
        </Section>
      ))}
      {issues.length ? (
        <Section testID="sync-issues-storage">
          {issues.map((issue) => <StorageIssueRow key={issue.kind} issue={issue} {...storageRowOf(issue)} />)}
        </Section>
      ) : null}
      {!groups.length && !issues.length ? (
        <Section>
          <Text>No sync issues.</Text>
        </Section>
      ) : null}
    </DetailsSheetFrame>
  );
}
