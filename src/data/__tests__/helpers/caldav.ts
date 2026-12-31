import { OfflineError } from '../../errors';
import type { TaskListInfo } from '../../caldav';
import type { MemoryTodoStore } from '../../memoryStore';
import { RequestGate } from './requestGate';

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

/** What `instrument` adds to a store: fault hooks (predicates over the call's log entry) and a gate. */
export interface CalDavFaults {
  /** The first call it matches fails (with the returned Error, or a generic one); then it clears. */
  failNext?: (call: string) => boolean | Error;
  /** Like `failNext`, but stays until cleared (e.g. offline: `() => new TypeError(...)`). */
  failWhen?: (call: string) => boolean | Error;
  /** Like `failNext`, but the write takes effect before it fails (the response is lost), once. */
  failAfter?: (call: string) => boolean | Error;
  /** Holds calls before they are served (`gate.hold(call => ...)`), or fails the next one. */
  gate: RequestGate<string>;
}

/** Adds the fault hooks and a request gate to a memory store through its `beforeRequest` seam. */
export function instrument<T extends MemoryTodoStore>(store: T): T & CalDavFaults {
  const gate = new RequestGate<string>();
  const injected = (fail: true | Error, call: string) =>
    fail instanceof Error ? fail : new Error(`Injected failure: ${call}`);
  const faults = Object.assign(store, {
    failNext: undefined as CalDavFaults['failNext'],
    failWhen: undefined as CalDavFaults['failWhen'],
    failAfter: undefined as CalDavFaults['failAfter'],
    gate,
  });
  store.beforeRequest = async (call) => {
    await gate.beforeRequest(call);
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

/** A calendar event as another client stores it beside a list's reminders (`component`: or a journal entry). */
export const eventIcs = (uid: string, component: 'VEVENT' | 'VJOURNAL' = 'VEVENT'): string =>
  todoIcs({ UID: uid, SUMMARY: 'Dentist', DTSTAMP: '20261201T090000Z', DTSTART: '20261224T090000Z' }).replace(/VTODO/g, component);
