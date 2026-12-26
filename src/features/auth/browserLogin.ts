import * as WebBrowser from 'expo-web-browser';

import { APP_USER_AGENT } from '../../data/config';
import { pollLoginFlow, startLoginFlow } from '../../data/loginFlow';

/**
 * Login Flow v2 on the phone: the user signs in on their Nextcloud's own page (in an in-app Safari
 * view) and grants access; the app only ever receives an app password, never the user's password.
 * Closing the Safari view or `lifetime` aborting cancels it; it gives up after 20 minutes.
 */
export async function browserLogin(input: string, lifetime?: AbortSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  lifetime?.addEventListener('abort', cancel);
  let open = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (lifetime?.aborted) throw new Error('Login cancelled');
    const start = await startLoginFlow(input, APP_USER_AGENT, controller.signal);
    if (controller.signal.aborted) throw new Error('Login cancelled');
    open = true;
    void WebBrowser.openBrowserAsync(start.loginUrl, { dismissButtonStyle: 'cancel' }).then(
      result => {
        if (result.type === 'cancel' || result.type === 'dismiss') {
          open = false;
          cancel();
        }
      },
      () => { open = false; cancel(); },
    );
    const cancelled = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Login flow timed out (20 minutes)')), 20 * 60 * 1000);
      controller.signal.addEventListener('abort', () => reject(new Error('Login cancelled')), { once: true });
    });
    const account = await Promise.race([pollLoginFlow(start, { signal: controller.signal }), cancelled]);
    if (controller.signal.aborted) throw new Error('Login cancelled');
    return account;
  } finally {
    clearTimeout(timeout);
    lifetime?.removeEventListener('abort', cancel);
    cancel();
    if (open) await WebBrowser.dismissBrowser().catch(() => {});
  }
}
