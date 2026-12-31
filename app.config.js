/**
 * The app is configured by app.json. APP_VARIANT=development turns it into Forgor Dev, the
 * development app installed beside the released one (docs/development.md). The dev client itself is
 * for iOS only: package.json keeps it out of Android's builds (`expo.autolinking`).
 */
module.exports = ({ config }) => {
  if (process.env.APP_VARIANT !== 'development') {
    // Expo applies this plugin whenever the package is installed, listed or not. Listing it is the
    // only way to keep its `exp+` URL scheme out of the released app.
    return { ...config, plugins: [...config.plugins, ['expo-dev-client', { addGeneratedScheme: false }]] };
  }
  return {
    ...config,
    name: 'Forgor Dev',
    scheme: 'forgordev',
    ios: { ...config.ios, bundleIdentifier: `${config.ios.bundleIdentifier}.dev` },
    android: { ...config.android, package: `${config.android.package}.dev` },
    plugins: [...config.plugins, 'expo-dev-client'],
  };
};
