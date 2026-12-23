# Features and limits

Forgor brings an Apple Reminders-style workflow to Nextcloud Tasks and Deck on iOS 26+. It runs in Expo Go with Expo SDK 58 and SwiftUI through `@expo/ui`.

## What you can do

- **Reminders** — Add tasks inline, press Return to keep adding, indent or outdent subtasks, drag to reorder and edit details. Set a due date with optional time, accept a date suggestion from the title, repeat a task, or add notes, links and tags.
- **Lists** — Create, rename, recolour, reorder and delete lists. Move whole subtrees between lists. Sort manually or by date or title, show or clear completed reminders and use multi-select for bulk edits.
- **Smart lists** — Today includes overdue items. Scheduled groups upcoming work by day. Both include dated Deck cards with their board name, so deadlines share one view. Open or complete a card directly. A tag shows the reminders and cards carrying it. All, Completed, search and custom filters cover reminders only.
- **Deck** — Create boards from Home. Edit, archive and delete them, and add, rename, reorder and delete columns, in Board Settings. Switch between List (one section per column) and Columns (swipe between pages). Drag cards within a column and use **Move to…** across columns.
- **Cards** — Create cards and edit them in a details sheet like a reminder's: edits are kept until Done, and Cancel discards them. Set due dates, mark done or reopen, archive and delete. Edit Markdown descriptions in place, add and remove coloured tags (Deck labels), read comments and add, edit or delete your own.
- **On this device** — List groups, custom smart lists and view preferences stay local to the account. List icons use a custom DAV property with a local fallback.

**Does order look lost on the web?** Check the Nextcloud Tasks sort mode. Switch to manual order to see the saved drag order. Sorting by title or due date can hide it. Forgor writes task order to `X-APPLE-SORT-ORDER` and list order to `calendar-order`.

## Signing in

1. For a demo, tap **Try with sample data**. Explore lists, boards and comments without an account. Leaving the demo discards changes.
2. For your own data, enter your Nextcloud address and tap **Sign in with Nextcloud**. Complete Login Flow v2 in the browser and grant access. Forgor stores the resulting authorization in the device Keychain. Changes in writable lists and boards sync to your account.

## Limits and deferred features

- No location triggers, alerts, notifications, flags, priority controls or attachments. Deck omits assignee management and browsing archived items. Sharing management, reminder images, templates, print, a custom app icon and TestFlight distribution are outside v1.
- Expo Go supports drag reordering within a group of siblings or a column. Use Indent, Outdent and Move to change parents or columns. Native drop-to-nest and cross-column drag need a development build: a SwiftUI module registered through `@expo/ui`'s `ViewModifierRegistry` that drives the drag itself (do not combine `.draggable` with `List.onMove`). A development build on a physical iPhone needs an Apple Developer Program account; a simulator build does not.
- Sync needs connectivity. A partial move may need a retry. Sign back in to the same account to resume pending work.
- Restarting loses in-memory drafts, kept titles and queued edits. Even after renewal, missing or read-only lists can retain pending work.
- SQLite move records survive sign-out. Corruption blocks sending. After both a lost MOVE response and a failed refresh, inspect both lists. A missing read after a PUT without an ETag may retain only a later title edit; verify the other fields.
- Deck has no conditional card PUT. Concurrent edits can race, and late delivery can duplicate a manual comment resend. Deck stores instants: a local 23:59 due time means date-only, so that exact time is ambiguous and travel can reveal a time.
- Recheck embedded time-zone transitions and the first repeated hour after ical.js upgrades.
