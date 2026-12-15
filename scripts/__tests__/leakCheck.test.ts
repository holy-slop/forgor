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

function commit(message: string) {
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', message);
}

function run(extraEnv: Record<string, string> = {}) {
  const r = spawnSync('bash', [SCRIPT], { cwd: repo, env: { ...env, ...extraEnv }, encoding: 'utf8' });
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
    const out = run();
    expect(out).toMatchObject({ status: 0, stderr: '' });
    expect(out.stdout).toMatch(/^leak-check: OK/);
  });

  it('finds the host, the app password and the login name in committed lines, by file:line only', () => {
    write('src/a.ts', `const ok = 1;\nconst url = 'https://${HOST.toUpperCase()}/x';\nconst p = '${PASSWORD}';\nconst u = '${LOGIN}';\n`);
    commit('Add a');
    const out = run();
    expect(out.status).toBe(1);
    expect(out.stdout).toBe('');
    expect(found(out.stderr)).toEqual([
      'origin/main...HEAD: server host at src/a.ts:2',
      'origin/main...HEAD: app password at src/a.ts:3',
      'origin/main...HEAD: login name at src/a.ts:4',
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
        'origin/main...HEAD: login name in the name of file #1',
        'origin/main...HEAD: server host in the name of file #2',
        'origin/main...HEAD: login name in the name of file #3',
        'origin/main...HEAD: app password at file #3 (name withheld):1',
      ].sort()
    );
    expectNoSecrets(out);
  });

  it('reads a content line starting with "++" as content, not as a file header', () => {
    write('a.txt', `++ ${LOGIN}\n`);
    commit('Add a');
    const out = run();
    expect(out.status).toBe(1);
    expect(found(out.stderr)).toEqual(['origin/main...HEAD: login name at a.txt:1']);
    expectNoSecrets(out);
  });

  it('reports commit messages by commit and line only', () => {
    commit(`Deploy to ${HOST}\n\nas ${LOGIN}`);
    const sha = git('rev-parse', 'HEAD').slice(0, 10);
    const out = run();
    expect(out.status).toBe(1);
    expect(found(out.stderr)).toEqual([
      `commit ${sha}: server host in message line 1`,
      `commit ${sha}: login name in message line 3`,
    ]);
    expectNoSecrets(out);
  });

  it('allows the public app ids (bundle id, package, EAS owner) as whole identifiers', () => {
    write('.eas/workflows/e2e.yml', 'run: bash e2e/demo-smoke.sh global.fakeuser.app out\n');
    write('docs/notes.md', 'The bundle id is global.fakeuser.app.\nBuilt by fakeuserdev, see (`global.fakeuser.app`).\n');
    commit('Rename the app to global.fakeuser.app.\n\nEAS owner fakeuserdev.');
    const out = run();
    expect(out).toMatchObject({ status: 0, stderr: '' });
  });

  it('still finds the login next to a public id, in files and in commit messages', () => {
    write('src/a.ts', `const loginName = '${LOGIN}'; // global.fakeuser.app\n`);
    write('src/b.ts', `const id = 'global.fakeuser.app.${LOGIN}';\n`); // not the whole public id
    commit(`Sign in as ${LOGIN} for global.fakeuser.app`);
    const sha = git('rev-parse', 'HEAD').slice(0, 10);
    const out = run();
    expect(out.status).toBe(1);
    expect(found(out.stderr)).toEqual([
      'origin/main...HEAD: login name at src/a.ts:1',
      'origin/main...HEAD: login name at src/b.ts:1',
      `commit ${sha}: login name in message line 1`,
    ]);
    expectNoSecrets(out);
  });

  it('a login equal to the EAS owner is excused only in the owner field of app.json', () => {
    write('app.json', `${JSON.stringify({ expo: { ...APP_JSON.expo, owner: LOGIN } }, null, 2)}\n`);
    write('src/a.ts', `const loginName = '${LOGIN}';\n`);
    write('other.json', `{\n  "owner": "${LOGIN}"\n}\n`);
    commit(`Owner ${LOGIN}`);
    const sha = git('rev-parse', 'HEAD').slice(0, 10);
    const out = run();
    expect(out.status).toBe(1);
    expect(found(out.stderr)).toEqual([
      'origin/main...HEAD: login name at other.json:2',
      'origin/main...HEAD: login name at src/a.ts:1',
      `commit ${sha}: login name in message line 1`,
    ]);
    expectNoSecrets(out);
  });

  it('never excuses the server host, even inside a public id', () => {
    const appJson = { expo: { ...APP_JSON.expo, android: { package: `${HOST}.app` } } };
    write('app.json', `${JSON.stringify(appJson, null, 2)}\n`);
    commit('Change the package');
    const out = run();
    expect(out.status).toBe(1);
    expect(found(out.stderr)).toEqual([expect.stringMatching(/^origin\/main\.\.\.HEAD: server host at app\.json:\d+$/)]);
    expectNoSecrets(out);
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
  });

  it('an unreadable app.json excuses nothing (and says so)', () => {
    write('app.json', '{ not json');
    write('docs/notes.md', 'global.fakeuser.app\n');
    commit('Break app.json');
    const out = run();
    expect(out.status).toBe(1);
    expect(out.stderr).toMatch(/app\.json could not be read/);
    expect(found(out.stderr)).toEqual(['origin/main...HEAD: login name at docs/notes.md:1']);
    expectNoSecrets(out);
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
