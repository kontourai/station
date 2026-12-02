---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

Add the Claude Code and Codex installers to the engine pages, and graduate Guided engine setup from its Feature Preview. Only the Station operator can start, watch or stop an installer; anyone else is refused with the code `operator_only`, which the SDK reads as nothing to show. The installers run in a read-only terminal with a clean environment and one npm install at a time. `EngineInstallFailureKind` gains `script-blocked`, `EngineInstallTerminalSetup` gains `docsUrl` and `output` (`complete`, `truncated` or `unavailable`), and `useEngineInstallTerminal` and `useEngineStationTools` no longer return `offered` or wait on the preview. A failure kind a client does not know reads as the installer stopping. `Prerequisite` gains an optional `found`, set when a completed lookup found a command-line program whatever its health check said. The installer read accepts `failureKinds`, and the feature-preview list carries a `transitional` entry for Guided engine setup so clients released before it graduated keep their controls; the SDK drops entries marked `transitional`.
