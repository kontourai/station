# Shared Task channels

Status: owner-directed delivery program, 2026-09-30. The intended experience
below is a target, not a release claim. [The delivery plan](../plans/shared-work-delivery.md)
lists the program's tracks and acceptance; #3034 tracks their state.
Program owner: [#3034](https://github.com/kontourai/station/issues/3034).

## Purpose

A Task is the shared place where a backlog idea becomes an inspectable result.
People discuss it, call agents into the work, decide what to pursue, and review
contributions. The work belongs to the Project and Task rather than a lead
agent's conversation. An ordinary chat remains useful for an immediate request.

Three views read the same work: a Project task board for oversight, a Task
channel for discussion and action, and previews for inspecting a particular
result. Existing personal Boards and Console operating boards keep their own
contracts; a task board does not replace those surfaces.

## Planning across rooms

Use one Task for an outcome at the scale its owner needs. A feature can be
a parent Task. Its room holds the shared goal, cross-cutting decisions and
acceptance criteria. A subtask gets its own room when someone can take
responsibility for a separate result. A checklist step can stay in the plan.
A Project board shows priorities across outcomes. Open a room to discuss one.

The personal Work map preview provides another route into those same rooms.
Someone can start from a PR, a linked tracker item or a conversation and
follow the connections back to the Task. A private follow-up belongs to its
author. It confers no authority and cannot stand in for a shared assignment.

The multiplayer test is a handoff while the original operator is away
([#6396](https://github.com/kontourai/station/issues/6396)). A second member
should find the published finding, identify the next decision, inspect the
exact result and return an accepted revision to the originating room. Every
step respects its audience. Private notes and transcripts stay private.
The personal preview does not establish this shared journey.

## User journey

1. Pick an item from a connected backlog or describe an idea. Retain its exact
   source identity; opening an external row does not authorize execution or
   writing back to its tracker.
2. Open the Task channel. A brief holds the objective, questions, constraints,
   and agreed scope. Human discussion can proceed without invoking an agent.
3. Ask a named agent to investigate, propose, build, or review. Show the selected
   context, requester, execution location, limits, and missing prerequisites.
4. Follow visible contributions and decisions. Parallel research may be useful;
   shared file changes require workspace ownership and conflict handling.
5. Inspect a preview, leave feedback bound to that version, and ask for revisions.
6. Review results and evidence. An engine stopping, a Task status of done, a saved
   artifact, and customer acceptance are separate observations.

## When the person who started the work leaves

The [handoff journey](https://github.com/kontourai/station/issues/6396)
tests the design with a second person. The first person can work alone,
choose one finding, preview the audience and bring it into a Project. Keep
the private draft, transcript and other references separate. A reader
should see the exact contribution, the next decision and who can make it.

In the personal [Coordinator in #general](../user/settings.md#coordinator-in-general)
preview, a person can already save a proposed Task under a recent answer
and start it separately. Sharing and deployment sign-in must be off.
On a personal host with local accounts, **Shared Task agents** and
**Task review** cover a separate handoff inside one shared Task. The person
who asked can leave after the first publication. A Project admin can request
a revision and accept the latest published answer in that thread. The
[decision](../reference/api.md#shared-task-agent-requests) points to one
publication. Opening it checks access to the shared answer again. The
personal coordinator and this shared thread do not transfer messages between
them. **Copy decision link** lets a member take the decision back to another
conversation manually. The recipient opens the same Station, signs in and
needs current access to the Task and answer. The fragment selects an
accepted publication from the recipient's authorized list. It carries no
invitation, private message or answer text. Bringing selected private excerpts
into the Task and automatic return to a separate source remain open.

1. Show [people and Agents](https://github.com/kontourai/station/issues/6397)
   in one conversation. Open a profile to inspect responsibility, current
   availability, access and funding before inviting a specialist or a team.
   Inviting them and starting work are separate decisions.
2. Give each outcome one Task room. Link the initiating thread and any
   branches or pull requests. Keep intermediate activity on an updating
   card. Send decisions, consequential exceptions and reviewable results
   to the responsible person's [Inbox](https://github.com/kontourai/station/issues/6399).
3. Have the second person request a revision, inspect the changes and
   evidence, and accept an exact version. Return a permitted link to the
   original conversation. Let someone publish a
   [reviewed lesson](https://github.com/kontourai/station/issues/6398)
   and find it from another Task with its sources.
4. Repeat with an [independent Station](https://github.com/kontourai/station/issues/6400).
   Each participant chooses their own runner. An optional messaging
   plugin should use the same invitation, review and publication rules.

Measure time to the second person's first useful action, context they had
to reconstruct, interruptions and duplicate effects. Check what remains
visible after revocation and after a restart. Keep the solo path free of
team setup.

## Room navigation

On a phone, a shared Project overview shows the channels the member can read
and Task rooms whose shared Task and unread summary are available to the member.
Opening a channel uses the full-screen conversation. Back returns to the same
place in the Project list. A member opens a Task room through its existing
shared-work publication in the Project.

Opening an agent thread in a Task's Chat tab adds it to the Task's
address. Reloading that address reopens the thread from the Task room's
authorized history. Browser Back returns to the room.

## Channel interaction

`@agent` is an intentional request, not a trigger hidden in arbitrary prose.
An accessible Ask an agent action offers the same capability. Choosing an agent
does not grant model, tool, compute, or spending authority. Discuss, execute,
and approve remain distinct permissions. An agent request needs a durable
identity and must survive lost acknowledgements without replaying effects.

Typing `@` opens an autocomplete picker scoped to this Project's authorized
agents. Filter by name/role, show readiness and setup reasons, and support arrow
keys, Enter, Escape, touch targets and input-method composition. Selection keeps
the exact agent identity in a removable mention token. Text that merely looks
like a mention is not an execution request. Multiple explicit mentions must
show which work each agent is being asked to do; entering a channel or selecting
a token never starts work. Revalidate Project access, agent identity/readiness
and execution authority at send time. A stale or unavailable selection retains
the draft with a useful recovery action rather than routing to another agent.

Opening a Task joins its presence; closing or leaving it departs, unless
another of the person's tabs still shows it. A browser tab
that is hidden goes quiet, at the latest after 30 seconds, so the person soon
stops being shown as present, unless another of their tabs still shows the Task.
They are shown again when they return. The Task history records an absence only
after 12 hours. Someone removed from the Task, or signed out, stops being shown
at once. A tab stays present while it has an upload, dictation, a queued message,
or an open Browser or Device pane. When joining fails, a notice beside the people
says that others can't see you, and Station keeps trying until it works.

A Task opens on Overview: the one thing that is next, what came of it, the goal
and Done when from its Plan, and its chats. Chat, Plan and Details keep the
conversation, the shared document and inspection with the Task's history
separate. On a phone what is next comes first, and so does the result of a Task
that is finished or in review; its goal is shown once that result was read.

Running agents have an inline status with Watch and Stop. Completed canonical
answers return to the room with markdown, Keep and Open full run. Replies in an
agent answer thread continue that Session; human-to-human threads are not
implemented. Detailed execution opens in the existing dock.
Preserve uncertainty when completion or cancellation cannot be established.
Agents should not respond to every human message or create reply loops.

The Task's Plan, the selected thread, and explicit references establish context.
Private engine transcripts and credentials are not implicitly shared with the
channel or a public audience. Contributors must be able to understand what
context they are sending and what result the agent can return.

## Board and preview

The task board groups recorded canonical Task statuses. It does not infer a
percentage complete from tokens, elapsed time, or agent narration. Later cards
can add observed milestones, active contributions, outstanding decisions, and
preview availability only when an authorized projection establishes them.
Refresh/read failure must remain distinguishable from an empty backlog.

A preview identifies the producing Task, attempt, artifact and exact version.
Feedback retains that identity even when a newer result exists. Previewing
untrusted application output needs an explicit isolation boundary; a URL is
not authority to execute arbitrary code or expose a local server publicly.

## Sharing

Private work, invited collaboration, public viewing, and public proposals are
different modes. Existing Project membership and Task-room capabilities own
invited access. Public viewing must publish a deliberately selected projection
with explicit consent and revocation; it must not expose private transcripts,
tools, paths, secrets, or unpublished artifacts. Public contribution requires
attributable proposals and acceptance, not an anonymous execution grant.

Before publishing to a Project, show the operator who can view the Task,
how pending invitations and future membership affect access, and which
messages and brief become visible. The Task collaboration preview checks
the reviewed title and audience again at publication. The share follows
Project access after that point. See the [operator guide](../guides/deployment-authentication.md#invite-and-manage-people-from-a-project).

## Existing owners

- [TaskGraph and dispatch](../architecture/module-map.md#taskdispatcher-and-taskgraph)
  own durable Task identity, state, execution admission and relations.
- [Task room](../architecture/module-map.md#projecttaskroom) owns the shared
  document, conversation, presence and versioned changes.
- [TaskRecord](../../packages/contracts/src/task-graph.ts),
  [Project membership](../../packages/contracts/src/project-membership.ts), and
  [shared Task projection](../../packages/contracts/src/project-shared-task.ts)
  keep work, permission and publication contracts separate.
- [Task workspace](../../src-ui/src/views/TaskWorkspaceView.tsx) composes the
  existing panes, recorded answers, outputs and evidence inspection.
- [Project task surface](../../src-ui/src/views/project-page/ProjectTasksSection.tsx)
  owns creation, selection, backlog-provider rows and dispatch controls.
- [Delegation CLI](../reference/cli.md) and ExecutionTarget keep environment,
  agent, workspace and model selection separate from transport and credentials.

Reuse these owners and published sibling-product contracts. Extend a contract
only after the user journey identifies an actual gap.

## Related delivery tracks

Onboarding, managed harness execution, plugins, ongoing responsibilities, model
evaluation and evidence all serve this shared-work journey. A responsibility
should retain its scope, limits and escalation rules across runs; decide whether
it creates Tasks after inspecting the existing Scheduler rather than making a
second scheduler. A specialist offer remains separate from package identity,
execution authority and billing settlement.

OpenAI DevDay is inspiration and an integration opportunity, not proof of
Station compatibility. Assess ChatGPT-plan eligibility, managed Agents API
session/data boundaries, plugin distribution and MCP Events against current
official contracts. Cloud computer use, security scanning and collaborative
artifacts should be evaluated on useful work, intervention, recovery and cost.

## Acceptance

Use a connected backlog item with two distinct human identities and multiple
agents. Demonstrate investigation, a revised brief, a decision, implementation,
independent review, version-bound preview feedback and an accepted result.
Repeat at narrow widths and with keyboard interaction. Include lost response,
restart, revoked membership, unavailable agent, conflicting edits, stale preview,
partial result and ambiguous execution cases. Local tests, browser evidence,
live provider execution, physical devices, hosted checks and release receipts
have different scopes and must be recorded separately.
