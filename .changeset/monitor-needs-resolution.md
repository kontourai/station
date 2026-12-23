---
"@kontourai/station-contracts": patch
---

Monitor state can report a read-only `needsResolution` while its Task has an unconfirmed outcome. Resolve that Task before restarting the monitor, even when its usage is known.
