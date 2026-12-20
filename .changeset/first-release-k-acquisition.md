---
"@kontourai/station-contracts": patch
---

Expose interrupted repository acquisitions and pending checkout cleanup on existing receipts.

Startup also clears unclaimed checkouts from older cancelled acquisitions. It preserves directories used by a Project, and cancelled receipts remain available.
