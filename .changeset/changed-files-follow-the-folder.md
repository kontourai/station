---
'@kontourai/station-sdk': minor
---

Changed files, the branch line, the file list and the commit list now follow what an agent does, without a reload. Before, a chat that was open while an agent edited could keep saying "Working tree is clean".

A chat that works in a separate copy shows that copy everywhere: its branch and changes, and beside it Changes with Commit, Push and pull requests, Files and new terminals. Before, the panes beside it acted on the Project folder. A line above them says which folder it is, and a copy that was removed is said to be gone.

`@kontourai/station-sdk/folder-reads` adds `refreshFolderReads` and `refreshAllFolderReads`. `useGitStatusQuery` tells a missing folder apart, and the terminal functions take a `bindingKey`.
