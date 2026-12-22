---
"@kontourai/station-contracts": minor
---

Add the `stationDefaultTools` app setting, which replaces the
`station-default-tools` Feature Preview (owner decision, December 21, 2026).
When on, each chat a person starts on a personal Station gets the default
Station tools. It is off by default; a Station that had the preview on starts
with it on. `AgentStationToolsView.unavailable.action.kind` adds
`station-tools-setting`, which opens that setting.
