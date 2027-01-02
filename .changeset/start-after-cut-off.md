---
"@kontourai/station-cli": patch
---

Station starts again after it was ended while saving its list of Stations. It now puts the list, its marker and its lock in place whole, so an update, a shutdown or a crash at the wrong moment no longer leaves an empty file that the next start refuses. This holds for the desktop app and the `station` command, and each also clears what the other left. If another start is still finishing, the app now says so and tries again by itself.
