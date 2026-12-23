---
"@kontourai/station-cli": minor
"@kontourai/station-shared": minor
---

Station now protects your data after an update that did not finish. If your earlier data could not be put back, Station stays closed and asks which data to use, in the desktop app or with `station service recover`. The copy you do not choose is kept, and putting earlier data back no longer deletes what it replaces. During the first update to this release, an installed service still runs under its earlier launcher.
