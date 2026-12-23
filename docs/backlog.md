# Refactor backlog

- Add a demo fault hook to fail a batch move or hide a list during inline editing. Exercise Move Results, Retry Move, List Unavailable and Home recovery on native iOS without an account.
- Revisit automatic scrolling when SwiftUI List supports positioning a draft. Keep off-screen drafts until mount or cancellation. Avoid rebuilding the list on keyboard transitions to preserve focus.
- Replace deprecated React Native Clipboard for recovery text.

## Larger extractions

Paths start at `src/`. Keep existing behaviour tests through each extraction.

| Group | Scope and starting files |
| --- | --- |
| G1 | Split large screens and share row bindings, notice selection and confirmations. `features/tasks/{TaskListScreen,ListPanel,TaskListToolbar,TaskRow}.tsx`, `features/tasks/useRowActions.ts`, `features/smart/{SmartScreen,SmartEditor,Results,useSmartRows}.tsx`, `features/home/{HomeScreen,Editor}.tsx`, `features/home/{useHome,operations}.ts`, `ui/components/NoticeAlert.tsx` and `features/tasks/__tests__/screenLocks.test.tsx` plus `features/smart/__tests__/{screens,rows}.test.tsx` if needed |
| G2 | Extract board transforms, label commands and comment recovery behind one queue. `data/deck/boardController.ts` |
| G3 | Separate transfer records and move orchestration from write reconciliation. Preserve list locks. `data/accountStore.ts`, `data/taskListController.ts` |
| G6 | Share field retirement timers and extract board preferences, page selection and column layout. `features/tasks/useKeyboardHandoff.ts`, `features/deck/{CardEntry,DeckBoardScreen}.tsx` |
| G7 | Share local date formatting while keeping wording with screens. `features/tasks/TaskRowDetails.tsx`, `features/tasks/details/dueLogic.ts`, `features/deck/board.ts`, `features/smart/logic.ts` and `features/deck/__tests__/board.test.ts` if needed |
| G8 | Extract the styles and layout observers from the read-only description renderer `features/deck/editor/DescriptionEditorDom.tsx`. `features/deck/CardDescriptionField.tsx` and the `features/deck/editor/` wrapper, DOM view, controller, types, barrel and tests |
| G9 | Separate date and search helpers from query composition and isolate persistence. `model/{queries,index}.ts`, `data/local/index.ts`, `model/__tests__/queries.test.ts` and `features/smart/__tests__/logic.test.ts` |
| G10 | Share CalDAV fixtures and explicit request gates. Move demo fault injection into test helpers. `data/memoryStore.ts`, `data/deck/{memoryServer,memoryStore}.ts`, and the account, list, Deck and demo test harnesses that use their instrumentation, including `data/deck/__tests__/client.test.ts`, `features/deck/__tests__/CardDescription.test.tsx`, `features/tasks/__tests__/transfers.test.ts`, `features/tasks/details/__tests__/session.test.ts` and the script guard tests |
