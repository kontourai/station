---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

A repair that stops now blocks its Task and says why: `TaskRecord.repairStop`,
put into words by `isolatedRepairStopWords`. If no model request was sent,
nothing was spent and the next failure starts a new repair. A Feature Preview
can say why it cannot work on this Station's computer (`unavailable`). Repairs
in Docker don't work on Windows yet, and Station now says so before anybody
sets one up.

Going back to an older Station: once a Task holds `repairStop`, an older
version refuses to open the Task store. Keep this version or restore a backup
from before.
