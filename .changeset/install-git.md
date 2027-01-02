---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

On a computer without Git, **Changes** offers to install it and goes on by
itself. A Station installs one thing at a time, and every
device shows how that stands and can stop it. `@kontourai/station-sdk/engine-setup`
gains `useGitReadiness`, `readGitReady`, `useInstallation` and `isInstalling`.
`useEngineInstallTerminal` now only reads, and returns its query;
`POST` and `DELETE /acp/registry/:id/install-terminal` are replaced by
`/acp/installation`.
