---
'@kontourai/station-contracts': patch
---

GitHub workflow-run rules can match `run.head_repository_id` and
`run.cross_repository`. Fork runs omit the head branch. Base repository
matches ignore ASCII letter case. Partial polls save their coverage cursor,
and a fresh run can still be picked up when it appears behind that cursor.
