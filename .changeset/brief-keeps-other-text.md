---
'@kontourai/station-sdk': minor
'@kontourai/station-shared': minor
---

Saving a Task's brief no longer deletes what somebody else wrote meanwhile. `planProjectTaskRoomEdit` takes `baseText`, the text the edit was made from, and its plan says `bothChanged` when both versions of the same words were kept. `@kontourai/station-shared/merge-text` exports the merge.
