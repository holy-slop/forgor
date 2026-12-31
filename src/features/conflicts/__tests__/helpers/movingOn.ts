import { harness, WORK, type Harness } from '../../../../data/engine/__tests__/harness';
import { HttpError } from '../../../../data/errors';
import { deleteTasks, setListLocation, updateList, updateTask } from '../../../../data/store/lists';
import type { Conflict } from '../../../../data/sync/conflicts';
import { todoIcs } from '../../../../data/__tests__/helpers/caldav';

/** Conflicts of the real engine that become another question under the same id, with the same options. */
export interface MovingOn {
  h: Harness;
  /** The option somebody chose before. */
  option: string;
  /** The one conflict there is. */
  conflict(): Conflict;
  /** Its question becomes another one. */
  moveOn(): Promise<void>;
}

async function work(titles: string[]) {
  let time = Date.parse('2026-12-25T10:00:00.000Z');
  const h = await harness({ tasks: { Work: titles }, now: () => new Date(time += 1000) });
  await h.pass();
  const id = h.listId('Work');
  const conflict = () => {
    const { conflicts } = h.center.getSnapshot();
    if (conflicts.length !== 1) throw new Error(`${conflicts.length} conflicts`);
    return conflicts[0];
  };
  const rename = (title: string, to: string) => h.edit((tx) => void updateTask(tx, id, h.task(id, title).data.task.uid, { title: to }));
  return { h, id, conflict, rename };
}

/** A list deleted in the cloud comes back, another reminder is edited, and it is deleted again. */
async function goneAndBack(): Promise<MovingOn> {
  const { h, conflict, rename } = await work(['Pay', 'Buy']);
  const all = h.lists.listTaskLists.bind(h.lists);
  const setGone = (gone: boolean) => { h.lists.listTaskLists = gone ? async () => (await all()).filter((l) => l.url !== WORK.url) : all; };
  rename('Pay', 'Pay rent');
  setGone(true);
  await h.pass();
  return {
    h, option: 'discard', conflict,
    async moveOn() {
      setGone(false);
      await h.pass();
      if (h.center.getSnapshot().conflicts.length) throw new Error('the list came back, and its conflict stayed');
      rename('Buy', 'Buy milk');
      setGone(true);
      await h.pass();
    },
  };
}

/** A reminder deleted here gets one more subtask in the cloud. */
async function moreAdded(): Promise<MovingOn> {
  const { h, id, conflict } = await work(['Trip']);
  const { uid } = h.task(id, 'Trip').data.task;
  const add = (child: string) => h.todos.seed(child, todoIcs({ UID: child, SUMMARY: child, 'RELATED-TO;RELTYPE=PARENT': uid }), WORK.url);
  h.edit((tx) => void deleteTasks(tx, id, [uid], 'user'));
  add('Hotel');
  await h.pass();
  return { h, option: 'delete', conflict, moveOn: async () => { add('Pack'); await h.pass(); } };
}

/** The server refused a list's new name; then it refuses to give the list up to the device. */
async function anotherQuestion(): Promise<MovingOn> {
  const { h, id, conflict } = await work(['Pay']);
  h.todos.failWhen = (call) => (/^(PROPPATCH|DELETE)/.test(call) ? new HttpError('Forbidden', 403) : false);
  h.edit((tx) => void updateList(tx, id, { name: 'Office' }));
  await h.pass();
  return { h, option: 'discard', conflict, moveOn: async () => { h.edit((tx) => setListLocation(tx, id, null)); await h.pass(); await h.pass(); } };
}

export const MOVING_ON: [string, () => Promise<MovingOn>][] = [
  ['a list that came back and went again', goneAndBack],
  ['a reminder that got another subtask', moreAdded],
  ['a refused change that became a refused move', anotherQuestion],
];
