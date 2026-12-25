# Live scripts

**The `npm run nc:*` scripts write to the real Nextcloud account.** They are run privately by the owner, or with the owner's explicit OK for each run. Keep account data out of CI, logs and screenshots.

## Rules

1. Configuration and credentials live only in `~/.config/nc-tasks-spike/` (`config.json` holds the `server` field; see `scripts/lib/localConfig.ts`). `npm run nc:login` uses Login Flow v2, approved in the browser. Never collect a main password.
2. **Spike Test** and that name prefix are reserved for disposable objects. `npm run nc:setup -- --create` creates the standing task list. The owner supplies a separate Deck board named exactly **Spike Test**. Stop on ambiguous targets or guard failures.
3. The guards resolve target names afresh and validate the canonical target before every write: a renamed list or moved card could escape a cached check. The guards apply only to scripts; the app itself has none.
4. `scripts/lib/testScope.ts` guards CalDAV: `nc:setup`, `nc:fixtures` and `nc:lists`. `nc:lists` runs a `Workspace` over memory storage, connected to the Nextcloud lists adapter, which syncs only lists whose server name starts with **Spike Test**; its task writes go through `testScopedStore` and its list writes through the same checks (`assertTestName`, `assertTestList`). It creates a throwaway list **Spike Test <timestamp>** with a parent and a subtask, edits them from a second raw CalDAV client, moves the subtask to the standing **Spike Test** list and deletes the throwaway list; a `finally` removes the list and the moved subtask after a failure too (Nextcloud keeps a deleted list in its trash bin). The earlier `nc:integration` and `nc:lists-integration` ran the account controllers, which the local store replaced.
5. `scripts/lib/deckScope.ts` guards `nc:deck-integration`. It reuses the standing board and cleans up created columns, cards, labels and comments. Deck keeps soft-deleted objects until its cron purges them; check cleanup after an interruption. Leave everything outside the test scope untouched.
6. `nc:fixtures` reads the standing list and deletes and repopulates `src/model/__tests__/fixtures/nextcloud/`. Use it only with verified synthetic content and a clean fixture directory. Its checks cannot detect all private data: review the raw files privately before staging.
7. Integration checks read the raw ICS and do a second read, including a run in a non-UTC zone: client round trips alone can hide wire-format mistakes.

## Commands

| Command | Scope |
| --- | --- |
| `npm run nc:login` | Sign the scripts in through Login Flow v2 |
| `npm run nc:setup -- --create` | Create the standing **Spike Test** task list if missing |
| `npm run nc:lists` | Sync a throwaway list **Spike Test <timestamp>** and the standing **Spike Test** list through the sync engine: create, subtask, merge, a fields conflict resolved, a move, delete |
| `npm run nc:deck-integration` | Exercise columns, cards, labels, due queries and comments on an existing board named exactly **Spike Test** |
| `npm run nc:fixtures` | Read the test list and **replace** the local fixture directory `src/model/__tests__/fixtures/nextcloud/` |
