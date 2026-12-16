---
"@kontourai/station-contracts": minor
---

The existing standing-agents contract now supports an optional Orbit patch on creation and update. The inventory advertises patch support so newer clients can also use older hosts.

Orbit adds a schedule agenda and per-run receipts. Cron routines accept a named time zone when the host advertises support. Existing cron routines default to UTC.
