const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Expo's DOM components get our wrapper around the WebView (see the file).
const domWebView = path.join(__dirname, 'src/platform/DomWebView.tsx');
config.resolver.resolveRequest = (context, moduleName, platform) =>
  moduleName === '@expo/dom-webview' && context.originModulePath !== domWebView
    ? { type: 'sourceFile', filePath: domWebView }
    : context.resolveRequest(context, moduleName, platform);

module.exports = config;
