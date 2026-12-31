import { createTodoIcs, defaultNewUid, parseTodo, sameFields, updateTodoIcs, withUid, type Task } from '../../../model';
import { PreconditionFailedError, withSlash, type TodoObject, type TodoStore } from '../../caldav';
import { listSlug, slugOf, type ListCollections, type TaskListInfo } from '../../caldav/collections';
import { HttpError, isRefusal, toAppError } from '../../errors';
import { holdsOtherText } from '../../losses';
import { failure, ok } from '../outcome';
import type { ListRef, ListsBackend, RemoteList, RemoteTask, TaskAddress, TaskRef, WriteResult } from '../types';

export interface ListsTransport {
  lists: ListCollections;
  todos: TodoStore;
  /** Which listed task lists sync (all by default). */
  includeList?: (info: TaskListInfo) => boolean;
  /**
   * The calendar home (with a trailing slash), where new lists are made. Read after each listing,
   * so `claimList` can choose an address without a request. Without it the home is taken from
   * the listed lists' URLs.
   */
  home?: () => Promise<string>;
}

/** New addresses tried after the first one was taken by another collection. */
const TAKEN_RETRIES = 3;
/** PUTs repeated after a 412 whose URL then turned out vacant. */
const VACANT_RETRIES = 2;

type Patch = Parameters<ListCollections['updateList']>[1];

const statusOf = (error: unknown) => {
  const e = toAppError(error);
  return e instanceof HttpError ? e.status : undefined;
};

function remoteList(info: TaskListInfo): RemoteList {
  return {
    ref: { href: info.url },
    fields: { name: info.serverDisplayName ?? info.displayName, color: info.color ?? '', icon: info.icon, order: info.order },
    readOnly: info.readOnly,
    token: info.ctag,
  };
}

/** The object as a RemoteTask, or undefined when it holds no master VTODO (only exceptions, or garbage). */
function remoteTask(list: string, obj: TodoObject): RemoteTask | undefined {
  let parsed;
  try {
    parsed = parseTodo(obj.ics);
  } catch {
    return undefined;
  }
  if (!parsed) return undefined;
  return { ref: { list, href: obj.url, etag: obj.etag }, task: parsed.task, origin: { ics: obj.ics } };
}

/** A file name stem both stores keep as is: an unreserved-only UID, else a random one. */
const plainStem = (uid: string) => (/^[A-Za-z0-9._~-]{1,200}$/.test(uid) ? uid : defaultNewUid());
const stemOf = (href: string) => href.slice(href.lastIndexOf('/') + 1).replace(/\.ics$/, '');

/** A fresh address for a list named `name` in the collection that holds `href` (no request, no listing). */
const listAddress = (home: string, name: string) => new URL(`${encodeURIComponent(listSlug(name))}/`, home).href;
const parentOf = (href: string) => withSlash(href).replace(/[^/]+\/$/, '');

/**
 * A new task's resource: built on `origin` (another task's resource, with this UID) so its unknown
 * properties survive, else a fresh one.
 */
function createIcs(task: Task, origin?: { ics: string }): string {
  if (origin) {
    let source: string | undefined;
    let parsed;
    try {
      source = withUid(origin.ics, task.uid);
      parsed = parseTodo(source);
    } catch {
      // Not a resource a task can be built on.
    }
    if (source && parsed) return updateTodoIcs(source, parsed.task, task).ics;
  }
  return createTodoIcs(task);
}

/**
 * The lists part of a CalDAV backend (Nextcloud, and the demo server through the same memory
 * fakes the tests use), over the existing `ListCollections` and `TodoStore`. Wire protocol details
 * (docs/nextcloud-api.md Part B and the client recovery policy) live here: the MKCALENDAR address
 * retry, the icon in its own PROPPATCH, the readback of a PUT answered without an ETag and the
 * create collision checks. Merging and storing are the engine's.
 */
export function createListsBackend(transport: ListsTransport): ListsBackend {
  const { lists, todos, includeList } = transport;
  let home: string | undefined;
  /** The lists the last listing gave as someone else's. */
  let shared: ReadonlySet<string> = new Set();

  const holdsOther = async (href: string) => (await lists.holdsOther(href)) && (shared.has(href) ? 'shared' : 'own');

  const listed = async (href: string) => (await lists.listTaskLists()).find((info) => info.url === href);

  /**
   * After a write answered without an ETag: the object as it is now. The write is confirmed when
   * it still holds what was sent (`sent`); anything else changed it since (`stale`).
   */
  async function readBack(address: TaskAddress, sent: Task): Promise<WriteResult<RemoteTask>> {
    let obj: TodoObject | null;
    try {
      obj = await todos.getTodo(address.href);
    } catch (error) {
      return failure(error);
    }
    if (!obj) return { ok: false, outcome: 'gone' };
    const fresh = remoteTask(address.list, obj);
    if (!fresh || !obj.etag || fresh.task.uid !== sent.uid || !sameFields(fresh.task, sent)) return { ok: false, outcome: 'stale' };
    return ok(fresh);
  }

  /** The answer to a task write: with an ETag, what was sent; without, what a GET finds. */
  function written(address: TaskAddress, etag: string | undefined, ics: string): Promise<WriteResult<RemoteTask>> | WriteResult<RemoteTask> {
    const task = parseTodo(ics)!.task;
    if (!etag) return readBack(address, task);
    return ok({ ref: { list: address.list, href: address.href, etag }, task, origin: { ics } });
  }

  const backend: ListsBackend = {
    supports: { listIcons: true, subtasks: true, recurrence: true },

    async listContainers() {
      const infos = await lists.listTaskLists();
      shared = new Set(infos.filter((info) => info.shared).map((info) => info.url));
      home = transport.home ? withSlash(await transport.home()) : infos[0] ? infos[0].url.replace(/[^/]+\/$/, '') : home;
      return infos.filter((info) => !includeList || includeList(info)).map(remoteList);
    },

    async readContents(list) {
      const objects = await todos.listTodos(list.href);
      return objects.flatMap((obj) => remoteTask(list.href, obj) ?? []);
    },

    async readTask(address) {
      const obj = await todos.getTodo(address.href);
      // Nothing there, or nothing a task can be read from: the task is not at this address.
      return (obj && remoteTask(address.list, obj)) ?? 'gone';
    },

    claimList(name) {
      if (!home) throw new Error('No list address yet: list the containers first');
      return { href: listAddress(home, name) };
    },

    async createList(ref, fields, attempt) {
      let target: ListRef = ref;
      let attempted = attempt.attempted;
      for (let claims = 0; ; claims++) {
        let info: TaskListInfo;
        try {
          // Without the icon: Nextcloud may refuse that dead property, and the list must not fail with it.
          info = await lists.createList({ displayName: fields.name, color: fields.color || undefined, order: fields.order }, slugOf(target.href));
        } catch (error) {
          const status = statusOf(error);
          if (status === 507) return failure(error, 'refused'); // no space for another calendar
          if (status !== 405 && status !== 409) return failure(error);
          // Taken: by this list (an earlier answer was lost) or by another collection.
          if (attempted) {
            let there: TaskListInfo | undefined;
            try {
              there = await listed(target.href);
            } catch (listError) {
              return failure(listError);
            }
            if (there) return ok(remoteList(there));
          }
          if (claims === TAKEN_RETRIES) return { ok: false, outcome: 'refused', message: 'No free list address' };
          // Beside the taken one: no listing is needed (a create may run before this session listed).
          target = { href: listAddress(parentOf(target.href), fields.name) };
          try {
            await attempt.claim(target);
          } catch (claimError) {
            return failure(claimError);
          }
          attempted = false;
          continue;
        }
        if (fields.icon) {
          try {
            info = await lists.updateList(info.url, { icon: fields.icon });
          } catch {
            // The list exists; the icon goes out with a later field update (or stays on the device).
          }
        }
        return ok(remoteList(info));
      }
    },

    async updateList(ref, patch) {
      const main: Patch = {};
      if (patch.name !== undefined) main.displayName = patch.name;
      if (patch.color) main.color = patch.color; // CalDAV has no "no colour": an empty one is not sent
      if (patch.order !== undefined) main.order = patch.order;
      let info: TaskListInfo | undefined;
      if (Object.keys(main).length) {
        try {
          info = await lists.updateList(ref.href, main);
        } catch (error) {
          return failure(error);
        }
      }
      let iconRefused = false;
      if ('icon' in patch) {
        try {
          info = await lists.updateList(ref.href, { icon: patch.icon || undefined });
        } catch (error) {
          // Some servers refuse custom DAV properties: only the icon is lost.
          if (!isRefusal(error, [404])) return failure(error);
          iconRefused = true;
        }
      }
      if (!info) {
        try {
          info = await listed(ref.href);
        } catch (error) {
          return failure(error);
        }
        if (!info) return { ok: false, outcome: 'gone' };
      }
      return ok(iconRefused ? { ...remoteList(info), iconRefused } : remoteList(info));
    },

    holdsOther: (ref) => holdsOther(ref.href),

    async removeList(ref, wanted) {
      try {
        const other = await holdsOther(ref.href);
        if (other) {
          const theirs = other === 'shared';
          return { ok: false, outcome: 'refused', message: holdsOtherText('delete', theirs), holdsOther: true, ...(theirs ? { shared: true } : {}) };
        }
      } catch (error) {
        if (statusOf(error) === 404) return ok(undefined); // already gone
        const failed = failure(error);
        // Not known, so not deleted. The server refused the question, not the delete: another try may be answered.
        return failed.outcome === 'offline' || failed.outcome === 'auth' ? { ...failed, unchecked: true } : { ...failed, outcome: 'transient', unchecked: true };
      }
      if (wanted && !wanted()) return { ok: false, outcome: 'stale', unwanted: true };
      try {
        await lists.deleteList(ref.href);
      } catch (error) {
        if (statusOf(error) !== 404) return failure(error); // already gone: same end state
      }
      return ok(undefined);
    },

    claimTask(list, uid, fresh) {
      return { list: list.href, href: `${withSlash(list.href)}${fresh ? defaultNewUid() : plainStem(uid)}.ics` };
    },

    async createTask(address, task, origin) {
      let ics: string;
      try {
        ics = createIcs(task, origin);
      } catch (error) {
        return failure(error, 'refused'); // a task the codec can't write (e.g. a line break in its URL)
      }
      for (let vacant = 0; ; vacant++) {
        let result: { url: string; etag?: string };
        try {
          result = await todos.createTodo(address.list, stemOf(address.href), ics);
        } catch (error) {
          if (!(toAppError(error) instanceof PreconditionFailedError)) return failure(error);
          // Something is at this file name: an earlier try of this task (its answer lost), another
          // task, or nothing any more.
          let obj: TodoObject | null;
          try {
            obj = await todos.getTodo(address.href);
          } catch (readError) {
            return failure(readError);
          }
          if (obj) {
            const there = remoteTask(address.list, obj);
            return there?.task.uid === task.uid ? failure(error, 'stale') : { ok: false, outcome: 'taken' };
          }
          if (vacant === VACANT_RETRIES) return failure(error, 'transient');
          continue;
        }
        return written({ list: address.list, href: result.url }, result.etag, ics);
      }
    },

    async updateTask(ref, origin, base, next) {
      let ics: string;
      let changed: readonly string[];
      try {
        ({ ics, changed } = updateTodoIcs(origin.ics, base, next));
      } catch (error) {
        return failure(error, 'refused');
      }
      if (!changed.length) return ok({ ref, task: base, origin });
      let result: { etag?: string };
      try {
        result = await todos.updateTodo({ url: ref.href, etag: ref.etag }, ics);
      } catch (error) {
        return failure(error);
      }
      return written(ref, result.etag, ics);
    },

    async removeTask(ref) {
      try {
        await todos.deleteTodo({ url: ref.href, etag: ref.etag });
      } catch (error) {
        if (statusOf(error) !== 404) return failure(error);
      }
      return ok(undefined);
    },

    async moveTask(ref: TaskRef, to: ListRef) {
      let result: { url: string; etag?: string };
      try {
        result = await todos.moveTodo({ url: ref.href, etag: ref.etag }, to.href);
      } catch (error) {
        // 412: the target file name is taken (the move never overwrites).
        return failure(error, toAppError(error) instanceof PreconditionFailedError ? 'taken' : undefined);
      }
      // The answer carries no data (and the ETag only when known): read the object where it is now.
      let obj: TodoObject | null;
      try {
        obj = await todos.getTodo(result.url);
      } catch (error) {
        return failure(error);
      }
      const moved = obj && remoteTask(to.href, obj);
      if (!moved) return { ok: false, outcome: 'gone' };
      return ok({ ...moved, ref: { ...moved.ref, etag: moved.ref.etag || result.etag || '' } });
    },
  };
  return backend;
}
