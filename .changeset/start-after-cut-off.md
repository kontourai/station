---
"@kontourai/station-cli": patch
---

The `station` command starts again after it was ended while saving its list of Stations. It now puts the list, its marker and its lock in place whole, so an update, a shutdown or a crash at the wrong moment no longer leaves an empty file that the next start refuses.
