---
'@kontourai/station-sdk': minor
---

`GitBranch.openIn` names another folder that has a branch open. Opening that
branch in a second folder is now refused with `409 branch-open-elsewhere`, as
Git does, because commits made in the two folders would undo each other.
