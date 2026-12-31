/**
 * End-to-end tests for scripts/publish-release.sh with a fake `gh` first on the PATH. The fake keeps
 * its releases in a JSON file, logs every call, and fails or is overtaken where a test asks for it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const SCRIPT = resolve(__dirname, '../publish-release.sh');
const REPO = 'owner/app';
const NOTES =
  'iPhone (iOS 26 or later): import Forgor.ipa into SideStore or AltStore. Android (7 or later): install Forgor.apk.';

type Release = { notes: string; assets: string[]; draft?: boolean; prerelease?: boolean };
type State = {
  releases: Record<string, Release>;
  latest?: string;
  /** Subcommands that fail. */
  fail?: string[];
  /** The other workflow creates the release just before our `create` arrives. */
  overtaken?: boolean;
};

const FAKE_GH = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, 'state.json');
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify(args) + '\\n');
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const die = (message) => { console.error(message); process.exit(1); };
const option = (name) => args[args.indexOf(name) + 1];
if (args[0] !== 'release' || option('--repo') !== '${REPO}') die('unexpected call');
const [, command, tag] = args;
if (state.fail?.includes(command)) die('HTTP 502');
const release = state.releases[tag];
if (command === 'view') {
  if (!release) die('release not found');
  if (args.includes('--json'))
    console.log(release.draft ? 'draft' : release.prerelease ? 'prerelease' : 'published');
} else if (command === 'create') {
  if (state.overtaken) state.releases[tag] = { notes: 'from the other workflow', assets: [] };
  save();
  if (state.releases[tag]) die('HTTP 422: Release.tag_name already exists');
  state.releases[tag] = { notes: option('--notes'), assets: [] };
  if (!args.includes('--latest=false')) state.latest = tag;
} else if (command === 'upload') {
  if (!release) die('release not found');
  const names = args.slice(3).filter((arg) => arg.startsWith('/')).map((arg) => path.basename(arg));
  if (!args.includes('--clobber') && names.some((name) => release.assets.includes(name))) die('asset exists');
  release.assets = [...new Set([...release.assets, ...names])];
} else if (command === 'list') {
  if (state.latest) console.log(state.latest);
} else if (command === 'edit') {
  if (args.includes('--latest')) state.latest = tag;
} else die('unexpected command');
save();
`;

const IPA = '/build/Forgor.ipa';
const SOURCE = '/build/altstore.json';
const APK = '/build/Forgor.apk';

let bin: string;

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), 'publish-release-'));
  writeFileSync(join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
  writeFileSync(join(bin, 'calls.jsonl'), '');
});
afterEach(() => rmSync(bin, { recursive: true, force: true }));

const setState = (state: State) => writeFileSync(join(bin, 'state.json'), JSON.stringify(state));

function publish(...args: string[]) {
  writeFileSync(join(bin, 'calls.jsonl'), '');
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'test',
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    GITHUB_REPOSITORY: REPO,
  };
  const { status, stdout, stderr } = spawnSync(SCRIPT, args, { env, encoding: 'utf8' });
  const calls: string[][] = readFileSync(join(bin, 'calls.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const state: State = JSON.parse(readFileSync(join(bin, 'state.json'), 'utf8'));
  return { status, stdout, stderr, calls, commands: calls.map((call) => call[1]), state };
}
const publishIos = (tag: string) => publish(tag, 'latest', IPA, SOURCE);
const publishAndroid = (tag: string) => publish(tag, 'not-latest', APK);

const v1 = { notes: 'one', assets: ['Forgor.ipa', 'altstore.json'] };

describe('publish-release.sh', () => {
  it('creates a missing release from the existing tag, not latest, with notes for both files', () => {
    setState({ releases: { 'v1.0.0': v1 }, latest: 'v1.0.0' });
    const { status, calls, state } = publishAndroid('v1.1.0');
    expect(status).toBe(0);
    const create = calls.find((call) => call[1] === 'create');
    expect(create).toEqual(expect.arrayContaining(['v1.1.0', '--verify-tag', '--latest=false', 'Forgor v1.1.0']));
    expect(state.releases['v1.1.0']).toEqual({ notes: NOTES, assets: ['Forgor.apk'] });
    expect(state.latest).toBe('v1.0.0');
  });

  it('marks the release latest only after uploading, and only when asked to', () => {
    setState({ releases: {} });
    expect(publishAndroid('v1.0.0').commands).not.toContain('edit');
    const { status, calls, commands, state } = publishIos('v1.0.0');
    expect(status).toBe(0);
    expect(commands.at(-1)).toBe('edit');
    expect(calls.at(-1)).toContain('--latest');
    expect(commands.indexOf('upload')).toBeLessThan(commands.indexOf('edit'));
    expect(state.releases['v1.0.0'].assets).toEqual(['Forgor.apk', 'Forgor.ipa', 'altstore.json']);
    expect(state.latest).toBe('v1.0.0');
  });

  it('uploads when the other workflow created the release first', () => {
    setState({ releases: {}, overtaken: true });
    const { status, commands, state } = publishAndroid('v1.0.0');
    expect(status).toBe(0);
    expect(commands).toContain('create');
    expect(state.releases['v1.0.0']).toEqual({ notes: 'from the other workflow', assets: ['Forgor.apk'] });
  });

  it('stops with the reason when it cannot tell whether the release exists', () => {
    setState({ releases: { 'v1.0.0': v1 }, latest: 'v1.0.0', fail: ['view'] });
    const { status, stderr, commands, state } = publishIos('v1.1.0');
    expect(status).not.toBe(0);
    expect(stderr).toContain('HTTP 502');
    expect(commands).toEqual(['view']);
    expect(state.releases).toEqual({ 'v1.0.0': v1 });
  });

  it('replaces the files of an existing release and keeps its notes', () => {
    setState({ releases: { 'v1.0.0': { ...v1, notes: 'edited by hand' } }, latest: 'v1.0.0' });
    const { status, calls, commands, state } = publishIos('v1.0.0');
    expect(status).toBe(0);
    expect(commands).not.toContain('create');
    expect(calls.find((call) => call[1] === 'upload')).toContain('--clobber');
    expect(calls.flat()).not.toContain('--notes');
    expect(state).toEqual({ releases: { 'v1.0.0': { ...v1, notes: 'edited by hand' } }, latest: 'v1.0.0' });
  });

  it.each([
    ['v1.9.0', 'v1.10.0', 'v1.10.0'],
    ['v1.10.0', 'v1.9.0', 'v1.10.0'],
  ])('publishing %s while %s is latest leaves %s latest', (tag, latest, expected) => {
    setState({ releases: { [latest]: v1 }, latest });
    const { status, state } = publishIos(tag);
    expect(status).toBe(0);
    expect(state.releases[tag].assets).toEqual(['Forgor.ipa', 'altstore.json']);
    expect(state.latest).toBe(expected);
  });

  it.each(['draft', 'prerelease'])('adds the files to a %s and leaves the rest to the owner', (kind) => {
    setState({ releases: { 'v1.0.0': v1, 'v1.1.0': { notes: 'mine', assets: [], [kind]: true } }, latest: 'v1.0.0' });
    const { status, stdout, commands, state } = publishIos('v1.1.0');
    expect(status).toBe(0);
    expect(stdout).toMatch(new RegExp(`^::warning::.*${kind}`, 'm'));
    expect(commands).not.toContain('edit');
    expect(state.releases['v1.1.0']).toEqual({ notes: 'mine', assets: ['Forgor.ipa', 'altstore.json'], [kind]: true });
    expect(state.latest).toBe('v1.0.0');
  });

  it.each(['create', 'upload', 'list', 'edit'])('fails without moving latest when `gh release %s` fails', (command) => {
    setState({ releases: { 'v1.0.0': v1 }, latest: 'v1.0.0', fail: [command] });
    const { status, state } = publishIos('v1.1.0');
    expect(status).not.toBe(0);
    expect(state.latest).toBe('v1.0.0');
  });

  it.each([
    ['a tag that is no version', ['--help', 'latest', IPA]],
    ['an unknown mode', ['v1.0.0', 'newest', IPA]],
    ['no files', ['v1.0.0', 'latest']],
  ])('refuses %s before calling gh', (_, args) => {
    setState({ releases: {} });
    const { status, calls } = publish(...args);
    expect(status).not.toBe(0);
    expect(calls).toEqual([]);
  });
});
