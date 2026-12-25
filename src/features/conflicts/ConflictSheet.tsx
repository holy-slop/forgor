import { Section, Text } from '@expo/ui/swift-ui';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { errorText } from '../../data/errorText';
import { ResolutionRefused, type Conflict, type ConflictCenter } from '../../data/sync/conflicts';
import { DetailsSheetFrame } from '../../ui/details/DetailsSheetFrame';
import { ConflictRow } from './ConflictRow';
import { draftKey, EMPTY_DRAFT, resolutionOf, type ConflictDraft } from './draft';
import type { FormatContext } from './format';

type TaskTitle = (listId: string, uid: string) => string | undefined;

/**
 * The order of the rows: by kind, oldest first within a kind (the center's order). `orphan` and
 * `labelGone` are still recorded until they merge by themselves.
 */
const KIND_ORDER: readonly Conflict['kind'][] = [
  'fields', 'editedDeleted', 'deletedEdited', 'orphan', 'moveClash', 'containerGone', 'containerDeleteChanged',
  'labelGone', 'readOnly',
];

/** How a conflict's values read: a parent of a task in a list by its title. */
function formatFor(conflict: Conflict, taskTitle: TaskTitle | undefined): FormatContext {
  const { owner } = conflict;
  if (owner.kind !== 'list' || !taskTitle) return {};
  return { taskTitle: (uid) => taskTitle(owner.id, uid) };
}

/**
 * The conflict editor (docs/behaviour-rules.md, "The editor gate"), mounted once over the
 * navigation stack: the conflicts of the account's `ConflictCenter` as one section of rows
 * (`ConflictRow`, `KIND_ORDER`), each with a menu of its choices. Done applies every row that has
 * a choice; the others stay. Later closes the sheet and keeps the choices made so far (a choice
 * goes when its conflict changes).
 */
export function ConflictSheet({ center, isPresented, onClose, taskTitle }: {
  center: Pick<ConflictCenter, 'subscribe' | 'getSnapshot' | 'resolve'>;
  isPresented: boolean;
  /** Later, or nothing left to resolve. */
  onClose(): void;
  /** A task's title (a conflicted parent shows by its title). */
  taskTitle?: TaskTitle;
}) {
  // The center's methods are not bound (a ConflictCenter is a class).
  const subscribe = useCallback((listener: () => void) => center.subscribe(listener), [center]);
  const { conflicts } = useSyncExternalStore(subscribe, () => center.getSnapshot());
  const [drafts, setDrafts] = useState<Record<string, ConflictDraft>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const draftOf = (key: string) => drafts[key] ?? EMPTY_DRAFT;
  const ready = conflicts.flatMap((c) => {
    const resolution = resolutionOf(c, draftOf(draftKey(c)));
    return resolution ? [{ id: c.id, resolution }] : [];
  });

  const setDraft = (key: string, next: ConflictDraft) => setDrafts((all) => ({ ...all, [key]: next }));
  const rows = KIND_ORDER.flatMap((kind) => conflicts.filter((c) => c.kind === kind));

  const empty = isPresented && !busy && !conflicts.length;
  useEffect(() => {
    if (empty) onClose(); // all resolved (here or by their owners)
  }, [empty, onClose]);

  async function done() {
    if (busy || !ready.length) return;
    setBusy(true);
    const failed: Record<string, string> = {};
    for (const { id, resolution } of ready) {
      try {
        await center.resolve(id, resolution);
      } catch (err) {
        failed[id] = 'Couldn’t apply this: ' + (err instanceof ResolutionRefused ? err.message : errorText(err));
      }
    }
    setErrors(failed);
    setBusy(false);
    const left = center.getSnapshot().conflicts;
    // Choices for conflicts that are gone or changed go with them.
    const keys = new Set(left.map(draftKey));
    setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([key]) => keys.has(key))));
    if (!left.length) onClose();
  }

  return (
    <DetailsSheetFrame isPresented={isPresented} onCancel={onClose} onDone={() => void done()} dirty={false}
      title="Conflicts" cancelLabel="Later" testIDPrefix="conflict" cancelTestID="conflict-later" editing={false}
      doneDisabled={busy || !ready.length} dismissDisabled={busy} formDisabled={busy}>
      {rows.length ? (
        <Section>
          {rows.map((conflict) => {
            const key = draftKey(conflict);
            return (
              <ConflictRow key={key} conflict={conflict} draft={draftOf(key)} error={errors[conflict.id]}
                format={formatFor(conflict, taskTitle)} onDraft={(next) => setDraft(key, next)} />
            );
          })}
        </Section>
      ) : (
        <Section>
          <Text>No conflicts.</Text>
        </Section>
      )}
    </DetailsSheetFrame>
  );
}
