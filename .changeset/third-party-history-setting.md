---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

Third-party history is now an ordinary setting with a consent for each
provider, replacing its Feature Preview. Add `ExternalSessionHistorySettings`,
`EXTERNAL_SESSION_HISTORY_PROVIDERS` and the refusal `reason` type, plus
`useExternalSessionHistorySettingsQuery`,
`useUpdateExternalSessionHistorySettings` and their client functions on the
new `external-session-history-settings-query` subpath.
