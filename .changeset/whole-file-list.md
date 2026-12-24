---
'@kontourai/station-sdk': minor
---

Read one folder with `useCodingFolderQuery` and search a whole workspace with
`useCodingFileSearchQuery`. A folder in a file listing now says in `contents`
when it was not read, instead of looking empty. `total` counts a
folder's entries, and `limit` reads more of a very large one.
