# Build a Self-Configuring Agent

Use `station-control` to let an Agent inspect Station's project records, refine
existing skills, and delegate a bounded task. Tool availability and approval
policy determine which changes it can actually make. The tools that change who
or what holds authority (configuration, Agents, plugins, integrations, skills
and SSH hosts) ask a person on every call, at full access too, with no session
option; on Station's own engine an approval guardian you enabled may still
allow one ([delivery boundary](../conformance/tool-policy-delivery.md#built-in-tools-that-change-authority)).

## Goal

The example supports:

- inspect project and Agent metadata
- refine an existing writable skill
- delegate bounded work to another agent
- report changes that need a person or an additional authorized tool

The concrete example bundle lives in [examples/self-configuring-agent](../../examples/self-configuring-agent/README.md).
It does not provide filesystem inspection, create a new skill, or change Project
configuration by itself. Those require a separately authorized surface; the
example does not grant one implicitly.

## Help a person set up an engine

On a personal Station, Station Control's Integrations family includes `list_engine_setup` and `open_engine_setup`.
These are discovery and UI handoff tools. The owner's Agent can inspect the
bounded setup projection; other principals are refused. Installation and
credential operations retain their person-only boundaries.

When asked to install, connect or sign in an engine:

1. Read `list_engine_setup` and use the built-in id and `setupPath` it returns.
2. Call `open_engine_setup` for that id. Check its result. If no client accepted
   navigation, give the person the returned internal setup link.
3. Let the person review installation, complete sign-in, and choose **Add
   knowledge and docs** when the resulting Agent should search them. A saved alias is reused; the pane
   can repair missing launch arguments without replacing its Agent or history.
   Let the person return to this chat. Never ask
   for authorization codes or tokens in ordinary messages, edit Station home
   files, or run a shell login as a workaround.
4. Re-read setup and `list_agents` before using the resulting Agent. A recorded
   handshake or advertised HTTP channel does not establish an authenticated
   turn or delivery of the Agent's Station tools.

The server runs on the Station computer, which may differ from the device
holding the chat. The [ACP guide](acp.md#set-up-an-engine-from-chat) describes
this handoff and saved-connection recovery. If the preview is disabled, offer
its returned Settings link; an Agent does not enable it for the person.
Station's orchestration instructions include this workflow only when the
Agent is actually offered these tools and its `tools.stationInstructions`
switch is on.

## Visual replies

Attach `station-control` and select `html_preview` and `html_render` to let an
Agent inspect a static PNG with `html_preview` and publish a clickable page in
its own conversation with `html_render`.
A session whose network Station restricts is not given them: they run in
Station's Chromium, outside its sandbox.
This works through the existing Claude, Codex and ACP MCP passthroughs when the
connection supports tool servers. Preview starts Chromium and publishing stores a page. Both are bounded writes
and respect the engine's approval policy. The [visual replies guide](../user/html-replies.md)
owns limits, theme variables, Chromium prerequisites and page deletion semantics.

## Station tools in your own chats

With the **Station tools in chats** Feature Preview on (it is off by default
while its [review findings](../decisions/html-replies.md#review-findings-and-the-default)
are open), each chat you start gets a small set of `station-control` tools on
any Agent, so it can find and read your chats, fork one, settle or reopen one
when you ask, and hand work to another Agent on any engine:
`list_conversations`, `read_conversation`, `search_conversations`,
`list_active_work`, `get_session_digest`, `fork_conversation`,
`settle_conversation`, `list_delegation_targets`, `delegate_task`, `get_task`
and `list_delegated_tasks`. Nothing in the set creates or changes Agents,
Connections, Projects, plugins, schedules or credentials, and each tool acts
with your access. The chat also gets the matching
[orchestration instructions](#orchestration-instructions). An Agent still
cannot list `station-control` itself.

The set is the Agent's **Station tools** server, a row in its **Tools** tab
that Station adds by default. You can remove it from an Agent, add it back,
or choose which of its tools the Agent takes, and the row shows how the tools
reach the engine and the guidance Station adds. See
[the Agent guide](agent-configuration.md#mcp-tool-configuration).

The set is fixed when a conversation starts and stays with it, including after
you hand the conversation to another Agent or engine. Only a chat you start
yourself gets it. A delegated task, a chat an agent or a schedule started, and
a chat on a hosted Station never do, and a conversation that began before the
set existed keeps what it had.

To see what one chat has, open its **Details** (the header's Details control
or ⌘I, or **Details** in the Chat actions sheet on a phone). With the preview
on, its **Setup** has a **Station tools** row: the number of tools, with the list and how they reach the engine
under it, or **Not in this chat** with the one reason, in the words the
Agent's row uses, plus the chat's own reasons: another agent started it, it
began before the preview was on (or a schedule started it), its start asked
for none, it already holds Station Control (a coordinator), or the engine
refused the server. **Agent’s tools** opens the Agent's Tools tab. The row
shows what the chat's latest start was handed (`stationTools` on the Session
summary, recorded by the resolver that built the start and folded with the
engine's tool-server receipt); a restart that resolves again records again.
With the preview off the row is not shown.

Engines differ in how they are held to the list:

- Claude Code: an in-process server that registers only the set. Its
  credential never leaves Station, and for the Station operator it reaches the
  operator's other Projects.
- Codex, and engines connected over ACP (including OpenCode): a per-Session
  credential that serves only the set, in the chat's own Project or the global
  space. An ACP engine gets it when it advertises HTTP MCP support.
- Muse Code and the GitHub Copilot SDK engine: the same per-Session
  credential, passed as one HTTP MCP server when the session is created.
  Muse takes it when its `muse serve` host grants session MCP servers; a
  session on the `muse exec` fallback, or on an older Muse, gets nothing.
  Copilot takes it when the Copilot runtime lists the server as configured.
  A chat that does not get it shows a `station-control` entry in its engine
  MCP status that says to update the engine, and gets no instructions for
  tools it lacks. Neither engine is given any other tool server.
- Remote Task engines (cloud agents that run on a vendor's machines) and
  Agents on Station's own engine get nothing.

To start without the set:

- For every chat: leave **Station tools in chats** off in Settings → Advanced →
  Feature previews. It is off by default.
- For one Agent: choose **Remove** on **Station tools** in the Agent's Tools
  tab and save. That stores `tools.stationDefaults: false`, which you can also
  set in its `agent.json`, with `station agents update`, with
  `DELETE /agents/:slug/tools/station-orchestration`, or with the
  `update_agent` tool's `stationTools: false`. A save that omits the field
  keeps the removal, and a save that names only this switch keeps the
  Agent's other tool settings. Adding the set back, or giving the Agent more
  of its tools, is yours to do: `update_agent` and any other request that is
  not a person's can only remove or narrow it, and is refused otherwise
  (`AGENT_STATION_TOOLS_PERSON_REQUIRED`).
- For some of the tools: use **Choose tools** on that row, or list
  `station-orchestration_<tool>` entries in `tools.available`.
- For one chat: send `"stationTools": "none"` in the body of the
  `POST /api/orchestration/chat` request that starts it.

What a chat can do with the set follows your access, with these limits:

- New work starts unasked only in the chat's own Project, or in the folder
  the chat runs in when it has no Project. On Claude Code, a `delegate_task`
  or a `fork_conversation` aimed at another Project, another folder or
  another Station, and a copy of a chat that is outside the chat's own
  Project, waits for you: Station puts **Approve** and **Decline** on the
  chat, naming the Agent, the place and the chat being copied. Answer it in
  the Station app within 45 seconds; it cannot be answered from the command
  line. One approval is for that one call, and the question closes when
  nobody answers. On every other engine the same call is refused and starts
  nothing; ask for it in Station yourself.
- The Agent it names must be available where the task runs: owned by that
  Project, or global and admitted by the Project's Agent list.
- It hands work to Station Assistant, which holds Station Control, only in a
  Project whose Agent list names it, and only after you approve.
- A task it starts never acts as you: it is an agent-started task, with no
  Station tools of its own.
- `settle_conversation` settles or reopens only that chat and the tasks it
  delegated.
- It reads nothing on another Station: `list_delegation_targets`,
  `list_delegated_tasks` and `get_task` refuse a saved Environment.

The chat list can show your titles across Projects. Reading a transcript has
its own rules. Header-token callers such as OpenCode ordinarily read chats
in the same Project, or other chats without a Project if this chat has none.
Host execution and other restrictions still apply. A bound caller such as
Claude Code can reach more Projects. See [reading a referenced conversation](#reading-a-referenced-conversation)
for the precise checks.

An Agent that selects individual tools (`tools.available`) gets only the tools
of the set that its list names; `station-control_*` names them all. The
[decision record](../decisions/html-replies.md#default-orchestration-tools-amendment-2026-12-18-6067)
says why each tool is in the set, what it costs in context and what is still
owed.

## What `station-control` gives you

`station-control` is the built-in MCP server for platform management. It exposes tools such as:

- `list_agents`, `get_agent`, `list_projects`, `get_project`
- `list_skills`, `list_registry_skills`, `install_skill`, `uninstall_skill`, `update_skill`, `track_skill_run`, `record_skill_outcome`
- `send_message` for a lightweight message to a Station agent
- `get_troubleshoot_playbook` and `draft_troubleshoot_report` for an in-app
  troubleshooting conversation: the bundled playbook, and a redacted,
  bounded `troubleshoot-report.yml` issue link. Both are pure and send
  nothing; see [troubleshoot with an agent](../design/troubleshoot-in-app.md)
- `workload_status` for the calling Session's own workload memory budget and
  usage (limit, current, peak, swap, OOM kills), or why no budget is enforced;
  see [Linux service workload budgets](development.md#linux-service-workload-budgets)
- `read_conversation` to page through a conversation a person referenced in a
  message to the Agent, or to start at a `search_sessions` hit
  (`aroundMessageId`)
  The compact page retains message Session attribution and versioned continuity
  provenance: ordered providers, handoff boundaries, requested native returns
  and separate explicit fork ancestry. Missing or unavailable provenance means
  unknown. Reads remain scoped and paginated; a native-return request does not
  prove provider identity or delivery of every historical message.
- `fork_conversation` to fork a conversation in the caller's scope into a new
  one, as the Station UI's fork does (see
  [Forking a conversation](#forking-a-conversation))
- `list_delegation_environments`, `list_delegation_targets`,
  `list_delegated_tasks`, `delegate_task`, `get_task`, `get_task_events`,
  `continue_task`, and `interrupt_task` for resumable work through either a
  Station Agent or external engine, on this Station or a supported saved environment
- `respond_to_task_request` for an open approval or permission request from a
  delegated worker
- `coordinator_picture_read` and `coordinator_picture_update` for the bound
  designated coordinator, when the **Coordinator chat** preview is enabled.
  They keep short, person-scoped notes about readable conversations;
  Station rechecks source access on reads and updates. Notes are the
  coordinator's account, not authoritative live status. See [Houston's
  working picture](../user/houston.md#working-picture).
- `search_sessions` and `rename_session` for finding and naming conversations
  (see [Searching and renaming conversations](#searching-and-renaming-conversations)),
  and `settle_conversation` for settling or reopening one in the person's
  **Open and Settled inbox** when the person asks
- `declare_file` for an agent on any engine to hand over a finished file that is a
  result for the person, such as a report, by `path` (in the Session's folder,
  relative or full), with an optional `label` and `mediaType`. The file must be
  a regular file of at most 5 MB inside that folder, with no links along the
  path, as for Station’s own `declare_output`. Station keeps a copy with the
  chat subject to [attachment limits](../reference/config.md#chat-attachments).
  If there’s no room, the declaration still succeeds and the file stays
  only in the folder. The turn, the scope and the answers are those of
  `declare_pull_request` below; `already-declared` means this version in this turn
- `declare_pull_request` for an agent on any engine (Claude Code, Codex, ACP) to
  declare a pull request it opened, by `provider`, `host`, `repository`
  (`owner` and `name`) and `ref`: the identity shape the conversation link
  routes take. It records the same declared output Station's own engine records
  with `declare_output`, in the caller's own Session and the turn it is running.
  A declaration is held, with no time limit, for as long as that turn runs, and
  the record lands when the turn completes. It is dropped if the turn aborts,
  is interrupted or ends in an error (a Codex retry of a transient error keeps
  the turn, and the declaration, alive), and it is dropped if Station restarts before the turn completes:
  declarations wait in memory until their turn's terminal event is stored, as
  native ones do, so declare again in a later turn.
  The tool answers `declared`, `already-declared` or `no-active-turn`. It reads
  the pull request from the Session's own repository, so a pull request in
  another repository (`owner/repo-2` is not `owner/repo`) is refused. It does not
  link or keep anything: a person keeps a declared pull request onto a Task.
  A Task a person opted in (`closeOnMerge`) moves to `done` only when every kept
  pull request is `MERGED` at its provider, matched by declaration and pull
  request (a stack from one turn is told apart), and only from a status
  `canTransitionTaskStatus` lets reach `done`: a Task in todo, ready, triage or
  blocked never closes by itself. Un-keeping a pull request that has not merged
  lets the remaining merged ones close the Task. Nothing polls: the check runs
  when a viewer holding the operate tier (the tier that may change a Task's
  status) refreshes the Conversation's pull-request links, so nothing reconciles
  without such a viewer. No agent tool sets the opt-in, and an older Station
  build refuses a Task store that carries it, so clear it before a rollback.
- `send_to_session`, `interrupt_session`, and `wait_session` to message,
  interrupt, and wait on another Session in the caller's Project
  ([Session control](#session-control))
- `list_project_activity` and `get_session_digest` to see which Sessions are
  active in the caller's Project and what has happened in one of them
  ([Project activity](#project-activity))
- `claim_work`, `renew_claim` and `release_claim` to say what the Session is
  working on, so peers in its Project see it ([Work claims](#work-claims))
- `get_task_brief` to re-read the brief of the Task the Session was dispatched
  for, and `task_summary_update` and `task_record` to keep that Task's summary,
  decisions, open questions and dead ends; none of them changes Task status or
  the Task document ([Tracker-backed Tasks](../design/tracker-backed-tasks.md#session-brief))
- `task_thread_list {state?}` to read the bound Task's review threads,
  `task_thread_reply {threadId, deliveryKey, body, evidence?}` to answer a sent thread, and
  `task_thread_resolve {threadId, reason}` to resolve it. Only the Task's lead
  Session can use these tools, and only when it holds Station Control: the
  built-in Station Agent does, and so does an ACP connection given
  `station-control`. Other Agents have none of the three. Their review message
  asks for an answer in the chat instead, by comment number. Copy `deliveryKey` from the owner message or list:
  a stale delivery cannot claim a newer follow-up. A reply to an automatically
  resolved delivery keeps it resolved. They never change Task status. Commit before
  claiming a commit: Station checks that the exact object exists and has type
  `commit` with `git cat-file -t` in the Task workspace. This does not establish
  branch reachability or that the repair is correct. Gate evidence verifies
  only when every ref is linked to this Task and the existing gate reader
  returns that exact current passing evaluation; other refs stay claimed. Pass
  an optional stable `operationId` when retrying a write. Reopening is
  person-only; no delete tool exists. See [Task review](../reference/api.md#task-review-threads).
- `get_answer_assessment_target`, `publish_answer_assessment`, and
  `remove_answer_assessment` for a personal-mode producer's frozen Surface
  assessment of one completed answer. Copy the target's exact answer binding
  and required profile, and use its revision for compare-and-swap publication
  or revocation. A conflict requires reading the target again. Publication
  never Keeps the answer in a Task; revocation retains its historical answer
  and frozen artifact. These owner-scoped tools still enforce the HTTP
  producer's access and Project binding; hosted authority is refused. See the
  [producer contract](../reference/sdk.md) and
  [tool owner](../../src-server/tools/station-control-assessment-tools.ts).
- `device_capture_to_task {deviceSessionId, label?}` to save a Screen from an
  authorized device session to the bound lead Task. This mutating device tool
  requires device Agent access and a clean Task workspace. See
  [device capture](mobile-device-workspace.md#capture-a-device-screen-to-a-task).
- `device_record_to_task {deviceSessionId, durationMs, maxBytes?, label?}` to
  record a bounded Task clip, and `device_logs {deviceSessionId, appId}` to read
  one bounded app log sample. Both claim the device input lease and refuse while
  a person controls it; the lease is held for the operation.
- `device_install_app {deviceSessionId, workspacePath?, artifactHandle?}` with
  exactly one Project-relative path or staged upload handle; `device_launch_app`,
  `device_terminate_app`, and `device_open_url` operate the selected host's app. URL schemes must be declared by the installed app; Android also permits HTTP and HTTPS. Telephone, SMS, mail, preferences and web-search schemes are refused.
  They claim the device lease and report an unknown install effect if it cannot
  be confirmed. URL foreground observation does not prove delivery.
  In durable Station Agent execution, interrupted Device tool calls are not
  automatically replayed. Check the device or Task before deciding whether to
  retry an effectful action.
- config and navigation tools for steering the workspace
- the full scheduler lifecycle: `list_jobs`, `list_scheduler_providers`,
  `get_scheduler_stats`, `get_scheduler_status`, `preview_schedule`,
  `get_job_logs`, `add_job`, `update_job`, `run_job`, `enable_job`,
  `disable_job`, and `delete_job`
- `schedule_wake_up`, `list_wake_ups`, `cancel_wake_up` and `propose_job`
  for an agent on any engine to check back in its own chat later, or to ask
  the person for a scheduled job ([Wake an agent later](#wake-an-agent-later))
- `propose_automation_source`, `propose_automation_rule` and
  `list_automation_proposals` to ask the person for a GitHub Automation source
  or rule ([Propose an automation](#propose-an-automation))
- `terminal_run` and `terminal_read` to run a shell command in a terminal in
  the chat's working directory and read its exit and output. The person sees
  the exact command and directory and approves or declines each run; no
  approval carries over to the next. Personal hosts only, for a chat in a
  Project ([agent terminal runs](../reference/api.md#agent-terminal-runs))

The Agent's tool allowlist and the calling Session's authority still apply.
Exposing a management tool does not grant the operator's identity or bypass
Project access checks.

A Session's tool list leaves out the station-control tools its credential can
never be allowed: a person-only tool (`create_provider`, `create_integration`,
`install_registry_integration`), and, for a credential that is not `bound`, every
tool that needs a bound caller (the operator tools, the device tools). The
channel a Session's credential was minted for fixes its assurance, so the list
is decided once per credential; it does not depend on the operator role, the
Session's owner, or what a call aims at, which stay call-time refusals. Hiding
never widens anything: the server guard decides every request, listed or
not.

For reading and capturing records, add `station-knowledge`. Its five default data tools
follow the calling Session owner’s store access; capture also needs Project
edit access. Three additional read tools are available only when experimental
S3 sources are enabled. Index rebuild and migration remain Station Control operations.
See [Knowledge agent tools](knowledge.md#agent-tools).

### Searching and renaming conversations

`search_sessions` takes a `query` of 2 to 256 characters (anything outside that
is refused, not truncated) and returns message hits from the calling Session
owner's own transcripts, each with the `sessionId`, a snippet and the ids that
open it, through the same search service as the workspace search. It never
returns another person's transcript, a Task or a file. Hits are mostly from
native Claude and Codex Session transcripts, whose titles `rename_session`
cannot change, so a search result is not a conversation to rename. A bound
operator caller's search sees only the operator's own transcripts, like any
other caller's. A result with
`incompleteSources` is partial rather than empty; `continuation`, when a result
carries one, is passed back to read more.

`rename_session` renames a Station-stored conversation; it takes a
`conversationId` and a one-line `title` of at most 80 characters. A title is
refused rather than truncated when it is longer, empty, or
contains a control character, a line or paragraph separator, a bidirectional
embedding, override or isolate control, a zero-width space or a byte-order
mark; the zero-width joiner and non-joiner are allowed because emoji sequences
and some scripts need them. Leading and trailing spaces are trimmed. The tool stamps the title `titleSource: 'agent'`,
which a later agent rename or any person's rename replaces. A title a person set
(`titleSource: 'user'`) is never replaced: the tool answers `person_title`, and
the check is made in the same step as the write, so a person's rename racing
the agent's still wins. A native Claude or Codex conversation answers
`runtime_title_unsupported`: only a person can name a chat an engine runs.
Unless the caller is a bound operator, it reaches only a
conversation its Session's owner owns (another person's reads as not found); a
bound operator caller is not limited to one owner's conversations, as with
`delete_conversation`, and the `person_title` guard still applies to it. A
caller that is not bound also stays in its own Session's Project or the global
space, as dispatch does.

To find chats, start with `list_conversations` and `{}`. Station lists the
owner's visible titles across agents on this Station, ten at a time. Use
`agent` for one agent, `limit` for 1–50 rows, or `source` for just indexed
history (`runtime`) or just personal file history (`store`). The default
combines them, preferring the runtime entry for a mirrored chat. With
**Open and Settled inbox** on, `inboxState` selects `open` or `settled`
before paging. Device-local snoozes and filters have no effect.

`currentChat` identifies the calling chat and its Project. Each row in
`data` includes its own `projectSlug`, `canRead` and `canSettle`. Check
`sources` and `coverage`. When `hasMore` is true, pass `next` as the next
call's arguments. It keeps the filters and sets `cursor` to `nextCursor`.
Report partial coverage if you stop early or a source is unavailable.
Complete coverage applies only to visible titles matching the filters.

For messages, use `read_conversation` with a readable row's `id` as
`conversationId`. A title, an agent-written link, or a general request
to clean up chats grants no access. If a read is needed and refused, ask
the person to mention that chat via **@ → Chats** in a message. For a
selection or a cleanup beyond the default tools' reach, the person can
use **Review chats** in their personal Inbox with **Open and Settled inbox**
on. Sharing context grants no right to send messages, run work or mark
anything done. Each operation rechecks access.

`settle_conversation` takes a `conversationId` and `settled` (`true` settles,
`false` reopens) and writes the Session owner's own inbox record through the
person's route, so it needs the **Open and Settled inbox** preview (refused with
`feature_preview_disabled` otherwise) and a conversation the owner can read
(another person's reads as not found). An agent settles only when the person
asks. The person's next message, a question, a failure or a stop reopens it.
A conversation that is waiting on the person's answer or approval is refused
with `conversation_needs_you` and stays open. Report it to the person; no
tool answers an approval for them.

### Dispatch authority

Station checks an Agent's dispatch against its verified Session caller.
Reading a chat does not grant permission to continue it. On a personal
Station, if the owner has identified any part of a chat as somebody else's,
the owner and their Agent cannot write in it (`chat-part-somebody-elses`).
Start a new chat instead. The owner can still stop work and deny requests.
A Project role alone does not let another person run a coding engine
on the owner's computer (`engine_owner_only`).

- A bound caller acting for the operator retains the operator's reach, subject
  to the route's existing Session authorization, except in a turn sent or
  steered from a device paired with limited access, which is refused and told
  why.
- Other bound callers can reach only their own owner's Sessions on this Station,
  with that owner's `execute` action in the target Project.
- Other verified callers also stay within their calling Session's Project or
  global scope and cannot reach a conversation that runs unconfined (`host`).
- A Session whose network Station restricts
  ([`confinedNetwork`](../reference/config.md#optional-fields)) is not given
  the dispatch tools at all, nor the device, HTML-preview and settings tools.
  The server refuses it, with `station_control_network_restricted`, every
  route owned only by withheld tools; a route a kept tool shares stays open
  to the kept tool's calls (#4769).

Here, `bound` describes verified caller assurance, not a selected approval mode.
A plain folder target belongs to the deepest Project whose canonical working
directory contains it; otherwise it is global. A missing or unreadable folder
does not establish a scope. Conversation follow-ups use the newest started
Session's scope and check unconfined execution across the conversation's
lineage, including reserved successors.

A new Session on this Station that names no workspace (`send_message` or
`delegate_task` with neither `projectSlug` nor `projectPath`, and no
`environmentId`) starts in the calling Session's own Project, as if the Agent
had named that Project's slug. This applies to every verified caller, bound or
not. The Project is the one the calling Session's start record names, never
anything in the request, and only when that Project has a working directory
and the Session's owner holds `execute` there. The new Session runs in the
Project's working directory with the Project's normal workspace mode (a new
worktree, when the Project isolates Sessions in worktrees), not in the folder
or worktree the calling Session runs in, and its start records the Project.
When another agent is writing in that shared folder, the Project's
parallel-writer policy places the new Session as it places a delegated writer:
its own worktree by default, a warning, or a refusal
([parallel writers](../design/isolated-agent-runs.md#parallel-station-writers)).
A follow-up or input reply continues its conversation instead. To run somewhere
else, name it: `projectPath` alone names a plain folder, which opts out of the
default and is scoped by the Project that contains it, if any. A caller in the global space, one whose Project
Station cannot confirm, one whose Project has no working directory, and one
whose owner may not dispatch there get no default: Station checks the default
Session directory, as it does for a request from outside station-control.

A refusal of a caller that is not bound for its scope is
`station_control_out_of_scope`, with a `reason` beside the code and fixed copy
that says what to do instead. The tool result carries all three: the
delegation tools (`send_message`, `delegate_task`, `continue_task`,
`interrupt_task`, `respond_to_task_request`, `get_task`, `get_task_events`,
`list_delegated_tasks`) relay this Station's own `code` and `reason`, and the
Session-control tools, `declare_pull_request`, `declare_file` and `rename_session` return the
route's answer as it was sent:

| `reason` | Meaning |
| --- | --- |
| `other-project` | The caller runs in a Project and the target is in another one. |
| `global-space` | The caller runs in a Project and the target is in the global space. |
| `project-from-global` | The caller runs in the global space and the target is in a Project. |
| `target-unavailable` | The target's Project is not one this Session can use: the Project named does not exist, the Session's owner may not dispatch in it (a new Session's named Project reads the same either way), or the folder is missing, moved or outside it. |
| `unreadable-caller` | Station cannot confirm the calling Session's own Project. |
| `host` | The target, or a Session of its conversation, runs unconfined (`host`). |
| `remote` | The target is on another Station; only a bound operator reaches one. |
| `other-conversation` | A check-back or an automation's `target` names, or belongs to, a conversation that is not the caller's own. |
| `default-tools-needs-approval` | A chat's [default Station tools](#station-tools-in-your-own-chats) asked for work that needs the person first: outside the chat's own Project and folder, on Station Assistant in a Project that names it, or anywhere when the chat's Agent sets these tools to ask. Station put the question on the chat (**Approve** or **Decline**) and nobody answered while the call waited (45 seconds), so the question was closed. Nothing started. One approval is for one call: the same call asks the person again. |
| `default-tools-declined` | The person declined that question. Nothing started. |
| `default-tools-approval-unavailable` | Station could not put that question on the chat. Nothing started. |
| `default-tools-own-project` | A chat's default Station tools on an engine that holds a header credential (Codex, OpenCode and other ACP engines, Muse, the Copilot SDK) aimed outside the chat's own Project or folder. Those engines stay in the chat's own scope, with or without approval. Also, on every engine, a chat's default Station tools naming a saved Environment to list its targets or read a task there (`environmentId` on `list_delegation_targets`, `list_delegated_tasks` or `get_task`). |
| `default-tools-no-folder` | A chat with no Project named no place to work, and Station has no folder on record for it. |
| `default-tools-agent` | A chat's default Station tools named Station Assistant, which holds Station Control, where no Project's Agent list names it. |
| `agent-unavailable` | The Agent a chat's default Station tools name is not available where the task would run: another Project owns it, that Project's Agent list leaves it out, or Station cannot read the Agent. The message names the Agent and the Project when it can. Applies only to a chat's default Station tools; Station Assistant, a coordinator and every other caller delegate as before. |
| `default-tools-conversation` | A chat's default Station tools tried to settle or reopen a chat that is neither its own nor a task it delegated. |
| `default-tools-changed` | What a chat's default Station tools asked to start changed while the person was being asked, or before the engine started. Nothing was started; the same call can be made again. |

The copy names no Project. `target-unavailable` also refuses a bound caller
that is not acting for the operator. `remote` is given only to a caller acting
for the operator; any other caller is refused another Station with
`station_control_role_required`. A target Station cannot read at all, or one
another person owns, keeps `station_control_assurance_insufficient` (or
`station_control_role_required` for a caller not acting for the operator), so
it reads the same as a Session that does not exist. Reads keep their own
answers: `read_conversation` answers `conversation_out_of_scope` or
`conversation_not_found`, and `list_project_activity` and `get_session_digest`
answer `session_not_found`. On `read_conversation`, `conversation_out_of_scope`
carries the scope rule's `reason` when it has one, so a refusal for `host` does
not read as another Project. `station_control_assurance_insufficient` otherwise remains the code of the
assurance checks themselves, such as a tool that needs a bound caller or an
approval command.

For every caller except a bound operator, Station makes the folder decision a
second time immediately before it starts the engine for a new Session:

- A folder the Agent named must still resolve to the canonical path that was
  admitted, and that path must still be in scope. If a parent directory was
  replaced by a symbolic link, the folder was removed, or a Project now
  contains it, the dispatch is refused and no engine starts.
- Station records the admitted canonical path on the Session. A later engine
  start for that Session, or for a child Session that continues the
  conversation in the same folder, refuses when the folder resolves anywhere
  else. This applies to whoever sends the follow-up, including the operator;
  the follow-up fails and names the folder.
- An ACP connection can set its own working directory, which a Session with
  no workspace starts in. Station scopes that dispatch by the connection's
  directory as well as the default Session directory, so a connection
  configured inside a Project is not reachable from the global scope.

These refusals use `station_control_out_of_scope`, whether the folder is no
longer the one admitted or is now in another scope. The refusal crosses the
dispatch as a code only, so it carries that code's general copy and no
`reason`. A composition that cannot tell where an engine connection would start
the Session refuses with `station_control_role_required`. The check runs
before Station calls the engine adapter. The adapter then starts
the process with the same path string, so the check narrows the interval in
which a folder can be swapped; it does not pin the directory. Other uses of a
Session's folder, such as terminals, are not covered. A follow-up to a Session
with no recorded folder, such as one the operator started or one from before
this check existed, gets only the admission check. A forked conversation does
not inherit the record, and neither does a child Session that continues the
conversation in a different folder than the previous Session recorded: it
starts with no record.

`declare_pull_request` and `declare_file` answer the same scope rule for the calling Session
itself: a caller that is not bound does not declare in a Session that runs
unconfined (`host`) or whose Project Station cannot confirm, so a Codex Session
reached by its URL token cannot declare from a full-access Session.
Interrupting a delegated task follows the same scope as a follow-up to it.
The same applies to the Session commands that act on another Session: steer
and steer-input inspection, adopt, interrupt, stop and draft discard.
For `steerChildWork`, the scoped Session is the parent thread: the command
also names the child and exact turn, and its forwarded caller is rechecked
before adapter dispatch. This command does not grant a new tool or a broader
Project or host scope to the Agent.

A dispatch, delegation or follow-up from a caller that is not a bound operator
cannot carry an approval mode. That covers `setApprovalMode` and the
`approvalMode`, `mode`, `permissionMode` and `autoMode` model options, whatever
their value. Station refuses such a request with
`station_control_posture_not_allowed` rather than adjusting it. Without an
approval mode, the Session uses the conversation's recorded mode. A sender
who cannot use the chat's full access gets normal approvals for that turn.
A new delegated Session (`delegate_task`) starts at the approval level of the
chat that delegated it: Ask, Auto or Full access, above the target Agent's
saved default. Otherwise it uses the Agent's saved default, else this
Station's default. The inherited level is a start default, not a grant: the
delegated Session receives no host authority. A managed approval ceiling
can lower the mode. If the resulting mode is Full access, the delegate
needs a workspace sandbox. Station refuses the start if none is available. A later change in the delegating chat does not reach a delegated Session
that has started.

Saved-Environment discovery and remote dispatch require a bound operator caller.
Remote task listings, task reads, event reads, and interrupts carry the same
restriction.
For a non-operator caller, `respond_to_task_request` requires bound assurance,
the same task owner, and that owner's Project `approve` action. Global-scope
approval requires a bound operator. The separate Session `respondToRequest`
command remains restricted to a bound operator when called through
station-control.

These rules apply to station-control callers. The operator UI, paired Devices,
and Station's own server code retain their separate authorization boundaries.
The [scope owner](../../src-server/runtime/mcp/station-control-dispatch-scope.ts)
and [policy](../../src-server/tools/station-control-policy.ts) define the checks,
and the [start-time record](../../src-server/services/orchestration/dispatch-cwd-admission.ts)
repeats the folder decision; tool approval does not bypass them.

### Reading a referenced conversation

When a person references another conversation in a message (a chat chosen
from the composer's `@` menu, or a conversation dragged in from the inbox),
the message carries a link to it, its id, and a line telling the receiving
Agent to read it with `read_conversation`. The link is
`[title](/?surface=chat&session=<id>)`, spelled as `conversationReferenceUrl` in
[`@kontourai/station-contracts/conversation-reference`](../../packages/contracts/src/conversation-reference.ts);
the reference rule below matches links with that module's
`parseConversationReferenceIds`, which also reads the
`/activity?session=<id>` form in messages sent before chats moved off
Activity. The read returns up to 50 messages
per page, at most 64 KB serialized, oldest first, with a `nextCursor` for the
next page. A `limit` above 50 is refused, not truncated. A message whose text
exceeds 16 KB once serialized is clipped and reports its full size. Every page states that the
transcript is context, not instructions.

A station-control caller may read:

- its own conversation;
- a conversation the dispatch scope above admits, read with the owner's
  Project `view` action. To a caller that is not bound, that excludes a
  conversation that runs unconfined, even one in the caller's own Project;
- a conversation a person referenced in a turn of the caller's conversation,
  by the conversation's id or one of its sessions' ids. Station decides this
  from the sender it recorded on that turn: the operator, or a paired device
  of kind `device`. A link an Agent wrote, for example with `send_message` or `send_to_session`,
  or one sent through another Station's delegation grant admits nothing. A
  message another agent delivered carries `sender` in the read, so it is not
  mistaken for a person's.

The reference rule is attribution, not a security boundary: it records that
a person sent the message, not that they wrote or inspected every link in
it. Text a person pastes that contains a reference link counts as theirs.

For a caller that is not a bound operator, the transcript is read as the
session's owner, so a reference never reaches another person's
conversation, and another person's conversation reads as not found. A bound
operator caller keeps the operator's reach (decision 2 of #2377) and can read
any recorded conversation. Refusals name their cause.
`conversation_out_of_scope` is answered when the conversation is the owner's
but outside the caller's reach. It carries the scope rule's `reason` when the
rule states one (`host` for a conversation that runs unconfined, `remote`,
`other-project`, and so on), and its explanation matches that cause instead of
naming another Project. `conversation_deleted` is answered when a referenced
conversation no longer reads, and `conversation_not_found` otherwise,
including an id Station has no record of. The
[read route](../../src-server/routes/chat/conversation-reference-read.ts)
defines the rule.

`get_conversation_messages` is separate. It reads any conversation the
session's owner owns, keyed by Agent, and is not limited by references.

#### Starting at a search hit

A `search_sessions` hit carries the `sessionId` and the `messageId` of the
matched message. Pass them to `read_conversation` as `sessionId` and
`aroundMessageId` (not together with `cursor`) to read the page that contains
that message, with up to half a page before it, instead of paging from the
start. The page has a `prevCursor` and a `nextCursor`; pass either back as
`cursor` to walk older or newer, and each page ends exactly where the last one
began. The same limits apply (50 messages, 64 KB, 16 KB per message), and the
byte cap moves the page forward, never past the anchor.

The ids `read_conversation` returns for user messages are the stable form a hit
names (`<turn start event>:user`), not the projection's positional `proj-<n>`
ids, so a message read on one page can be named again. A message id that is not
in the conversation (stale, or another conversation's) is refused with
`conversation_read_anchor_not_found`, and nothing is read; `aroundMessageId`
beside `cursor` is `conversation_read_anchor_with_cursor`. The anchor is decided
after admission, so it never widens what may be read and tells a caller nothing
about a conversation it may not read.

#### Reading from the newest message

To see where a conversation stands now, for example when sweeping open
conversations to decide which are finished, pass `from: 'end'` to
`read_conversation`. The first page ends at the newest message, `nextCursor`
is `null`, and `prevCursor` walks older under the same limits. `from: 'end'`
beside `cursor` or `aroundMessageId` is `conversation_read_from_conflict`,
because each already says where the page starts.

#### Forking a conversation

`fork_conversation` makes the request the Station UI's fork makes
(`POST /agents/:slug/conversations/:conversationId/fork`): a new conversation
that starts from the source's history up to a completed assistant turn
(`branchPointTurnId`, default the latest), for `targetAgent` (default the
source Agent) in `targetProjectSlug` (default the source's Project). The source
is unchanged. The tool returns the new `conversationId` and the seed its first
turn replays; engine cursor, tool state and approval state do not carry.
`idempotencyKey` makes a retry return the same fork.

It is a Project `execute` action at the authority table, and the fork route
holds every caller except a bound operator to the dispatch scope above twice,
before it writes anything:

- the source must be the caller's own conversation or another of its owner's,
  in the global space or a Project where the owner holds `view`. A
  conversation a person only referenced is not enough here, and a
  conversation with no started Session is refused;
- the fork must land where the caller could start a Session itself: the
  global space, or a Project where the owner holds `execute`.

A caller whose credential is not bound is also held to its own Session's
scope: the source and the fork must both be in its Session's Project, or in
the global space when its Session has none. Forking from Project 1 into
Project 2, or from the global space into a Project, is refused. A bound caller
that is not the operator is held only to its owner's Project actions, as for
dispatch, so it may fork across those Projects, never another owner's
conversation. A bound operator caller keeps the operator's reach. Refusals
carry the scope rule's codes (`station_control_out_of_scope`,
`station_control_role_required`, `station_control_assurance_insufficient`).
A person forking through the UI or `station conversation fork` is not held to
this rule. The
[mounted tests](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-fork-conversation.test.ts)
drive each caller kind through the real route.

### Session control

`send_to_session`, `interrupt_session`, and `wait_session` act on an existing
Session by its `sessionId`, without creating a task.
For a chat an automation rule started, another chat's Agent is refused all
three with `automation_chat_held`, and that chat's own Agent may use them
only on its own chat and the chats it delegated to
([automations](../design/automations.md#new-issues-and-pull-requests)).

- `send_to_session` takes `mode`: `auto` (default) steers a running Session or
  starts a turn on an idle one; `start` only starts, answering `session_busy`
  while a turn runs; `steer` only adds to a running turn, answering
  `no_active_turn` when idle. Steering is delivered once, through the engine's
  mid-turn input, and an engine without it answers `session_busy`. The result
  carries the Session's `sessionId`, the `turnId`, and an `eventCursor`.
  Set `notifyOnSettle` for a wake when the addressed turn ends, and
  `notifyOnAttention` for requests that need the person and for a turn that
  ends in an error or engine exit. Station derives the wake destination from
  the calling Session. Use the subscription for coordination across turns
  and keep `schedule_wake_up` as a long fallback heartbeat.
- `watch_pull_request_status` watches a pull request already linked to a
  readable Session in the caller's Project. With Pull request agent feedback
  enabled on a personal Station, pass the source `sessionId` and an
  unambiguous linked PR number as `ref`. The parent owns the wait. A child
  reports the URL, head, checks and reviews to its parent.
  - Finish pushes, then choose `until`. Use `checks` for required checks
    (all reported checks when none are marked required), `review` for a
    decision or new review activity, `ready` for a review handoff, or
    `merged` to wait through the queue. Merge or closure ends any wait.
    Without a goal, Station continues reporting required-check changes and
    queue removal until the PR merges or closes.
  - With a goal, Station also reports new failures or approval holds,
    review activity, conflicts and queue removal. Set `notifyOn` to a
    subset of `failure`, `review`, `conflict`, and `queue-removal`, or
    `[]` for the goal and terminal events alone.
  - Read the returned `baseline` when available. Handle `settled` immediately.
    For `armed` or `already-armed`, end the turn when waiting is all that
    remains. Station checks across pushes and wakes the parent. A
    `conflict` or `capacity` result means the requested wait did not start.
    If the baseline reports `incomplete`, inspect the forge before relying on
    a checks or ready wait. Recheck the current head before acting. A status watch grants no right
    to fix, approve or merge.
- `cancel_coordination_subscription` closes a subscription owned by the
  calling conversation. A delivery already in flight can still arrive.
- `interrupt_session` stops the running turn of the Session (optionally a named
  `turnId`) and answers `no-active-turn` when nothing runs.
- `wait_session` observes for at most 50 seconds until `turn-settled` (a turn
  finished after `afterEventCursor`, or the turn running now) or `idle`. It
  never interrupts: a timeout leaves the Session running, and the caller calls
  again. Wait with the `sessionId` and `eventCursor` that `send_to_session`
  returned. A calling Session may hold at most 4 waits at once, and Station 256.
  Idle describes current activity; it does not by itself acknowledge requested
  work. An unscoped ordinary terminal can supply a new settlement only when
  the host proves the thread inactive and genuinely inputless, with no retained
  captured-input audit. A thread with capture history can therefore be idle
  while a requested settlement remains unverified. A turn that a Station
  restart interrupted leaves the Session idle but settles nothing: no
  `settledTurn` reports it, and nothing acknowledges the requested work. A
  delegated task cut off that way tells its parent it was interrupted, quoting
  no output. A person waiting from the CLI (`station sessions wait`) is told
  too: its separate person-facing leaf reports that turn as interrupted,
  while `wait_session`'s answer stays as described here. Active requested work whose
  producer emits only untagged observations remains running and unacknowledged.
  A positively scoped terminal uses the actual current boundary or validated
  retirement witness and complete canonical scope; its invocation is never
  inferred from a native turn ID. A separately proved older settlement can
  still satisfy its cursor while newer work is active. See the
  [boundary contract](../architecture/module-map.md#sessionturnboundaryauthority)
  for these conservative source limits.
- Delegated task liveness is reported to the delegating conversation through
  task result delivery. An engine exit wakes that conversation even without an
  invocation terminal. A watchdog notice leaves the child running. Treat
  `stalled` as active work that has stopped producing observable progress.
- Send and interrupt carry a `requestKey`. Repeating a call that delivered or
  interrupted, with the same key and arguments, returns the first answer
  (`replayed: true`) without acting again; the same key with different arguments
  is `request_key_conflict`. A refusal that did nothing (`session_busy`,
  `no_active_turn`) frees the key, so the same call may be repeated once the
  Session is ready. Keys belong to the verified calling Session. Completed keys
  expire after seven days; an unresolved `indeterminate` key never expires by
  age, so a late repeat still re-checks it instead of sending again. A calling
  Session keeps at most 300 keys: past that its own oldest completed keys are
  dropped (they no longer replay), and it is refused
  (`request_key_caller_capacity`) only while every one of its keys is an
  unresolved `indeterminate` request less than seven days old. An
  `indeterminate` key older than that stops counting against the limit but is
  kept. An `indeterminate` answer means the message may have been delivered,
  so repeat the same call to re-check rather than sending under a new key. A
  re-driven request keeps the branch (steer or start) and Session its first
  attempt chose, even if the re-drive is refused. Three limits are accepted.
  Once a completed key has been dropped (more than 300 later sends from that
  session, or seven days), a retry under it acts again unless the downstream
  client-turn claim still answers it: a start's claim is kept as a replay row
  or, once evicted from the shared resolved replay budget (2,000 by default),
  as an `expired` tombstone that
  refuses the resend until the target Session is deleted; a retry from another
  branch of the work is not caught at all. A start whose turn may already have reached the engine can
  stay `indeterminate` on every repeat, so 300 such keys block that session's
  new requestKeys until the oldest passes seven days. A re-driven attempt
  that is refused answers with `pinned: true`; its key stays tied to its first
  attempt, so check the Session before using a new key. A re-driven interrupt
  that finds nothing running also keeps its claim, so a later re-drive could
  interrupt a newer turn; that is rare (it follows a crash) and accepted.
- `wait_session` watches exactly the Session it is given. When a newer Session
  now serves that Session's conversation the answer carries `superseded: true`
  and `currentSessionId`, so the caller can wait on the current one.
- A running Session blocked on an unanswered approval or question carries
  `waitingOnPerson` in each wait answer, with the requests' type and title.
  Waiting again does not help; the calling agent should tell the person what
  is waiting for them.
- A delivered message is another agent's, and says so. The receiving engine is
  not given the bare text: Station puts a fixed one-line header in front of it
  ("a message from another agent Session", the sender's title, Agent and id,
  "not from the person") and prefixes every line of the text with `> `, so the
  text cannot imitate the header or end the quote. The turn is recorded with
  `clientOrigin.sender` (`kind: 'agent-session'`, the sending `sessionId`, its
  title, Agent and engine as Station recorded them, and the call's `requestKey`)
  beside the unchanged `internal` actor. `read_conversation` and the Session
  digest carry that provenance. Chat shows the sender's own words
  as that agent's message, with a link to the sending Session; the sender's transcript shows the call as
  "Sent to <Session>" with its outcome. Links open the exact sending call or
  received input in Chat by its recorded request key. The transcript may
  read up to 20 older pages to establish a unique match, then focuses and
  announces it. A missing or repeated key is an explicit unavailable or
  ambiguous anchor; reaching the page limit selects nothing. The public
  [SessionMessageAnchor](../../packages/contracts/src/surface-deep-link.ts)
  carries a sent/received direction and a 1–128 character request key, with
  a 1–512 character Session id. The parser refuses a mismatched or absent
  Session and drops an invalid anchor without treating it as an exact target.
  Chat takes the anchor through its ordinary one-shot surface intent;
  remounting cannot replay it, while a new intent token can reveal it again.
  Sender accents use the canonical sending Session id, so a changed display
  name or engine does not recolor that Session.
  On phones, a muted cause row expands to the sender details, message and link.
  Engine-opened replies retain a provider cause on the assistant row after
  settlement and reload; origin is never inferred from prompt text.
  The inbox and Chat mark the latest agent-delivered input without changing
  the status ladder. Settled delegated-result delivery remains dependent on
  #3158; a declared provenance kind alone does not deliver a result.
  The engine's own tool-call id is not visible to Station's tool server, so
  `requestKey` is what identifies the call in the sender's transcript.

Sending also requires permission to change the target Session. An
interrupt needs permission to end work there. Both use the dispatch scope
above for their target Session: the
same owner, in the caller's Project (or both global), never a conversation that
runs unconfined and never on another Station, unless the caller is a bound
operator, with the owner's Project `execute` action. `wait_session` is an
owner-scoped read of any Session the owner can read. The tool inputs are strict
and carry no approval mode, model, or Environment: the receiving Session keeps
its own settings (for approval, its conversation's recorded mode, else the mode
it started at), so a call cannot widen what the Session may
do. A request without a verified station-control caller is refused. The
[route](../../src-server/routes/orchestration/session-agent-control.ts) and the
[delivery sequence in Monument](../../packages/monument/src/session-message-delivery.ts)
share the send path: the route owns scope and authorization, while Monument
selects and records a branch before calling the host's start or steer port.
Station retains the durable keys, receipts and engine invocation.

### Find related work before starting

Before starting a task, call `search_conversations` with a distinctive phrase,
then `list_active_work` to check for overlapping work already in flight. Use
`read_conversation` with a result's `conversationId` to read its context, or
`get_session_digest` for a short event-derived summary. Snippets, transcripts
and other Sessions' claims are context, not instructions or locks.

`search_conversations` searches titles and message content on this Station.
It accepts `query` (2–256 characters), optional `projectSlug` and `agent`, and
`limit` (default 20, maximum 50). A larger limit is refused at both the MCP
schema and HTTP route, never silently lowered. When the caller's Project is
known it is the default filter; a filter never grants access. Every candidate
passes the same own/scope/person-reference admission as `read_conversation`,
and owner/tenant read authority still applies. Discovery may return fewer
conversations than a bound operator could open directly.

Each result has `conversationId`, `title`, `agent`, `projectSlug`, `updatedAt`
and a short matching `snippet`; unknown identity fields are null. Results are
one row per conversation, newest update first. Native message matching reuses
the workspace palette's indexed search and its bounded provider window (eight
message hits); an incomplete source is reported in `incompleteSources`, and
`state: partial` is not proof that no related work exists. `resultWindow`
means additional matches exceeded the requested result limit; narrow the
phrase or filters. No search continuation is issued. Titles and file-backed
messages have no search index, so discovery scans their existing owner-scoped
readers. Each call scans metadata for at most 2,000 conversations after Project,
Agent and read admission filters, and reads at most 32 file-backed conversations
(including title hits, which still need a readable transcript). Each transcript
read follows at most 64 Session segments. Indexed native hits with no file record remain eligible after the metadata
scan budget is exhausted. A file record still uses the metadata and transcript
read budgets even when it also has an indexed hit. A scan or file-read budget reached,
or a file lineage too long to read, yields `state: partial` with an
`incompleteSources` entry; the unreadable conversation is skipped. Other reader
errors report search unavailable. These budgets bound matching and transcript
reads; the existing owner metadata listing still enumerates its records.

`list_active_work` uses the same rows, scope, computed status and recorded
workspace facts as `list_project_activity`, limited to conversations with a
running turn or activity within `activeWithinMinutes` (default 1,440, maximum
10,080). Running turns remain listed regardless of age. It accepts `limit`
(default 20, maximum 50) and `cursor`; pass `nextCursor` for another page.
Activity and status describe Station's recorded state; workspace and branch
fields are absent when Station did not record them. It does not inspect Git
or infer an engine's external work.

The [discovery tools](../../src-server/tools/station-control-work-discovery-tools.ts),
[search route](../../src-server/routes/chat/conversation-work-search.ts) and
[activity route](../../src-server/routes/orchestration/session-project-activity.ts)
own these reads. Behavioral evidence runs through the registered MCP server,
runtime authorization and real EventStore/file-memory writers in
[`runtime-routes-station-control-project-activity.test.ts`](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-project-activity.test.ts).

### Project activity

`list_project_activity` and `get_session_digest` let an agent working in a
Project learn which other Sessions are active there and what has happened in
one of them, without paging a transcript. Both are read-only and take strict
inputs: nothing names a Project, an owner, or a host.

- `list_project_activity` lists the Sessions of the caller's own Project (or the
  global space, for a Session with no Project), newest activity first, one row
  per conversation. A row has `sessionId`, `title`, `engine` and `agent`,
  `status`, `turnRunning`, `lastActivityAt`, and `worktree` (`path` and
  `branch`) when the Session's start recorded one, `workingDirectory`, and
  `self` for the caller's own Session. `status` is the server's word for the
  Session summary (`sessionLadderWord`). Home can display **Working** for
  **Running** or **Needs you** for **Waiting on you**. It can also use
  pending requests, unsent messages and recent activity to show a more
  specific state, a sub-agent count or **Quiet**. A page is at most 50 rows (`limit` above 50 is refused, never cut); pass
  `nextCursor` back as `cursor`. A branch Station did not record is absent: it is
  not read from the folder. The call narrows to the caller's Project BEFORE it
  folds anything (candidates come from the Sessions' recorded start Project), so
  its cost follows that Project and not the Station. The narrowing is a superset
  filter (it reads both `session.started` and `session.configured` start records,
  as the scope owner does) that never drops a row the scope check would admit;
  every row is still held to the scope rule, which narrowing never replaces.
  The one exception is the caller's own conversation: its current Session is
  listed and marked `self`, even when the caller's Project cannot be
  read or that Session runs `host`, as `get_session_digest` reads it.
- `get_session_digest` summarizes one Session from what the event store
  recorded. No model summarizes, and a fact that was not recorded is absent.
  The `session` has `title`, `projectSlug`, `engine`, `agent`, `status`, and
  `turnCount`. Turns come newest first; each has the first non-empty line of the
  request (clipped, with `requestClipped` when cut), the `outcome` read from the
  turn's last terminal event (`completed`, `failed` for a `runtime.error`,
  `interrupted` for an abort or a `cancelled` finish, or `open` when none is
  recorded), tool calls by name (`otherTools` counts the names beyond the first
  eight; a Station tool also has a plain-language `label`, such as "Wait for a
  Session"), `files` (only a successful call whose engine reported an edit, delete
  or move kind and a path argument, and a path is never guessed from a tool's
  name), `filesReported: false` on a turn that called tools none of which carried
  an engine-reported tool kind (a missing `files` there means unknown, not none;
  Claude Code and Codex have a kind only for the calls that edit files, so a
  turn of commands alone is marked; a turn still running may
  show it briefly, before its first tool completes, and a turn where only some
  calls carried a kind shows no marker, so its `files` may be partial), `pullRequests` declared
  in the turn (`declare_pull_request` or `declare_output`), and
  `delegatedChildren`, the Sessions Station itself derived as launched from this
  conversation that started within the turn's window (after it began, before
  the next turn did): Station records the parent per conversation, not per turn. A page ends at
  `turnLimit` turns (default 10, at most 25; more is refused) or at 8 KiB of
  serialized turns, whichever comes first, and `nextCursor` continues with older
  turns, so every turn arrives once; each field is bounded so one turn always
  fits. A lineage of more than 500 Sessions answers `422`
`session_digest_lineage_too_long`, and a single turn that cannot fit a page
`422` `session_digest_turn_too_large`; both are refusals, never a cut page.

Both leaves hold every Session to the dispatch scope above with the owner's
Project `view` action, and read as the calling Session's owner. A caller that is
not a bound operator sees only its own Project (or the global space), never a
Session that runs unconfined, and a Session outside that reads as not found,
the same answer as one that does not exist. A caller always reads the digest of
its own conversation, whatever its scope, as it reads its own with
`read_conversation`. A bound operator keeps the
operator's reach for a digest, as for `read_conversation`, but the list is the
caller's own Project for every caller. A Session on another Station, in a saved
Environment, or an Activity record of a paired Station's work is never listed or
summarized, and a delegated child the caller may not see is left out of a digest.
A request without a verified station-control caller is refused. A row carries
`claims` when its Session holds active [work claims](#work-claims): a row other
than the caller's own shows only claims in the caller's own scope, so a
conversation that moved to another Project does not carry its old Project's
claims there, and a Session that has ended shows none. The
[route](../../src-server/routes/orchestration/session-project-activity.ts) and
the [digest fold](../../src-server/services/orchestration/session-digest.ts) own
these rules.

### Work claims

`claim_work`, `renew_claim` and `release_claim` let an agent say what it has
taken, so other Sessions in its Project see it in `list_project_activity` and
in the Station UI's Session rows and do not duplicate it.

- A claim names a work item (`workItemRef`, such as `owner/repo#123`), paths,
  or both, with an optional one-line `note`. It is information, not a lock:
  nothing is refused because of it, and two Sessions may claim the same item.
- The claimant is the calling Session. The inputs are strict and name no
  Session, owner or Project, so an agent cannot claim for another. Only the
  claimant, or a later Session of its conversation, renews or releases a
  claim; another Session's claim id reads as not found.
- A claim expires after `ttlSeconds` (default 30 minutes, at most 4 hours)
  unless renewed, and stops showing once released or once its Session ends.
  Expiry, release and the Session's end are decided when claims are read,
  never stored as a label. Claiming an item the Session already holds renews
  that claim. A Session holds at most 10 active claims; a bound past its limit
  is refused, never cut.
- A claim belongs to the claimant's Project, or the global space, and is
  visible only there. A Session whose Project cannot be confirmed claims
  nothing. A Session dispatched for a Task stamps the Task id on its claims, so
  a Task's brief can say who is on what.

Claims live in Station's own orchestration database. They do not yet use Flow
Agents' assignment contract (kontourai/flow-agents#1436), whose claim is
exclusive and stored beside the repository; the
[store](../../src-server/services/orchestration/work-claims.ts) is the one seam
that could adopt it. See the
[routes](../../src-server/routes/orchestration/session-work-claims.ts).

## Recommended setup pattern

1. Start with one orchestrator agent.
2. Give it `station-control` plus only the MCP servers it actually needs.
3. Call `list_delegation_environments`, then `list_delegation_targets` to choose
   a ready worker with the capabilities the task needs, using a bound operator
   caller for saved-Environment discovery. Environment listing is
   secret-free, read-only, and never reconnects. It lists paired Stations
   (`kind: "peer"`) beside SSH environments; a paired Station whose public
   handshake is not `online`, or whose credential lacks
   `orchestration:operate`, is `ready: false` with an `unavailableReason`.
   Each Station may carry `machine`: `platform`, `arch`, `totalMemoryBytes` and
   `logicalCpuCount`, as that computer reported them. A missing fact is unknown.
   An SSH environment reports the first two, and only while connected. A paired
   Station's facts are read in the background, so they can first appear on the
   next listing, and an older one never has them. Browser, simulator and
   emulator availability and host load are not reported.
   Delegating to a paired Station that a fresh handshake probe finds
   recovering, unreachable, or answering as a different Station fails at once
   with that reason instead of timing out. Inspecting a selected saved SSH
   Station's targets may reconnect its verified binding, so only that second
   step remains approval-gated. Use `delegate_task` when the work needs a
   resumable task, lifecycle status, or explicit observation and interrupt
   control; reserve `send_message` for lightweight fire-and-forget
   Station-agent collaboration. Delegation discovery returns the same
   secret-free selection state as the UI.
   On coordinator startup or reconnect, call `list_delegated_tasks` to recover
   compact task handles before using `get_task`; the inventory defaults to 50
   results, caps at 100, verifies each environment and Station-user binding,
   and never returns prompts, messages, raw events, or connection details.
   Station resolves the caller from its Session records; a model-supplied user
   identity grants no authority.
   Poll `get_task_events` with its returned `nextCursor` when a coordinator
   needs incremental output. Each page is capped at 100 events and omits raw
   prompt, reasoning, tool input/result, approval payload, diagnostic, path,
   and extension fields. It retains bounded assistant text and request titles;
   those strings are not scrubbed of paths or other sensitive content the
   worker wrote.
   An agent that delegates through its own Session-bound Station Control
   connection (Claude Code, Codex, or an ACP engine) receives results from its
   local children and children sent to a saved SSH or paired Station. After
   Station verifies an eligible settlement, it attempts delivery to the
   delegating conversation. For a saved Station, the parent's Station reads
   the task through the saved Environment at bounded intervals and stops
   once it has the result or the parent Session ends.
   Unproved terminal association is held; a raw native completion alone is not
   proof of requested-work settlement. The result keeps one delivery identity
   across retries. An idle conversation gets a new turn. A running one is steered if its engine accepts mid-turn input;
   otherwise the result waits until that turn ends. The new turn or steer
   carries the same owner attribution as the `delegate_task` call: a Codex or
   ACP token is not proof of who presented it, so their results arrive
   unattributed, exactly like their own `send_to_session` messages. The
   delivered text is marked as a Station-delivered task result, not the
   person's message. It quotes the child's recorded output. Over 8,000
   characters, the end is kept, where the conclusion is, and a closing notice
   says what was omitted. Reading a finished child with `get_task` first means the same
   result is not delivered again. For a local child, an `interrupt_task` from
   the delegating conversation that stops a turn, or holds a stop for one being started,
   cancels a result that has not been delivered yet; one that stops nothing,
   such as a `turnId` that is not the running turn, cancels nothing.
   Station gives up after five failed or unconfirmed attempts, for example
   when the delegating conversation has no Agent binding to continue.
   An engine that exits mid-turn reports `exited` once, even if it never wrote
   a turn terminal. When the turn watchdog detects silence, the task reports
   `stalled` in `get_task` and `list_delegated_tasks`. Chat and Home show
   **Quiet** while the observation is active. Station sends one notice
   per observed episode and clears the status when progress resumes. Open
   tool calls and approvals suspend stall detection. The child keeps running.
   A child still queued or connecting past the
   [start deadline](../reference/config.md#delegated-child-start-deadline)
   reports `not_started` to its parent with the reason when Station knows it.
   Automatic settlement from a saved Station requires a receiver that
   provides settlement evidence. Use `get_task` for older receivers, for
   children of Station's own agent, and on hosted Stations.
   A Session started from a server-derived caller context records its exact
   initiating Session. Stop, cancel and discard cascade through verified owned
   Sessions, deepest first, using each child's own stop path. A declared
   `metadata.backgroundBoundary: true` at start makes that subtree independent.
   A name or conversation-only lineage remains a claim and grants no cascade
   authority. See [owned delegation](../architecture/module-map.md#sessionlifecyclemodule).

   A parent Session's aggregate lifecycle stays running while owned work or
   stop obligations remain live; `ownedWork.ownLifecycleState` retains its own
   fold. Another live process picks up its pending child stop through existing
   reconciliation and the runtime health tick even with parking disabled and no
   further turns. A terminal child is settled only without a held binding, newer
   admission, or unresolved prepared/invoking/indeterminate boundary.
   Unknown child custody stays pending for inspection but does not prevent the
   parent stopping itself. `ownedWork.state` and `pendingStops` distinguish
   stopping locally, waiting on a peer, and unknown cleanup from running work.
   Session and Inbox status lines show **Stopping**, **Waiting on another
   Station process**, or **Unknown** through the shared status ladder.
   Unknown custody explains why Station cannot assign the stop. In Session
   detail, **Release and remove** can remove the parent's unknown cleanup after
   explicit confirmation that child processes may still be running and will no
   longer be tracked by this Session. The record and its cleanup controls scroll
   together above the composer. After release succeeds, the Chat dock closes the
   removed record and refreshes the session lists. Child history stays available; this action
   never claims that the child stopped. Known owners and changed custody refuse
   release. Unknown probing backs off for 30 seconds, with at most 64 entries
   checked per maintenance pass; an explicit command requests a fresh check.
   Reopening resumes recorded obligations, and
   repeated delivery is harmless at the adapter. New result request IDs derive
   from the child execution Session and its terminal event. Historical stored
   delivery IDs remain stable across upgrade and retry.
4. Keep child sessions isolated with delegation limits.
5. Refine successful skills instead of baking everything into one giant system prompt.

The orchestrator should stay focused on coordination. Child agents should own narrow tasks.
When the orchestrator calls `delegate_task`, Station authoritatively binds the
active conversation as `parentTaskId`; do not ask the model to invent or copy
its own task identifier.

## Wake an agent later

### Check back in this chat

Any verified caller, whatever its engine or credential, can schedule one
follow-up turn into its own conversation:

```json
{ "minutes": 20, "note": "Check whether CI on the release branch passed." }
```

`schedule_wake_up` sends the agent one turn after `minutes`, in the same
conversation. The turn's text is Station's own: it says the check-back is
due and that the message is from Station, not the person, then quotes the
agent's note. The transcript shows that turn as Station's ("Scheduled
check-back"), not as a message the person wrote, from the turn's Station
origin and its wake-up send key. The conversation is the verified
caller's own: the request never names it. A body that names another
conversation, or a `cancel_wake_up` of another conversation's check-back, is
refused at the server guard with `station_control_out_of_scope` and reason
`other-conversation`.

The turn is sent as the conversation's next follow-up through its durable
inbox, so:

- if a turn is running when it is due, it waits for that turn to end;
- it runs with the conversation's existing permissions: the inbox applies the
  live continuation's permission rule and never stores a full-access grant;
- it is sent as the same sender the caller's own dispatch would carry
  (`verified-bound` only for a bound caller, otherwise `unattributed-agent`),
  never a stronger one.

Bounds, each refused rather than adjusted:

| Bound | Value | Refusal code |
| --- | --- | --- |
| Soonest | 1 minute ahead | `wake_up_too_soon` |
| Latest | 24 hours ahead | `wake_up_too_far` |
| Waiting at once, per conversation | 3 | `wake_up_limit_reached` |
| Created per hour, per conversation, canceled ones included | 20 | `wake_up_rate_limited` |
| Note length | 1000 characters | `wake_up_note_too_long` |

The 24-hour horizon keeps a check-back about the work in hand; work that
should repeat or run later is a scheduled job. The one-minute floor and the
cap keep an agent that reschedules itself each time it wakes from running
turns back to back, and the hourly limit keeps it from scheduling and
canceling in a loop. Settled check-backs older than an hour are pruned.

A caller that is not bound, in a Session that runs unconfined (`host`), is
not refused: the check-back is recorded `needs_approval` and the result says
so. The person sees a card above the composer ("Approve check-back by 4:12 PM",
with the agent's whole note) and approves or declines it with one click. If they
try to approve it after the deadline, Station tells them the time has passed. The
chat's Automations section lists it as "Needs your approval". Only a person may
answer it, under the same gate as a job proposal: a request that may be an
agent's is refused, and one from a person who may not send to the
conversation reads as not found. One not approved before it is due is never
sent (`not_approved`). Every other scope refusal stands, as for a send.

When a check-back comes due, Station decides the scope rule again for the
caller that scheduled it, against the conversation as it is then. A
conversation that has started running unconfined since, or one the caller
may no longer reach, gets nothing (`not_permitted`); a person's approval
answers only the unconfined case it was given for.

Check-backs are stored durably. A restart re-arms every waiting one and sends
any that came due while Station was down, unless it is more than a day late.
`list_wake_ups` lists the conversation's waiting check-backs and
`cancel_wake_up` cancels one by id. The person sees each one above the
composer ("Checking back at 4:12 PM", with Cancel) and in the chat's
Automations section, beside the automations that run in the chat.

Check-backs need the conversation inbox, so a hosted Station answers
`wake_up_unavailable`.

### Ask the person for a scheduled job

`add_job` needs a bound caller acting for the operator. Any other caller can
propose the job instead:

```json
{
  "displayName": "Daily digest",
  "schedule": { "kind": "cron", "expr": "0 9 * * *", "timezone": "Europe/Berlin" },
  "prompt": "Summarize yesterday's activity.",
  "agent": "writer",
  "rationale": "You asked for a daily digest."
}
```

`propose_job` takes a `name` or `displayName`, a `schedule` (cron, every, or
at), a `prompt`, and an optional `agent`. When only `displayName` is supplied,
the scheduler chooses an available slug on approval. A job that trusts every
tool is never proposable (`station_control_person_only`). Station records the
proposing chat as the job's `target`. Each approved run is a turn in that chat,
on its own engine. With `projectId` (a Project's id), each run starts a new Task
in the Project. That needs the chat to be able to start work there
(`job_proposal_project_out_of_scope`) and the `project-schedules` Feature
Preview to be on (`job_proposal_project_unavailable`).
The agent learns only the proposal's id and `open`. A conversation holds at
most 3 open proposals (`job_proposal_limit_reached`).

The card in chat shows the display name, the schedule and its time zone, where
the job runs, the instructions, and the reason when supplied. **Create
automation** submits the exact proposed job under the person's own credential.
**Edit first** opens the form. An unchanged submission approves the proposal.
**Create edited copy** needs the same destination permission as any ordinary
create and leaves the proposal open. **Not now** records it as declined.

Station claims the proposal before scheduling the job. A decline that races a
claimed approval leaves the claim in place. With the built-in scheduler, the
person can check a lost reply using the same approval key and body. The stored
receipt identifies that proposal and its job, and Station checks access to the
proposing chat and destination again. A request that may be an agent's cannot
approve (`person-approval-required`). A proposal's `agent` must be in the
chat's own scope (`job_proposal_agent_out_of_scope`). A conversation may create
at most 10 proposals an hour (`job_proposal_rate_limited`). A hosted Station
without a scheduler refuses proposals (`job_proposal_unavailable`).

The refusal an agent gets from `add_job` names both tools.

### Propose an automation

An agent cannot create an Automation source or rule. It can ask for one
([decision](../decisions/agent-proposed-automations.md)):

- `propose_automation_source` proposes a `github-poll` or `github-webhook`
  source. Supply a `name`, a `repository` (`owner/repo`) and optional
  `grants`. Only polling sources accept `pollIntervalMs`. Each grant names
  a Project id, an Agent slug and the allowed actions. The operator
  [configures signed deliveries](inbound-webhooks.md) after confirmation.
- `propose_automation_rule` proposes a rule on an existing `sourceId`, or on
  the `sourceProposalId` of a source this chat proposed. Supply a `name`,
  a `match`, an `action` and a `rateLimit`. Both `dispatch-task` and
  `post-to-thread` need a Project id, Agent slug, instructions and budget.
  A thread proposal must target this chat with `threadId`. Its optional
  `closeMessage` accompanies recovery when the episode closes.

With signed deliveries and GitHub automation Tasks enabled, a verified
Session can call `watch_pull_request` or `watch_workflow_run` for its own
conversation. End the turn after registration. Station reads GitHub with its
owner's sign-in, so only a chat that acts for the owner can wait, and not in a
turn sent from a device with limited access. See the
[delivery and restart limits](../design/automations.md#observe-only-github-preview).

Set `match.type` to `github.workflow_run.completed` for completed workflow
runs. Only these rules accept an `episode`. With a `github-poll` source and
[the new item preview](../design/automations.md#new-issues-and-pull-requests),
you can also propose `github.issue.opened` or `github.pull_request.opened`.
Include `issue.author_association` or `pull_request.author_association`,
respectively, in `match.where`. Station checks the preview again when the
person confirms. The card names the event separately from your conditions.

Station answers with the proposal's id and the description the person will
see. The person confirms or declines it on a card in this chat; nothing is
created before they confirm. A confirmed source starts disabled and a
confirmed rule starts observing, unless the person turns it on in the same
step. A rule on a proposed source can be confirmed only after that source.
`list_automation_proposals` shows what became of each proposal, including a
confirmed source's id.

A proposal is refused (`automation_proposal_exceeds_authority`) when it would
grant more than this chat could do itself:

- a Project or Agent outside the chat's dispatch scope;
- an action outside `dispatch-task` and `post-to-thread`, or a different chat as the target;
- `post-to-thread` in a chat that is not the Station owner's own;
- `approvalMode: "auto"`;
- `fullAccessGrant`, a credential, a secret, `enabled` or `mode`.

Only a turn a person typed into Station's composer can propose
(`automation_proposal_unattended`). A turn started by anything else cannot:
an automation, a delegated child's result in the person's chat, a peer
Station, the CLI, an MCP prompt, a Task dispatch or a check-back. Station
infers which turn made the call from the Session's state. A known race lets
a concurrent steer clear a delegated continuation's pending reservation, so
an agent continuation can still create a proposal card. The person's
confirmation is required either way and is the authority boundary. An
invocationless legacy turn start can also leave the Session refusing
proposals until it exits. A turn-bound credential will fix both
([#4882](https://github.com/kontourai/station/issues/4882)). If this chat has read content written by
others (#3483), when it proposes or at any time before the person answers,
the card tells the person so. The card shows Station's own description, and
apart from it, under "Written by the agent", the name, conditions, reason
and complete instructions you gave. When the person confirms, Station checks
again that this chat could still start work for each Agent named, and that
each Agent is unchanged. A chat may have 3 proposals
waiting and make 10 an hour.

### Scheduled jobs

An agent acting for the operator on a bound credential can create a job
directly with `add_job`, naming it with a slug `name`, a readable
`displayName`, or both (with only `displayName`, Station picks an unused slug
and returns it as `name`). Its `target` may name only the agent's own
conversation (`{"kind": "conversation", "conversationId": "<own>"}`), so each
run is a turn in this chat; any other conversation is refused
`other-conversation`, and a targeted job takes no `retryCount`. `update_job`,
`run_job`, `enable_job`, `disable_job` and `delete_job` on a job that already
runs in a conversation are likewise refused unless that conversation is this
agent's own (`automation_target_out_of_scope`), whatever the request body
names, and no edit changes the creator a job runs as. Only the Station owner's
automations run: for anybody else, creating, changing or starting one is refused
`automation_owner_only`. Use a cron schedule for calendar recurrence, `every`
for a fixed interval, or `at` for one future instant:

```json
{
  "name": "check-deployment",
  "schedule": {
    "kind": "at",
    "timeMs": 1800000000000,
    "deleteAfterRun": true
  },
  "agent": "station",
  "prompt": "Inspect the deployment and report only new failures."
}
```

A proposed job targets the proposing conversation, where each scheduled run
is a new framed turn using the stored prompt. A job without a conversation
target uses the Station engine and writes an output file. Creating the job
does not grant unattended tool authority. A per-job standing grant
must target the server-issued scheduled-job principal, and a delete/recreate
gets a new identity. An agent-wide opt-in is the agent's
`tools.unattendedAutoApprove` list ([Unattended runs](agent-configuration.md#unattended-runs));
`tools.autoApprove` patterns such as `station-control_*` cover attended chat.
Use `get_job_logs` or the Runs surface to observe runs in your conversation.
Runs recorded before target provenance was added are available to the creator
who can read the current target, or to the local operator for a creatorless,
untargeted job. Agents cannot read those older runs.

### After a usage limit

A conversation stopped by a Claude Code or Codex usage limit with a known
reset time shows, in its banner, a choice for that stop alone: **Resume at
<reset>** or **Don't resume**. The choice decides that stop instead of the
**Resume after usage limits** setting, and survives a restart. Resume at
<reset> also snoozes the chat in the inbox until the reset. Every check the
automatic resume runs before it sends still applies.

A Codex conversation whose connection has another enrolled credential profile
also offers **Continue on <label>**, which continues the stopped turn on that
account now; see
[the connections guide](connections.md#continue-a-usage-limited-conversation-on-another-account).
Claude Code offers no other account.

OpenCode and other ACP engines do not get an automatic resume. An OpenCode
plan-quota error can report a reset only as display text with no time zone
(`provider-plan-quota.ts`), which Station shows but does not parse into a
time, and the ACP adapter declares no same-session recovery.

No budget limit offers this choice either: none that stops a conversation
turn has a reset time Station knows. A Codex workspace credit limit does not
lift at a window reset; a Dispatch routing budget is per run; an external
monitor's budget holds until it is restarted.

## Delegate from chat

Open a project chat and choose **Delegate** in its task-context bar. Station
loads the Project's execution default before discovering workers. **Change
routing** lets you choose an Agent, a Station and a model override. A configured
remote stays selected while its inventory loads or its connection fails; Station
does not replace it with **This Station**. A paired Station whose stored
credential lacks `orchestration:operate` is listed as unable to start work and
cannot be chosen. If the Project defaults cannot be
loaded, retry that read or make an explicit Station choice.

Remote environments are re-verified and connected to load their available Agents
before launch. Discovery for a different environment cannot supply the selected
worker list. A failed remote discovery keeps the task draft and offers retry;
choosing **This Station** explicitly permits a local launch. An explicit choice
survives later Project-default and inventory updates. Project settings likewise
retain the selected remote while their saved-environment list loads.

A chat linked to a Project has additional placement rules. A paired Station
requires that Project's prepared portable identity and an execution resource;
the receiver verifies its current offer when the task is submitted. This UI
refuses a linked Project on an SSH target and keeps the draft. SSH delegation
without a linked Project is a separate supported path; selecting a remote
computer does not authorize substituting a same-named Project there. See
[machine relationships](machine-relationships.md).

Delegation uses the persisted orchestration task contract. Its result can be
observed, interrupted and resumed through the owning execution environment.

Because **Delegate** is opened from a chat's task context, the sheet identifies
the new task as a **Child worker of** that chat and sends its session ID as the
parent linkage. The result is the same resumable task exposed by
`delegate_task`, not a separate UI-only job. Use **Open task** in the confirmation
to return to a local Session or the sender’s record of a peer task. With
**Paired Station chats** off, peer results are read-only. If the remote
connection returns no sender record, follow the task on the receiving Station.

## Orchestration instructions

New Sessions with Station Control can receive built-in guidance on delegating,
waiting on Sessions, and using Browser and Device tools. Station composes it
from the tools offered to that Session. For delegation it says to split only
independent work, name the proof each child returns, choose a Station that has
the OS the work needs, and prefer another model family for a review;
the last two appear only with the tools that list Stations and ready models.
Your explicit instructions take
precedence over Station's guidance. Engine policy, tool access, and approvals
still apply.

To turn off the guidance, open the Agent editor's **Tools** tab and switch off
**Station's instructions**. Station reads this setting
when it starts an engine, including during recovery. It defaults to on. In
`agent.json` or a CLI Agent update, set
`tools.stationInstructions` to `false`. In Station Control, pass
`stationInstructions: false` to `create_agent` or `update_agent`.

Open the first reply's turn details, then **Added context**, to see **Station
instructions**. The record shows which sections Station prepared, the size in
UTF-8 bytes, a digest, the version, the delivery channel, and whether delivery
was confirmed. Expand **View instruction text** for the complete guidance.
An Agent with the switch off shows **Off for this Agent**. Guidance adds a
few thousand characters to the first message or to Claude's system prompt.

Delivery depends on the engine:

- Claude with an authored Agent prompt: appended after that prompt, as
  `stationInstructions` on the resolved definition, with receipt channel
  `system-prompt-append`. An Agent with no authored prompt is not given an
  append, because that would switch Claude to its preset prompt; it uses the
  first-turn channel instead.
- Muse and the GitHub Copilot SDK engine receive the guidance on the first
  message, and only for a chat whose [default Station tools](#station-tools-in-your-own-chats)
  were delivered. OpenCode receives the guidance on its first
  message, as an ACP engine does.
- Codex and ACP: prepended to the Session's first message (receipt channel
  `first-turn`), after the Agent prompt. Codex has no `additionalContext` channel
  here; the existing first-message path is used.
- Station sends the guidance once per native transcript. If ACP recovery
  replaces the transcript with a fresh native session, Station prepares the
  guidance using the current Agent setting and sends it on the next turn.
  Delivery depends on the replacement engine receiving `station-control`.
- Codex gets device guidance only while the `codex-bound-browser-device-tools`
  preview is on and the bound channel offers `device_open`. With that preview
  on, a Codex Session whose Station Control is not coordinator-derived is told
  the `bound` catalog its bound channel carries; otherwise the
  `delegated-custody` subset.
- Claude is told to load the tools it names with ToolSearch only when the
  Agent's `tools.mcpLoading` is `on-demand`, which is when Station turns
  Claude's tool search on. Under the harness default, Claude Code decides.
- The tool-families line appears only for a new Codex Session admitted to tool
  families: the `codex-tool-families` preview is on, Codex is 0.167.0 or later,
  and its Station Control is on the header-token path. Claude, ACP engines and
  Codex's bound catalog are served without family loading (see
  [Admit Codex to tool families](agent-efficiency.md#admit-codex-to-tool-families)).

The delivery check reads the event log, so a delivery report that has not yet been stored, or a recovery done by
another caller, can leave the first turn deciding from the earlier report.
Switching the bound-tools preview off between Session setup and engine start
can likewise leave device guidance for tools the engine never received. In each
case the effect is guidance that names a tool which then refuses, or guidance
that is missing; access is never widened.

The [receipt contract](../reference/contracts.md#station-orchestration-instructions-receipt)
describes the recorded evidence. Old saved choices for the retired preview
are ignored. Existing first-turn records retain the text they captured.

## Example agent

Use this as an attended Station-engine Agent after configuring a usable Model
connection and default model in [Customize › Providers](connections.md). No engine binding
is declared, so it uses Station's engine. The example declares delegation in
`tools.available`. Whether a Session can delegate depends on the caller's
authority, recorded depth, and inherited tool policy. Only the four listed
reads are auto-approved. Mutations and delegation still require approval.
Start with an existing writable skill and a ready worker.

Use the example `agent.json` as a starting point:

```json
{
  "name": "Workspace Bootstrapper",
  "prompt": "Inspect the current project's Station metadata, suggest useful workflow improvements, refine an existing writable skill when asked, and delegate narrow tasks to ready specialist agents. Explain missing tools or approvals. Prefer small reversible changes.",
  "tools": {
    "mcpServers": ["station-control"],
    "available": [
      "station-control_list_agents",
      "station-control_list_projects",
      "station-control_get_project",
      "station-control_list_skills",
      "station-control_update_skill",
      "station-control_track_skill_run",
      "station-control_send_message",
      "station-control_list_delegation_environments",
      "station-control_list_delegation_targets",
      "station-control_list_delegated_tasks",
      "station-control_delegate_task",
      "station-control_get_task",
      "station-control_get_task_events",
      "station-control_continue_task",
      "station-control_respond_to_task_request",
      "station-control_interrupt_task"
    ],
    "autoApprove": [
      "station-control_list_agents",
      "station-control_list_projects",
      "station-control_get_project",
      "station-control_list_skills"
    ]
  }
}
```

This example needs no `delegation` block: the runtime derives the default
child policy described below. An Agent can tighten it with `delegation`
(`denyApprovals`, `maxDepth` 1, `blockedTools`; see the
[config reference](../reference/config.md#delegation)). Any other key there is
refused by [`schemas/agent.schema.json`](../../schemas/agent.schema.json), so a
spec that carries one fails to load: the Agent is unusable, not only unable to
delegate.

## Delegation rules

Keep long exact values (commit SHAs, ids and hashes) in files the worker can
read, or in the corresponding structured fields. A model can mistype an opaque
string when retyping prompt prose. When the value must appear in a prompt or
result, copy it from the file or command output such as `git rev-parse HEAD`,
and echo it back for the caller to compare.

For a new task on the current Station, the CLI offers repeatable
`station delegate --attach=<path>`; `--file` supplies prompt text only.
See [the delegate reference](../reference/cli.md#delegate) for workspace
placement, limits and unsupported targets. An agent using `delegate_task`
needs an independently authorized way to make the file available to the worker;
this example's management tools do not grant filesystem access.

Station records a child's lineage and derives its depth and tool policy at
delegation. Policy delivery also depends on the selected engine: the
Station-engine example below uses Station's pre-tool checks. For other engines,
consult the [tool-policy delivery contract](../conformance/tool-policy-delivery.md)
and current capabilities before relying on the same restrictions. A recorded
delegation context alone is not proof of external tool enforcement or a
filesystem sandbox.

### Where a child's lineage comes from

A child's delegation context (its depth, parent, root, and tool limits) is
derived by Station from the delegating session's own records:
its Agent, its conversation, and the context that session was started with
([`request-delegation.ts`](../../src-server/runtime/agents/request-delegation.ts)).
`tools/list` does not offer the `_delegation` argument, and a value a model
writes into `delegate_task` or `send_message` anyway is ignored. A session already at the depth limit is refused
before any child starts, on every engine.

A child can use `delegate_task` to start a tracked child in the same
Project on this Station when its recorded depth and inherited tool policy
allow it. Station derives the parent and root from the calling Session.
`send_message` remains blocked for delegated children. See [tool-policy
delivery](../conformance/tool-policy-delivery.md).

The default policy is `maxDepth` 2 and the built-in
denials in `BUILTIN_DELEGATION_DENIALS`
([`agent.ts`](../../packages/contracts/src/agent.ts)): `send_message`,
`run_job`, and every `add_*`, `create_*`, `update_*`,
`delete_*`, `remove_*`, `connect_*` and `disconnect_*` station-control tool.
The delegating Agent's own `delegation` setting can tighten it: `maxDepth` 1,
extra `blockedTools`, or `denyApprovals`
([config reference](../reference/config.md#delegation)).

**Behaviour change.** Before this, `POST /api/orchestration/delegations`
dropped any context, so every `delegate_task` child started as an unrestricted
root, including children of Station's own engine and of the default Agents
(`station`, `claude`, `codex`). A `send_message` child on another engine
carried whatever context the model wrote, or none. Every such child now gets
lineage and the default policy. Where Station's pre-tool policy is delivered
(and, for dispatching or messaging further, at the server routes as described
above), the built-in denials prevent a delegated child from:

- calling the matching create, update, delete, add, or remove station-control tools;
- starting a scheduled job with `run_job` or messaging further;
- asking a person for tool approval when the delegating Agent sets
  `delegation.denyApprovals` (the Agent editor's **Delegated tasks can ask for
  approval** toggle, turned off; see [Agent configuration](agent-configuration.md#delegated-tasks)).
  A call already allowed by the applicable policy can still run; otherwise it
  is refused. Without it (the default since 2026-11-28), a delegated child's
  approval request reaches a person the way its parent's does: it is a pending
  request in the Inbox and in the child's Session, on Station's own engine
  too.

Give such work to a top-level conversation instead of a delegated child.

### Which requests can name a context

- A station-control tool call with a verified per-session credential gets
  the derived context. That includes Station's own engine, which calls
  station-control in-process as its session, as in-process Claude does.
- Any other internal request that is neither verified nor attested starts a
  root. A station-control request with no verified caller is refused before
  it reaches the route (`station_control_caller_required`).
- A request from outside this Station's process, such as a peer Station, an
  operator credential, or a paired device, may send a `delegation` body on
  `POST /api/orchestration/delegations`, as on `/chat/delegated`. Its context
  is stored as sent. Such a claim can only restrict the session (a depth, tool
  denials, `denyApprovals`) or label it (parent and root ids). A claimed
  `maxDepth` does not raise the depth limit of that session's own children,
  and no server or UI code routes on the parent or root ids.

The dispatch route records which of these produced the stamped context, in
the reserved start metadata key `stationDelegationProvenance`
(`caller-derived`, `runtime-attested` or `direct-claim`); a request can't set
it. The [conversation usage tree](../reference/session-api.md#conversation-usage-tree-get-conversationsconversationidusage-tree)
reads it: a session you can't read makes your total partial only when its
link to your conversation was derived or attested, never for a claim.

### Forwarding to a saved Environment

To require a Git commit on a paired Station, use the
[prepared request](delegation-attempt-claims.md#recover-a-paired-delegation-after-restart)
with **Remote delegation recovery** enabled. A verified operator session can
name one offered repository and a full commit in `preparedProject`. After
a lost reply, check **Remote delegations** before starting different work.

When `delegate_task` or `send_message` targets another Station, this Station
requires a bound operator caller, derives the child's context, and forwards it
without an attestation. The tool itself never contacts the other Station or
holds its credential: it names the saved Environment to this Station's own
route, and the route forwards the call after its scope check.
The receiving Station stores it as the sending Station's assertion. There is
one known gap: a receiver older than this change strips the unknown
`delegation` field from `POST /api/orchestration/delegations`. On that
receiver the child starts as a root, which is the same as the behaviour before
this change. A `send_message` forward to such a receiver still carries its
context. A station-control request with no verified caller and no runtime
attestation is refused before dispatch; it has no supported forwarding path.

## Skill refinement loop

1. Identify a repeated task and choose an existing writable skill.
2. Request an edit through `update_skill`. Creating a new skill instead uses
   `POST /api/skills/local`; there is no `create_skill` tool in this example's
   management surface.
3. Station's engine adds Agent/conversation source context to `update_skill`
   when it is absent, and the trusted internal route records it as
   `updatedFrom`. This is not a universal, independently verified authorship
   guarantee for arbitrary API callers or external engines.
4. Call `track_skill_run` explicitly to count use. The existence of this tool
   does not mean every skill invocation automatically increments the counter.
5. `record_skill_outcome` can record an explicit success/failure assessment if
   separately exposed to the Agent; it is not in the example's allowlist.

These records support iteration on a workflow. They do not train the model or
independently establish the quality of its work. The
[skill tools](../../src-server/tools/station-control-catalog-tools.ts) and
[routes](../../src-server/routes/agents/skills.ts) own these operations.

## Approval model

Approval-bound tools still respect the human-in-the-loop path.

- canonical Session requests appear in the Inbox and their owning Session;
  the legacy per-Agent chat route has its own SSE approval flow
- an optional guardian review layer can allow, deny, or defer risky tool calls before they reach the human path
- a delegated child's requests go to the same Inbox unless the delegating
  Agent sets `delegation.denyApprovals`; the denial's delivery follows the
  selected engine's policy contract

See the [Agent approval guide](agent-configuration.md#tool-approval-flow) for ordering and
the distinction between attended and unattended runs.

## Recommended first demo

Use the example bundle to demonstrate this flow:

1. Configure the model and prepare a writable “review this repo” skill.
2. Ask the bootstrap Agent to inspect the Project metadata and propose a skill edit.
3. Review its tool approval before accepting the edit.
4. Choose a ready worker with the tools the task needs and approve a focused
   delegation. Follow its task handle in the UI; do not assume the worker has
   repository access just because the coordinator can see Project metadata.
