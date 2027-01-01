---
status: current
subject: Drafting a tracker update requires a request and publishing requires separate approval
decided: 2026-12-30
evidence:
  - kind: doc
    ref: docs/design/work-plane-composition.md
  - kind: doc
    ref: docs/plans/task-tracker-sync-upstream-gaps.md
  - kind: doc
    ref: docs/design/tracker-backed-tasks.md
  - kind: doc
    ref: src-server/services/projects/tracker-account.ts
  - kind: doc
    ref: src-server/services/projects/tracker-work.ts
  - kind: doc
    ref: src-server/routes/orchestration/task-write-back.ts
  - kind: issue
    ref: https://github.com/kontourai/station/issues/4003
  - kind: issue
    ref: https://github.com/kontourai/station/issues/7168
---

# Drafting and publishing a tracker update

This revises the 2026-10-21 decision that let an Agent choose when to
comment using the host login, even unattended.

[Work-plane Decision 4](../design/work-plane-composition.md#decisions-owner-ratified-2026-07-20)
says that two-way work-item sync (status and field updates, conflict policy)
is an upstream Flow Agents contract, and that Station never builds its own.
That decision still stands. This record defines what falls outside it:

- A Task link supplies context. A person can request a draft with an
  [optional Skill](../user/skills.md#draft-a-task-update). Neither the link
  nor the draft authorizes a comment or a closing pull request link.
- Any later write needs separate authority and confirmation of the target
  and content. The restriction on GitHub write credentials for
  [automation-dispatched Sessions](../design/automations.md) still applies.
- An Agent must not close, reopen, retitle, relabel, reassign or reprioritize
  an issue or change Task status. A person can still opt into closing a
  Task on merge.

## Updates a person approves

On a personal Station, the [GitHub Task updates preview](../user/getting-started.md#send-an-update-to-github)
lets the operator review and send a specific comment or status label change
using the host’s GitHub login. Changing the Task alone sends nothing.

The [Jira and Linear preview](../user/getting-started.md#connect-jira-cloud-or-linear)
stores the owner’s tracker credential in the host’s OS keyring. The host
checks the account and board for the Project. The owner can enable comments
or map status changes, then review each action before sending it. Agent
Sessions receive no tracker credential from that connection.

## Why

A person following an issue needs a short progress update. The full work
history belongs in the Station Task. Neither a progress comment nor a
[reviewed update](../design/tracker-backed-tasks.md#reviewing-a-github-update)
keeps two sets of fields synchronized or resolves conflicting edits.
