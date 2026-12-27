---
'@kontourai/station-shared': patch
---

Station checks its data folder's version without taking a lock when the version is already right, so opening a page forces far fewer writes to disk.
