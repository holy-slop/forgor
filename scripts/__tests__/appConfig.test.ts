/** app.config.js: the released app follows app.json, Forgor Dev is a variant of it. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import appConfig from '../../app.config';
import appJson from '../../app.json';
import packageJson from '../../package.json';

const before = process.env.APP_VARIANT;

function configFor(variant: string | undefined) {
  if (variant === undefined) delete process.env.APP_VARIANT;
  else process.env.APP_VARIANT = variant;
  return appConfig({ config: appJson.expo });
}

afterEach(() => {
  if (before === undefined) delete process.env.APP_VARIANT;
  else process.env.APP_VARIANT = before;
});

test('without a variant app.json configures the app, and the dev client adds no URL scheme', () => {
  expect(configFor(undefined)).toEqual({
    ...appJson.expo,
    plugins: [...appJson.expo.plugins, ['expo-dev-client', { addGeneratedScheme: false }]],
  });
});

test('the development variant installs beside the released app', () => {
  const dev = configFor('development');
  expect(dev.name).toBe('Forgor Dev');
  expect(dev.scheme).toBe('forgordev');
  expect(dev.ios).toEqual({ ...appJson.expo.ios, bundleIdentifier: appJson.expo.ios.bundleIdentifier + '.dev' });
  expect(dev.android).toEqual({ ...appJson.expo.android, package: appJson.expo.android.package + '.dev' });
  expect(dev.plugins).toEqual([...appJson.expo.plugins, 'expo-dev-client']);
  expect({ ...dev, name: 0, scheme: 0, ios: 0, android: 0, plugins: 0 })
    .toEqual({ ...appJson.expo, name: 0, scheme: 0, ios: 0, android: 0, plugins: 0 });
});

test('Android links none of the packages that the dev client brings', () => {
  const found = new Set<string>();
  const add = (name: string) => {
    if (found.has(name)) return;
    found.add(name);
    const { dependencies = {} } = JSON.parse(readFileSync(join(__dirname, '../../node_modules', name, 'package.json'), 'utf8'));
    Object.keys(dependencies).filter(d => /^expo-/.test(d)).forEach(add);
  };
  add('expo-dev-client');
  expect(found.size).toBeGreaterThan(3);
  expect([...found].sort()).toEqual([...packageJson.expo.autolinking.android.exclude].sort());
});
