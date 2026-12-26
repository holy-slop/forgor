# Refactor backlog

Add a refactor or a known follow-up here with its scope and starting files (paths from `src/`), and keep existing behaviour tests through each extraction. A limit that waits on an upstream release goes to [SwiftUI and `@expo/ui`](expo-ui.md) or [Known gaps](development.md#known-gaps) instead.

- A stored account whose restore fails at launch (`makeAdapter` throws) stays signed in but unconnected, with no Sign In Again, until the next launch: retry or offer Sign In Again (`data/account/connection.ts` `restore`).
- Discard on a list that became read-only purges a reminder moved in from a list being deleted without moving its subtasks up first, as the refused branch does (`data/engine/lists.ts` `discardWork`, `moveChildrenUp`).
- `LocalMeta.load` reads each list's and board's preferences and icon with its own `get` (two per list, one per board). One prefix scan would need a scan on `KeyValueStore`; expo-sqlite's kv-store has no prefix query (`getAllKeysAsync` reads every key, and `multiGet` is one `getItemAsync` per key), so it waits for a key-value store that can scan, or for `LocalMeta` to move onto the device's `SyncStore` (`data/local/index.ts` `load`, `data/local/store.ts`, `platform/localMeta.ts`).
- A demo save that fails is logged but not shown in Sync Issues, and nothing retries it until the next change saves again (`data/demo/server.ts` `write`).
- Each served demo request that changed the demo server saves its whole state (every list, task and board, one batch) before it answers, one save after another, so a pass with many writes does one save per write. Saving only what changed, or one save for the writes a pass sends together, would cut that (`data/demo/server.ts` `saved`, `data/backends/demo.ts` `served`).
