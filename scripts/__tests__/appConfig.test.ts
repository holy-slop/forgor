/** app.config.js: the released app follows app.json, Forgor Dev is a variant of it. */
import appConfig from '../../app.config';
import appJson from '../../app.json';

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
  expect(dev.plugins).toEqual([...appJson.expo.plugins, 'expo-dev-client']);
  expect({ ...dev, name: 0, scheme: 0, ios: 0, plugins: 0 })
    .toEqual({ ...appJson.expo, name: 0, scheme: 0, ios: 0, plugins: 0 });
});
