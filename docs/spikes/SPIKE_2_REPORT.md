# Spike 2: a real Nextcloud data layer behind the Spike 1 list

Date: 2026-12-15 · Branch `spike-2` · Decisions: [`DECISIONS.md`](DECISIONS.md)

## Verdict: **Go with caveats**

The data layer works against a real Nextcloud from the phone. It discovers lists, loads the tree,
and handles create, edit, complete, delete, indent/outdent and reorder, plus conflicts and Deck
read-only. Writes are minimal and keep unknown properties. The caveats:

1. **Web-app round trips are proven only by fixtures modelled on the web's source**, plus 8 real
   resources: 7 written by this app, 1 rewritten by Apple Reminders. Tasks *created in the
   Nextcloud Tasks web app* and the manual check in both directions (screenshots of both sides)
   are still open.
2. **Drag-to-nest needs native code.** Making a task a subtask by dropping it *onto* a row needs a
   drop handler that `@expo/ui` does not offer and that Expo Go cannot load. Drag nests only
   between a task and its first subtask, so it cannot make a first subtask. Swipe right
   (Indent/Outdent) covers that for now. See "Next spike".
3. **The list UI needed far more polish than the data layer.** One session on the phone produced
   about 20 findings. All are fixed except drag-to-nest (see "Effort").

## Library choice, and why

| Need | Choice | Why | Rejected |
|---|---|---|---|
| CalDAV discovery and reads | **tsdav 2.5** | Works on Hermes (bundled and run on the phone). Handles discovery, `REPORT` with a comp-filter and `MKCALENDAR`. Deps are `debug` and `xml-js`/`sax`; `sax`'s `require('stream')` is optional. | **ts-caldav**: its `updateItem` rebuilds the whole ICS from its own model, which drops unknown properties. It also needs `uuid`, `crypto` and `new URL`. |
| CalDAV writes | **plain `fetch`** | `If-Match`, `If-None-Match: *` and `412` stay explicit, and the body is exactly the codec's ICS. | tsdav's update helpers (they hide the preconditions). |
| iCalendar | **ical.js 2.2** | A component tree that keeps unknown properties, parameters and `VALARM`/`VTIMEZONE`. The codec changes only the properties that changed. | Hand-written parser (folding, escaping and time zones are easy to get wrong). |
| Deck | **plain `fetch`** (REST v1.0) | Three GETs, read-only. | — |
| Login | **Login Flow v2** + `expo-web-browser` | The user signs in on their own server's page. The app only ever gets an app password. | Any password field. |
| Secret storage | **expo-secure-store** | Keychain, `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`. Not backed up, not synced. | AsyncStorage. |

## Matrix

What the evidence is:
- **Unit:** 185 Jest tests. 94 of them are codec tests over 5 synthetic, web-shaped fixtures and 8
  real resources.
- **Integration:** `npm run nc:integration` against the real server, 17/17. It covers create,
  reorder, edit, indent, complete, a conflict and delete, and checks each with a fresh `REPORT`.
- **Phone:** the user's iPhone running Expo Go, signed in to the real server.
- **Sim:** a cloud iOS Simulator on Expo Simulators, running the demo mode.

| Operation | Works | Round-trips cleanly with Nextcloud Tasks web | Notes |
|---|---|---|---|
| Sign in (Login Flow v2) | **Yes**: phone, Node | n/a | The app password is named by the User-Agent ("Tasks Spike (iOS, Expo)"). Sign-out revokes it on the server, then clears the Keychain. |
| Discover task lists | **Yes**: phone, Node | n/a | VTODO calendars only. Every list except "Spike Test" opens read-only (write guard). |
| Load (nested tree) | **Yes**: phone, Node, sim | **Yes** (fixtures) | Parent = first `RELATED-TO` with `RELTYPE=PARENT` or no `RELTYPE`. Other links are kept. |
| Create | **Yes**: phone, Node, sim | **Yes** (fixtures) | `PUT If-None-Match: *`. Always writes `X-APPLE-SORT-ORDER`; the web never does. A blank row is never sent. |
| Edit title | **Yes**: phone, Node | **Yes**: only `SUMMARY`, `LAST-MODIFIED` and `DTSTAMP` change (integration check) | `PUT If-Match`. |
| Complete / un-complete | **Yes**: phone, Node, sim | **Yes** (fixtures) | Writes and removes the web's trio: `COMPLETED`, `PERCENT-COMPLETE`, `STATUS`. Cascades to subtasks like the web. |
| Delete | **Yes**: phone, Node | **Yes** | `DELETE If-Match`. Cascades to subtasks like the web. A `404` counts as done. |
| Indent / outdent | **Yes**: Node, unit; swipe right (Indent/Outdent) on the phone | **Yes**: `RELATED-TO;RELTYPE=PARENT` (integration check) | Swipe right: Indent under the nearest visible sibling, Outdent after the parent. Drag nests only between a parent and its first subtask; dropping *onto* a row needs native code. |
| Reorder | **Yes**: Node, sim, and the phone (server shows `X-APPLE-SORT-ORDER` 512 and 768 from drags) | **Yes**, but the web shows it only in its *Manual* sort mode | Integer midpoints. Renumbering happens only without a gap. The user reported "order not persisted" (open question, see Quirks). |
| Conflict (`412`) | **Yes**: Node, unit | n/a | Refetch, show the server version, tell the user. No merge, which is the web's behaviour too. |
| Notes, due, priority, alarms, categories, unknown `X-` | **Preserved** | **Yes** (fixtures) | Read and shown (due, notes, flag = any priority). Not editable yet. |
| Complete a recurring task | **Refused** with a notice | — | The web completes one occurrence: a `RECURRENCE-ID` exception plus an advanced `DUE`. Not built. |
| Deck: boards → stacks → cards | **Yes** (phone), read-only | n/a | Archived and deleted items are filtered out on the client. |
| Demo mode (no server) | **Yes**: sim E2E | n/a | Same controller and codec over an in-memory store with ETags and `412`. CI uses it. |

## Nextcloud quirks

- **`PUT` returns an `ETag`** (Sabre). After a write, no refetch is needed: 0 refetches in the
  integration run. The client still refetches if one is missing.
- **`.well-known/caldav` is skipped.** Discovery starts at `/remote.php/dav/` directly.
- **A `MKCALENDAR` with `supported-calendar-component-set` = `VTODO`** creates a list that only the
  Tasks app shows.
- **The web never writes `X-APPLE-SORT-ORDER` when it creates a task.** Its default is "seconds
  from 2001-01-01 to `CREATED`", about 8.2 × 10⁸. Tasks created in the app (steps of 1024)
  therefore sort before tasks created on the web in Manual mode.
- **The web's default sort is not Manual.** A reorder made in the app shows on the web only after
  switching the list to Manual. This is the most likely explanation of "order not persisted". The
  server does hold the new order, see the Matrix.
- **`LAST-MODIFIED` and `DTSTAMP` have second precision.** Two edits within the same second
  produce equal stamps.
- **Apple Reminders syncs the same list.** The user's iPhone has the account in iOS Reminders too.
  On iOS 27.2.1 it rewrote a task it completed:
  - it rewrote the whole resource (its own `PRODID`, `CALSCALE`, property order);
  - it kept `UID` and `X-APPLE-SORT-ORDER`.

  The codec round-trips that resource; it is kept as a fixture. A second client writing the same
  tasks means `412`s will happen in real use, not only in tests.
- **Deck API:**
  - it needs `OCS-APIRequest: true`;
  - it returns archived and deleted boards and cards, which are filtered on the client;
  - the stacks endpoint includes the cards, so a board takes 2 requests.
- **Login Flow v2:**
  - the poll answers `404` until access is granted;
  - the client uses the server the user typed, not the one in the poll answer.

## Found by testing (all fixed)

On the **cloud simulator** (US Pacific time, taps exactly where the tests aim):

- **All-day due dates showed one day early west of UTC.** Fixed with `src/model/due.ts`, tested
  in 3 time zones.
- **Every due date was red.** Now only overdue dates are red.
- **The add row reacted only on its label.**
- **VoiceOver read "Circle" and "Forward".**
- **A blank draft row counted as a task.**

On the **phone** (user feedback):

- The cursor sat on the wrong line in a new row.
- Backspace did not remove an empty row.
- The keyboard dipped on Backspace and on +.
- The cursor jumped down before an emptied row went away.
- Autocapitalisation was unwanted.
- The list should be added to with a **+ bubble** in the list colour.
- The list colour belongs on the heading and the completed circles.
- The heading should be a left-aligned first row, with the title in the bar after scrolling.
- There should be no separators anywhere.
- A list should not reopen in edit mode.
- The home screen needed "My Lists" / "My Decks" headings and 25% larger icons.
- Deck descriptions were cut to one line; they now show up to 12.

The keyboard hand-off reuses Spike 1's Return technique. A zero-width space keeps an "empty"
field non-empty, so Backspace can be detected. Details are in `DECISIONS.md`.

## Effort estimate

Spike 1 gave no estimate, so this is the first one. Scope: v1 as decided (online-only, iOS 26,
no notifications, nested tasks, Deck as read-only lists).

| Area | Days | Changed by this spike |
|---|---|---|
| Data layer to v1: all writable lists, details (notes/due/priority), recurring completion like the web, error states (`401` revoked, offline) | 4–6 | **Down.** tsdav + ical.js work on Hermes unchanged. Codec, CalDAV client and sync are about 800 lines (without tests). |
| List UI to Reminders parity (details sheet, keyboard and focus polish, empty and error states, accessibility) | 8–12 | **Up.** One phone session gave about 20 findings, and focus hand-off in Expo UI is fiddly. |
| Drag-to-nest (native drop handler, development build) | 2–4 | **New.** It cannot be done in Expo Go or with `@expo/ui` alone. |
| CI on Expo Workflows + Simulators | 1–2 | **Down.** It is set up: checks pass, and the iOS Simulator build plus E2E is in place. |
| Distribution (TestFlight) | 1–2 | Unchanged. Needs an Apple Developer account. |
| **Total** | **16–26** | |

## Next spike

**Spike 3: development build with drag-to-nest.** Timebox: 1 day.

1. Build a development build of the app with `modules/ui-extras` and install it on the iPhone.
   This needs an Apple Developer account and device registration. Without one, use the iOS
   Simulator build in the browser through Expo Simulators.
2. Make **drop onto a row → subtask** work next to `List` reordering. Spike 1's attempt dropped
   rows as siblings (`10b`).
3. Cover it in `e2e/demo-smoke.sh` with `gesture drag`, on the release build in CI.

Before Spike 3, close caveat 1. Create the agreed tasks in the Nextcloud web app, run
`npm run nc:fixtures`, check both ways with screenshots (web address bar cropped), and fill in
the "Round-trips" column from web-created data.

## How to run

- `npx jest`, `npx tsc --noEmit` and `npx expo lint` run locally and in `.eas/workflows/checks.yml`.
- `npm run nc:login`, then `nc:setup`, `nc:integration` and `nc:fixtures`. The credentials live
  in `~/.config/nc-tasks-spike/`, never in the repo.
- E2E:
  - **CI:** `.eas/workflows/e2e-ios.yml`.
  - **Expo Go:** start a session with `eas simulator:start --platform ios --type agent-device
    --expo-go --open-url exp://<tunnel>`, then run
    `E2E_OPEN_URL=exp://<tunnel> e2e/demo-smoke.sh host.exp.Exponent`.
