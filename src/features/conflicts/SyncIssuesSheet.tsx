import { Section, Text } from '@expo/ui/swift-ui';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { errorText } from '../../data/errorText';
import type { LocalStore, StorageIssue } from '../../data/store/localStore';
import { ResolutionRefused, type Conflict, type ConflictCenter } from '../../data/sync/conflicts';
import { DetailsSheetFrame } from '../../ui/details/DetailsSheetFrame';
import { ConflictRow, readOnlyCause, StorageIssueRow } from './ConflictRow';
import { draftKey, EMPTY_DRAFT, resolutionOf, type ConflictDraft } from './draft';
import type { FormatContext } from './format';

type TaskTitle = (listId: string, uid: string) => string | undefined;

/** The device store's storage issues and their Discard (`Workspace` routes them from its `LocalStore`). */
export type StorageSource = Pick<LocalStore, 'storageIssues' | 'subscribeStorage' | 'discardUnreadable'>;

/** The order of the rows in the Conflicts section: by kind, oldest first within a kind (the center's order). */
const KIND_ORDER: Record<Conflict['kind'], number> = {
  fields: 0, editedDeleted: 1, deletedEdited: 2, moveClash: 3, containerDeleteChanged: 4, containerGone: 5, readOnly: 6,
};

type Group = 'conflicts' | 'refused' | 'gone' | 'read-only';

/** The sheet's sections of conflicts, in order, with their titles. */
const GROUPS: { id: Group; title: string }[] = [
  { id: 'conflicts', title: 'Conflicts' },
  { id: 'refused', title: 'Not Accepted by the Server' },
  { id: 'gone', title: 'Deleted in the Cloud' },
  { id: 'read-only', title: 'Can’t Be Sent' },
];

/**
 * Where a conflict shows: changes made on both sides, then changes the server refused (a refused
 * change, create or move), containers gone in the cloud, and the rest of `readOnly` (became
 * read-only, saved changes unreadable).
 */
function groupOf(conflict: Conflict): Group {
  if (conflict.kind === 'containerGone') return 'gone';
  if (conflict.kind !== 'readOnly') return 'conflicts';
  const cause = readOnlyCause(conflict);
  return cause === 'refused' || cause === 'createRefused' || cause === 'move' ? 'refused' : 'read-only';
}

/** How a conflict's values read: a parent of a task in a list by its title. */
function formatFor(conflict: Conflict, taskTitle: TaskTitle | undefined): FormatContext {
  const { owner } = conflict;
  if (owner.kind !== 'list' || !taskTitle) return {};
  return { taskTitle: (uid) => taskTitle(owner.id, uid) };
}

const NO_STORAGE: readonly StorageIssue[] = [];
const idle = () => () => {};

/**
 * Sync Issues (docs/behaviour-rules.md, "The editor gate"), mounted once over the navigation
 * stack: the conflicts of the account's `ConflictCenter` as rows (`ConflictRow`) in sections
 * (`GROUPS`: conflicts, refused changes, containers gone in the cloud, the rest of read-only),
 * then the device store's storage issues (`StorageIssueRow`: a failed save shows until saving
 * recovers; unreadable saved items offer Discard). Each row has a menu of its choices. Done
 * applies every row that has a choice; the others stay. Later closes the sheet and keeps the
 * choices made so far (a choice goes when its conflict changes).
 */
export function SyncIssuesSheet({ center, storage, isPresented, onClose, taskTitle }: {
  center: Pick<ConflictCenter, 'subscribe' | 'getSnapshot' | 'resolve'>;
  /** The device store's storage issues (none without it). */
  storage?: StorageSource;
  isPresented: boolean;
  /** Later, or nothing left to resolve. */
  onClose(): void;
  /** A task's title (a conflicted parent shows by its title). */
  taskTitle?: TaskTitle;
}) {
  // The center's methods are not bound (a ConflictCenter is a class).
  const subscribe = useCallback((listener: () => void) => center.subscribe(listener), [center]);
  const { conflicts } = useSyncExternalStore(subscribe, () => center.getSnapshot());
  const subscribeStorage = useCallback((listener: () => void) => storage?.subscribeStorage(listener) ?? idle(), [storage]);
  const issues = useSyncExternalStore(subscribeStorage, () => storage?.storageIssues() ?? NO_STORAGE);
  const [drafts, setDrafts] = useState<Record<string, ConflictDraft>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Discard chosen for the unreadable saved items.
  const [discard, setDiscard] = useState(false);
  const [discardError, setDiscardError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const draftOf = (key: string) => drafts[key] ?? EMPTY_DRAFT;
  const ready = conflicts.flatMap((c) => {
    const resolution = resolutionOf(c, draftOf(draftKey(c)));
    return resolution ? [{ id: c.id, resolution }] : [];
  });
  const unreadable = issues.some((issue) => issue.kind === 'unreadable');
  const discarding = discard && unreadable;

  const setDraft = (key: string, next: ConflictDraft) => setDrafts((all) => ({ ...all, [key]: next }));
  const sorted = [...conflicts].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]); // a stable sort
  const groups = GROUPS.map((group) => ({ ...group, rows: sorted.filter((c) => groupOf(c) === group.id) }))
    .filter((group) => group.rows.length);

  const empty = isPresented && !busy && !conflicts.length && !issues.length;
  useEffect(() => {
    if (empty) onClose(); // all resolved (here or by their owners)
  }, [empty, onClose]);

  async function done() {
    if (busy || (!ready.length && !discarding)) return;
    setBusy(true);
    const failed: Record<string, string> = {};
    for (const { id, resolution } of ready) {
      try {
        await center.resolve(id, resolution);
      } catch (err) {
        failed[id] = 'Couldn’t apply this: ' + (err instanceof ResolutionRefused ? err.message : errorText(err));
      }
    }
    let discardFailed: string | undefined;
    if (discarding && storage) {
      try {
        await storage.discardUnreadable();
        setDiscard(false);
      } catch (err) {
        discardFailed = 'Couldn’t apply this: ' + errorText(err);
      }
    }
    setErrors(failed);
    setDiscardError(discardFailed);
    setBusy(false);
    const left = center.getSnapshot().conflicts;
    // Choices for conflicts that are gone or changed go with them.
    const keys = new Set(left.map(draftKey));
    setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([key]) => keys.has(key))));
    if (!left.length && !(storage?.storageIssues().length)) onClose();
  }

  return (
    <DetailsSheetFrame isPresented={isPresented} onCancel={onClose} onDone={() => void done()} dirty={false}
      title="Sync Issues" cancelLabel="Later" testIDPrefix="conflict" cancelTestID="conflict-later" editing={false}
      doneDisabled={busy || (!ready.length && !discarding)} dismissDisabled={busy} formDisabled={busy}>
      {groups.map((group) => (
        <Section key={group.id} title={group.title} testID={`sync-issues-${group.id}`}>
          {group.rows.map((conflict) => {
            const key = draftKey(conflict);
            return (
              <ConflictRow key={key} conflict={conflict} draft={draftOf(key)} error={errors[conflict.id]}
                format={formatFor(conflict, taskTitle)} onDraft={(next) => setDraft(key, next)} />
            );
          })}
        </Section>
      ))}
      {issues.length ? (
        <Section title="On This iPhone" testID="sync-issues-storage">
          {issues.map((issue) => (
            <StorageIssueRow key={issue.kind} issue={issue} discard={issue.kind === 'unreadable' && discard}
              error={issue.kind === 'unreadable' ? discardError : undefined}
              onDiscard={issue.kind === 'unreadable' ? () => setDiscard(true) : undefined} />
          ))}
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
