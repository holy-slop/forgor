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
# Output never contains a secret, nor anything else that could: labels are fixed ("base...HEAD",
# "staged", "unstaged", "commit #N" counted newest first as in `git log`), never the base ref,
# branch names or commit ids. Hits are reported as kind plus file:line; a file whose name holds a
# secret is shown as "file #N" (its position in that diff). Errors are fixed messages; nothing from
# the config files or from git's own errors is echoed.
#
# One exemption, for the login name only: the app's public identifiers, which the user chose and
# which may contain it. A login occurrence in an added line of the top-level app.json is exempt
# when it lies inside the string value at exactly expo.owner, expo.ios.bundleIdentifier or
# expo.android.package (found by parsing that version of app.json; a duplicate key or invalid JSON
# exempts nothing). Every other occurrence fails: other keys (also nested ones like
# expo.extra.owner), other files, file names, commit messages. The host and the app password are
# never exempt.
#
# Secrets never appear on a command line (other processes can read those): node reads them from
# the files itself.
set -euo pipefail

if ! top=$(git rev-parse --show-toplevel 2> /dev/null); then
  echo 'leak-check: ERROR: not inside a git repository' >&2
  echo 'leak-check: FAILED. Do not push.' >&2
  exit 2
fi
cd "$top"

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

// ---- the login exemption: exact JSON paths in app.json -------------------------------------

/** The only places the login may appear: these string values of the top-level app.json. */
const EXEMPT_PATHS = [
  ['expo', 'owner'],
  ['expo', 'ios', 'bundleIdentifier'],
  ['expo', 'android', 'package'],
];

/**
 * Offsets [start, end) of the characters between the quotes of the string values at EXEMPT_PATHS
 * in a JSON text. undefined when the text is not valid JSON or has a duplicate key anywhere (a
 * duplicate could hide a second value at the same path).
 */
function exemptSpans(text) {
  const wanted = new Set(EXEMPT_PATHS.map((p) => JSON.stringify(p)));
  const spans = [];
  let i = 0;
  const invalid = () => {
    throw new SyntaxError('invalid');
  };
  const skipSpace = () => {
    while (i < text.length && ' \t\n\r'.includes(text[i])) i += 1;
  };
  const string = () => {
    if (text[i] !== '"') invalid();
    const start = i + 1;
    for (i = start; ; i += 1) {
      if (i >= text.length) invalid();
      if (text[i] === '"') break;
      if (text[i] === '\\') i += 1;
      else if (text[i] < ' ') invalid();
    }
    const end = i;
    i += 1;
    return { start, end, value: JSON.parse(text.slice(start - 1, end + 1)) };
  };
  const value = (path) => {
    skipSpace();
    const c = text[i];
    if (c === '{' || c === '[') {
      const object = c === '{';
      const close = object ? '}' : ']';
      const keys = new Set();
      i += 1;
      skipSpace();
      if (text[i] === close) {
        i += 1;
        return;
      }
      for (let index = 0; ; index += 1) {
        let key = index;
        if (object) {
          skipSpace();
          key = string().value;
          if (keys.has(key)) invalid();
          keys.add(key);
          skipSpace();
          if (text[i] !== ':') invalid();
          i += 1;
        }
        value([...path, key]);
        skipSpace();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        if (text[i] === close) {
          i += 1;
          return;
        }
        invalid();
      }
    }
    if (c === '"') {
      const { start, end } = string();
      if (wanted.has(JSON.stringify(path))) spans.push([start, end]);
      return;
    }
    const literal = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i));
    if (!literal) invalid();
    i += literal[0].length;
  };
  try {
    value([]);
    skipSpace();
    if (i !== text.length) invalid();
    return spans;
  } catch {
    return undefined;
  }
}

/** Start offset of each line (1-based line n starts at starts[n - 1]). */
function lineStarts(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

function indexesOf(haystack, needle) {
  const out = [];
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1)) out.push(i);
  return out;
}

// ---- matching -----------------------------------------------------------------------------

function makeMatcher(secrets) {
  return {
    /**
     * Kinds of secret in `text`. `exempt(index, length)`, if given, says whether a login
     * occurrence at that index of `text` lies inside an exempt app.json value.
     */
    kindsIn(text, exempt) {
      const lower = text.toLowerCase();
      // Offsets in `lower` match `text` only if lowercasing kept the length; otherwise no exemption.
      const canExempt = exempt !== undefined && lower.length === text.length;
      const kinds = [];
      for (const s of secrets) {
        const at = indexesOf(lower, s.value);
        const found = s.kind === LOGIN && canExempt ? at.some((i) => !exempt(i, s.value.length)) : at.length > 0;
        if (found && !kinds.includes(s.kind)) kinds.push(s.kind);
      }
      return kinds;
    },
    /** Does `text` contain any secret at all? (Decides whether a path may be printed.) */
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

/**
 * For the app.json block of one diff: a function (line number, added line) -> exempt(index, length),
 * using the new version of app.json on that diff's side. undefined (nothing exempt) when that
 * version can't be read, is not valid JSON or has a duplicate key, or when a line doesn't match it.
 */
function appJsonExemption(label, newAppJson) {
  const text = newAppJson();
  const spans = text === undefined ? undefined : exemptSpans(text);
  if (spans === undefined) {
    warn(`app.json (${label}): unreadable, invalid JSON or a duplicate key; nothing in it is exempt`);
    return undefined;
  }
  const starts = lineStarts(text);
  return (lineNumber, content) => {
    const start = starts[lineNumber - 1];
    if (start === undefined || text.slice(start, start + content.length) !== content) return undefined;
    const end = start + content.length;
    if (end < text.length && text[end] !== '\n') return undefined;
    return (index, length) => spans.some(([a, b]) => a <= start + index && start + index + length <= b);
  };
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
function scanDiff(label, diff, matcher, hits, newAppJson) {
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
    block.exempt = path === 'app.json' ? appJsonExemption(label, newAppJson) : undefined;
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
      const exempt = block.exempt ? block.exempt(line, content) : undefined;
      for (const kind of matcher.kindsIn(content, exempt)) hits.push(`${label}: ${kind} at ${block.display}:${line}`);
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
  const matcher = makeMatcher(secrets);

  const verify = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { stdio: 'ignore' });
  if (verify.error || verify.status !== 0) fail('the base ref does not exist (fetch origin, or set LEAK_CHECK_BASE)');

  const diffArgs = ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', '--text', '--find-renames', '-U0'];
  const hits = [];
  // The new side of each diff: HEAD, the index, the working tree.
  const fromGit = (spec) => () => {
    const r = spawnSync('git', ['show', spec], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] });
    return r.error || r.status !== 0 ? undefined : r.stdout;
  };
  const fromWorkTree = () => {
    try {
      return readFileSync('app.json', 'utf8');
    } catch {
      return undefined;
    }
  };
  scanDiff('base...HEAD', git([...diffArgs, `${base}...HEAD`], 'git diff against the base'), matcher, hits, fromGit('HEAD:app.json'));
  scanDiff('staged', git([...diffArgs, '--cached'], 'git diff --cached'), matcher, hits, fromGit(':app.json'));
  scanDiff('unstaged', git(diffArgs, 'git diff'), matcher, hits, fromWorkTree);

  // Numbered newest first, as `git log <base>..HEAD` lists them; no commit ids in the output.
  const shas = git(['rev-list', `${base}..HEAD`], 'git rev-list').split('\n').filter(Boolean);
  shas.forEach((sha, n) => {
    git(['log', '-1', '--format=%B', sha], 'git log')
      .split('\n')
      .forEach((text, i) => {
        for (const kind of matcher.kindsIn(text)) hits.push(`commit #${n + 1}: ${kind} in message line ${i + 1}`);
      });
  });

  if (hits.length > 0) {
    for (const h of hits) console.error(`leak-check: FOUND ${h}`);
    console.error(`leak-check: FAILED (${hits.length} hit${hits.length === 1 ? '' : 's'}). Do not push.`);
    return 1;
  }
  console.log('leak-check: OK (base...HEAD, staged, unstaged, commit messages)');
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
