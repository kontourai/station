# How Starter Work connects first steps to real work

Starter Work is the small set of first-use actions used by Project Tasks and the
attached-session view. Each action points to an ordinary Task, Session,
approval, review receipt, or Scheduler run. It does not create another work
system or treat completing a tutorial as proof that work passed a gate.

The catalog and launch behavior are owned by
[`StarterRegistry`](../../src-server/services/starter-work/starter-registry.ts).
The [route](../../src-server/routes/starter-work.ts) validates the request;
[`StarterWorkModule`](../../src-server/services/starter-work/starter-work-module.ts)
keeps the durable correlation. Runtime composition mounts this personal-home
feature only where those owners are available. Hosted tenant execution has no
personal-home Starter route.

New Project asks where the work lives: **Start empty**, **A folder** or **Clone
from Git**. It offers no layout to choose, so a new Project is created without
one. A saved creation request from an earlier build keeps its starter layout and
applies it once. Add documents and connected tools after creation in **Files &
connections**. Saved creation requests retain their
original destination and starter, including earlier requests that open Sources
or Tools. Creating a Project or choosing a layout does not dispatch a Task.
A Starter launch checks only that its Agent is ready. There is no separate setup to finish first.

The technical behavior below accompanies the shorter
[user instructions](../user/getting-started.md#start-your-first-task).

See the [application walkthrough](../learn/walkthroughs.md#projects-and-tasks) for a captured example and its evidence limits.

## Start Your First Task

Open a Project to create a Task. General **New Task** entry points
[shape an idea in chat](../reference/station-docs.md#tasks-and-the-task-workspace)
and wait for proposal acceptance without dispatching implementation work.
New Task expands the Chat dock, or shows Chat in the center of a Coding layout.
While Chat is opening for a request, Station keeps that first request and
asks you to retry a different Task request once Chat opens.
Existing guided Starter links retain their focused title entry and saved launch
identity; they do not create a second Task type.
Submitting the guided Starter calls the Starter launch API with a saved operation identity. The server checks readiness,
creates or retrieves the exact Task idempotently, binds it to the Starter,
then requests the ordinary Task dispatcher once. If the initial readiness check reports the Agent as deferred or
unavailable, Station creates no Task and shows the recoverable readiness reason;
retrying reuses the same project-scoped launch identity. After a launch starts,
a response loss or indeterminate dispatch is **NOT_VERIFIED** — Station never
retries that effect automatically. A replay checks current prerequisites and
readiness before looking up the existing Task and launch record. Once those
checks pass, the same identity returns the saved outcome or an indeterminate
result instead of creating a second Task. If the engine became unavailable
after the original launch, the retry can return a setup problem without the
existing Task reference; restore readiness to retry the launch, or reopen the
already created Task through the Project's Task list. Its Session, run, and receipt
owners remain the source for progress rather than Task status. If correlation
cannot be confirmed, the Task still opens with a retry link; retrying that link
never creates another Task.

1. Open a local project.
2. Create a Task for durable work, or start a direct chat for an immediate
   conversation.
3. For a direct chat, write the request in Home's start composer and use its
   defaults. Change the Agent or project chip only when you want another
   Agent, Model, or workspace.
4. Keep gate state, evidence, route-backs, and receipts with the work as it
   progresses.

The Project’s **Tasks** section opens as a board that files each Task by what
is true of it now (its run and its kept pull requests), not by its recorded
status; see [Projects, Tasks, and Sessions](../user/concepts.md#projects-tasks-and-sessions).
Each card has one next action, such as **Start**, **Open run**, **Open PR**,
**Merge…** or **Mark done**. **List** shows each local Task's title, derived
status word and assigned Agent when known; select its title or **Open Task**
to enter its Task Room, and **Details** for inspection and dispatch controls.
The list separates **Now** (ready, active, blocked or awaiting review),
**Backlog**, and **History** by recorded status. Neither view changes status. A row or board card can also show its Session's agent-reported
plan progress, which never changes status either; see
[Getting started](../user/getting-started.md#start-your-first-task).
**Refresh Tasks** reads current Task records.
Status is not a percentage complete or proof that an Agent is running. A
connected GitHub issue offers **Start Task**, which creates a Task with its
description and latest comments in the shared document, or opens its existing
open Task. Other provider items remain read-only.
The Task workspace opens on **Overview** with status, completion criteria,
subtasks, decisions, blockers and kept deliverables. **Conversation** opens its
shared discussion. **Plan** edits the autosaved document that supplies the goal
and checklist. **Work chats** links canonical conversations that can open in
the chat inbox; a link grants no transcript or execution access. **Plan** also
shows the linked tracker item, Task memory and, for a done Task, lessons for the
Project. **Details** contains identity, local workspace metadata, Basis,
references and inspection.
Subtask completion does not automatically complete its parent.

With **Task capabilities** enabled in **Settings → Advanced → Feature previews**,
Overview connects three steps: **Plan**, **Work chats**, and **Artifacts and
receipts**. Open **Inspect Project tools** to search the existing tool catalog
for the Task's Project. Project Agent management access is required; viewers
and contributors do not load the catalog. Closing inspection, leaving Overview,
or disabling the preview stops its reads. While open, the SDK refreshes access
and catalog setup every five seconds.

For example, define a documentation change and its acceptance checks in Plan.
Inspect the documentation tool source, then follow the Agent's linked Work chat.
Return to Artifacts and receipts to inspect the recorded output and evidence.
Installation, source enablement and Project policy are catalog facts. They do
not establish the chosen Agent's tool selection, engine support, account sign-in,
or approval. Those checks remain with the execution owners. A completed chat
also does not establish a passed gate. Failed catalog reads hide the prior setup
until a retry succeeds; no tools are installed or configured from this view.

The Chats list presents a Task with its authorized work chats underneath, including
independent Agent requests from the Task Room. Selecting the Task reveals
Overview; selecting a work chat opens that conversation. A conversation linked
to multiple Tasks stays separate. Running counts reflect actual chats, so an
in-progress Task alone does not add another running item.

With the **Chat apps** Feature Preview enabled, open **Details → Written to
the issue** to load the Task's recorded outbound attempts. Each entry names its
target, time, outcome and any failure; retry links connect it to the original
attempt. An empty history means no writes were recorded by this seam, not that
no external writes happened. Task-bound chat delivery and tracker status
producers are still pending; external `gh` commands and existing unbound PR
actions do not populate this history.

If the workspace is not ready, Station keeps the relevant Customize action
visible. Run `station doctor` for a local diagnosis.

### Invite a team

Enable **Task collaboration** in **Settings → Advanced → Feature previews**.
Open **Conversation → Invite team** in a Task you can read and write. Select
the square avatar to [inspect a Project Agent](agent-configuration.md#shared-projects).
Choose up to 12 Agents. **Save team** keeps their IDs and setup fingerprints
for other Tasks in this Project in the same tab. If an Agent's definition or
engine changes, inspect the Agent and select it again or remove it. **Refresh
availability** rechecks an unavailable Agent. Clear the selection and choose
**Remove saved team** to forget it.

Enter the expected deliverable and proposed sign-off. You can include a
proposed spending limit in US dollars. These details apply to this invitation
alone. The limit is a suggestion for readers. Station does not enforce it.

Choose **Review invitation** to see the exact message. **Post invitation**
shares it with everyone who can read this Task conversation, including future
readers. It grants no access, approves no spending and starts no work. Station
[checks every selected Agent](../../src-ui/src/workspace-panes/task-team-members.ts)
again against the Project catalog and current execution options. If a member
becomes unavailable, wait or explicitly remove that member and review the
remaining team.

Use **Ask an agent** separately to request work. The invitation does not
deliver the brief to an Agent, assign the Task or record acceptance.

## Continue an Attached Session

Open the terminal Session from the **inbox**, where it reads like any chat, then
press **Continue in Station**. No message is needed; a typed draft is sent once
the continuation opens, and Send continues the same way.
Claude and Codex create independent children, so the original terminal Session
can keep running. Codex starts from the latest completed turn Station has
observed; wait for a completed turn if the message box is unavailable. Station
shows the reason above the message box when the engine or source configuration
is unavailable. The
child always runs in the Session's own folder, checked again at continuation:
a worktree Session continues in its worktree under the Project its repository
belongs to, and a **No project** Session continues as a No project chat
confined to its folder once you confirm that choice, and only in a folder
inside your home folder that Station allows (see
[Continue an Attached Session](../user/getting-started.md#continue-an-attached-session)).

Session links open the Chat reader on the verified Station. Attached continuation
asks first only when the original is still mid-turn in its own app: Station
refuses a launch for a source that reads as still running
(`code: "continuation_source_active"`, `retrySafe: true`) until it is
repeated with `continueWhileSourceActive`, which the reader's **Continue
anyway** sends with the same operation identity.

An attached terminal Session stays read only. The first eligible continuation
launches the bounded `continue-session` Starter: Station
validates the exact source Session, reuses the orchestration adoption ledger
with one stable operation identity, and opens the exact Station-owned child
returned by that owner. Retrying an uncertain response reuses that identity
rather than forking another child. Once the one-time starter is bound, later
continuations use the ordinary owner action and do not overwrite its
correlation. The adoption command receipt is inspectable, but it proves only
that continuation was admitted; useful-work completion remains `NOT_VERIFIED`
until the Session's own evidence says otherwise.
If Station cannot read the one-time correlation state, it starts no
continuation; retry after that read recovers instead of guessing an owner path.


## Home and existing starter receipts

Home no longer offers first-task, approval inspection, review inspection, or
scheduled readiness cards. Create Tasks from a Project, inspect approvals in
Notifications, inspect review evidence in the Project's Review layout, and
manage scheduled jobs in Automations. Task creation remains available even if
its one-time starter correlation is already bound.

The starter catalog offers Task creation and attached-session continuation.
Existing inspection and scheduled-check bindings and endpoints remain readable
for compatibility; removing a Home offer does not erase a receipt or disable a
job someone already created.

## Follow the implementation

| Responsibility | Code | Focused evidence |
| --- | --- | --- |
| What Station found on a new Home, and saving optional answers | [FoundEngines](../../src-ui/src/components/home/FoundEngines.tsx), [AboutYouSettings](../../src-ui/src/views/settings/AboutYouSettings.tsx), [its write owner, bound to one Station and session](../../src-ui/src/views/settings/about-you-writes.ts) | [Found-engine tests](../../src-ui/src/components/home/__tests__/FoundEngines.test.tsx), [answer tests](../../src-ui/src/views/settings/__tests__/AboutYouSettings.test.tsx), [persistence tests](../../src-ui/src/views/settings/__tests__/AboutYouSettings.persistence.test.tsx) |
| Catalog, readiness, dispatch, and replay | [StarterRegistry](../../src-server/services/starter-work/starter-registry.ts) | [Registry tests](../../src-server/services/starter-work/__tests__/starter-registry.test.ts) |
| Task form, saved retry identity, and exact Task navigation | [ProjectTasksSection](../../src-ui/src/views/project-page/ProjectTasksSection.tsx), [operation store](../../src-ui/src/lib/starter-work-operation-store.ts) | [Task-section tests](../../src-ui/src/__tests__/ProjectTasksSection.test.tsx) |
| Durable one-time binding and operation state | [StarterWorkModule](../../src-server/services/starter-work/starter-work-module.ts) | [Module tests](../../src-server/services/starter-work/__tests__/starter-work-module.test.ts) |
| Continuation through the existing adoption command | [Starter Session owner](../../src-server/services/starter-work/starter-session-owner.ts) | [Session-owner tests](../../src-server/services/starter-work/__tests__/starter-session-owner.test.ts) |
| Approval and review observations | [Owner adapter](../../src-server/services/starter-work/starter-owner-adapter.ts) | [Owner-adapter tests](../../src-server/services/starter-work/__tests__/starter-owner-adapter.test.ts) |
| Input validation and HTTP outcomes | [Starter routes](../../src-server/routes/starter-work.ts) | [Route tests](../../src-server/routes/__tests__/starter-work.routes.test.ts) |

These tests cover local state, caller behavior, and failure handling with test
dependencies. They do not prove a live engine completed useful work or a
particular device displayed it. Follow the exact Task, Session, or Scheduler
receipt for that evidence.

## Inspect Approval And Review Evidence

Open approvals in Notifications and review receipts in the Project's Review
layout. These replace the retired Home inspection cards. Opening a record does
not decide an approval or establish that a gate passed. Existing exact-target
starter bindings remain readable. Exact review links use
`/projects/<slug>/layouts/review?receipt=...`.

## Run A Scheduled Readiness Check

Create and inspect jobs in Automations. Home no longer creates the disabled
`station-starter-check` job. Existing jobs and their Scheduler receipts remain
available; removing the Home card does not enable, disable or restart them.

## Project display identity

Operator Project list and detail reads return detected repository artwork as
`derivedIcon`, separate from the saved `icon`. Shared display controls use it
only when there is no saved icon and detection is enabled. Settings labels it
as detected; choosing **No icon** saves `iconDisabled` and suppresses detection.
Choosing an icon enables display again. Detection requires a repository root
(including a worktree with a `.git` file), stops at the first valid image under
12 KiB, and caches decoded candidates by real path, size and modification time.
The explicit picker retains the larger stored-icon bound and multiple choices.
Discovery includes bounded shallow `*/public`, `apps/*/public`, and
`packages/*/public` paths. SVG remains unsupported.

Workspace labels use `repositoryDisplay`, the portable manifest's primary Git
resource, including Projects added by path. With no manifest, verified acquisition
metadata remains a compatibility fallback. GitHub labels omit `github.com/`;
other hosts remain visible. Tooltips retain the full remote and folder.
These labels do not match Projects across Stations or change delegation by slug.

An unchosen scope for Chats follows the current Project page and uses its display
name. Outside Project pages it includes all work. Explicit scope choices,
including **All work**, remain selected across navigation.
