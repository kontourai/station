---
"@kontourai/station-cli": patch
---

After an update from an earlier version that was closed at the wrong moment, the desktop app goes on by itself after about a minute instead of five. The app and the `station` command now also look right before they save the list of Stations whether it is still theirs to write. If not, they begin again, so nobody's saved Station is lost.
