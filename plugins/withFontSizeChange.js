const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

/**
 * Keeps the app running when the user changes the font size. Expo's template doesn't list it among the
 * changes the activity handles, so Android would end it and start it anew: the open screen and an unsaved
 * sheet would be gone. Compose and React Native both follow the new size by themselves.
 */
module.exports = function withFontSizeChange(config) {
  return withAndroidManifest(config, (android) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(android.modResults);
    const handled = activity.$['android:configChanges']?.split('|');
    if (!handled) throw new Error('withFontSizeChange: the main activity lists no configChanges; Expo’s template has changed');
    activity.$['android:configChanges'] = [...new Set([...handled, 'fontScale'])].join('|');
    return android;
  });
};
