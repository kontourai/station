---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

A Task agent request refused with `folder-busy` now says who has the folder: `holder` names the Task or chat, the agent, and whether it only waits for a person. It replaces `task`. `TaskRoomWorkInput.startInBusyFolder` starts beside that agent when the refusal carries `canStartAnyway`.
