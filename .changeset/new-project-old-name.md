---
'@kontourai/station-contracts': minor
'@kontourai/station-cli': minor
'@kontourai/station-sdk': minor
---

A new Project with the name of a deleted one starts empty. While something of the
old one is still there, the new one gets another short name, such as `pier-2`.

`POST /api/projects` accepts `slugFromName`, and refuses a chosen `slug` that is
still used with `{ takenSlug, suggestedSlug }`. A setup bundle brings a deleted
Project back with what it left only when asked to: `takeBack`, or `--take-back`
on the command line.
