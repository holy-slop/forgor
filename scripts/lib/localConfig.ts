import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { NextcloudAccount } from '../../src/data/account';

/**
 * Server URL and app password for the Node scripts live OUTSIDE the repo (the repo is public):
 *   ~/.config/nc-tasks-spike/config.json       { "server": "https://..." }
 *   ~/.config/nc-tasks-spike/credentials.json  { server, loginName, appPassword }   (mode 0600)
 * Override the directory with NC_SPIKE_CONFIG_DIR.
 */
export const CONFIG_DIR = process.env.NC_SPIKE_CONFIG_DIR ?? join(homedir(), '.config', 'nc-tasks-spike');
const CONFIG = join(CONFIG_DIR, 'config.json');
const CREDENTIALS = join(CONFIG_DIR, 'credentials.json');

function readJson<T>(path: string): T | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : undefined;
}

export function configuredServer(): string {
  const server = process.env.NC_SERVER ?? readJson<{ server?: string }>(CONFIG)?.server;
  if (!server) throw new Error(`No server configured: put {"server": "https://..."} in ${CONFIG}`);
  return server;
}

export function loadAccount(): NextcloudAccount {
  const account = readJson<NextcloudAccount>(CREDENTIALS);
  if (!account?.appPassword) throw new Error('No credentials yet: run `npm run nc:login` first');
  return account;
}

export function saveAccount(account: NextcloudAccount): void {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CREDENTIALS, `${JSON.stringify(account, null, 2)}\n`, { mode: 0o600 });
  chmodSync(CREDENTIALS, 0o600);
}
