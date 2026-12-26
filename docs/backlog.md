# Refactor backlog

Add a refactor or a known follow-up here with its scope and starting files (paths from `src/`), and keep existing behaviour tests through each extraction. A limit that waits on an upstream release goes to [SwiftUI and `@expo/ui`](expo-ui.md) or [Known gaps](development.md#known-gaps) instead.

- A stored account whose restore fails at launch (`makeAdapter` throws) stays signed in but unconnected, with no Sign In Again, until the next launch: retry or offer Sign In Again (`data/account/connection.ts` `restore`).
- Discard on a list that became read-only purges a reminder moved in from a list being deleted without moving its subtasks up first, as the refused branch does (`data/engine/lists.ts` `discardWork`, `moveChildrenUp`).
