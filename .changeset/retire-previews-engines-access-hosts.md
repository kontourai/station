---
'@kontourai/station-contracts': minor
---

Retire nineteen Feature Previews (owner decision, December 21, 2026). Seven
become default-off Station settings, each added to `AppConfig` and the
settings registry: `codexBoundTools`, `durableStationAgent`,
`peerDelegationRecovery`, `fleetConsumerProbes`, `dynamicRoutePublications`,
`localV1Gateway` and `memberPasskeys`. A home whose saved preview choice was
on starts with its setting on. Add `ENGINE_NOT_OFFERED_CODE`
(`engine_not_offered`), which a hosted Station returns when asked to start the
GitHub Copilot SDK engine, now that that engine has graduated.
