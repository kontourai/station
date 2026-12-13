---
"@kontourai/station-contracts": minor
---

`SchedulerJob.pausedItself` gains an optional `reason`: the one failure the paused runs shared, as each recorded it. It is absent when the runs failed for different reasons, on a pause stored by an older Station, and once the job is turned back on. A client that does not know the field ignores it, and a client that reads it from an older Station sees it absent, so nothing changes for either. The run summaries Station lists also carry `metadata.skipped` (`"late"`) for a late occurrence recorded missed.
