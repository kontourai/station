---
'@kontourai/station-contracts': minor
'@kontourai/station-cli': patch
---

Retire most Feature Previews (owner decision, December 21, 2026). Fourteen
stay previews: `chat-workspace`, `work-follow-up`, the four Open Factory
previews, `context-compaction`, `visual-assistance`, `walkthroughs`,
`apps-library`, `pane-apps`, `standing-agents`, `learning-lifecycle-review`
and `task-capabilities`. Previews whose behavior can spend credits, share data, widen access
or start work by itself become Station settings, each added to `AppConfig`
and the settings registry, off by default: `continueUnattendedAfterRestart`,
`coordinatorChat`, `projectSchedules`, `githubAutomationObservations`,
`githubAutomationTasks`, `isolatedGitHubRepairs`, `pullRequestAgentFeedback`,
`taskTrackerFollowUps`, `pinnedLocalHost`, `conversationRetention`,
`desktopNearbyDiscovery`, `stationDefaultTools`, `codexBoundTools`,
`durableStationAgent`, `peerDelegationRecovery`, `fleetConsumerProbes`,
`dynamicRoutePublications`, `localV1Gateway`, `memberPasskeys`,
`pluginToolGateway`, `storageSizeSamples` and `privateMemory`. A home whose
saved preview choice was on starts with its setting on, once. `privateMemory`
gates collecting private memories and the brief made from them together;
memories cannot be deleted yet, so it stays off until the operator turns it
on. `hostReachabilityKept` has no Settings row.

The other previews are now always available. Clients released before then
still find each one listed as a read-only `graduated` catalog entry where its
host serves it. `PULL_REQUEST_FEEDBACK_PREVIEW_ID` and
`PULL_REQUEST_HEAD_REVIEW_PREVIEW_ID` name `graduated` entries that read as
the agent feedback setting.

Reachable from Connect a device graduated with **Make reachable on my
tailnet** behind Developer tools. `StationTailnetPublishRequest` adds
`developerTools`; without it, or a home whose preview was saved on
(`hostReachabilityKept`, carried once at startup, `StationReachability.publishKept`),
the publish answers `developer_tools_off`. Removal never needs it. Connect's
`ConnectionManagerModal` and `HostDevicePairingPanel` take `developerTools`,
and Stop sharing shows whenever the Station shares an origin.

Add `ENGINE_NOT_OFFERED_CODE` (`engine_not_offered`), which a hosted Station
returns when asked to start the GitHub Copilot SDK engine.
`AgentStationToolsView.unavailable.action.kind` adds `station-tools-setting`,
which opens the Station tools in chats setting. `station sessions
wait|digest`, `station activity`, `station security` and `station
setup-bundle` no longer mention a Feature Preview in their help.
