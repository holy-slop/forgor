import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { AccountConnection, AccountState } from '../../data/account/connection';
import { DEVICE_NOUN } from '../../data/deviceName';
import { NEXT_NOTICE_DELAY_MS } from '../../ui/components/useNoticeAlert';
import { useEditingActivity } from '../../ui/editingActivity';
import { failureText } from './failureText';

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** The sign-out question's message: what of the account is on this device. */
export function choiceText(state: AccountState, pending: { lists: number; boards: number }): string {
  const whose = state.kind === 'demo' ? 'the demo server' : 'this account';
  const what = [pending.lists ? plural(pending.lists, 'list') : '', pending.boards ? plural(pending.boards, 'board') : ''].filter(Boolean);
  if (!what.length) return `Nothing of ${whose} is on this ${DEVICE_NOUN}.`;
  return `Keep the ${what.join(' and ')} of ${whose} on this ${DEVICE_NOUN}, or remove ${pending.lists + pending.boards > 1 ? 'them' : 'it'}?`;
}

/** The warning's message before Remove deletes changes that were never sent. */
export const unsentText = (unsent: number) =>
  `${plural(unsent, 'change')} ${unsent === 1 ? 'hasn’t' : 'haven’t'} been sent yet. Removing deletes ${unsent === 1 ? 'it' : 'them'} from this ${DEVICE_NOUN}.`;

/**
 * What the Nextcloud… sheet does: signing in, connecting the demo server and signing out, which asks Remove
 * or Keep first and, for Remove with unsent changes, once more. What worked closes the sheet (`onClose`);
 * what failed leaves its reason in `error`.
 */
export function useAccountSheet({ connection, onClose }: { connection: AccountConnection; onClose(): void }) {
  // Mounted only while its sheet shows: the conflict editor waits for it to close.
  useEditingActivity(true);
  const state = useSyncExternalStore(connection.subscribe, () => connection.state);
  const [server, setServer] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [error, setError] = useState<string>();
  // The sign-out question, then (after Remove with unsent changes, once the first alert has gone) the warning.
  const [asking, setAsking] = useState<'choice' | 'unsent'>();
  const [unsent, setUnsent] = useState<number>();
  useEffect(() => {
    if (unsent === undefined) return;
    const timer = setTimeout(() => setAsking('unsent'), NEXT_NOTICE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [unsent]);

  async function run(task: () => Promise<void>) {
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await task();
      onClose();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return {
    state, server, setServer, busy, error, asking, setAsking, unsent,
    /** `busy` as of the last event, which may not have been drawn yet. */
    isBusy: () => running.current,
    /** `lifetime` cancels it when it aborts. */
    async signIn(typed = server, lifetime?: AbortSignal) {
      const input = typed.trim();
      if (input) await run(() => connection.signIn(input, lifetime));
      else setError('Enter your Nextcloud address first.');
    },
    signInAgain: (lifetime: AbortSignal, granted: () => void) => run(() => connection.renew(lifetime, granted)),
    useDemo() { void run(() => connection.useDemo()); },
    remove() {
      setAsking(undefined);
      const count = connection.pending().unsent;
      if (count > 0) setUnsent(count);
      else void run(() => connection.signOut('remove'));
    },
    removeAnyway() {
      setAsking(undefined);
      setUnsent(undefined);
      void run(() => connection.signOut('remove'));
    },
    keep() {
      setAsking(undefined);
      void run(() => connection.signOut('keep'));
    },
    cancel() {
      setAsking(undefined);
      setUnsent(undefined);
    },
    leaving: state.kind === 'demo' ? 'Disconnect' : 'Sign Out',
  };
}
