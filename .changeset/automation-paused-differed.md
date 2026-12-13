---
"@kontourai/station-contracts": minor
---

`SchedulerJob.pausedItself` gains an optional `reasonsDiffered`: whether the runs behind the pause each recorded a reason and the reasons were not all the same (true), or they agreed or one recorded none (false). It is absent on a pause stored by an older Station, where it is unknown, and once the job is turned back on. A client that does not know the field ignores it, and a client that reads it from an older Station sees it absent, so nothing changes for either.
