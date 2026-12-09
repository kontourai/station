---
'@kontourai/station-contracts': patch
---

GitHub workflow-run rules can match `run.head_repository_id` and
`run.cross_repository`. Fork runs omit the head branch. Base repository
matches ignore ASCII letter case. Partial polls save their coverage cursor,
and a fresh run can still be picked up when it appears behind that cursor.
A source configured as `Owner/Repo` now admits runs when GitHub spells it
`owner/repo`, so matching live rules can start Tasks. A fork run that matches
a rule keyed on branch opens its own episode because it has no branch key.
