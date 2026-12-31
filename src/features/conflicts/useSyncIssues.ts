import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { errorText } from '../../data/errorText';
import { NO_STORAGE_ISSUES, type StorageIssue, type StorageIssues } from '../../data/store/localStore';
import { ResolutionRefused, type Conflict, type ConflictCenter } from '../../data/sync/conflicts';
import { readOnlyCause } from './conflictText';
import { draftKey, EMPTY_DRAFT, resolutionOf, type ConflictDraft } from './draft';
import type { FormatContext } from './format';

export interface SyncIssuesProps {
  center: Pick<ConflictCenter, 'subscribe' | 'getSnapshot' | 'resolve'>;
  /** The storage issues and their Discard, as the workspace routes them (none without it). */
  storage?: StorageIssues;
  isPresented: boolean;
  /** Later, or nothing left to resolve. */
  onClose(): void;
  /** A task's title (a conflicted parent shows by its title). */
  taskTitle?: TaskTitle;
}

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
  return cause === 'refused' || cause === 'createRefused' || cause === 'move' || cause === 'holdsOther' ? 'refused' : 'read-only';
}

/** How a conflict's values read: a parent of a task in a list by its title. */
export function formatFor(conflict: Conflict, taskTitle: TaskTitle | undefined): FormatContext {
  const { owner } = conflict;
  if (owner.kind !== 'list' || !taskTitle) return {};
  return { taskTitle: (uid) => taskTitle(owner.id, uid) };
}

const idle = () => () => {};

/** The storage issues with a Discard: unreadable saved items (deleted), a demo server reset (dismissed). */
type Discardable = Exclude<StorageIssue['kind'], 'saving'>;
const NONE: ReadonlySet<Discardable> = new Set();

const CHANGED = 'This changed meanwhile. Choose again.';

/**
 * What Sync Issues shows and does, for the views of both systems: the rows in their groups, the choices
 * made so far and Done, which applies them.
 *
 * With `rechecks` (Android) Done looks once more at the moment it applies: it takes the choices as last
 * tapped rather than as last drawn, leaves out a conflict that changed or went meanwhile (also while an
 * earlier one was applied; its row then says so and asks again), and does nothing on a second tap or once the sheet is
 * closing.
 */
export function useSyncIssues({ center, storage, isPresented, onClose, rechecks = false }: Omit<SyncIssuesProps, 'taskTitle'> & { rechecks?: boolean }) {
  // The center's methods are not bound (a ConflictCenter is a class).
  const subscribe = useCallback((listener: () => void) => center.subscribe(listener), [center]);
  const { conflicts } = useSyncExternalStore(subscribe, () => center.getSnapshot());
  const subscribeStorage = useCallback((listener: () => void) => storage?.subscribeStorage(listener) ?? idle(), [storage]);
  const issues = useSyncExternalStore(subscribeStorage, () => storage?.storageIssues() ?? NO_STORAGE_ISSUES);
  const [drafts, setDrafts] = useState<Record<string, ConflictDraft>>({});
  // Like the choices these go by `draftKey`: why applying it failed, and the conflicts whose answer Done left out.
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  // Discard chosen, per storage issue kind (unreadable saved items, a demo server reset).
  const [discards, setDiscards] = useState<ReadonlySet<Discardable>>(NONE);
  const [discardErrors, setDiscardErrors] = useState<Partial<Record<Discardable, string>>>({});
  const [busy, setBusy] = useState(false);
  const draftOf = (key: string) => drafts[key] ?? EMPTY_DRAFT;
  const readyIn = (from: readonly Conflict[], choices: Record<string, ConflictDraft>) => from.flatMap((c) => {
    const key = draftKey(c);
    const resolution = resolutionOf(c, choices[key] ?? EMPTY_DRAFT);
    return resolution ? [{ id: c.id, key, resolution }] : [];
  });
  const ready = readyIn(conflicts, drafts);
  const chosen = issues.flatMap((issue) => (issue.kind !== 'saving' && discards.has(issue.kind) ? [issue.kind] : []));
  const discarding = chosen.length > 0;

  // For `rechecks`: the choices with those not drawn yet, whether Done is at work, and whether the sheet is open.
  const latest = useRef(drafts);
  const working = useRef(false);
  const open = useRef(isPresented);
  useLayoutEffect(() => { open.current = isPresented; }, [isPresented]);

  const setDraft = (key: string, next: ConflictDraft) => {
    latest.current = { ...latest.current, [key]: next };
    setDrafts((all) => ({ ...all, [key]: next }));
  };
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
    if (rechecks && (working.current || !open.current)) return;
    working.current = true;
    setBusy(true);
    const failed: Record<string, string> = {};
    const skipped = new Set<string>();
    for (const { id, key, resolution } of rechecks ? readyIn(conflicts, latest.current) : ready) {
      if (rechecks && !center.getSnapshot().conflicts.some((c) => draftKey(c) === key)) {
        skipped.add(id);
        continue;
      }
      try {
        await center.resolve(id, resolution);
      } catch (err) {
        failed[key] = 'Couldn’t apply this: ' + (err instanceof ResolutionRefused ? err.message : errorText(err));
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
    working.current = false;
    setBusy(false);
    const left = center.getSnapshot().conflicts;
    // Choices for conflicts that are gone or changed go with them.
    const keys = new Set(left.map(draftKey));
    const kept = (all: Record<string, ConflictDraft>) => Object.fromEntries(Object.entries(all).filter(([key]) => keys.has(key)));
    latest.current = kept(latest.current);
    setDrafts(kept);
    const asking = left.filter((c) => skipped.has(c.id)).map(draftKey);
    setChanged((all) => new Set([...all, ...asking].filter((key) => keys.has(key))));
    if (!left.length && !(storage?.storageIssues().length)) onClose();
  }

  return {
    groups, issues, busy, canApply: !busy && (ready.length > 0 || discarding), done,
    rowOf: (conflict: Conflict) => {
      const key = draftKey(conflict);
      const draft = draftOf(key);
      const error = errors[key] ?? (changed.has(key) && !draft.choice ? CHANGED : undefined);
      return { key, draft, error, onDraft: (next: ConflictDraft) => setDraft(key, next) };
    },
    storageRowOf: ({ kind }: StorageIssue) => kind === 'saving' ? { discard: false } : {
      discard: discards.has(kind), error: discardErrors[kind], onDiscard: choose(kind),
    },
  };
}
