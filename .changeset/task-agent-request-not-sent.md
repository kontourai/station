---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

A Task agent request that never reached its agent now says so. `TaskRoomWorkOutcome` gains the refusals `folder-busy` (with the busy Task when the requester may see it), `own-copy` and `not-started`, and `submitTaskRoomAgentRequest` returns them instead of throwing.
