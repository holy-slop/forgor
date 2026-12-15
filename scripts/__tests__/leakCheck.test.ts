/**
 * End-to-end tests for scripts/leak-check.sh: each test builds a throwaway git repo with synthetic
 * secrets in a throwaway config directory (HOME points there too, so the real config is never
 * read), runs the script, and checks its exit code and both output streams.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const SCRIPT = resolve(__dirname, '../leak-check.sh');

const HOST = 'cloud.fake-host.test';
const LOGIN = 'fakeuser';
const PASSWORD = 'Fake-AppPass-12345';

const OK = 'leak-check: OK (base...HEAD, staged, unstaged, commit messages)\n';

const APP_JSON = {
  expo: {
    name: 'App',
    owner: 'fakeuserdev',
    ios: { bundleIdentifier: 'global.fakeuser.app' },
    android: { package: 'global.fakeuser.app' },
  },
};

let root: string;
let repo: string;
let cfg: string;
/** Built by hand (no inherited variables); includes NODE_ENV, which Expo's types require. */
let env: NodeJS.ProcessEnv;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' });
}

function write(rel: string, content: string) {
  const path = join(repo, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function writeConfig(name: string, content: string) {
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, name), content);
}

function writeAppJson(expo: Record<string, unknown>) {
  write('app.json', `${JSON.stringify({ expo }, null, 2)}\n`);
}

/** 1-based line of the first line of app.json that contains `needle`. */
function appJsonLine(needle: string): number {
  const lines = git('show', ':app.json').split('\n');
  return lines.findIndex((l) => l.includes(needle)) + 1;
}

function commit(message: string) {
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', message);
}

function run(extraEnv: Record<string, string> = {}, cwd = repo) {
  const r = spawnSync('bash', [SCRIPT], { cwd, env: { ...env, ...extraEnv }, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Neither stream may contain a secret (in any case) or the config directory's path. */
function expectNoSecrets(out: { stdout: string; stderr: string }) {
  for (const stream of [out.stdout, out.stderr]) {
    const lower = stream.toLowerCase();
    expect(lower).not.toContain(HOST);
    expect(lower).not.toContain(LOGIN);
    expect(lower).not.toContain(PASSWORD.toLowerCase());
    expect(stream).not.toContain(root);
  }
}

function found(stderr: string): string[] {
  return stderr
    .split('\n')
    .filter((l) => l.startsWith('leak-check: FOUND '))
    .map((l) => l.slice('leak-check: FOUND '.length));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'leak-check-test-'));
  repo = join(root, 'repo');
  cfg = join(root, 'cfg');
  const home = join(root, 'home');
  mkdirSync(repo);
  mkdirSync(home);
  env = {
    NODE_ENV: 'test',
    PATH: process.env.PATH,
    HOME: home,
    LANG: 'C',
    NC_SPIKE_CONFIG_DIR: cfg,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
  git('init', '-q', '-b', 'main');
  write('app.json', `${JSON.stringify(APP_JSON, null, 2)}\n`);
  write('README.md', 'hello\n');
  commit('initial');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeConfig('config.json', JSON.stringify({ server: `https://${HOST}/nc` }));
  writeConfig('credentials.json', JSON.stringify({ server: `https://${HOST}/nc`, loginName: LOGIN, appPassword: PASSWORD }));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('leak-check.sh', () => {
  it('passes a clean branch: OK on stdout, nothing on stderr', () => {
    write('src/a.ts', 'export const a = 1;\n');
    commit('Add a');
    expect(run()).toEqual({ status: 0, stdout: OK, stderr: '' });
  });

  it('finds the host, the app password and the login name in committed lines, by file:line only', () => {
    write('src/a.ts', `const ok = 1;\nconst url = 'https://${HOST.toUpperCase()}/x';\nconst p = '${PASSWORD}';\nconst u = '${LOGIN}';\n`);
    commit('Add a');
    const out = run();
    expect(out.status).toBe(1);
    expect(out.stdout).toBe('');
    expect(found(out.stderr)).toEqual([
      'base...HEAD: server host at src/a.ts:2',
      'base...HEAD: app password at src/a.ts:3',
      'base...HEAD: login name at src/a.ts:4',
    ]);
    expectNoSecrets(out);
  });

  it('scans staged and unstaged changes', () => {
    write('staged.txt', `${PASSWORD}\n`);
    git('add', 'staged.txt');
    write('README.md', `hello\n${HOST}\n`);
    const out = run();
    expect(out.status).toBe(1);
    expect(found(out.stderr)).toEqual(['staged: app password at staged.txt:1', 'unstaged: server host at README.md:2']);
    expectNoSecrets(out);
  });

  it('never prints a file name that contains a secret, also for content hits in that file', () => {
    write(`notes/${LOGIN}-notes.md`, `pw ${PASSWORD}\n`); // name and content
    write(`docs/${HOST}.md`, ''); // a new empty file has no "+++" line
    git('mv', 'README.md', `${LOGIN.toUpperCase()}.md`); // pure rename
    commit('Add notes');
    const out = run();
    expect(out.status).toBe(1);
    expect(found(out.stderr).sort()).toEqual(
      [
        'base...HEAD: login name in the name of file #1',
        'base...HEAD: server host in the name of file #2',
        'base...HEAD: login name in the name of file #3',
        'base...HEAD: app password at file #3 (name withheld):1',
      ].sort()
    );
    expectNoSecrets(out);
  });

  it('reads a content line starting with "++" as content, not as a file header', () => {
    write('a.txt', `++ ${LOGIN}\n`);
    commit('Add a');
    const out = run();
    expect(out.status).toBe(1);
    expect(found(out.stderr)).toEqual(['base...HEAD: login name at a.txt:1']);
    expectNoSecrets(out);
  });

  it('reports commit messages by commit number (newest first) and line only', () => {
    commit(`Deploy to ${HOST}`);
    commit(`Clean subject\n\nas ${LOGIN}`);
    const out = run();
    expect(out.status).toBe(1);
    expect(found(out.stderr)).toEqual([
      'commit #1: login name in message line 3',
      'commit #2: server host in message line 1',
    ]);
    expectNoSecrets(out);
  });

  it('never prints the base ref or branch names, even when they hold secrets', () => {
    const base = `${LOGIN}-${HOST}`;
    git('branch', base, 'HEAD');
    git('checkout', '-q', '-b', `${LOGIN}/${HOST}`);
    write('src/a.ts', 'export const a = 1;\n');
    commit('Add a');
    expect(run({ LEAK_CHECK_BASE: base })).toEqual({ status: 0, stdout: OK, stderr: '' });

    write('src/a.ts', `export const a = '${PASSWORD}';\n`);
    commit('Change a');
    const out = run({ LEAK_CHECK_BASE: base });
    expect(out.status).toBe(1);
    expect(found(out.stderr)).toEqual(['base...HEAD: app password at src/a.ts:1']);
    expectNoSecrets(out);
  });

  describe('the login is exempt only inside expo.owner, expo.ios.bundleIdentifier and expo.android.package of app.json', () => {
    it('passes changes to exactly those values (here the owner equals the login)', () => {
      writeAppJson({
        ...APP_JSON.expo,
        owner: LOGIN,
        ios: { bundleIdentifier: 'global.fakeuser.next' },
        android: { package: 'global.fakeuser.next' },
      });
      commit('New public ids');
      expect(run()).toEqual({ status: 0, stdout: OK, stderr: '' });
    });

    it('uses the staged app.json for the staged diff and the working tree for the unstaged one', () => {
      writeAppJson({ ...APP_JSON.expo, owner: LOGIN });
      git('add', 'app.json');
      writeAppJson({ ...APP_JSON.expo, owner: LOGIN, android: { package: 'global.fakeuser.next' } });
      expect(run()).toEqual({ status: 0, stdout: OK, stderr: '' });
    });

    it('flags the same values anywhere else: other files, other app.json fields, commit messages', () => {
      write('.eas/workflows/e2e.yml', 'run: bash e2e/demo-smoke.sh global.fakeuser.app out\n');
      write('docs/notes.md', 'Built by fakeuserdev.\n');
      writeAppJson({ ...APP_JSON.expo, slug: 'global.fakeuser.app' });
      commit('Rename the app to global.fakeuser.app');
      const out = run();
      expect(out.status).toBe(1);
      expect(found(out.stderr)).toEqual([
        'base...HEAD: login name at .eas/workflows/e2e.yml:1',
        `base...HEAD: login name at app.json:${appJsonLine('"slug"')}`,
        'base...HEAD: login name at docs/notes.md:1',
        'commit #1: login name in message line 1',
      ]);
      expectNoSecrets(out);
    });

    it('flags a nested duplicate key (expo.extra.owner) equal to the login, on its own line', () => {
      writeAppJson({ ...APP_JSON.expo, owner: LOGIN, extra: { owner: LOGIN } });
      commit('Add extra');
      const lines = git('show', ':app.json').split('\n');
      const nested = lines.findIndex((l, i) => i > 0 && l.includes(`"owner": "${LOGIN}"`) && lines[i - 1].includes('"extra"')) + 1;
      const out = run();
      expect(out.status).toBe(1);
      expect(found(out.stderr)).toEqual([`base...HEAD: login name at app.json:${nested}`]);
      expectNoSecrets(out);
    });

    it('flags the login elsewhere on the line of an exempt value', () => {
      write('app.json', `{\n  "expo": {\n    "owner": "fakeuserdev", "description": "by ${LOGIN}"\n  }\n}\n`);
      commit('Describe');
      const out = run();
      expect(out.status).toBe(1);
      expect(found(out.stderr)).toEqual(['base...HEAD: login name at app.json:3']);
      expectNoSecrets(out);
    });

    it('exempts nothing in an app.json with a duplicate key or invalid JSON', () => {
      write('app.json', `{\n  "expo": {\n    "owner": "${LOGIN}",\n    "owner": "fakeuserdev"\n  }\n}\n`);
      commit('Duplicate key');
      let out = run();
      expect(out.status).toBe(1);
      expect(found(out.stderr)).toEqual(['base...HEAD: login name at app.json:3', 'base...HEAD: login name at app.json:4']);
      expect(out.stderr).toMatch(/app\.json \(base\.\.\.HEAD\): unreadable, invalid JSON or a duplicate key/);
      expectNoSecrets(out);

      write('app.json', `{\n  "expo": {\n    "owner": "${LOGIN}",\n`);
      commit('Break app.json');
      out = run();
      expect(out.status).toBe(1);
      expect(found(out.stderr)).toEqual(['base...HEAD: login name at app.json:3']);
      expectNoSecrets(out);
    });

    it('never exempts the server host, even at those paths', () => {
      writeAppJson({ ...APP_JSON.expo, android: { package: `${HOST}.app` } });
      commit('Change the package');
      const out = run();
      expect(out.status).toBe(1);
      expect(found(out.stderr)).toEqual([`base...HEAD: server host at app.json:${appJsonLine('"package"')}`]);
      expectNoSecrets(out);
    });
  });

  describe('malformed input: a fixed error, exit 2, nothing echoed', () => {
    it.each<[string, string, string, RegExp]>([
      ['config.json', `{"server": "https://${HOST}/nc", ${PASSWORD}`, 'invalid JSON', /config\.json is not valid JSON/],
      ['credentials.json', `{"loginName": "${LOGIN}", "appPassword": "${PASSWORD}"`, 'invalid JSON', /credentials\.json is not valid JSON/],
      ['credentials.json', `["${LOGIN}", "${PASSWORD}"]`, 'not an object', /credentials\.json is not a JSON object/],
      ['config.json', JSON.stringify({ server: `${LOGIN} at ${HOST}` }), 'an invalid URL', /the server in config\.json is not a valid URL/],
      ['credentials.json', JSON.stringify({ server: `https://${HOST}/nc`, loginName: 42, appPassword: PASSWORD }), 'a non-string login', /loginName in credentials\.json is not a string/],
    ])('%s with %s', (file, content, _, message) => {
      writeConfig(file, content);
      const out = run();
      expect(out.status).toBe(2);
      expect(out.stdout).toBe('');
      expect(out.stderr).toMatch(message);
      expect(out.stderr).toMatch(/FAILED\. Do not push\./);
      expectNoSecrets(out);
    });

    it('an unknown base ref (git errors are not passed through)', () => {
      const out = run({ LEAK_CHECK_BASE: `origin/${LOGIN}-${HOST}` });
      expect(out.status).toBe(2);
      expect(out.stdout).toBe('');
      expect(out.stderr).toMatch(/the base ref does not exist/);
      expect(out.stderr).not.toMatch(/fatal:/);
      expectNoSecrets(out);
    });

    it('outside a git repository (whose path holds the login)', () => {
      const outside = join(root, `${LOGIN}-not-a-repo`);
      mkdirSync(outside);
      const out = run({}, outside);
      expect(out).toMatchObject({ status: 2, stdout: '' });
      expect(out.stderr).toBe('leak-check: ERROR: not inside a git repository\nleak-check: FAILED. Do not push.\n');
      expectNoSecrets(out);
    });
  });

  it('a missing config directory: warnings without paths, then OK', () => {
    rmSync(cfg, { recursive: true, force: true });
    const out = run();
    expect(out.status).toBe(0);
    expect(out.stderr).toMatch(/config\.json not found/);
    expect(out.stderr).toMatch(/nothing to check against/);
    expectNoSecrets(out);
  });
});
