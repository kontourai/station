---
'@kontourai/station-contracts': minor
---

`RepositoryAcquisition.cause` is `'git-missing'` when a clone failed because the Station computer has no Git. New Project and "Add a repository" say so before a clone is tried, look again by themselves, and no longer blame the address. A failed clone's message is one readable block with one way to try again.
