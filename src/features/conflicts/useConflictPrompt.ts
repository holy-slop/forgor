import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

import type { StorageIssue } from '../../data/store/localStore';
import type { Conflict, ConflictCenter } from '../../data/sync/conflicts';
import { editingActivity as defaultActivity, type EditingActivity } from '../../ui/editingActivity';

type Center = Pick<ConflictCenter, 'subscribe' | 'getSnapshot'>;

/** The device store's storage issues, as the workspace routes them (`Workspace.storageIssues`). */
export type StorageIssues = { storageIssues(): readonly StorageIssue[]; subscribeStorage(listener: () => void): () => void };

const NO_STORAGE: readonly StorageIssue[] = [];
const idle = () => () => {};

/** A save failure counts in "Resolve Issues (N)" but never opens the sheet by itself. */
const SAVING = 'storage:saving';

/** One id per issue: a conflict's own, or `storage:<kind>`. */
function idsOf(conflicts: readonly Conflict[], storage: readonly StorageIssue[]): string[] {
  return [...conflicts.map((c) => c.id), ...storage.map((s) => 'storage:' + s.kind)];
}

interface PromptState {
  shown: boolean;
  /** The issues the user has already been shown (or that were there at the start), still open. */
  seen: ReadonlySet<string>;
  /** The center had read its stored conflicts when `seen` was taken. */
  based: boolean;
}

/**
 * When the Sync Issues sheet shows (docs/behaviour-rules.md, "The editor gate", auto-open): it
 * opens by itself when an issue (a conflict or a storage issue) arrives that wasn't seen before
 * and nothing is being edited (`editingActivity` is zero); otherwise it waits until both hold.
 * A save failure (`storage:saving`) never opens it: it only counts.
 * Issues there at the start (the stored conflicts a cold start restores, records kept unreadable
 * at launch) open nothing. After Later it stays closed for the issues it showed; only a new one
 * (or one that went and came back) opens it again. `open` is Home's "Resolve Issues (N)"; `count`
 * counts the conflicts and the storage issues.
 */
export function useConflictPrompt(
  center: Center,
  activity: Pick<EditingActivity, 'subscribe' | 'getSnapshot'> = defaultActivity,
  storage?: StorageIssues,
) {
  // The center's methods are not bound (a ConflictCenter is a class).
  const subscribe = useCallback((listener: () => void) => center.subscribe(listener), [center]);
  const { conflicts, loaded } = useSyncExternalStore(subscribe, () => center.getSnapshot());
  const subscribeStorage = useCallback((listener: () => void) => storage?.subscribeStorage(listener) ?? idle(), [storage]);
  const issues = useSyncExternalStore(subscribeStorage, () => storage?.storageIssues() ?? NO_STORAGE);
  const editing = useSyncExternalStore(activity.subscribe, activity.getSnapshot);
  const ids = useMemo(() => idsOf(conflicts, issues), [conflicts, issues]);

  const [state, setState] = useState<PromptState>(() => ({ shown: false, seen: new Set(ids), based: loaded }));
  let next = state;
  // Until the center has read its stored conflicts, whatever is there counts as from before.
  if (!next.based && (loaded || ids.length !== next.seen.size || ids.some((id) => !next.seen.has(id)))) {
    next = { ...next, seen: new Set(ids), based: loaded };
  }
  // An issue that went is forgotten, so it is new if it comes back.
  const open = new Set(ids);
  if ([...next.seen].some((id) => !open.has(id))) next = { ...next, seen: new Set([...next.seen].filter((id) => open.has(id))) };
  const fresh = ids.some((id) => id !== SAVING && !next.seen.has(id));
  if (fresh && (next.shown || editing === 0)) next = { ...next, shown: true, seen: open };
  if (next !== state) setState(next);

  const current = useCallback(
    () => idsOf(center.getSnapshot().conflicts, storage?.storageIssues() ?? NO_STORAGE),
    [center, storage],
  );
  const show = useCallback(() => {
    setState((s) => ({ ...s, shown: true, seen: new Set(current()) }));
  }, [current]);
  const close = useCallback(() => {
    setState((s) => ({ ...s, shown: false, seen: new Set([...s.seen, ...current()]) }));
  }, [current]);
  return { count: ids.length, shown: next.shown, open: show, close };
}
