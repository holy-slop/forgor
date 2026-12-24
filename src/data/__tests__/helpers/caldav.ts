import { OfflineError } from '../../errors';
import type { TaskListInfo } from '../../caldav';
import type { MemoryTodoStore } from '../../memoryStore';

/**
 * A VTODO from property lines: `{ UID: 'a', SUMMARY: 'A', 'X-OTHER;FOO=bar': 'keep' }` becomes
 * `UID:a`, `SUMMARY:A`, `X-OTHER;FOO=bar:keep` inside a VCALENDAR (CRLF, trailing newline).
 * Keys carry any parameters. For fixtures with a foreign client's
 * properties, a hand-set RRULE or DUE form, or anything the codec would not write itself.
 */
export function todoIcs(fields: Record<string, string>): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Other client//EN',
    'BEGIN:VTODO',
    ...Object.entries(fields).map(([key, value]) => `${key}:${value}`),
    'END:VTODO',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

/** One entry of a `listTaskLists` answer. */
export const listEntry = (
  url: string,
  displayName: string,
  extra: Partial<TaskListInfo> = {}
): TaskListInfo => ({ url, displayName, readOnly: false, ...extra });

/** What `instrument` adds to a store: fault hooks, each a predicate over the call's log entry. */
export interface CalDavFaults {
  /** The first call it matches fails (with the returned Error, or a generic one); then it clears. */
  failNext?: (call: string) => boolean | Error;
  /** Like `failNext`, but stays until cleared (e.g. offline: `() => new TypeError(...)`). */
  failWhen?: (call: string) => boolean | Error;
  /** Like `failNext`, but the write takes effect before it fails (the response is lost), once. */
  failAfter?: (call: string) => boolean | Error;
  /** Holds the calls it matches (default: all) before they are served, until `release()`. */
  hold(match?: (call: string) => boolean): void;
  release(): void;
}

/** Adds the fault hooks and request gate to a memory store through its `beforeRequest` seam. */
export function instrument<T extends MemoryTodoStore>(store: T): T & CalDavFaults {
  let held: { match: (call: string) => boolean; promise: Promise<void>; open: () => void } | null = null;
  const injected = (fail: true | Error, call: string) =>
    fail instanceof Error ? fail : new Error(`Injected failure: ${call}`);
  const faults = Object.assign(store, {
    failNext: undefined as CalDavFaults['failNext'],
    failWhen: undefined as CalDavFaults['failWhen'],
    failAfter: undefined as CalDavFaults['failAfter'],
    hold(match: (call: string) => boolean = () => true) {
      if (held) return;
      let open = () => {};
      const promise = new Promise<void>((resolve) => (open = resolve));
      held = { match, promise, open };
    },
    release() {
      const gate = held;
      held = null;
      gate?.open();
    },
  });
  store.beforeRequest = async (call) => {
    if (held?.match(call)) await held.promise;
    const persistent = faults.failWhen?.(call);
    if (persistent) throw injected(persistent, call);
    const fail = faults.failNext?.(call);
    if (fail) {
      faults.failNext = undefined;
      throw injected(fail, call);
    }
  };
  store.afterRequest = (call) => {
    const fail = faults.failAfter?.(call);
    if (fail) {
      faults.failAfter = undefined;
      throw fail instanceof Error ? fail : new OfflineError();
    }
  };
  return faults;
}
