/**
 * `@expo/dom-webview` as Expo's DOM components use it (`metro.config.js` puts it in place).
 *
 * Expo sends a DOM component its props and the results of its actions with `injectJavaScript` and
 * ignores the promise. The call fails with "Unable to find the 'DomWebView' view" while the native
 * view isn't there yet or no longer, and in development that shows as an error screen. Nothing is
 * lost: the page starts with the first props, and it asks for the current ones once it has loaded.
 */
import { WebView as ExpoWebView, type DomWebViewProps, type DomWebViewRef } from '@expo/dom-webview';
import { type Ref, useImperativeHandle, useRef } from 'react';

export function WebView({ ref, ...props }: DomWebViewProps & { ref?: Ref<DomWebViewRef> }) {
  const view = useRef<DomWebViewRef>(null);
  useImperativeHandle(ref, () => ({
    scrollTo: (params) => view.current?.scrollTo(params),
    reload: () => view.current?.reload(),
    injectJavaScript: async (script: string) => {
      try {
        await view.current?.injectJavaScript(script);
      } catch {
        // See above.
      }
    },
  }), []);
  return <ExpoWebView {...props} ref={view} />;
}
