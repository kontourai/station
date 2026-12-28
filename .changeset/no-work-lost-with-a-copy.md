---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

Station keeps the work in an agent's separate copy. When one agent hands
work to another in a Project with separate copies, that copy went at the end
with its uncommitted files and its commits. Now its folder goes only when every
file in it was saved when Station last looked, also one Git ignores that somebody wrote, such as `.env`
or a report in `out`.
A Git repository somebody made inside it keeps the folder too.
Its branch stays unless the base branch has all its commits. Both chats say where
the commits are and show the changes, and the branch list keeps these branches together
at its end. For a folder that stays, both chats and **Kept worktrees** say why,
and Discard names what gets lost, and the build folders that go too. **Kept worktrees** also has the copies of
helpers that started while the Project's folder was busy.

`WorktreeOutputSettlement.evidence` has `branchesLeft`, and
`getWorktreeBranchChanges` reads one of them. `ProjectWorktreesRead` has the
reasons in `cleanupUnsaved`, and the worktree settlement read in `preserved`.
