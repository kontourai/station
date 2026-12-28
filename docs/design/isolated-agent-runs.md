# Isolated Agent Runs

Status: Proposal — unscheduled; no tracking issue as of 2026-10-20.

> **Reading status: design proposal.** The run record and `station run isolate`
> command below describe a proposed interface, not an installation instruction
> or a claim about current command availability. Use the [CLI reference](../reference/cli.md)
> for supported commands. Current Project workspace selection and worktree
> provisioning belong to the
> [execution-target resolver](../../src-server/services/execution-target/execution-target-resolver.ts)
> and [foreground executor](../../src-server/services/execution-target/execution-target-execution.ts).
> Their existence does not establish this proposal's complete isolated-run lifecycle.


## Current Project worktree source identity

[Worktree provisioning](../../src-server/services/projects/worktree-provisioning-service.ts)
resolves the configured `baseRef` (default `HEAD`) to a full Git commit before
creating an owned Project worktree. Checkout uses that exact commit even if the
ref moves afterwards. Resolution and checkout disable Git replacement objects,
so a replace ref cannot silently substitute another commit's contents.
Missing refs and non-commit objects refuse before the worktree directory or
branch is created. Existing configuration, path and ownership checks still
apply. A worktree start refuses a Project folder with uncommitted changes, and
the refusal names up to three of them, because the new checkout would not
include them. A repository that uses jj is refused too, whatever its state: the
checkout would have no `.jj`, so jj could not work in it. The one exception to
both is a writer isolated from another writer, described under
[Parallel Station writers](#parallel-station-writers). In a jj repository that
writer works with Git in its own checkout, and jj sees its branch as a bookmark.

The checkout goes beside the repository, in `<repository>-worktrees/`. For a
repository in [Station's own folder for Projects](../reference/api.md#where-a-new-project-goes)
it goes to `copies/<repository>/` there, so that every other folder in it is a
Project. A repository that already has the folder beside it keeps using that one.

[Session metadata](../../packages/contracts/src/workspace-isolation.ts) retains
both the configured `baseRef` and its resolved `baseCommit`. The
[foreground executor](../../src-server/services/execution-target/execution-target-execution.ts)
passes those facts with the owned worktree at Session start. `baseCommit` is
optional for older records: absence means the starting commit was not recorded,
not that the current value of `baseRef` reconstructs it.
A Task dispatch on a worktree-isolated Project passes the Task's owned worktree
the same way ([Task dispatch](task-dispatcher.md#workspace-isolation)); a Task
worktree adopted from a checkout the Task had not recorded yet has no
`baseCommit`, for the same reason.

This records the selected starting source. It does not freeze the checkout,
prevent agent edits, certify subsequent output, prepare tools or grant setup
authority. Shared-workspace Sessions do not resolve a new base. The broader run
record and command below remain proposals. Source-pinning and foreground
metadata are covered by the
[real Git provisioning tests](../../src-server/services/projects/__tests__/worktree-provisioning-service.test.ts)
and [foreground caller test](../../src-server/services/execution-target/__tests__/execution-target-execution.test.ts);
these fixtures do not establish a live engine or packaged-release journey.

## Fail closed

A start resolved to worktree isolation requires an owned Git worktree
separate from the Project directory. Station refuses the start with
`worktree_unavailable` if it cannot verify that checkout. Ordinary
delegated children on worktree Projects provision their own checkouts.
Station removes the unused checkout and branch after a definite start
failure. After a crash before the engine-start marker, a same-key retry
can adopt the reserved checkout when its registration, branch, base commit,
and clean status still match. Task-room starts cannot provision that checkout yet. Portable
offers bind an existing checkout, so portable starts also refuse when
the receiving Project requires worktree isolation. Shared isolation uses
the Project directory or its authorized working directory.

After upgrading, Sessions recorded as worktree mode without a checkout
remain available to read and list. A new turn receives a workspace
refusal with guidance to start a fresh Session. This includes delegated
children created before Station enforced worktree isolation. Start a fresh
Session with worktree isolation to get an owned checkout.

[Start and continuation](../../src-server/services/execution-target/execution-target-execution.ts) ·
[Delegated start](../../src-server/tools/station-control-delegation.ts) ·
[Engine start](../../src-server/services/orchestration/orchestration-service.ts)

Stop cancels pending foreground and delegated worktree starts. If Git has already
begun creating the checkout, Station lets the operation settle and
removes the unused worktree and branch before returning from the
cancelled start. A later message still needs a worktree if it resolves
to worktree isolation.
[Worktree provisioning](../../src-server/services/projects/worktree-provisioning-service.ts)

## Parallel Station writers

When a delegated writer starts in a shared Project folder, Station checks for
another Session with an open turn or open engine work in that folder. The
first child can use its delegating Session's folder. A further writing child
that would overlap an active writer gets an owned Git worktree by default.
Recognized plan-mode and read-only Sessions are excluded from writer detection.

The operator sets `projectParallelWriterPolicies` in `PUT /config/app` as a
map from Project slug to policy. An absent entry means `isolate`.
`share-with-warning` allows both writers in the same folder and records a
warning on both Sessions. `refuse` rejects the new start and records the
reason on the active writer. `isolate` refuses when a worktree is unavailable,
including when the folder is outside a Git repository. An isolated child sees
“Own worktree: another agent is writing in this folder. Its uncommitted
changes there are not in this worktree.” The start record and the affected
Sessions retain the decision. Uncommitted changes in the busy folder do not
refuse this start: they are the other writer's work in progress, and the new
worktree starts from the base commit without them
([#5960](https://github.com/kontourai/station/issues/5960)). A Task-room start
cannot take its own worktree, so under `isolate` it is refused while another
writer is active. Nothing is sent, and the Task room names the Task that keeps
the folder when the requester may see it. Policies are readable via
`station config get projectParallelWriterPolicies` and Station Control's
`get_config`.

Station validates staged file references before applying the parallel-writer
policy. If another writer requires a separate worktree, Station refuses a new
delegation with valid staged files because it can only materialize them in a
shared folder.

This policy applies to delegated Project Session starts and to a new
conversation an agent Session starts with `send_message`
([#5960](https://github.com/kontourai/station/issues/5960)). An agent start is
one that carries a delegation context. When that context was derived or
attested by Station, the calling Session's own writing does not count as the
other writer, just as a delegated child may use its delegating Session's
folder. When you start a Session yourself, Station uses the folder you chose.
Later turns use the Session’s recorded folder. Engine-native
subagents, including Claude Code's Task tool and Codex sub-agents, run
inside the parent engine's process and are outside Station's Session
placement policy.

[Delegated start](../../src-server/tools/station-control-delegation.ts) ·
[Foreground start](../../src-server/services/execution-target/execution-target-execution.ts) ·
[App config route](../../src-server/routes/system/config.ts)

## Worktree output settlement

A Session that started in a worktree of its own has at most one recorded
outcome for its output ([#4771](https://github.com/kontourai/station/issues/4771)).
The [settlement service](../../src-server/services/projects/worktree-output-settlement-service.ts)
records it in the orchestration database; the
[contract](../../packages/contracts/src/workspace-isolation.ts) names the
shapes, and the [API reference](../reference/api.md#worktree-output-settlement)
the route. A settlement is a receipt about a decision. It is not a review
verdict or a gate result, and Station never writes to the base checkout to
make one true. It is not a third proposal lifecycle either:
[ProposedChange](../../packages/contracts/src/proposed-change.ts) and corpus-store
proposals settle a proposed content change by approval, while this records an
effect already taken (a discard, a cleanup) or a state already verified in Git
or at the forge.

| Outcome | Recorded when | Git effect |
| --- | --- | --- |
| `discarded` | A person asks. | Station can remove its worktree and branch or leave the path and remove the branch. It can also clear an empty record. |
| `kept` | The base ref's current tip contains the branch head commit. | None. Station does not merge. |
| `released` | The forge reports an `OPEN` or `MERGED` pull request whose head branch and head commit equal the worktree branch's. | None. |
| `cleaned-up-without-decision` | The Session-exit cleanup policy removed the worktree and no settlement existed. | The cleanup policy's own removal. |

`kept` is derived, never asserted: a request to record it is refused with
`base-does-not-contain-head` unless `git merge-base --is-ancestor` finds the
branch head in the base ref's tip, resolved at request time with replacement
objects disabled. The base must name a local or remote-tracking branch, recorded
as `baseBranch`; a branch name is read as `refs/heads/<name>`, so a tag of the
same name cannot stand in for it, and a tag, a commit id or another
special ref such as `ORIG_HEAD` is refused (`base-unresolvable`). The default `baseRef` is `HEAD`: any spelling of it
(`HEAD`, `@`, or `head` where the filesystem folds case) is resolved to the
branch the repository's checkout has checked out now. A detached checkout
names no branch (`base-detached`), and a
checkout of the Session's own branch would contain its head trivially
(`base-is-session-branch`); both are refused. A fast-forward merge, whose
containing commit is the head itself, is kept. A squash or rebase merge creates new commits, so the base
never contains the original head; such a merge is recorded as `released`
through its merged pull request instead. Deriving `kept` from a merged pull
request would also need the pull request's target to be the worktree's base,
and `baseRef` is often `HEAD`, which names no branch. `kept` is also refused
while the worktree has uncommitted or untracked changes, and for a branch with
no commit beyond the one it started from.

`released` uses the existing [pull request identity read](../../src-server/services/pull-requests/pull-request-identity-read.ts)
that conversation links and Task close-out use, with the forge credentials
Station already has. The caller names the pull request; the forge's state,
head branch and head commit decide. A commit SHA match is the evidence; the
pull request's repository is not separately matched to the worktree's remote.
The read waits at most 30 seconds and is then refused as
`pull-request-unavailable`: requests for one Session, Session-exit cleanup
included, run one at a time, so a slow forge would hold them.

Each record carries the actor (the request's authenticated principal, or
Station's cleanup policy), the request key, the repository, worktree path,
branch, `baseRef`, the starting `baseCommit` when known, the head commit the
decision was made on, the time, and the evidence: the containing commit, the
pull request read, or what the discard removed and whether it accepted losing
uncommitted changes. A recorded outcome does not change when the base moves
later; it states what was true when it was made.

**Once only.** The same request key with the same request returns the original
record. Reusing the key with a different request is refused
(`request-key-mismatch`). A different discard request can return an existing
discard when its expected head is absent or equals the recorded head. Other
settlements are refused (`already-settled`). The table's triggers refuse any
update or delete of a settled row.

**Discard and crashes.** No outcome is recorded while a turn runs in the
Session's worktree (`session-running`), the rule Task finalization follows.
A discard is refused while the worktree has uncommitted or untracked changes
unless the request sets `acceptUncommittedLoss`, which the record keeps.
Files the repository ignores are removed without that acceptance (requiring
it would make every worktree with build output need it); the record counts
the ignored paths `git status` listed as `ignoredEntries` (every file in an
ignored directory counts). A discard is also refused, before anything is
removed, while another checkout has the Session's branch checked out
(`branch-checked-out-elsewhere`), or while the branch has moved past the head
just inspected (`branch-moved`). Station never hands git a worktree path that
is a symlink or not a directory (`worktree-path-not-a-directory`), that now
holds another repository (`worktree-replaced`), or whose repository has gone
(`repository-missing`): `git worktree remove` would delete through a symlink.

Station writes the discard's intent (`pending`) before any Git effect, naming
the process that wrote it (pid and birth fingerprint). It then removes the
worktree (forced only with that acceptance) and deletes the branch only at the
recorded head. If the process stops between the effect and the record, a retry
with the same request key completes it as recorded, reporting what this
attempt still had to remove; once the worktree is gone, a branch that moved or
was checked out since is kept, and the record says why (`branchKept`). Another
request waits (`settlement-pending`) while the process that wrote the intent
may still be running it. Once that process is provably gone, an intent whose
worktree is still intact had no effect and gives way, and a discard request
completes one whose removal had started (the record keeps its original
requester). A new discard can also start with the folder already missing.
It clears any matching worktree entry with the same Git command and deletes
the branch at the recorded head. Its evidence has `folderAlreadyMissing: true`
because Station could not observe the folder's last uncommitted state.

When the path holds something other than the chat's worktree, `leaveFolder`
allows discarding only its branch at the head shown. The contents and Git's
worktree record stay. This includes a checkout on another branch or a
detached checkout. If a rebase or bisect already uses the branch, Station
refuses before it writes a pending decision. It also checks branches that a
rebase is scheduled to update. A checkout on an offline drive still protects
its branch. If another worktree starts using the branch during ref deletion,
Station restores it at the recorded head while the ref is still absent. `expectedAbsent` clears an empty record
after Station rechecks that the folder, Git's record, branch and a pending
discard are all absent. Clearing the empty record writes no Git state.

When Git holds submodule repositories under its worktree record, Station
refuses the discard before writing an intent, including when the worktree
folder has already been deleted. The check also applies when an older discard
is retried. For a populated submodule outside that record, a plain
`git worktree remove` can refuse before a forced removal would have been
attempted. If a Task needs a new checkout after its old folder disappears,
Station preserves the old Git record when it holds submodule repositories.
Dispatch refuses before it would clear the record or use Git to replace
the checkout at the same path. Station checks all stale records for locks
and submodule data before clearing any of them. A locked record stays in
Git even when its drive is offline. A stale Task record also stays while the
checkout's parent directory is unavailable. This is a filesystem check.
An empty mount point that remains after a drive is disconnected still looks
like an accessible parent. Station checks the parent and samples the checkout
immediately before a plain Git removal. A missing
chat or review checkout is rechecked before launch as well. Git can still
see a drive return after that final check. Station adds a replacement
with a plain Git add. On POSIX, Git receives SIGTERM first when creation
times out so it can clean up. Station refuses adoption, reuse and
continuation when Git's record shows an initializing lock and no index.
Station can use a complete checkout that a person locked. An operator can check the unfinished folder and use
`git worktree remove --force --force` before dispatching again.

**Cleanup policy.** Session-exit cleanup records
`cleaned-up-without-decision` only when it removed the worktree and no
settlement existed; a decision made first stands. Its `afterCleanup` evidence
is what Station observed afterwards (`present`, `absent`, or `unknown` when
Git could not tell). This records what remains. A folder deleted before the
Session exited is observed absent too. Cleanup tries plain Git removal first.
When the recorded policy allows cleanup, it can force removal if Git refuses
because of ordinary uncommitted changes. It keeps submodule repositories.
The chat's branch is deleted only at the head Station read before removal.
If another checkout starts during the deletion, Station restores the branch
at that head when it is still absent. Unlike a discard, it writes no intent first: a
crash between that removal and its record leaves no record. A cleanup policy
that would remove the worktree does not run on a path that is a symlink or
holds another repository; a preserve policy leaves it untouched. A worktree
whose Git record holds submodule repositories is also preserved. Cleanup also
keeps it if the Git configuration is refused or Station cannot check for changes.
Kept worktrees reads these reasons separately from the settlement.

**A conversation's own worktree.** A conversation that starts in a Project
whose mode is worktree is provisioned with the preserve policy. This covers
every conversation that can be opened again: a person's chat, a scheduled
chat, and one an agent or a channel started. A Session exit is not a decision
about the work in it: the worktree, its branch and any change that was not
committed stay, and the conversation's next message runs in the same folder.
Station never removes it by itself. The one removal is a person's `discarded`
settlement: the Worktree row in the chat's Details shows what a discard would
lose (changes that are not committed, commits that are not on the base, and
ignored files, which a removal deletes without asking) and sends the branch
head the person was shown, so a commit made while they decided is not lost.
A discard whose removal failed (`removal-failed`) leaves its pending record,
and the row shows it as unfinished. Git can drop its record with files still
on disk, or leave its record after deleting the folder. Station refuses to
discard an unlisted folder (`folder-left-behind`) and the dialog shows its
path. If the folder is gone, the dialog can finish the discard and sends the
branch head it read. The worktree belongs to the conversation's first
Session; a later Session's exit leaves it alone, and any Session of the
conversation names it for settlement. After a discard the conversation cannot
continue (`continuation_workspace_worktree_gone`). Details marks the
workspace discarded and the composer displays that reason before a send.

Project settings lists kept worktrees under **Chat workspace**. On a personal
Station only the owner sees full paths and commands. Other readers see the
folder name. Discard requires `orchestration:operate`, access to the discard
route and permission to end that chat. The list reads activity from the
chat's current Session and worktree ownership from its first Session. Station applies the 1,024-chat limit to the Project recorded
when each worktree started. Requests for the same Project share a Git listing
when they arrive before the read starts. The view refreshes after a
discard and when the window regains focus. If the repository changes during
the read, Station tries again once. Each caller waits up to eight seconds.
Each worktree path probe waits up to two seconds and is reused until its
filesystem call returns. The list's worktree path probes and the size
reader share two outstanding filesystem slots so worktree checks leave room
in Node's shared filesystem thread pool. A dead mount can take both slots
when the walker hangs below the mount and a list probe hangs on its root.
Until a call returns, affected rows across Projects can read **Could not check
folder** and new size jobs report busy. Admitted size jobs stay queued. Git discovery and repository confinement
have separate checks. A Git registration whose lead-back check could not be read
shows **Could not check folder**. A personal Station's owner can also see
other linked checkouts. Station leaves out the main checkout, Project folders
and their nested checkouts, and checkouts containing a chat's recorded working
folder or a folder configured on an unstarted Task. The exclusion still applies
if the working folder has been deleted. It also leaves out
checkouts containing the Station home or process working folder. Worktree
names used for chats, Tasks or reviews are excluded. Station
shows the folder path and offers Copy only for paths with the safe characters
listed in the [API reference](../reference/api.md#kept-project-worktrees).

The **Kept worktree sizes** preview queues a separate background metadata
read after listing verified folders. Its request can reuse the list's recent
Git scan while the same worktrees and activity remain current. It checks Session
read access, checkout paths, and Git's registration again before using them.
The request can return before the walk starts. A single reader rotates across
Projects and measures the least
recently active folder in each Project first. It walks without following symbolic links or
descending onto another device. POSIX sizes use allocated blocks and Windows
sizes use logical bytes. Shared hard-linked bytes count only when every link
was found in the folder. Windows volumes without enough link metadata can
report an unknown size. Copy-on-write clones can share blocks that the
estimate counts more than once. Its number describes the folder's estimated
size, and the space reclaimed can differ. Station limits each walk to one
minute, one million entries, 250,000 hard-link groups, and 16 MiB of pending
directory paths. The five-second request budget covers its list read only.
A partial result stays in memory for one hour and can be retried. If the
previous filesystem call is still outstanding, the row waits for that call.
An unreadable result is checked again only when someone retries it while it
remains cached. Complete sizes stay in memory for up to 24 hours. The cache
holds 512 entries and activity changes invalidate sizes. A turn starting cancels that chat's
measurement. Turning off the preview, stopping Station, or five minutes
without a new queue entry or explicit retry stops queued and active work.
An aborted walk releases the reader. Its pending filesystem call still holds
one of the two shared slots until it returns.
The visible panel polls queued jobs every three seconds, slowing to 15 seconds
after three minutes. Leaving or hiding the panel stops those requests.

An ephemeral start
(a webhook delivery) is hidden and never continued, so it keeps the cleanup
policy. A delegation and a Task state their own policy where they provision.

**Scope and limits.** Task-owned worktrees ([#4507](task-dispatcher.md#workspace-isolation))
are shared by a Task's Sessions and are refused here (`task-owned-worktree`).
Station does not apply output onto a base that has moved, and records
`kept` and `released` without removing the worktree. Operations on one
Session run one at a time within a Station service; across processes, one
row per Session makes the recorded outcome at most one, and a pending intent
is taken over only from a process that is provably gone, or by its own
request key. Two processes retrying the same request key at once can both
run the discard's Git steps; the branch deletion only at the recorded head
and the single pending row keep the result to one discard, and one of them
may answer with an error rather than the record. Two processes can still both read and verify before either
records; the second then finds the first's row and is refused. The
[real Git tests](../../src-server/services/projects/__tests__/worktree-output-settlement.test.ts)
cover discard ownership, uncommitted and ignored changes, a branch checked out
elsewhere, kept (including `HEAD` bases), squash merges, released, replay, a
moved base (including one that edited the same file, refused until a merge
resolves it), crash convergence, the intent being recorded before the removal
runs, two services on one database, path shapes and the cleanup record; the forge in them is a scripted provider, not a live pull
request. A [runtime route test](../../src-server/runtime/routes/__tests__/runtime-routes-worktree-settlement.test.ts)
goes through the production route composition and scope table.

## Purpose

New chat Sessions use the selected Project directory and runtime connection. Qualified existing Sessions keep their recorded directory while its attached resource remains authorized. Long-running autonomous work is different: Ralph, team execution, scheduled code work, and future project-task runs may need isolation so agent edits, temp homes, ports, and cleanup do not disturb the user's primary workspace.

This note captures a survey-inspired isolation pattern without making git worktrees mandatory.

## Default Rule

For the proposed run lifecycle below, isolation is opt-in. Current delegated
Project starts apply the [parallel writer policy](#parallel-station-writers).

With **Parallel worktree changes** enabled, an active Session’s detail can
show paths also changed in another active Session’s worktree. Station uses
the same active writer selection as delegated start, then compares separate
worktrees of the same Git repository within the caller’s readable Project
Sessions. It checks staged, unstaged, and non-ignored untracked paths, plus
commits since the recorded start for Station-provisioned worktrees. The
warning reflects the workspace read and leaves both sessions running.

## Run Shape

An isolated run should record:

- `runId`
- source workflow, such as `ralph`, `team`, `schedule`, or `project-task`
- original repository path
- workspace path
- optional git branch name
- Station instance name
- server and UI ports
- temp home path
- cleanup status
- output outcome; for a Session's own worktree this is recorded today as a
  [worktree output settlement](#worktree-output-settlement)

The orchestration run ledger is the read model for these records. It should expose state and failure metadata first. It should not become a second task queue.

## Command Shape

A future CLI command can follow this form:

```bash
./station run isolate --source=ralph --name=<run-id> --repo=<path> --dry-run
```

When execution is approved, it should derive a stable instance and port pair:

```bash
./station start --instance=<run-id> --temp-home --clean --force --port=<agent-port> --ui-port=<agent-ui-port>
```

Reserved ports `3141` and `3000` remain for user testing. Agent-owned runs must choose non-default ports.

## Git Worktree Rules

The proposed isolated-run command would follow these rules:

- Branch names should be deterministic, for example `agent/<source>/<short-run-id>`.
- Branch collisions should receive a suffix rather than overwriting an existing branch.
- Worktree operations should run in temp/test directories in automated tests.
- Cleanup should remove only the created worktree and instance home.
- Generated agent context files should remain untracked unless the user explicitly commits them.

## Child-Agent Authority

Child agents may inspect run state and report findings. They must not cancel, clear, or mutate global workflow state unless their assigned lane explicitly says they own that lifecycle operation.

## Verification

Implementation should include temp-directory tests for naming, port selection, and cleanup targeting. A dry-run path should prove the selected workspace, branch, instance, and ports without mutating the user's main home or reserved ports.
