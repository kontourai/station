---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

A file that an agent delivers stays with its chat, also when the folder it was in
is gone. `SessionOutputInspection` has two new optional fields: `folderFile` says
whether the folder still has the delivered file (`same`, `changed`, `gone` or
`unreadable`), and `keptRef` names the chat's copy for
`GET /api/attachments/:ref`.
