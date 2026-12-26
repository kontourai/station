---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

Say who is at work on a Task. `describeTaskWorkNow`, `taskWorkNowWords`, `shownTaskWorkNow` and `taskStateLine` in `@kontourai/station-contracts/task-lane` read the Task's own run and the chats in the new `TaskLaneInput.chatWork`; `deriveTaskLane` returns the result as `now` and files the Task by that run. `sessionNeedsLabel` names what a person does next for a run that waits for them. While one agent waits for an answer, `alsoWorking` counts the others at work. A Task without activity is worded by its status instead of "Not started". Task-list rows can carry `allWorkChatsReadable`, only for the Station's own operator.
