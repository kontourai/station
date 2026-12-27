---
"@kontourai/station-cli": patch
---

Station starts again after it was ended while saving its list of Stations. The list, its marker and its lock are now each put in place whole, so an update, a shutdown or a crash at the wrong moment no longer leaves an empty file that the next start refuses.
