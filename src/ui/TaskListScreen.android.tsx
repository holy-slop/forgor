// Metro resolves `./TaskListScreen` to this file on Android (platform extension),
// so App.tsx stays unchanged and iOS keeps using TaskListScreen.tsx (SwiftUI).
// Android runs the universal (@expo/ui / Jetpack Compose) screen instead.
export { UniversalTaskListScreen as TaskListScreen, ACCENT } from './universal/UniversalTaskListScreen';
