---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

Scheduled jobs accept `check` (`SchedulerJobCheck`), a script Station runs
before the agent. Exit 0 runs the agent, exit 42 records `nothing-to-do`, and
any other ending is a failed run. `SchedulerRunOutcome` gains `nothing-to-do`,
`SchedulerLogEntry.skipped` gains `nothing-to-do`, and runs record `check`.
Hosts advertise `scheduledCheckScripts`, read with
`useScheduledCheckScriptsCapability()`. `createJob` and `updateJob` refuse to
send a check to a host that does not (`SchedulerCheckUnsupportedError`). The
built-in provider lists `check-scripts` where the computer can run them. Quiet
checks are `nothing_to_do` in scheduler statistics. Requires the
`checkScriptsEnabled` setting, off by default. While it is off, setting or
running a check is refused with `check_scripts_off`.

`AppConfig` gains `checkScriptsEnabled`, `keepComputerAwake` and
`keepScreenAwake`, all off by default, and the read-only `keepAwakeSupported`.

`useIntegrationInventoryQuery()` reads tool servers together with what the host
could not read, and `GET /integrations` rows carry `instanceId`.
