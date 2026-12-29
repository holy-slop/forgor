/** Runs plugins/withReleaseSigning.js on the build.gradle of the installed Expo SDK's own template. */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import withReleaseSigning from '../../plugins/withReleaseSigning';

const TEMPLATE = execFileSync(
  'tar',
  ['-xzOf', join(require.resolve('expo/package.json'), '../template.tgz'), 'package/android/app/build.gradle'],
  { encoding: 'utf8' },
);

const KEY = `
        release {
            storeFile file(System.getenv('FORGOR_KEYSTORE'))
            storePassword System.getenv('FORGOR_KEYSTORE_PASSWORD')
            keyAlias System.getenv('FORGOR_KEY_ALIAS')
            keyPassword System.getenv('FORGOR_KEY_PASSWORD')
        }`;

/** What prebuild makes of `contents`. */
async function prebuild(contents: string): Promise<string> {
  const config: any = withReleaseSigning({ name: 'App', slug: 'app' });
  const mod = config.mods?.android?.appBuildGradle;
  if (!mod) return contents;
  const result = await mod({ ...config, modRequest: {}, modResults: { language: 'groovy', contents } });
  return result.modResults.contents;
}

const before = process.env.FORGOR_KEYSTORE;
beforeEach(() => {
  process.env.FORGOR_KEYSTORE = '/keys/release.keystore';
});
afterAll(() => {
  if (before === undefined) delete process.env.FORGOR_KEYSTORE;
  else process.env.FORGOR_KEYSTORE = before;
});

it('leaves the project alone without FORGOR_KEYSTORE', async () => {
  delete process.env.FORGOR_KEYSTORE;
  expect(await prebuild(TEMPLATE)).toBe(TEMPLATE);
});

it('adds our key and signs only the release build type with it', async () => {
  const [head, debugType, releaseType, ...rest] = TEMPLATE.split('signingConfig signingConfigs.debug');
  expect(rest).toEqual([]);
  expect(await prebuild(TEMPLATE)).toBe(
    head.replace('signingConfigs {', (match) => match + KEY) +
      'signingConfig signingConfigs.debug' +
      debugType +
      'signingConfig signingConfigs.release' +
      releaseType,
  );
});

it.each([
  ['no signingConfigs block', TEMPLATE.replace('signingConfigs {', 'signing {')],
  ['a second signingConfigs block', `${TEMPLATE}\nsigningConfigs {\n}\n`],
  ['a release type that is signed otherwise', TEMPLATE.replace(/signingConfigs\.debug(?![\s\S]*signingConfigs\.debug)/, 'signingConfigs.other')],
])('stops prebuild when the template has changed: %s', async (_, contents) => {
  expect(contents).not.toBe(TEMPLATE);
  await expect(prebuild(contents)).rejects.toThrow('build.gradle has changed');
});
