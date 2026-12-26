---
'@kontourai/station-cli': patch
---

Station starts on a slow computer too: a start that ran out of time gets twice
as long at the next try, up to 15 minutes. `station start` says after ten
seconds that Station is still starting, and Ctrl+C stops what it started.
