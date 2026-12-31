import { FormRow, FormSection } from '../../ui/components/Form';
import { DetailsSheetFrame } from '../../ui/details/DetailsSheetFrame';
import { ConflictRow } from './ConflictRow';
import { StorageIssueRow } from './StorageIssueRow';
import { formatFor, useSyncIssues, type SyncIssuesProps } from './useSyncIssues';

/**
 * Sync Issues (see iOS's): the conflicts in groups without titles, then the storage issues, each with a menu
 * of its choices. Done applies the rows that have one. Later, Back and swiping down keep the choices made.
 */
export function SyncIssuesSheet({ taskTitle, ...props }: SyncIssuesProps) {
  const { groups, issues, busy, canApply, done, rowOf, storageRowOf } = useSyncIssues({ ...props, rechecks: true });
  const { isPresented, onClose } = props;
  return (
    <DetailsSheetFrame isPresented={isPresented} onCancel={onClose} onDone={() => void done()} dirty={false}
      title="Sync Issues" cancelLabel="Later" testIDPrefix="conflict" cancelTestID="conflict-later" editing={false}
      doneDisabled={!canApply} dismissDisabled={busy} formDisabled={busy}>
      {groups.map(group => (
        <FormSection key={group.id} testID={`sync-issues-${group.id}`}>
          {group.rows.map(conflict => {
            const { key, ...row } = rowOf(conflict);
            return <ConflictRow key={key} conflict={conflict} format={formatFor(conflict, taskTitle)} {...row} />;
          })}
        </FormSection>
      ))}
      {issues.length ? (
        <FormSection testID="sync-issues-storage">
          {issues.map(issue => <StorageIssueRow key={issue.kind} issue={issue} {...storageRowOf(issue)} />)}
        </FormSection>
      ) : null}
      {!groups.length && !issues.length ? <FormSection><FormRow label="No sync issues." /></FormSection> : null}
    </DetailsSheetFrame>
  );
}
