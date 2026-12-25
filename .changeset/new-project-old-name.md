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

A document uploaded to a Project that was deleted meanwhile is refused with
`404` and nothing of it is kept. The page of a deleted Project says so and leads
home.

The question before Delete names a repository only when there is one, and says
when copies kept after a failed update can still contain the Project.
