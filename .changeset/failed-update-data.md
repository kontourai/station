---
"@kontourai/station-cli": minor
"@kontourai/station-shared": minor
---

Station now protects your data after an update that did not finish. If your earlier data could not be put back, Station stays closed and asks which data to use, in the desktop app or with `station service recover`. The copy you do not choose is kept until you delete it. The first update to this release still uses the installed version's restore. This protection has not been proven on Windows with a complete failed update yet.
