---
'@kontourai/station-contracts': minor
---

`ProjectDeletionPreview` counts what is stored with a Project: knowledge
documents, memory notes, recordings, Project skills, app data and other files.
It also names what stays, including knowledge libraries. A count that could
not be read is now `null` instead of 0, so handle `null` in every count.
