---
'@kontourai/station-cli': patch
---

Work that takes longer than 30 seconds, such as cloning a repository, is no longer
reported as unavailable while Station is still doing it. The page's web server asks
Station whether it is there and waits on, for ten minutes at most.
