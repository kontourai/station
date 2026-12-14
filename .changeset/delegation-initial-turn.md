---
"@kontourai/station-sdk": patch
---

Expose the optional initial provider turn ID on `DelegatedTaskHandle` so
callers can match a delegation to its own reply across follow-up turns.
