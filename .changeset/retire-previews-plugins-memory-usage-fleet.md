---
'@kontourai/station-contracts': minor
'@kontourai/station-cli': patch
---

Retire nineteen Feature Previews (owner decision, December 21, 2026). Two
become default-off Station settings, each added to `AppConfig` and the
settings registry: `pluginToolGateway` (Plugin tools for external engines)
and `storageSizeSamples` (the Database storage report's daily size samples).
A home whose saved preview choice was on starts with its setting on. The
other seventeen are now always available. `station sessions wait|digest`,
`station activity`, `station security` and `station setup-bundle` no longer
mention a Feature Preview in their help.
