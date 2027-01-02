---
'@kontourai/station-contracts': minor
---

Add `needsYou` and `isTaskWaiting` to `@kontourai/station-contracts/attention`. `needsYou` answers from one attention read how many requests are open, how many chats have one, how many each Project has, and the same two numbers for given chats and Tasks. `isRequestOf` says whether a request is one chat's or Task's. `isTaskWaiting` says whether a Task is blocked or ready for review with nothing asked and no agent at work. An attention item carries `conversationId` when its Session's conversation has a different id.

Add the attention kind `task-question`, a question an agent left open on a Task, and `taskQuestionTarget` to `@kontourai/station-contracts/task-memory`.
