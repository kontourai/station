---
'@kontourai/station-supervisor': patch
---

Station in a container starts again after a crash or a power cut. It took the
lock of its own last run for a running Station, because every start of a
container has the same process numbers.
