---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

Support discarding a chat's branch while leaving a folder or checkout in place. Support clearing the chat's worktree record when the folder, Git's record, and the branch are all gone. Report when Task cleanup kept the branch because another checkout needs it.

Keep branches used by offline worktrees or an active rebase or bisect. Show when worktree cleanup is blocked by Git settings or unavailable status.

Identify a live checkout on another branch or in detached HEAD when inspecting a discard. Report the previous Task worktree's parent in dispatch refusals and report separately when Task cleanup keeps a recreated branch.
