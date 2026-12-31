# Features and limits

Forgor brings an Apple Reminders-style workflow to Nextcloud Tasks and Deck, on iOS 26 or later and Android 7 or later. On iOS it runs in Expo Go or as an installed app, with SwiftUI; on Android it is an APK with Jetpack Compose. Both come through `@expo/ui` with Expo SDK 58.

This page says "iPhone" where Android shows "Device", as in **On This Device**. What else differs is under [Android](#android).

## What you can do

- **Reminders** — Add tasks inline, press Return to keep adding, paste several lines to add one reminder per line, indent or outdent subtasks, drag to reorder and edit details. Set a due date with optional time, accept a date suggestion from the title, repeat a task, or add notes, links and tags.
- **Lists** — Create, rename, recolour, reorder and delete lists. Move whole subtrees between lists. Sort manually or by date or title, show or clear completed reminders and use multi-select for bulk edits.
- **Smart lists** — Today includes overdue items. Scheduled groups upcoming work by day. Both include dated Deck cards with their board name, so deadlines share one view. Open or complete a card directly. A tag shows the reminders and cards carrying it. All, Completed, search and custom filters cover reminders only.
- **Deck** — Create boards from Home. Edit and delete them (and archive one that is on the account), and add, rename, reorder and delete columns, in Board Settings. Switch between List (one section per column) and Columns (swipe between pages). Drag cards within a column and use **Move to…** across columns.
- **Cards** — Create cards and edit them in a details sheet like a reminder's: edits are kept until Done, and Cancel discards them. Set due dates, mark done or reopen, archive (on a board that is on the account) and delete. Edit Markdown descriptions in place, add and remove coloured tags (Deck labels), read comments and add, edit or delete your own. A board whose server can't store comments hides the card sheet's comments section (the comments stay); a board on this iPhone, or on an account that isn't connected now, keeps it.
- **On this device** — List groups, custom smart lists and view preferences stay on the iPhone. A list's icon is stored with the list: on Nextcloud as a custom DAV property, kept on the iPhone when the server refuses it.
- **Offline** — Everything above works without a connection, and without an account. Lists and boards live on the iPhone first; those on the account sync when the connection returns, when the app comes to the foreground, shortly after each edit and on pull to refresh (Home, a list, a board). Nothing shows for network trouble: no banner, no status line, and no edit is refused for it. Edits survive a restart.
- **Deleted elsewhere** — A list or board that is deleted on the web or another device while it is open says so and can't be edited any more. A title you were typing can be copied. If it is restored, the screen works again.
- **Lists that also hold events** — A Nextcloud calendar can hold reminders and events; Forgor shows only its reminders. Deleting such a list, or moving it to the iPhone, would delete the events too, so Forgor refuses and says why; the list stays. Without events it is deleted like any other.
- **Location** — With an account (or the demo server) connected, List Settings and Board Settings have a **Location** row: **On This iPhone** or the account. It applies at once. Moving a list or board to the account creates it there with everything in it (a board's comments are posted in order). Moving one to this iPhone first asks "Move to This iPhone?", because it is deleted from the account for every device. For a board the question names what this iPhone doesn't keep of it ("3 archived cards with any comments and assigned people, 2 attachments, and the assigned people will be deleted. It’s shared with 2 people, who will lose it too."; start dates too); when that can't be found out now, it says so, and the board moves only once it is known, asking in Sync Issues if there is any. Offline a move waits, then the cloud's unseen changes come in before the account's copy goes, and if the cloud changed it after that, Sync Issues asks (Delete Anyway / Keep It on the account). Moving a single reminder between a list on the account and one on this iPhone needs no question. Without a connected account the row is hidden; new lists and boards go to the account while one is connected.
- **Sync Issues** — Changes made here and in the cloud (the web app or another device) merge on their own wherever the outcome is clear: different fields, word or line changes that don't overlap, tags, order, completion. When the same text, or several fields of one reminder, clash, both versions are kept: the cloud's on the original and yours as a "… (copy)". Otherwise the change waits (a reminder or card shows a warning triangle on its row) and the Sync Issues sheet opens once nothing is being edited: one row per issue with a menu, to pick Mine or Cloud, choose what happens to something deleted, moved or made read-only on one side, or, for a change the server didn't accept, **Try Again** (it sends what you typed) or **Discard My Change**. Saves that fail on the iPhone and saved items that can't be read show there too (Discard deletes the unreadable ones); a failed save never opens the sheet by itself. Copy keeps unsent text. **Later** closes the sheet; Home's ••• menu reopens it with **Resolve Issues (N)**.

**Does order look lost on the web?** Check the Nextcloud Tasks sort mode. Switch to manual order to see the saved drag order. Sorting by title or due date can hide it. Forgor writes task order to `X-APPLE-SORT-ORDER` and list order to `calendar-order`.

## Product rules

Decided for the local-first rebuild; "(owner)" marks the owner's own decisions, the rest are calls made without the owner.

- **The iPhone holds the main copy.** Every screen reads the iPhone's store; no edit waits for the network or is refused because of sync. Read-only stays only where the server says so (a list or board shared read-only).
- **One account at a time**, a Nextcloud account or the demo server. Its lists and boards sit beside the iPhone's own on Home; only the Location row says where one lives, and it shows only while an account is connected.
- **Moving a list or board to this iPhone deletes it from the account** after a confirmation; there is no "keep a copy", so the same list never exists in both places (owner).
- **Signing back in after Keep re-links** the kept lists and boards to their server copies and merges, instead of showing duplicates (owner).
- **A backend may hold reminders only, boards only, or both** (owner). A Nextcloud without the Deck app holds lists only.
- **Nothing is imported from earlier versions** (owner, for the offline-sync branch's store; `main`'s groups, smart lists and preferences follow the same reasoning). The first launch removes them, and groups are set up again.
- **The demo server is an account, not a mode.** Use Demo Server connects it beside the iPhone's own lists and boards; it keeps its data across restarts until it is disconnected, and Disconnect asks Remove or Keep like Sign Out.
- **A single reminder moved between locations** is created at the target and deleted at the source, without asking.
- **Comments** are read for a card whose comment count changed, for an open card, and for every card of a board on its way to this iPhone. A board moved to the account posts its comments in order, with the server's post times; one moved to this iPhone keeps every comment with its author and time, other people's read-only.
- **No sync status.** There is no offline or syncing line; what needs you reaches only Sync Issues.
- **A reminder's VTODO UID is data, not its identity**, and every item keeps what its server last sent, so a reminder's properties Forgor doesn't edit survive its list's move to this iPhone and back.

## Signing in

Forgor opens into Home on the iPhone's own lists and boards; an account is optional. Home's ••• → **Nextcloud…** opens the account sheet.

1. **Sign In.** Enter your Nextcloud address and tap **Sign In**. You sign in through Login Flow v2 on your Nextcloud's own page and grant access; Forgor receives an app password, which it keeps in the device Keychain, and never sees your password. The account's lists and boards come in; the iPhone's own stay on the iPhone. A server without the Deck app syncs lists only, and new boards stay on the iPhone. Signing in needs a connection; after that the account connects by itself at launch, once Home shows, and works offline too.
2. **Use Demo Server.** Sample lists and boards on a server kept on this iPhone, used like an account, to try syncing without one. It stays connected, with its changes, across restarts until you disconnect it. A new demo server starts with a conflict of every kind in Sync Issues, as if another device had changed the same things, plus a reminder and a card kept as copies, so the conflict editor can be tried at once (see [Demo conflicts](development.md#demo-conflicts)). While it is connected Home's ••• has a **Demo** submenu that goes offline and back, fails the next move and hides a list (see [Demo menu](development.md#demo-menu)).
3. **Sign Out** (for the demo, **Disconnect**) asks what happens to the account's lists and boards on this iPhone: **Remove from This iPhone** (with changes not sent yet it asks again: **Remove Anyway**) or **Keep on This iPhone**, which keeps them as the iPhone's own with every change. Signing back in to the same account later links kept lists and boards to their server copies again and merges what changed on both sides meanwhile, without duplicates; a kept item deleted on the server meanwhile stays on the iPhone. Disconnecting the demo server deletes it, so Use Demo Server afterwards starts a new one: what you kept stays on the iPhone beside its fresh sample lists and boards and their new conflicts. Signing out revokes the app password on the server.
   On Android the page opens in the browser, which the app can neither watch nor close. The sheet shows **Waiting for your browser** with **Cancel** and goes on waiting when you come back, for example to fetch a code from another app; after granting access, close the page yourself. It gives up after 20 minutes. Leaving the sheet meanwhile asks first. If Android ends the app meanwhile and you grant access all the same, Forgor starts signed out and an unused app password "Forgor (Android)" stays on the server: delete it there under Settings → Security, and sign in again. Android accepts `https://` addresses only.
4. **Sign In Again.** When the server no longer accepts the sign-in, syncing pauses quietly (editing never does) and Home's ••• shows **Sign In Again…**. It accepts only the same account: "Sign in as <name> to keep syncing, or sign out first." On Android it opens the Nextcloud… sheet, which waits for the browser as for Sign In.

## Limits and deferred features

- No location triggers, alerts, notifications, flags, priority controls or attachments. Deck omits assignee management and browsing archived items. Sharing management, reminder images, templates, print, a custom app icon and TestFlight distribution are outside v1.
- Dragging reorders within a group of siblings or a column. Use Indent, Outdent and Move to change parents or columns. On iOS native drop-to-nest and cross-column drag need a development build: a SwiftUI module registered through `@expo/ui`'s `ViewModifierRegistry` that drives the drag itself (do not combine `.draggable` with `List.onMove`). A development build on a physical iPhone needs an Apple Developer Program account; a simulator build does not.
- Nothing syncs while the app is closed; the next launch or return to the foreground does. After an expired sign-in, Sign In Again with the same account resumes pending work.
- One account at a time; the demo server counts as that account. Deletes made while signed out of an account are not remembered: a kept item deleted then comes back when you sign in again.
- Saved items that can't be read on the device are kept as they are, never guessed at, until you discard them in Sync Issues.
- Deck has no conditional writes. Forgor reads each card, column, tag or board just before writing it and merges with what it read, but a change made in the cloud between that read and the write can still be overwritten. A late delivery can duplicate a comment you chose to send again after "may already be posted". Deck stores instants: a local 23:59 due time means date-only, so that exact time is ambiguous and travel can reveal a time.
- Sync Issues is functional, not polished, and doesn't say who made a cloud change.
- Recheck embedded time-zone transitions and the first repeated hour after ical.js upgrades.

### Android

The features are the same. These points differ:

- **No Expo Go.** Forgor is installed as an APK from the GitHub release and updated through Obtainium or by hand ([Installing the APK](development.md#installing-the-apk)).
- **No backup.** Android neither backs up the app's data nor copies it to a new phone (`allowBackup` is off). Uninstalling Forgor deletes the lists and boards that are only on the device.
- **Signing in** happens in the browser. Forgor can't close the page or see it being closed, and it goes on when you return to the app.
- **Descriptions of cards** need Android's WebView for rich text. Without a working one they show as plain text; editing works either way.
- **An open sheet's changes are lost** when the display size or the language of the phone changes, because the app starts again at Home. A new font size or dark mode doesn't do that.
- **Text typed in a title is saved** also when the app is swiped away in Recents. Changes in a sheet count only from Done, as on iOS.
- **Conflicts.** If a sync changes an issue while the Sync Issues sheet is open, Done leaves that one out and it is asked again.
