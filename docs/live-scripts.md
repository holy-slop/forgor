# Live scripts

**The `npm run nc:*` scripts write to the real Nextcloud account.** They are run privately by the owner, or with the owner's explicit OK for each run. Keep account data out of CI, logs and screenshots.

## Rules

1. Configuration and credentials live only in `~/.config/nc-tasks-spike/` (`config.json` holds the `server` field; see `scripts/lib/localConfig.ts`). `npm run nc:login` uses Login Flow v2, approved in the browser. Never collect a main password.
2. **Spike Test** and that name prefix are reserved for disposable objects. `npm run nc:setup -- --create` creates the standing task list. The owner supplies a separate Deck board named exactly **Spike Test**. Stop on ambiguous targets or guard failures.
3. The guards resolve target names afresh and validate the canonical target before every write: a renamed list or moved card could escape a cached check. The guards apply only to scripts; the app itself has none.
4. `scripts/lib/testScope.ts` guards CalDAV: `nc:integration` (task round trips and conflicts) and `nc:lists-integration` (temporary lists and subtree moves; the lists are deleted permanently).
5. `scripts/lib/deckScope.ts` guards `nc:deck-integration`. It reuses the standing board and cleans up created columns, cards, labels and comments. Deck keeps soft-deleted objects until its cron purges them; check cleanup after an interruption. Leave everything outside the test scope untouched.
6. `nc:fixtures` reads the standing list and deletes and repopulates `src/model/__tests__/fixtures/nextcloud/`. Use it only with verified synthetic content and a clean fixture directory. Its checks cannot detect all private data: review the raw files privately before staging.
7. Integration checks read the raw ICS and do a second read, including a run in a non-UTC zone: client round trips alone can hide wire-format mistakes.

## Commands

| Command | Scope |
| --- | --- |
| `npm run nc:login` | Sign the scripts in through Login Flow v2 |
| `npm run nc:setup -- --create` | Create the standing **Spike Test** task list if missing |
| `npm run nc:integration` | Exercise sync, conflicts, ordering and VTODO round trips in that list |
| `npm run nc:lists-integration` | Create temporary lists, test metadata and subtree moves, then permanently remove the test lists |
| `npm run nc:deck-integration` | Exercise columns, cards, labels, due queries and comments on an existing board named exactly **Spike Test** |
| `npm run nc:fixtures` | Read the test list and **replace** the local fixture directory `src/model/__tests__/fixtures/nextcloud/` |
