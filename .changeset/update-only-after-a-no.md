---
"@kontourai/station-sdk": patch
---

Project settings and app installs ask you to update Station only when Station answered that it can't do something. `readProjectSettingsCapabilities`, `usePluginPaneAppsCapability` and `usePluginLayoutAppsCapability` now report an unanswered question as an error, not as "no", and the two hooks ask again by themselves.
