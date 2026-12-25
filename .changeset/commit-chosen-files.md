---
'@kontourai/station-sdk': minor
---

`useGitCommitMutation` commits chosen files: pass `message`, `paths` and the
`revision` from the new `useCodingChangesQuery`. If the folder no longer
matches that list, nothing is committed and the error's code is
`changes-moved`. `useCodingDiffQuery` now compares with the last commit, so it
includes staged changes.
