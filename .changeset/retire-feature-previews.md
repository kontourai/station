---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
'@kontourai/station-cli': patch
---

Retire every Feature Preview but `chat-workspace` (owner decision, December
21, 2026). Previews whose behavior can spend credits, share data, widen access
or start work by itself become Station settings, each added to `AppConfig`
and the settings registry, off by default: `continueUnattendedAfterRestart`,
`coordinatorChat`, `githubAutomationTasks`, `isolatedGitHubRepairs`,
`pullRequestAgentFeedback`, `taskTrackerFollowUps`, `pinnedLocalHost`,
`desktopNearbyDiscovery`, `stationDefaultTools`, `codexBoundTools`,
`durableStationAgent`, `peerDelegationRecovery`,
`dynamicRoutePublications`, `localV1Gateway`, `memberPasskeys` and
`pluginToolGateway`. A home whose saved preview
choice was on starts with its setting on, once. `privateMemoryBrief` is new
and on by default; a home that had the `private-memory` preview off starts
with it off, so graduating never sends a brief the owner had kept back.

Project schedules need no setting: creating one is the choice. A home whose
`project-schedules` preview was not saved on pauses each enabled Project
schedule once at startup, before any may run, so the update starts none that
never ran; each shows as Paused with Turn on in Project settings. GitHub
automation observations, with new issue and pull request triggers, likewise
need no setting: a home whose `github-automation-observations` preview was not
saved on pauses each enabled source once before any poll, and Settings →
GitHub automations offers Turn on. The SDK adds `useEnableAutomationSource()`.
The storage report's daily size sample is always on (it lists database files
and sizes; no setting). Fleet consumer probes are removed: routing uses the
peer's claim and sends no test request. Conversation retention has no setting: `StorageReport.archiveOffer`
says what archiving older conversations could free (offered from 100 MiB),
`POST /api/diagnostics/storage/archive-conversations` starts one run, and
the SDK's `useArchiveOlderConversationsMutation(apiBase)` calls it.

The other previews are now always available. Clients released before then
still find each one listed as a read-only `graduated` catalog entry where its
host serves it. `PULL_REQUEST_FEEDBACK_PREVIEW_ID` and
`PULL_REQUEST_HEAD_REVIEW_PREVIEW_ID` name `graduated` entries that read as
the agent feedback setting.

Add `ENGINE_NOT_OFFERED_CODE` (`engine_not_offered`), which a hosted Station
returns when asked to start the GitHub Copilot SDK engine.
`AgentStationToolsView.unavailable.action.kind` adds `station-tools-setting`,
which opens the Station tools in chats setting. `station sessions
wait|digest`, `station activity`, `station security` and `station
setup-bundle` no longer mention a Feature Preview in their help.
