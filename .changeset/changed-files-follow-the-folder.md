---
'@kontourai/station-sdk': minor
---

Changed files, the branch line, the file list and the commit list now follow what an agent does, without a reload. Before, a chat that was open while an agent edited could keep saying "Working tree is clean", and one that works in a separate copy named the Project folder's branch and changes instead of its own. `@kontourai/station-sdk/folder-reads` adds `refreshFolderReads` and `refreshAllFolderReads`.
