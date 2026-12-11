---
"@kontourai/station-sdk": patch
---

Keep the custom `ErrorState` retry label available throughout a pending retry. Callers that omit it keep the **Retry** label while the spinner is visible.
