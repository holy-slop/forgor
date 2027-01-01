// What both platforms' projects transform.
const shared = {
  transformIgnorePatterns: [
    '/node_modules/(?!(.pnpm|react-native|@react-native|@react-native-community|expo|@expo|@expo-google-fonts|react-navigation|@react-navigation|@sentry/react-native|native-base|standard-navigation|marked/|node-diff3/))',
    '/node_modules/react-native-reanimated/plugin/',
    '/node_modules/@react-native/babel-preset/',
  ],
  transform: { '\\.mjs$': ['babel-jest', { presets: ['babel-preset-expo'] }] },
};

module.exports = {
  projects: [
    {
      ...shared,
      displayName: 'ios',
      preset: 'jest-expo/ios',
      testMatch: ['<rootDir>/src/**/*.test.ts?(x)', '<rootDir>/scripts/**/*.test.ts'],
      testPathIgnorePatterns: ['/node_modules/', '\\.android\\.test\\.'],
      modulePathIgnorePatterns: ['<rootDir>/modules/forgor-compose/__mocks__/'],
    },
    {
      ...shared,
      displayName: 'android',
      preset: 'jest-expo/android',
      modulePathIgnorePatterns: ['<rootDir>/modules/native-drag/__mocks__/'],
      testMatch: ['<rootDir>/{src,modules}/**/*.android.test.ts?(x)'],
      // Icons as `{ testUri: <path> }`: jest-expo's own transform makes every asset the same.
      transform: { ...shared.transform, '\\.xml$': '@react-native/jest-preset/jest/assetFileTransformer.js' },
    },
  ],
};
