#!/usr/bin/env bash
# Leak check: run before every `git push`.
#
#   scripts/leak-check.sh            # compares against origin/main
#   LEAK_CHECK_BASE=origin/foo scripts/leak-check.sh
#
# Fails (exit 1) if the Nextcloud server host, the app password or the login name appears in:
#   - the lines added by `git diff <base>...HEAD` (what a push would publish),
#   - the lines added in the staged or the unstaged diff,
#   - the commit messages of `<base>..HEAD`.
# The secrets come from ~/.config/nc-tasks-spike/ (config.json: server; credentials.json: loginName,
# appPassword; NC_SPIKE_CONFIG_DIR overrides the directory). A missing file skips its checks with a
# warning. Hits are reported as file and line (or commit and line) only, never with the secret.
#
# The app's public identifiers from app.json (EAS owner, bundle id, Android package) are masked
# before matching: they may contain the login name by the user's choice.
#
# Secrets never appear on a command line (other processes can read those): node reads them from
# the files itself.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

exec node - "${LEAK_CHECK_BASE:-origin/main}" <<'EOF'
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');

const base = process.argv[2];
const dir = process.env.NC_SPIKE_CONFIG_DIR || join(homedir(), '.config', 'nc-tasks-spike');
const warn = (m) => console.error(`leak-check: warning: ${m}`);

function readJson(name) {
  const path = join(dir, name);
  if (!existsSync(path)) {
    warn(`${path} not found, skipping its checks`);
    return undefined;
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** { kind, value, caseless } — `kind` is what gets printed, never `value`. */
const secrets = [];
const config = readJson('config.json');
if (config && config.server) secrets.push({ kind: 'server host', value: new URL(config.server).host, caseless: true });
const credentials = readJson('credentials.json');
if (credentials) {
  if (credentials.server) secrets.push({ kind: 'server host', value: new URL(credentials.server).host, caseless: true });
  if (credentials.appPassword) secrets.push({ kind: 'app password', value: credentials.appPassword, caseless: false });
  if (credentials.loginName) secrets.push({ kind: 'login name', value: credentials.loginName, caseless: true });
}
for (let i = secrets.length - 1; i >= 0; i--) {
  const s = secrets[i];
  if (secrets.findIndex((t) => t.kind === s.kind && t.value.toLowerCase() === s.value.toLowerCase()) < i) secrets.splice(i, 1);
}
if (secrets.length === 0) {
  warn('nothing to check against');
  process.exit(0);
}

const publicIds = [];
try {
  const expo = JSON.parse(readFileSync('app.json', 'utf8')).expo ?? {};
  for (const id of [expo.owner, expo.ios?.bundleIdentifier, expo.android?.package]) {
    if (typeof id === 'string' && id) publicIds.push(id.toLowerCase());
  }
} catch {
  // no app.json: nothing to mask
}

function mask(line) {
  let out = line;
  for (const id of publicIds) out = out.split(id).join(' ');
  return out;
}

function kindsIn(line) {
  const lower = line.toLowerCase();
  const masked = mask(lower);
  return secrets
    .filter((s) => (s.caseless ? masked.includes(s.value.toLowerCase()) : line.includes(s.value)))
    .map((s) => s.kind);
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 });
const hits = [];

/** Added lines of a unified diff, with their file and new line number. */
function scanDiff(label, diff) {
  let file = '?';
  let line = 0;
  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ ')) {
      file = text.slice(4).replace(/^b\//, '');
      for (const kind of kindsIn(file)) hits.push(`${label}: ${kind} in the file name ${file}`);
      continue;
    }
    if (text.startsWith('rename to ') || text.startsWith('copy to ')) {
      for (const kind of kindsIn(text)) hits.push(`${label}: ${kind} in a file name`);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (text.startsWith('+')) {
      for (const kind of kindsIn(text.slice(1))) hits.push(`${label}: ${kind} at ${file}:${line}`);
      line++;
    } else if (text.startsWith(' ')) {
      line++;
    }
  }
}

const diffArgs = ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', '-U0'];
scanDiff(`${base}...HEAD`, git(...diffArgs, `${base}...HEAD`));
scanDiff('staged', git(...diffArgs, '--cached'));
scanDiff('unstaged', git(...diffArgs));

for (const sha of git('rev-list', `${base}..HEAD`).split('\n').filter(Boolean)) {
  git('log', '-1', '--format=%B', sha)
    .split('\n')
    .forEach((text, i) => {
      for (const kind of kindsIn(text)) hits.push(`commit ${sha.slice(0, 10)}: ${kind} in message line ${i + 1}`);
    });
}

if (hits.length > 0) {
  for (const h of hits) console.error(`leak-check: FOUND ${h}`);
  console.error(`leak-check: FAILED (${hits.length} hit${hits.length === 1 ? '' : 's'}). Do not push.`);
  process.exit(1);
}
console.log(`leak-check: OK (${base}...HEAD, staged, unstaged, commit messages)`);
EOF
