import type { SmartListDefinition } from '../../../../data/local';
import { makeWorkspace, type WorkspaceSeed } from '../../../../data/store/__tests__/fixtures';

/**
 * One set of lists, reminders and cards, and what every smart list shows of it, from top to bottom: "# " and
 * a section's title, else a reminder or a card. The tests of both systems compare their screens with it.
 * Uids and titles are the same here.
 */
export const NOW = new Date(2026, 11, 16, 12);
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();

const LISTS: NonNullable<WorkspaceSeed['lists']> = [
  { name: 'Home', tasks: [
    { uid: 'rent', title: 'rent', due: '2026-12-14' },
    { uid: 'trip', title: 'trip' },
    { uid: 'hotel', title: 'hotel', parentUid: 'trip', due: '2026-12-16', tags: ['errand'] },
    { uid: 'train', title: 'train', parentUid: 'trip', due: at(16, 9) },
    { uid: 'shelf', title: 'shelf', completed: true, completedAt: at(15, 10), tags: ['errand'] },
  ] },
  { name: 'Work', tasks: [
    { uid: 'call', title: 'call', due: at(16, 15), tags: ['Errand', 'phone'] },
    { uid: 'slides', title: 'slides', due: at(16, 20) },
    { uid: 'report', title: 'report', due: '2026-12-18' },
    { uid: 'idea', title: 'idea', tags: ['later'] },
    { uid: 'plan', title: 'plan', completed: true, completedAt: at(16, 8) },
  ] },
  { name: 'Shared', tasks: [{ uid: 'party', title: 'party', due: '2026-12-17', tags: ['errand'] }] },
  { name: 'Empty' },
];
const BOARDS: NonNullable<WorkspaceSeed['boards']> = [{
  title: 'Launch', labels: [{ title: 'errand', color: '#F1DB50' }],
  columns: [{ title: 'To do', cards: [
    { title: 'late card', due: '2026-12-01' }, { title: 'card today', due: '2026-12-16' }, { title: 'card friday', due: at(18, 10) },
    { title: 'done card', due: '2026-12-16', done: at(15, 8) }, { title: 'tagged card' },
  ] }],
}];
export const CUSTOM: SmartListDefinition = {
  id: 'soon', name: 'Soon', icon: 'star.fill', color: '#34C759', filter: { includeCompleted: false, date: { kind: 'next', days: 3 } },
};

export const SHOWN: Record<string, readonly string[]> = {
  'smart:Today': ['# Overdue', 'late card', 'rent', '# All-Day', 'hotel', 'card today', '# Morning', 'train', '# Afternoon', 'call', '# Tonight', 'slides'],
  'smart:Scheduled': ['# Overdue', 'late card', 'rent', '# Today', 'hotel', 'card today', 'train', 'call', 'slides', '# Tomorrow', 'party', '# Friday', 'report', 'card friday'],
  'smart:All': ['# Home', 'rent', 'trip', 'hotel', 'train', '# Work', 'call', 'slides', 'report', 'idea', '# Shared', 'party', '# Empty'],
  'smart:Completed': ['# Today', 'plan', '# Dec 15, 2026', 'shelf'],
  'custom:soon': ['# Home', 'hotel', 'train', '# Work', 'call', 'slides', 'report', '# Shared', 'party'],
  'tag:errand': ['# Home', 'hotel', 'shelf', '# Work', 'call', '# Shared', 'party', '# Launch', 'tagged card'],
};

/** `ids` has the lists, boards and cards by name, `nameOf` the other way round. "Shared" is read-only. */
export async function smartWorkspace() {
  const { workspace, ids } = await makeWorkspace({ lists: LISTS, boards: BOARDS });
  workspace.store.transact(tx => {
    tx.put('lists', ids.Shared, { ...tx.get('lists', ids.Shared)!.data, readOnly: true });
    tx.put('cards', ids['tagged card'], { ...tx.get('cards', ids['tagged card'])!.data, labelIds: [ids.errand] });
  });
  await workspace.meta.setSmartLists([CUSTOM]);
  const names = new Map(Object.entries(ids).map(([name, id]) => [id, name]));
  return { workspace, ids, nameOf: (id: string) => names.get(id) ?? id };
}

/** A row's reminder or card, by its testID; undefined: no row. */
export const rowId = (testID: string | undefined) => /^(?:title|due-card|tag-card)-(?!input-)(.+)$/.exec(testID ?? '')?.[1];
