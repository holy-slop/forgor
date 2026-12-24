# Refactor backlog

- Add a demo fault hook to fail a batch move or hide a list during inline editing. Exercise Move Results, Retry Move, List Unavailable and Home recovery on native iOS without an account.

## Larger extractions

Paths start at `src/`. Keep existing behaviour tests through each extraction.

| Group | Scope and starting files |
| --- | --- |
| G2 | Extract board transforms, label commands and comment recovery behind one queue. `data/deck/boardController.ts` |
| G3 | Separate transfer records and move orchestration from write reconciliation. Preserve list locks. `data/accountStore.ts`, `data/taskListController.ts` |
| G10 | Share CalDAV fixtures and explicit request gates. Move demo fault injection into test helpers. `data/memoryStore.ts`, `data/deck/{memoryServer,memoryStore}.ts`, and the account, list, Deck and demo test harnesses that use their instrumentation, including `data/deck/__tests__/client.test.ts`, `features/deck/__tests__/CardDescription.test.tsx`, `features/tasks/__tests__/transfers.test.ts`, `features/tasks/details/__tests__/session.test.ts` and the script guard tests |
