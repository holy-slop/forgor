/**
 * Sign the Node scripts in with Nextcloud Login Flow v2 and store the app password locally
 * (~/.config/nc-tasks-spike/credentials.json, mode 0600). Never prints the app password.
 *
 *   npm run nc:login
 *
 * Open the printed URL in a browser, sign in, grant access. The app password then shows up as
 * "Tasks Spike scripts" under Settings -> Security and can be revoked there.
 */
import { pollLoginFlow, startLoginFlow } from '../src/data/loginFlow';
import { configuredServer, saveAccount } from './lib/localConfig';

async function main() {
  const start = await startLoginFlow(configuredServer(), 'Tasks Spike scripts (Node)');
  console.log('Open this URL in your browser, sign in and grant access (valid 20 min):');
  console.log(start.loginUrl);
  const account = await pollLoginFlow(start);
  saveAccount(account);
  console.log('Access granted. App password saved locally (not printed).');
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
