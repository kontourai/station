---
"@kontourai/station-cli": minor
---

Add `station tasks set-status <taskId> <status>`, which changes a Task's
status the way the Tasks board's status button does
(`PATCH /api/tasks/:taskId/status`); `station tasks set-status <taskId> done`
marks a started Task done. `station conversation settle` now settles any
conversation you can read, including one that no longer opens, and is refused
with `conversation_needs_you` while the conversation waits on your answer or
approval.
