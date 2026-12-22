---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

Scheduled jobs accept `check` (`SchedulerJobCheck`), a script Station runs
before the agent. Exit 0 runs the agent, exit 42 records `nothing-to-do`, and
any other ending is a failed run. `SchedulerRunOutcome` gains `nothing-to-do`,
`SchedulerLogEntry.skipped` gains `nothing-to-do`, and runs record `check`.
Hosts advertise `scheduledCheckScripts`, read with
`useScheduledCheckScriptsCapability()`. Requires the Check scripts preview.

`AppConfig` gains `keepComputerAwake` and `keepScreenAwake`, both off by
default, and the read-only `keepAwakeSupported`.
