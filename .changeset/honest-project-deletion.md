---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
'@kontourai/station-shared': minor
'@kontourai/station-cli': minor
---

`station projects delete` now lists what is gone for good, what stays and what
stops, and asks before it deletes. Scripts must add `--yes`: without a terminal
and without `--yes`, the command refuses and changes nothing.

Delete's shapes and texts moved from
`@kontourai/station-contracts/project-lifecycle` to
`@kontourai/station-contracts/project-deletion`. `ProjectDeletionPreview` counts everything stored with a Project and names what
stays. A count that could not be read is now `null` instead of 0, so handle
`null` in every count. `describeProjectDeletion` turns the preview into the
lines the app and the command line show, and `projectDeletionRefusal` takes the
preview and says why Delete is refused. `DELETE /api/projects/:slug` answers
`{ cleaned }`: `false` while some of the data still has to be cleared.
