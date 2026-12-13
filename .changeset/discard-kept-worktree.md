---
"@kontourai/station-contracts": minor
"@kontourai/station-sdk": minor
---

A person can discard the worktree Station kept for a chat (#5990). The chat's Details gains a Worktree row; its dialog says what a discard loses before it asks. `@kontourai/station-contracts/workspace-isolation` adds `SessionWorktreeFacts`, `WorktreeDiscardInspection` and an optional `expectedHead` on a `discarded` settlement request, which refuses a branch that gained a commit after the person was shown it. `@kontourai/station-sdk/worktree-settlement` adds `getSessionWorktreeSettlement` and `discardSessionWorktree`. The settlement route now accepts any Session of the conversation, where a later Session's id used to answer 500, and its read also returns the worktree the conversation holds.
