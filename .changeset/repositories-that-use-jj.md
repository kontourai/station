---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

Station recognises a repository that uses jj. It shows **jj** where it showed "HEAD", says to commit and push with jj in place of its own Commit and Push, says before you start a chat that separate copies are not available there, and tells each agent that starts there to use jj. What was called **New worktree** is now called **Separate copy** when you start a chat. `GitStatusResult`, `DiscoveredRepo` and `ReposResult.workspaceStatus` gain an optional `versionControl: 'jj'`, and `worktreeBase` can be `'jj'`.
