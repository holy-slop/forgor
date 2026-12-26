import { Section, Text } from '@expo/ui/swift-ui';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { errorText } from '../../data/errorText';
import { NO_STORAGE_ISSUES, type StorageIssue, type StorageIssues } from '../../data/store/localStore';
import { ResolutionRefused, type Conflict, type ConflictCenter } from '../../data/sync/conflicts';
import { DetailsSheetFrame } from '../../ui/details/DetailsSheetFrame';
import { ConflictRow, readOnlyCause } from './ConflictRow';
import { draftKey, EMPTY_DRAFT, resolutionOf, type ConflictDraft } from './draft';
import type { FormatContext } from './format';
import { StorageIssueRow } from './StorageIssueRow';

type TaskTitle = (listId: string, uid: string) => string | undefined;

/** The order of the rows in the Conflicts section: by kind, oldest first within a kind (the center's order). */
const KIND_ORDER: Record<Conflict['kind'], number> = {
  fields: 0, editedDeleted: 1, deletedEdited: 2, moveClash: 3, containerDeleteChanged: 4, containerGone: 5, readOnly: 6,
};

type Group = 'conflicts' | 'refused' | 'gone' | 'read-only';

/** The sheet's sections of conflicts, in order. They have no headers (docs/ui-preferences.md, Sync Issues). */
const GROUPS: readonly Group[] = ['conflicts', 'refused', 'gone', 'read-only'];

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

const idle = () => () => {};

/** The storage issues with a Discard: unreadable saved items (deleted), a demo server reset (dismissed). */
type Discardable = Exclude<StorageIssue['kind'], 'saving'>;
const NONE: ReadonlySet<Discardable> = new Set();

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
export function SyncIssuesSheet({ center, storage, isPresented, onClose, taskTitle }: {
  center: Pick<ConflictCenter, 'subscribe' | 'getSnapshot' | 'resolve'>;
  /** The storage issues and their Discard, as the workspace routes them (none without it). */
  storage?: StorageIssues;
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
  const issues = useSyncExternalStore(subscribeStorage, () => storage?.storageIssues() ?? NO_STORAGE_ISSUES);
  const [drafts, setDrafts] = useState<Record<string, ConflictDraft>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Discard chosen, per storage issue kind (unreadable saved items, a demo server reset).
  const [discards, setDiscards] = useState<ReadonlySet<Discardable>>(NONE);
  const [discardErrors, setDiscardErrors] = useState<Partial<Record<Discardable, string>>>({});
  const [busy, setBusy] = useState(false);
  const draftOf = (key: string) => drafts[key] ?? EMPTY_DRAFT;
  const ready = conflicts.flatMap((c) => {
    const resolution = resolutionOf(c, draftOf(draftKey(c)));
    return resolution ? [{ id: c.id, resolution }] : [];
  });
  const chosen = issues.flatMap((issue) => (issue.kind !== 'saving' && discards.has(issue.kind) ? [issue.kind] : []));
  const discarding = chosen.length > 0;

  const setDraft = (key: string, next: ConflictDraft) => setDrafts((all) => ({ ...all, [key]: next }));
  const choose = (kind: Discardable) => () => setDiscards((all) => new Set([...all, kind]));
  const sorted = [...conflicts].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]); // a stable sort
  const groups = GROUPS.map((id) => ({ id, rows: sorted.filter((c) => groupOf(c) === id) }))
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
    const discardFailed: Partial<Record<Discardable, string>> = {};
    const discarded = new Set<Discardable>();
    for (const kind of chosen) {
      if (!storage) break;
      try {
        if (kind === 'unreadable') await storage.discardUnreadable();
        else storage.dismissReset?.();
        discarded.add(kind);
      } catch (err) {
        discardFailed[kind] = 'Couldn’t apply this: ' + errorText(err);
      }
    }
    setDiscards((all) => new Set([...all].filter((kind) => !discarded.has(kind))));
    setErrors(failed);
    setDiscardErrors(discardFailed);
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
        <Section key={group.id} testID={`sync-issues-${group.id}`}>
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
        <Section testID="sync-issues-storage">
          {issues.map((issue) => (
            <StorageIssueRow key={issue.kind} issue={issue} discard={issue.kind !== 'saving' && discards.has(issue.kind)}
              error={issue.kind !== 'saving' ? discardErrors[issue.kind] : undefined}
              onDiscard={issue.kind !== 'saving' ? choose(issue.kind) : undefined} />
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
