#!/usr/bin/env bash
# Leak check: run before every `git push`.
#
#   scripts/leak-check.sh            # compares against origin/main
#   LEAK_CHECK_BASE=origin/foo scripts/leak-check.sh
#
# Exit 0: nothing found. Exit 1: something found, do not push. Exit 2: the check could not run
# (bad config, unknown base ref, git failure), do not push.
#
# Looks for the Nextcloud server host, the app password and the login name (any case) in:
#   - the lines added by `git diff <base>...HEAD` (what a push would publish), and file names,
#   - the lines added in the staged and the unstaged diff, and file names,
#   - the commit messages of `<base>..HEAD`.
# The secrets come from ~/.config/nc-tasks-spike/ (config.json: server; credentials.json: server,
# loginName, appPassword; NC_SPIKE_CONFIG_DIR overrides the directory). A missing file skips its
# checks with a warning; a malformed one is an error.
#
# Output never contains a secret: hits are reported as kind plus file:line (or commit plus message
# line). A file whose name holds a secret is shown as "file #N" (its position in that diff).
# Errors are fixed messages; nothing from the config files or from git's own errors is echoed.
#
# One exception, for the login name only: the app's public identifiers in app.json (EAS owner,
# iOS bundle id, Android package) may contain it by the user's choice. A login occurrence is
# excused only when it lies inside a whole public identifier that is longer than the login (e.g.
# a bundle id "global.<login>.app"). An identifier equal to the login is excused only in its own
# field of app.json. The host and the app password are never excused.
#
# Secrets never appear on a command line (other processes can read those): node reads them from
# the files itself.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

exec node - "${LEAK_CHECK_BASE:-origin/main}" <<'EOF'
'use strict';
const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');

/** An error whose message is fixed text, safe to print. */
class Failure extends Error {}
const fail = (message) => {
  throw new Failure(message);
};
const warn = (message) => console.error(`leak-check: warning: ${message}`);

const LOGIN = 'login name';

// ---- secrets ------------------------------------------------------------------------------

function readJsonObject(dir, name) {
  const path = join(dir, name);
  if (!existsSync(path)) {
    warn(`${name} not found in the config directory, skipping its checks`);
    return undefined;
  }
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    fail(`${name} could not be read`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail(`${name} is not valid JSON`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${name} is not a JSON object`);
  return value;
}

function optionalString(obj, key, name) {
  const value = obj[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') fail(`${key} in ${name} is not a string`);
  return value;
}

function hostnameOf(url, name) {
  let hostname;
  try {
    hostname = new URL(url).hostname;
  } catch {
    fail(`the server in ${name} is not a valid URL`);
  }
  if (!hostname) fail(`the server in ${name} is not a valid URL`);
  return hostname;
}

/** [{ kind, value }], values lowercased (all matching ignores case); `kind` is what gets printed. */
function loadSecrets() {
  const dir = process.env.NC_SPIKE_CONFIG_DIR || join(homedir(), '.config', 'nc-tasks-spike');
  const secrets = [];
  const add = (kind, value) => {
    const lower = value.toLowerCase();
    if (!secrets.some((s) => s.kind === kind && s.value === lower)) secrets.push({ kind, value: lower });
  };
  const config = readJsonObject(dir, 'config.json');
  if (config) {
    const server = optionalString(config, 'server', 'config.json');
    if (server) add('server host', hostnameOf(server, 'config.json'));
  }
  const credentials = readJsonObject(dir, 'credentials.json');
  if (credentials) {
    const server = optionalString(credentials, 'server', 'credentials.json');
    if (server) add('server host', hostnameOf(server, 'credentials.json'));
    const password = optionalString(credentials, 'appPassword', 'credentials.json');
    if (password) add('app password', password);
    const login = optionalString(credentials, 'loginName', 'credentials.json');
    if (login) add(LOGIN, login);
  }
  return secrets;
}

// ---- public identifiers (login exception) -------------------------------------------------

const APP_JSON_FIELDS = ['owner', 'bundleIdentifier', 'package'];

/** [{ field, id }] from the working tree's app.json, ids lowercased. */
function loadPublicIds() {
  let expo;
  try {
    expo = JSON.parse(readFileSync('app.json', 'utf8')).expo;
  } catch {
    warn('app.json could not be read; no public identifiers are excused');
    return [];
  }
  const values = { owner: expo?.owner, bundleIdentifier: expo?.ios?.bundleIdentifier, package: expo?.android?.package };
  return APP_JSON_FIELDS.filter((f) => typeof values[f] === 'string' && values[f]).map((f) => ({
    field: f,
    id: values[f].toLowerCase(),
  }));
}

/** For a line of app.json: { field, value } when it is one of the public-id fields, else undefined. */
function appJsonField(text) {
  const m = /^\s*"(owner|bundleIdentifier|package)"\s*:\s*"([^"\\]*)"\s*,?\s*$/.exec(text);
  return m ? { field: m[1], value: m[2].toLowerCase() } : undefined;
}

const ID_CHAR = /[a-z0-9_-]/;
/** Is there an identifier boundary before index i (a "." counts as part of an identifier when it joins two parts)? */
function boundaryBefore(s, i) {
  if (i === 0) return true;
  const c = s[i - 1];
  if (ID_CHAR.test(c)) return false;
  return !(c === '.' && i >= 2 && ID_CHAR.test(s[i - 2]));
}
function boundaryAfter(s, j) {
  if (j >= s.length) return true;
  const c = s[j];
  if (ID_CHAR.test(c)) return false;
  return !(c === '.' && j + 1 < s.length && ID_CHAR.test(s[j + 1]));
}

function indexesOf(haystack, needle) {
  const out = [];
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1)) out.push(i);
  return out;
}

// ---- matching -----------------------------------------------------------------------------

function makeMatcher(secrets, publicIds) {
  /** Ranges of `lower` where the login may stand: inside a whole public identifier. */
  function excusedRanges(lower, login, field) {
    const ranges = [];
    for (const { field: idField, id } of publicIds) {
      if (!id.includes(login)) continue;
      // An identifier equal to the login is excused only in its own field of app.json.
      if (id === login && !(field && field.field === idField && field.value === id)) continue;
      for (const i of indexesOf(lower, id)) {
        const j = i + id.length;
        if (boundaryBefore(lower, i) && boundaryAfter(lower, j)) ranges.push([i, j]);
      }
    }
    return ranges;
  }

  function loginFound(lower, login, field) {
    const at = indexesOf(lower, login);
    if (at.length === 0) return false;
    const ranges = excusedRanges(lower, login, field);
    return at.some((i) => !ranges.some(([a, b]) => a <= i && i + login.length <= b));
  }

  return {
    /** Kinds of secret in `text`; `field` is set for public-id lines of app.json. */
    kindsIn(text, field) {
      const lower = text.toLowerCase();
      const kinds = [];
      for (const s of secrets) {
        const found = s.kind === LOGIN ? loginFound(lower, s.value, field) : lower.includes(s.value);
        if (found && !kinds.includes(s.kind)) kinds.push(s.kind);
      }
      return kinds;
    },
    /** Does `text` contain any secret at all, excused or not? (Decides whether a path may be printed.) */
    mentionsAny(text) {
      const lower = text.toLowerCase();
      return secrets.some((s) => lower.includes(s.value));
    },
  };
}

// ---- git ----------------------------------------------------------------------------------

function git(args, what) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error || r.status !== 0) fail(`${what} failed`);
  return r.stdout;
}

/** A path from a diff header, without git's quoting and its "b/" prefix. */
function headerPath(raw) {
  let p = raw;
  if (p.length >= 2 && p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  return p.startsWith('b/') ? p.slice(2) : p;
}

/**
 * Scans one unified diff (git diff -U0): file names (from the headers of each file's block) and
 * added lines. Header lines are only read before a block's first hunk, so a content line that
 * starts with "++" is content.
 */
function scanDiff(label, diff, matcher, hits) {
  let n = 0;
  let block;
  let inHunk = false;
  let line = 0;

  const finishHeader = () => {
    if (!block || block.done) return;
    block.done = true;
    // Without a "+++"/"rename to"/"copy to" line (empty new file, mode change), the names are only
    // in the "diff --git" line; a deleted file's old name is already public.
    const names = block.names.length > 0 || block.deleted ? block.names : [block.gitLine];
    const kinds = new Set(names.flatMap((name) => matcher.kindsIn(name)));
    for (const kind of kinds) hits.push(`${label}: ${kind} in the name of file #${block.n}`);
    const path = block.names[block.names.length - 1];
    block.path = path;
    block.display = path !== undefined && !names.some((name) => matcher.mentionsAny(name)) ? path : `file #${block.n} (name withheld)`;
  };

  for (const text of diff.split('\n')) {
    if (text.startsWith('diff --git ')) {
      finishHeader();
      n += 1;
      block = { n, gitLine: text.slice('diff --git '.length), names: [], deleted: false, done: false };
      inHunk = false;
      continue;
    }
    if (!block) continue;
    if (!inHunk) {
      if (!text.startsWith('@@')) {
        if (text.startsWith('+++ ')) {
          if (text !== '+++ /dev/null') block.names.push(headerPath(text.slice(4)));
        } else if (text.startsWith('rename to ')) {
          block.names.push(headerPath(text.slice('rename to '.length)));
        } else if (text.startsWith('copy to ')) {
          block.names.push(headerPath(text.slice('copy to '.length)));
        } else if (text.startsWith('deleted file mode')) {
          block.deleted = true;
        }
        continue;
      }
      finishHeader();
      inHunk = true;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (text.startsWith('+')) {
      const content = text.slice(1);
      const field = block.path === 'app.json' ? appJsonField(content) : undefined;
      for (const kind of matcher.kindsIn(content, field)) hits.push(`${label}: ${kind} at ${block.display}:${line}`);
      line += 1;
    } else if (text.startsWith(' ')) {
      line += 1;
    }
  }
  finishHeader();
}

// ---- main ---------------------------------------------------------------------------------

function main() {
  const base = process.argv[2];
  const secrets = loadSecrets();
  if (secrets.length === 0) {
    warn('nothing to check against');
    return 0;
  }
  const matcher = makeMatcher(secrets, loadPublicIds());

  const verify = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { stdio: 'ignore' });
  if (verify.error || verify.status !== 0) fail('the base ref does not exist (fetch origin, or set LEAK_CHECK_BASE)');

  const diffArgs = ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', '--text', '--find-renames', '-U0'];
  const hits = [];
  scanDiff(`${base}...HEAD`, git([...diffArgs, `${base}...HEAD`], 'git diff against the base'), matcher, hits);
  scanDiff('staged', git([...diffArgs, '--cached'], 'git diff --cached'), matcher, hits);
  scanDiff('unstaged', git(diffArgs, 'git diff'), matcher, hits);

  for (const sha of git(['rev-list', `${base}..HEAD`], 'git rev-list').split('\n').filter(Boolean)) {
    git(['log', '-1', '--format=%B', sha], 'git log')
      .split('\n')
      .forEach((text, i) => {
        for (const kind of matcher.kindsIn(text)) hits.push(`commit ${sha.slice(0, 10)}: ${kind} in message line ${i + 1}`);
      });
  }

  if (hits.length > 0) {
    for (const h of hits) console.error(`leak-check: FOUND ${h}`);
    console.error(`leak-check: FAILED (${hits.length} hit${hits.length === 1 ? '' : 's'}). Do not push.`);
    return 1;
  }
  console.log(`leak-check: OK (${base}...HEAD, staged, unstaged, commit messages)`);
  return 0;
}

let code;
try {
  code = main();
} catch (error) {
  console.error(`leak-check: ERROR: ${error instanceof Failure ? error.message : 'unexpected failure (details withheld)'}`);
  console.error('leak-check: FAILED. Do not push.');
  code = 2;
}
process.exitCode = code;
EOF
