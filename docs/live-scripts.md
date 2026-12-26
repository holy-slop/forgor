# Live scripts

**The `npm run nc:*` scripts write to the real Nextcloud account.** They are run privately by the owner, or with the owner's explicit OK for each run. Keep account data out of CI, logs and screenshots.

## Rules

1. Configuration and credentials live only in `~/.config/nc-tasks-spike/` (`config.json` holds the `server` field; see `scripts/lib/localConfig.ts`). `npm run nc:login` uses Login Flow v2, approved in the browser. Never collect a main password.
2. **Spike Test** and that name prefix are reserved for disposable objects. `npm run nc:setup -- --create` creates the standing task list. The owner supplies a separate Deck board named exactly **Spike Test**; scripts never create, rename, archive or delete it. Stop on ambiguous targets or guard failures.
3. The guards resolve target names afresh and validate the canonical target before every write: a renamed list or moved card could escape a cached check. The guards apply only to scripts; the app itself has none.
4. `scripts/lib/testScope.ts` guards CalDAV: `nc:setup`, `nc:fixtures` and `nc:lists`. `nc:lists` runs a `Workspace` over memory storage, connected to the Nextcloud lists adapter, which syncs only lists whose server name starts with **Spike Test**; its task writes go through `testScopedStore` and its list writes through `testScopedLists`. It creates a throwaway list **Spike Test <timestamp>** with a parent and a subtask, edits them from a second raw CalDAV client, moves the subtask to the standing **Spike Test** list and deletes the throwaway list; a `finally` removes the list and the moved subtask after a failure too (Nextcloud keeps a deleted list in its trash bin). The earlier `nc:integration` and `nc:lists-integration` ran the account controllers, which the local store replaced.
5. `scripts/lib/deckScope.ts` guards `nc:deck-integration` and `nc:boards`. It allows writes in the standing **Spike Test** board and in throwaway boards whose title starts with **Spike Test**, and only those throwaway boards may be created, changed or deleted. Any board titled **Spike Test…** other than the standing one, including one shared with the account, counts as throwaway, and the guard may delete it. Every write looks its board up again by id in a fresh board listing and checks its title there. `nc:deck-integration` reuses the standing board and cleans up created columns, cards, labels and comments. Deck keeps soft-deleted objects until its cron purges them; check cleanup after an interruption. Leave everything outside the test scope untouched.
6. `nc:boards` runs a `Workspace` over memory storage, connected to the Nextcloud boards adapter, which syncs only boards whose title starts with **Spike Test** (`includeBoard`). Every Deck write, the app's and a second raw Deck client's ("another client"), goes through `scripts/lib/deckScope.ts`, so only **Spike Test…** boards are written. It creates a throwaway board **Spike Test <timestamp>** with two columns and a tag; adds a card with a due date and the tag; renames the card while the other client edits its description (both land, no conflict); edits the description on both sides (a "… (copy)" card and the notice); moves the card to the other column; posts a comment once; and deletes the board. A `finally` deletes the throwaway board after a failure too (Deck keeps it soft-deleted until its cron purges it). Output is step names and pass/fail, with an error category on failure.
7. `nc:fixtures` reads the standing list and deletes and repopulates `src/model/__tests__/fixtures/nextcloud/`. Use it only with verified synthetic content and a clean fixture directory. Its checks cannot detect all private data: review the raw files privately before staging.
8. Integration checks read the raw ICS and do a second read, including a run in a non-UTC zone: client round trips alone can hide wire-format mistakes.

## Commands

| Command | Scope |
| --- | --- |
| `npm run nc:login` | Sign the scripts in through Login Flow v2 |
| `npm run nc:setup -- --create` | Create the standing **Spike Test** task list if missing |
| `npm run nc:lists` | Sync a throwaway list **Spike Test <timestamp>** and the standing **Spike Test** list through the sync engine: create, subtask, merge, a fields conflict resolved, a move, delete |
| `npm run nc:boards` | Sync a throwaway board **Spike Test <timestamp>** through the sync engine: create with columns and a tag, a card with a due date and the tag, a merge with another client, a description clash kept as a copy, a move, a comment posted once, delete |
| `npm run nc:deck-integration` | Exercise columns, cards, labels, due queries and comments on an existing board named exactly **Spike Test** |
| `npm run nc:fixtures` | Read the test list and **replace** the local fixture directory `src/model/__tests__/fixtures/nextcloud/` |
