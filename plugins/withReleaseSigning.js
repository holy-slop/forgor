const { withAppBuildGradle } = require('expo/config-plugins');

/**
 * Signs Android release builds with our own key when `FORGOR_KEYSTORE` names its file during prebuild.
 * Without it the generated project stays as it is: release builds use the debug key, for local use.
 *
 * Gradle reads the file name and the passwords from the environment at build time, so that no secret
 * is written into `android/`. If they are missing then, the build fails instead of using another key.
 */
const RELEASE_KEY = `
        release {
            storeFile file(System.getenv('FORGOR_KEYSTORE'))
            storePassword System.getenv('FORGOR_KEYSTORE_PASSWORD')
            keyAlias System.getenv('FORGOR_KEY_ALIAS')
            keyPassword System.getenv('FORGOR_KEY_PASSWORD')
        }`;

/** Replaces the one match of `pattern`; Expo's template may change with an SDK update. */
function replaceOnce(source, pattern, replacement) {
  if (source.match(new RegExp(pattern, 'g'))?.length !== 1)
    throw new Error(`withReleaseSigning: android/app/build.gradle has changed, expected one ${pattern}`);
  return source.replace(pattern, replacement);
}

module.exports = function withReleaseSigning(config) {
  if (!process.env.FORGOR_KEYSTORE) return config;
  return withAppBuildGradle(config, (gradle) => {
    let { contents } = gradle.modResults;
    contents = replaceOnce(contents, /signingConfigs \{/, (match) => match + RELEASE_KEY);
    contents = replaceOnce(
      contents,
      /(buildTypes \{[^}]*\}\s*release \{[^}]*?signingConfig signingConfigs\.)debug/,
      '$1release',
    );
    gradle.modResults.contents = contents;
    return gradle;
  });
};
