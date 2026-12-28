---
"@kontourai/station-contracts": minor
---

A scheduled run that waits for a person's answer goes on counting as waiting instead of ending as "outcome unknown" after 30 minutes, and a run that stays in its chat's queue for 30 minutes is taken out: `SchedulerLogEntry.skipped` can be `chat-waiting` or `chat-busy`, and the scheduler sends `job.skipped`.
