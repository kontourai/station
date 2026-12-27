---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

Station recognises a repository that uses jj. It shows **jj** where it showed "HEAD", says to commit and push with jj in place of its own Commit and Push, says before you start a chat that separate copies are not available there, and tells each agent that starts there to use jj. When you start a chat, the choice is now called **The folder** or **Separate copy**, before **Current checkout** and **New worktree**. `GitStatusResult`, `DiscoveredRepo`, `ReposResult.workspaceStatus` and `TaskCodeReviewWorkspace` gain an optional `versionControl: 'jj'`, and `worktreeBase` can be `'jj'`.
