# Features and limits

Forgor brings an Apple Reminders-style workflow to Nextcloud Tasks and Deck on iOS 26+. It runs in Expo Go with Expo SDK 58 and SwiftUI through `@expo/ui`.

## What you can do

- **Reminders** — Add tasks inline, press Return to keep adding, indent or outdent subtasks, drag to reorder and edit details. Set a due date with optional time, accept a date suggestion from the title, repeat a task, or add notes, links and tags.
- **Lists** — Create, rename, recolour, reorder and delete lists. Move whole subtrees between lists. Sort manually or by date or title, show or clear completed reminders and use multi-select for bulk edits.
- **Smart lists** — Today includes overdue items. Scheduled groups upcoming work by day. Both include dated Deck cards with their board name, so deadlines share one view. Open or complete a card directly. A tag shows the reminders and cards carrying it. All, Completed, search and custom filters cover reminders only.
- **Deck** — Create boards from Home. Edit, archive and delete them, and add, rename, reorder and delete columns, in Board Settings. Switch between List (one section per column) and Columns (swipe between pages). Drag cards within a column and use **Move to…** across columns.
- **Cards** — Create cards and edit them in a details sheet like a reminder's: edits are kept until Done, and Cancel discards them. Set due dates, mark done or reopen, archive and delete. Edit Markdown descriptions in place, add and remove coloured tags (Deck labels), read comments and add, edit or delete your own.
- **On this device** — List groups, custom smart lists and view preferences stay local to the account. List icons use a custom DAV property with a local fallback.
- **Offline** — Everything above works without a connection. A cold start offline shows the last known lists, reminders, boards, columns, cards, tags, comments already read and due items. Edits are kept on the device, survive a restart and sync when the connection returns, when the app comes to the foreground, shortly after each edit and on pull to refresh. While offline Home, lists and smart results show a quiet "Offline · N changes waiting" line instead of error banners. A reminder moved to another list offline waits dimmed at the end of the target, marked "Moving", and can't be edited until the move has synced.
- **Conflicts** — Changes made here and in the cloud (the web app or another device) merge on their own wherever the outcome is clear: different fields, word or line changes that don't overlap, tags, order, completion. When the same text, or several fields of one reminder, clash, both versions are kept: the cloud's on the original and yours as a "… (copy)". Otherwise the change waits (a reminder or card shows a warning triangle on its row) and the conflict editor opens once nothing is being edited: one row per conflict with a menu, to pick Mine or Cloud, or choose what happens to something deleted, moved or made read-only on one side. Copy keeps unsent text. **Later** closes the editor; Home's ••• menu reopens it with **Resolve Conflicts (N)**.

**Does order look lost on the web?** Check the Nextcloud Tasks sort mode. Switch to manual order to see the saved drag order. Sorting by title or due date can hide it. Forgor writes task order to `X-APPLE-SORT-ORDER` and list order to `calendar-order`.

## Signing in

1. For a demo, tap **Try with sample data**. Explore lists, boards and comments without an account. Home's ••• → **Demo** goes offline and back, fakes cloud edits that conflict with yours, fails the next move and hides a list (see [Checking on a phone](development.md#checking-on-a-phone)). Leaving the demo discards changes.
2. For your own data, enter your Nextcloud address and tap **Sign in with Nextcloud**. Complete Login Flow v2 in the browser and grant access. Forgor stores the resulting authorization in the device Keychain. Changes in writable lists and boards sync to your account. Signing in needs a connection; after that the account opens offline too. Signing out or switching accounts with changes waiting asks first, then discards them with the account's offline copy (groups, smart lists and view preferences stay).

## Limits and deferred features

- Nextcloud sync is being rebuilt; this build keeps everything on the device.
- No location triggers, alerts, notifications, flags, priority controls or attachments. Deck omits assignee management and browsing archived items. Sharing management, reminder images, templates, print, a custom app icon and TestFlight distribution are outside v1.
- Expo Go supports drag reordering within a group of siblings or a column. Use Indent, Outdent and Move to change parents or columns. Native drop-to-nest and cross-column drag need a development build: a SwiftUI module registered through `@expo/ui`'s `ViewModifierRegistry` that drives the drag itself (do not combine `.draggable` with `List.onMove`). A development build on a physical iPhone needs an Apple Developer Program account; a simulator build does not.
- Nothing syncs while the app is closed; the next launch or return to the foreground does. A partial move may need a retry. After an expired sign-in, sign back in to the same account to resume pending work.
- Saved changes that can't be read on the device block sending for their list or board rather than being guessed at. After both a lost MOVE response and a failed refresh, inspect both lists. A missing read after a PUT without an ETag may retain only a later title edit; verify the other fields.
- Deck has no conditional writes. Forgor reads each card, column, tag or board just before writing it and merges with what it read, but a change made in the cloud between that read and the write can still be overwritten. A late delivery can duplicate a comment you chose to send again after "may already be posted". Deck stores instants: a local 23:59 due time means date-only, so that exact time is ambiguous and travel can reveal a time.
- The conflict editor is functional, not polished, and doesn't say who made a cloud change.
- Recheck embedded time-zone transitions and the first repeated hour after ical.js upgrades.
