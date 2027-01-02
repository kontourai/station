# Station shipped documentation

This is the canonical prose served by the credential-free Station Docs MCP.
The build compiles these topics and the architecture module sections into static
content. The interactive learning library reads the same Markdown. This manual
describes the product, not a particular Station's live state. Topic metadata and
stable IDs are maintained in [the topic catalog](../learn/mcp-topics.json).

Update the owning implementation and tests when revising a claim. Run
`npm run docs:mcp:generate` after editing, then `npm run docs:mcp:check` to check
that the shipped content matches its sources. See [Learn Station](../learn/README.md)
for navigation and [the audit ledger](../plans/documentation-code-audit.md) for
remaining semantic review.

## What Station is

Station is an agent workspace for directing work, following execution, and
inspecting its results and available evidence.

An Agent's completion message is not proof that the requested outcome was
achieved. A chat or Task cannot be started with a Flow yet: Flow runs are started
in a Project's folder, with the Station CLI or another tool. For such a run,
inspect the actual gate verdicts, evidence, exceptions, and unresolved checks.
Report unverified claims plainly.

Station is local-first and does not require a cloud account for local operation. The Station-owned root defaults to `~/.station`; `STATION_HOME` selects one runtime home, such as `~/.station/instances/stable`. Persistence includes files and databases. Use the documented archive and recovery operations when moving a home; a directory copy is not automatically a consistent backup.

The core owns durable product responsibilities including Projects, Tasks, Sessions, authorization, execution, and evidence projection. Plugins extend the product through published contracts and admitted capabilities. The architecture learning tree explains these responsibilities and their interfaces; plugins do not acquire unrestricted access to core internals.

## These docs, and what they cannot do

`station-docs` serves this manual and the architecture topics as a static
Corpus docs bundle compiled into Station. Its tools list topics, retrieve a
topic, and run a ranked search: ask in plain words, and matching uses word
stems and synonyms, best match first. It matches words, not meaning, so a
question in words the docs never use can miss. The tools do not read user
files, make network calls, or require a credential at request time.

The returned version and documentation digest identify shipped content, not
live state. These tools cannot tell you which Agents exist, what is running,
what a job did, what a setting contains, or what is in a Project. Answer those
questions from an authorized live read, or state that only general
documentation is available.

`station-knowledge` is the separate data server for reading and capturing
Knowledge records. It requires caller authority; see [Knowledge agent tools](../guides/knowledge.md#agent-tools).

`station-control` is the separate built-in server for Station operations, such
as creating Agents, running jobs, changing settings, and validating a local
plugin folder. Installing a plugin through Station's agent tools is refused: a person approves its preview in Apps › Library or with `station plugin install <source>` (see the `plugin-authoring` topic).
Control calls need an instance credential and remain subject to caller
identity, Session ownership, authorization, and approval policy. Delivering a
tool server does not grant full access or operator authority.

Station Docs needs no credential, but it still needs a supported tool-server
delivery path and the genuine shipped server. For example, the Muse adapter
delivers only a chat's default Station Control tools, and no other tool server. An engine with docs and no `station-control` can explain Station operations
but cannot perform them through the docs tools. The [connection guide](../guides/connections.md) and
[Session API](session-api.md) describe engine capabilities and delivery limits.
Say which capabilities are actually available; do not imply an operation ran
because its documentation was retrieved.

On supported macOS hosts, the built-in Station Agent on Claude advertises its
shipped documentation tools when the session starts and launches the docs
helper on the first call. The host verifies the helper against its own build
and uses the same verified bytes for later launches. Search runs in that
helper process. The helper exits after idle time or when the Session stops.
Sessions with authored or restricted tool configuration, and installations
that cannot verify the helper at initial resolution, use the existing stdio
delivery path.

## Projects

A Project is Station's unit of working context and durable work identity. It can organize Tasks, layouts, Agents, knowledge, and settings, with explicit resources and machine-local workspace bindings where needed. An organizational Project need not have a checkout; a Task or Session that requires files must resolve an authorized available workspace instead of inferring one from a similar name.

Walkthroughs turn a local video into a versioned transcript and selected frames.
Use `station walkthrough import <file> --project <slug>`, then list/show, or
`list_walkthroughs` and `get_walkthrough` on station-control. Reads need Project
view authority; imports need drive. MCP returns images in pages of at most four.
Missing media tools or speech models refuse the import and list the consented
downloads. Walkthroughs is a default-off Feature Preview: enable it in
Settings → Advanced → Feature previews, then consent with
`station media-tools download --yes`. CLI and MCP calls preserve the typed
`feature_preview_disabled` refusal while off. MCP tools remain advertised and
recheck through the live server routes at call time. The personal-host runtime
shares one downloader and recognizer; hosted and published behavior remain unverified. See [Walkthrough imports](../guides/walkthroughs.md).

The sensitive `browser_record_to_task` tool can also save a silent Browser clip
to the bound lead Session's Task. With Walkthroughs and Task review previews on,
open it under Review's Screens. Cancelling the call, closing the Browser, or
stopping Station cancels an in-progress recording and removes its staging.
This path uses Task-scoped reads, separate from Project imports; see
[Task clips](../guides/walkthroughs.md#record-a-task-clip).

Projects scope Agent selection. A Project can filter global Agents, and an
Agent may name an owning Project. Project-owned Agents are excluded from global
selection. A missing owner can be surfaced as an orphan finding instead of
deleting the Agent; if the Project inventory could not be read, the catalog
omits that finding rather than treating an unknown inventory as empty.

A Project opens on its Overview. Files is built in too, and named views such as Tasks sit beside them. A view comes from Station or from an installed app; its stored record is called a layout. Order and hide views under **Project settings → Views**.

Open a Project's **Room** for shared discussion, notes, presence and explicit Agent requests. It is separate from a Task's **Chat** tab and private Agent chats. Reading, discussion, note editing and execution require their respective current Project permissions and transport grants; Agent execution also needs host execution permission.

**Recap Project** prepares a prompt to review in the Room. Choose an Agent and
explicitly **Ask in room** to request a cited recap with freshness and coverage
limits. Preparing it does not execute work or replace an existing draft.

Open the Project’s **Files** tab. Under **Folder and repositories**, check the
project folder, manage repositories and connections, review learning, and
inspect any enabled S3 prefixes. Use **Knowledge libraries** to create,
register or attach a library and import documents. Use **Knowledge** for document
categories and project rules.

Repositories appear as provider and owner/repository links. Used for new chats names the selected repository; checkout details name the owning Station beside local paths. Source and Station access can show bounded operator-only GitHub CLI observations with the Repository sign-in details preview enabled. CLI sign-in and scopes do not prove repository permissions. Source registration does not grant execution or expose connector credentials. Project Knowledge registrations bind to the durable Project ID; an older unbound registration needs explicit operator attachment. Experimental S3 sources remain disabled by default pending AWS acceptance. See the [Knowledge guide](../guides/knowledge.md) and [Project membership](../design/project-membership.md).

Project resource resolution and a Task's captured workspace are different
records. The Task topic below describes the latter. See the
[system overview](../architecture.md) for their owners.

## Agents and engines

An Agent is the actor selected to do work. Its engine binding determines what
executes it and which authored capabilities Station can deliver.

Station's engine runs an Agent against a provider and supplies its
configured prompt, skills, tools, commands, and model within the runtime's
supported capabilities and policy.

An external engine — Claude Code, Codex, or a custom CLI engine such as OpenCode or Kiro — runs its own loop. There, the engine owns behavior and tools, and Station owns only the abstractions it can set for that engine (model, effort, thinking) plus whatever capabilities that engine has a channel to receive.

Engines use different transports, including native SDKs, headless processes,
and the Agent Client Protocol. The user-facing identity is the engine's name.
The runtime-owned Station Agent is a role, not a synonym for Station's engine;
its selected execution engine determines the available delivery mechanisms.
People see it as **Station Assistant** (#4388); its id stays `station`.

On Linux with workload enforcement enabled, engines and their commands share
a hard memory ceiling. Station makes idle engines more likely to be selected
for an out-of-memory kill. It can also park a Session with an oversized idle
engine and start a fresh engine when the Session resumes. See
[Linux service workload budgets](../guides/development.md#linux-service-workload-budgets).

Each engine has a capability matrix for system prompts, tool servers, skills,
commands, and model selection. Requested authored content without a supported
delivery channel is reported as undelivered on the ordinary saved-binding path;
an absent request is not a failed delivery. Explicit `askBeforeUse` tool rules
are an exception: unsupported engines refuse the saved Agent as well. Station composes its own guidance from the Station tools the Session is offered.
It appends to the system prompt on Claude with an authored prompt or rides the
first message on supported engines. The first turn shows the guidance and
delivery status. An Agent can opt out with `tools.stationInstructions: false`.
Explicit user instructions take precedence over this guidance. An explicit conversation engine
override must preserve required profile delivery and refuses unsupported or
undelivered content instead of starting a reduced profile. See
[execution overrides](session-api.md#preserve-an-agent-profile-with-an-execution-override).

Use the [Agent guide](../guides/agent-configuration.md) and [Session API](session-api.md) for
current setup, capability, turn, idle, terminal, and recovery behavior. A matrix
entry describes a supported mechanism; it is not proof that a live engine
accepted a particular request.

## Connections

Customize separates Providers and Engines. Choose the service or engine you recognize, then a model within it.

A provider is what agents run on, in two groups. A subscription is a sign-in an engine owns (Claude Code, Codex or Muse Code); Station reads what is left on each account and never adds accounts together. A key or local model is something Station keeps: an LLM endpoint such as a local Ollama, an OpenAI-compatible service, a gateway, or a cloud model service. It powers Station's own engine, which drives the inference loop itself.

An engine connection is how Station reaches an external engine that runs its
own loop. Station requests model and mode options supported by that engine and
projects its reported events; it must not promise that every engine accepts
the same model, effort, or thinking controls.

Station's engine drives a provider directly. External engines run
their own loops and may expose their own model catalogs. Their usable choices
come from the engine's capabilities and inventory, not the provider
list.

A configured, reachable local model is one credential-free option. Discovery, configuration, and readiness are different facts; open **Customize → Providers** or **Customize → Engines** to see what was checked before assuming a detected service is ready for a chat.

Startup adopts Claude Code, Codex and Muse with their default Agents when it
finds both the command and a local sign-in. With the `copilot-sdk-engine`
Feature Preview on, startup also registers GitHub Copilot (SDK) when
`copilot` is on `PATH`. That preview checks sign-in after registration.
Removing an engine stops automatic adoption. Check chat readiness in
[Getting started](../user/getting-started.md) or [Connections](../guides/connections.md).

## The built-in assistant, and what it needs

Station ships the reserved, non-deletable `station` Agent for operating the
workspace through Station Control. Its engine binding, model readiness, tool
delivery, and caller authority still determine which operations can proceed.

Its task guidance asks it to discover suitable installed skills and available
tools when useful, within the capabilities already supplied to it. Read-only
Station Control catalogs support that discovery where the engine can receive
them. This guidance installs nothing, enables nothing and grants no new access;
ordinary authored agents and direct CLI aliases retain their own configuration.


Its Station tools cannot install a plugin. An install is approved by a person who has read its preview — its permissions and the parts that run in Station’s own page — in Apps › Library or with `station plugin install <source>`. Asked to install one, the assistant points to that review. It proposes instead: `propose_plugin_install`, `update_plugin` and `remove_plugin` leave an ask that a person completes from Apps › Library.

That capability comes entirely from the `station-control` MCP tool server. `station-control` calls Station's own API, so it needs a credential for this running instance. A credential can only be handed to an engine over a channel that has been reviewed as not crossing the secret boundary.

Not every connected engine can deliver Station Control. Such an engine may
still chat, and may receive Station Docs if it has a supported tool-server
channel, but neither chat nor documentation access grants platform mutation
authority. These tool restrictions are not an operating-system sandbox; the
plugin-authoring topic retains that distinction for same-user shell access.

Inspect the engine picker's capability and readiness diagnostics before
starting the Station Agent. A connected engine can remain unable to deliver
its required control tools.

## Sessions, turns, and runs

A session is a bounded episode of agent work. It can be associated with a project, a layout, and an agent. Starting a direct chat creates a session; it does not silently create a durable Task.

A turn is one user-to-agent interaction inside a session. A turn may stream text, reasoning, tool calls, approval requests, and terminal or artifact events.

A run is the execution accounting: status, attempt count, retry eligibility, output references, and failure classification. An agent run is tied to an agent session; a scheduled run comes from a scheduled job instead of an interactive session.

Adapters project reported engine events into a shared canonical model.
Capabilities and available evidence still differ: an absent event, usage value,
or terminal result must not be invented to make engines look uniform. An idle
turn is not necessarily a terminal Session, and a finished turn says nothing
about a Flow run's gates.

## Tasks and the task workspace

A Task is a durable, user-addressable work identity belonging to a Project. It survives restarts and can span execution episodes. Sessions also retain persisted history; their purpose is to record an execution episode rather than own the durable work identity. A Task may correlate an exact Session, or none at all.

**New task** in the Project sidebar or Tasks layout opens a title field.
**Create** saves the Task in the Project without dispatching work. The title field clears for the next Task.
**More** offers a Plan and the Project’s agents. The Plan supplies the initial
Task description. In **Task options** (⋯), choose **Plan in chat** to copy
the title and Plan into an unsent draft.

The shaping chat opens in the normal composer, with a compact, removable **Shaping a Task** chip and the existing Project and Agent choices. Describe a rough idea or a clear one-liner. The
Agent can ask questions or return a proposal with a title, goal, **Done when**
checklist and, more quietly, what it would start with. **Not now** folds the card to one line on this device, with **Show
again**. Only **Create Task** on that card accepts it: Station saves the Goal sentence as the description, seeds the complete brief into the shared Task document with the accepting person's document authority, and links the chat, without assigning an Agent or execution Session. The person stays in the chat, and the card becomes **Task created** with **Open Task**. A chat of the Task's own Project also appears under **Chats** on the Task's Overview, where **Unlink** takes it out again. After Start, the conversation keeps the full chat height; **Stop shaping this Task** in More removes the mode. Shaping mode persists through clarifying questions until acceptance or mode removal. A reloaded accepted card offers **Open Task**. A failed seed shows a recovery error; retrying acceptance reuses the same Task and preserves subsequent document edits. Ordinary direct chat creates no Task.

Choose **Make this a Task** in a chat's More menu to prepare a shaping request
in that conversation. Station keeps your unsent draft and staged files; if a
turn is running, the request waits as a follow-up rather than steering it.
Navigating away or changing Station while preparation is pending cancels the
entry. Add any focus as your next chat message.
**Add to Task** offers **Make this a Task** even when no Tasks exist;
it shapes the selected answer or input in the same conversation. The chat and
its existing answers remain available. An unavailable engine or malformed
proposal remains a chat, without an accepted Task.

This path currently uses Station's prompt/proposal format. It does not claim
to invoke Builder Kit, pass its breakdown gate, or file a provider work item.
Builder skills require an explicit source. Installing Flow Agents alone
leaves them out of the Skills catalog.

A task carries typed references — to files, artifacts, receipts, sessions, runs, or external work items — and those references preserve exact identity. Similar titles or paths are not treated as correlation.

The Inbox groups a Task's authorized work chats beneath its outcome, including independent Task-room Agent requests and linked conversations. A chat associated with several Tasks stays separate. Selecting a Task reveals Overview; selecting a work chat opens that conversation. Running counts reflect actual chats rather than Task status.

The Task workspace opens on **Overview**, with the goal, completion criteria, what is next, chats and subtasks. **Chat** is the shared Task discussion. **Plan** holds the autosaved document. **Chats** on Overview opens separately authorized Agent conversations. **Details** retains workspace bindings, changed files, on-demand Basis, receipts and exact Session correlation. Opening the Task makes the viewer present. Explicit Agent requests can publish answers into the personal Task conversation. The Project shared-work projection includes human messages and the document, not Agent answers. An admitted member of the exact shared Task can also read the personal Task room's published history, including room-published Agent answers; private Session access remains separately authorized. Linking a child Task or work chat does not publish it, grant access or complete its parent.

Expand **Details → Written to the issue** on a verified GitHub issue Task
with **GitHub Task updates** enabled or on a Task imported with [Jira and Linear](../user/getting-started.md#connect-jira-cloud-or-linear).
Review tracker changes from **Plan**. The log records attempts and linked
retries. Existing unbound PR actions and external `gh` commands do not
populate this log. See [Task guidance](../guides/starter-work.md#start-your-first-task).

A Task's captured workspace is re-evaluated as `available`, `ambiguous`, or
`unavailable` when reopened. Available bindings permit the relevant local
inspection paths; changed or missing bindings preserve the recorded identity
without treating an old path as current authority. Dispatch has its own
readiness, ownership, admission, and durable reservation checks; an uncertain
remote start is not automatically safe to retry. See the
[Session API](session-api.md).

A task can also be dispatched: assign an agent or a skill to it and send it into a session. A Session dispatched for a Task receives a Task brief with its first turn: the Task, its linked tracker item, any GitHub follow-ups recorded while the Task tracker follow-ups Feature Preview is on, the Task summary, standing decisions, open questions, recent dead ends and a line per Session of the Task that its owner may read, with what it has claimed, pinned by a digest. What agents, people or the tracker wrote is quoted, as data rather than instructions. With Task answer handoff enabled, a person answering an open question can include that answer in new Task sessions. While that preview is on, switching engines gives the successor the current Task brief on its first turn. A Session re-reads the brief with the Station Control `get_task_brief` tool. While it leads the Task, or was requested from the Task room, it rewrites the Task summary with `task_summary_update` and records a keyed decision, question or dead end with `task_record`. Every earlier revision is kept, and neither tool changes Task status or the Task document. An open question adds the Waiting on you flag until a person answers it. The Task stays in the group for its stored status. Opening a question as a non-lead Session, or answering one, also sends one message to the Task's lead Session through its conversation inbox: a new turn when it is idle, after its turn when it is busy, and nothing when the lead asked or answered it itself or has stopped. With the Task tracker follow-ups Feature Preview on, a GitHub comment or review by a repository owner, member or collaborator on the Task's followed items, or a failing check, sends the lead one such inbox message too; bots, other authors and comments made with the same GitHub account Station's `gh` uses never do (so on a single-user Station your own GitHub comments do not wake the lead; steer it in Station), with that account unknown only failing checks do, and a done or canceled Task wakes no one. A person can also start a Task from a GitHub issue on the Project's board; Station copies the issue's description and latest comments into the Task document. Task statuses follow a neutral work-item vocabulary (todo, ready, triage, in progress, blocked, review, verification, done), plus a canceled state for work abandoned before completion.

An agent on any engine can hand over a finished file, such as a report, with the Station Control `declare_file` tool. Station keeps a copy with the chat when attachment storage allows. In Details, expand Work and choose Open from the file’s actions under Produced. An agent on any engine can declare a pull request it opened with the Station Control `declare_pull_request` tool; a person keeps the declared pull request onto a Task. A person can also opt a Task in to closing when its pull requests merge: with that opt-in, the Task moves to done once every pull request kept on it is merged at its provider. A pull request closed without merging does not complete the Task, a Task in todo, ready, triage or blocked never closes by itself, and no agent tool sets the opt-in. Station checks when someone with permission to change Task status refreshes the conversation's pull request links; nothing polls. A declaration is recorded when the turn completes and is lost if Station restarts first.

## Scheduled jobs and notifications

A scheduled job can use a cron expression, a fixed interval (`every`), or a
one-time timestamp (`at`); manual runs are also supported. The product calls
these Automations. The form starts with instructions, then offers wall-clock
presets and exact intervals with a schedule read-back. A job with a `target` runs each time as a turn in its
conversation, on that conversation's engine and approval mode, and its result
is in the chat. A Project schedule starts a Task in that Project under the
creator's current permissions. An external monitor observes its source and
can start a bounded Task. Other jobs without a target invoke a Station-engine
Agent with unattended-deny approval policy and write output to a file.
The scheduler records each outcome. `add_job` can create a paused built-in
automation with `enabled: false`. `propose_job` accepts a readable
`displayName` on its own and Station derives the stored slug on approval.
Approval creates the exact proposed job. Editing makes a separate automation
and leaves the proposal open. See [Automations](../user/automations.md).
See the [scheduler API](api.md#scheduler) for exact inputs and outcomes.

Previously written server logs may still contain automation names and errors.
Upgrading does not rewrite those files; review access to retained files and
collector copies. The active UTC day is retained even if retention limits are
lowered. See [server log retention](config.md#logging).

Scheduler receipts describe the observed execution outcome. They do not attach
a Flow run or prove the requested business result by themselves. Inspect the
recorded output and any explicitly attached evidence workflow before claiming
unattended work achieved its goal.

Notifications are provider-based: subsystems and plugins contribute notifications that Station aggregates, persists, and delivers, so a long-running or scheduled piece of work can tell you it needs attention.

## Skills

A skill is a reusable bundle of instructions and behavior that an agent adopts — a way to give several agents the same competence without duplicating a prompt.

New agents start with no Station skills. In **Customize › Agents › Skills**,
select individual skills or inherit the current list on Station’s engine.
Later installs stay off. An unavailable source stays unavailable until you
restore it or explicitly choose another. Global slash commands and the
engine’s own capabilities are separate.

Skills are a capability Station owns for agents it runs. For an agent bound to an external engine, whether the skill reaches the engine depends on that engine having a delivery channel for skills. Some engines do; others do not.

When an engine has no channel for an authored skill, Station records that as undelivered rather than silently dropping it, and the agent editor says that the engine cannot look up skills by itself. The agent's skills stay editable there: a skill you call with `/` still works, because Station sends its text as your message.

Explicit conversation engine overrides refuse undeliverable required skills
rather than starting without them. Saved Agent defaults remain unchanged.

Station lists local and Project skills, installed skills, and skills from an
operator-selected package directory. Flow and Knowledge work without adding
their instruction files to this list. Removing an app withdraws its skills.
Check affected agents and Task references before choosing a replacement.

Open **Customize › Skills** to write, import, browse or use a skill. **Browse**
shows published skills from the same sources as **Apps › Discover**.
Adding a published skill keeps it in Your skills. You can attach it to an agent
or, for a command you own, edit it to offer it to every agent.

A skill can also declare itself runnable as a slash command, which is how a reusable instruction sequence is invoked directly in a chat or assigned to a task. There is one authored concept here, not two.

## MCP tool servers, integrations, and tools

Open **Customize › Tools** to see the tool servers Station manages. **Add tool
server** opens a reviewed catalogue or your own configuration. A new server
starts turned off. Checking a local server runs its program with the access
Station has on this computer. **Turn on** lets attached agents receive its
tools. Choose **Add to agent** to attach it with an Ask rule.

Station speaks the Model Context Protocol for tools. An integration is an MCP server that exposes tools; a tool is one callable function from that server.

Customize › Tools groups added and built-in servers. A server’s last check
determines its connection status. Open it to choose tools, review its address,
or manage sign-in and secrets. Save delivers tool selection changes through
Station’s activation step, which can report that a restart is required.

Used by shows agents that name the server and the built-in relationships
provided by Station. A new attachment made from the server page asks for
approval in ordinary interactive use on supported engines. A separate
Autopilot grant can apply during an Autopilot run. New chats receive the
configured server set, and withdrawal can retire a running session’s tools.


The built-in Station Agent receives visual replies through its default
Station Control access. Station provides it to Station Assistant and designated
coordinator sessions on supported engines. Ordinary Agents and Project defaults
cannot attach it. ACP delivery requires MCP passthrough.

Each chat a person starts also gets a small default set of Station Control
tools on any Agent, on Claude Code, Codex, OpenCode and other ACP engines that
support HTTP MCP, Muse Code versions that take session MCP servers, and the
GitHub Copilot SDK engine: `list_conversations`, `read_conversation`,
`search_conversations`, `list_active_work`, `get_session_digest`,
`fork_conversation`, `settle_conversation`, `list_delegation_targets`,
`delegate_task`, `get_task` and `list_delegated_tasks`. Station supplies it as
the **Station tools** row in an Agent's Tools tab, where a person can remove
it or choose its tools. A delegated task, a chat an agent started
and a hosted Station never get it. It is off by default: an operator turns on
**Station tools in chats** in Settings › Advanced › Feature previews, and an
Agent without it stores `tools.stationDefaults: false`. Visual replies are not in
the set.

Two built-in servers serve different purposes here. `station-control` exposes
Station operations as tools; `station-docs` serves static shipped prose without
credentials or live state. This is not an exhaustive server inventory: the
[Station Browser MCP server](../../src-server/tools/station-browser-mcp-server.ts)
has its own delivery and authorization boundary.

Before starting work, use Station Control's `search_conversations` to find
related titles and messages, then `list_active_work` to check for running or
recently active conversations in your Project. Follow up with
`read_conversation` or `get_session_digest`. Filters never grant access, and
partial search results are not proof of no related work. See
[work discovery](../guides/self-configuring-agent.md#find-related-work-before-starting)
for bounds, scope and recorded workspace fields.

Third-party MCP servers are configured as integrations and can be attached to an Agent. Delivery to an external engine follows that engine's transport and credential-custody policy; an empty environment does not grant a server arbitrary authority. The built-in Station Docs server has a verified runtime identity and no credential requirement. Station Control is a separate capability with its own authorization and delivery requirements.

### Tool selection and approval

Open an Agent's **Tools** tab and choose **Add tool server**. Each source shows where it came
from. Choose **Add**, or open a source to select individual actions. Click an
action name for its description; approvals sit beside selected actions.
**About this source** holds provenance and **Share with Projects**, which
controls source availability across all Projects on this Station. External sources
also offer **Check for new tools** and **Edit connection**; built-in sources do not. Station-classified reads
default to Always allow; changes and unknown actions default to Ask me on
Station and Claude: the action waits for your approval.
Changes apply to new chats.

Mutating tools remain subject to their authorization and approval rules.
Inspect the specific tool result and the approval or execution evidence
available for that operation. A successful tool response alone does not prove
that a Flow receipt was persisted or that a gate passed. See the
[Session API](session-api.md) for the current request, decision, and evidence
surfaces.

### What each engine receives

An engine's own tool servers have their own section, as do
**Station's instructions** and **Browser tools**. Browser delivery currently connects
Claude Code to Station's Project browser; other engines show its unavailability.
Claude and Codex can keep their configured harness MCP integrations while adding
Station's selections. Claude also offers native on-demand tool loading. Generic
connected engines receive whole integrations and disclose unsupported restrictions.
The [Agent guide](../guides/agent-configuration.md#mcp-tool-configuration) owns setup and limits.

## Trust, gates, evidence, and receipts

A gate is a condition that must be satisfied by evidence, routed back, blocked, or explicitly excepted. Gate verdicts are computed from evidence, not from an agent saying it finished.

Evidence is an artifact that supports or refutes a claim about work: command
output, files, test results, readiness checks, human attestations, or trust
artifacts. A receipt records an operation, decision, or evidence handoff. Read
its kind, owner, outcome, and references before deciding what it proves; an
execution receipt is not automatically a gate verdict.

Two outcomes are first-class and deliberately visible. A route-back means the work can continue but is not complete. An exception is a human-accepted override of missing or failing evidence — explicit debt in the receipt trail, never a silent bypass. And when something simply has not been checked, the honest statement is NOT_VERIFIED.

Flow process verdicts, Veritas readiness, and Surface trust-bundle semantics
belong to their respective owners. Station consumes their published contracts
alongside its own Session, Task, approval, and execution records. Keep those
authorities distinct and report missing or stale evidence. See the
[evidence guide](../architecture/modules/verification-and-evidence.md#evidence-reviews-and-gates).

## Fleet inference across Stations

People often run more than one Station: a laptop, a desktop with a GPU, a home server. Fleet inference is the capability that lets a Station borrow model capacity from another Station you control instead of every machine needing its own local model.

Contributing capacity is opt-in and off by default. A Station that opts in publishes a manifest describing exactly the subset of its models it is contributing; nothing is shared implicitly.

Fleet-enabled routing produces receipts describing considered candidates,
exclusions, and observed outcomes; serving has a separate receipt owner.
Snapshot loss or a receipt-write failure can leave a completed turn without a
routing receipt, with a diagnostic naming the gap. **Developer → Monitoring**
shows retained routing and serving receipts. Their absence is not evidence
that nothing ran. See the [Fleet API](api.md#fleet-inference) for authorization,
request bounds, and serving limitations.

Reaching another Station is a relationship you set up deliberately — pairing a device or configuring an environment — not something that happens automatically because two Stations are on the same network.

## Plugins and the registry

Station's core owns durable product and authorization behavior as well as runtime composition, streaming, routing, and provider registration. Plugins add capabilities and work surfaces at the published extension boundaries.

A plugin is manifest-driven and can declare layouts, Agents, MCP integrations, providers, knowledge namespaces, engine connections, branding, and settings. Declaring a contribution is not authority to activate it: validation, permissions, grants, and host admission apply. Plugin authors build on core capabilities through the public SDK and extension contracts. The default in-process host connects configuration, models, conversation lists and chat state to their core owners; host bindings do not grant extra authority. See the SDK reference for exact bindings, remaining gaps and isolated-frame limits.

The registry is the catalogue behind the sources a Station uses, not a page of its own. People find apps in **Apps → Discover** and manage them in **Apps → Library**, browse skills in **Customize → Skills → Browse**, and add tool servers in **Customize → Tools**. There is no agent catalogue. Installing a plugin always needs a person who has approved its preview. Other additions can need approval too, because they change the Station.

In **Apps → Library**, a partial update check lists the updates it found and offers a
retry. An unavailable check gives no confirmation that updates are absent.
Install previews and recovery reviews show the registry claim and pin for
each dependency when Station has verified them. The installed view shows the
stored verification for the selected plugin.

Station uses MCP for tool servers, ACP for supported external-engine
connections, OpenTelemetry for configured observability, and MCP-UI for
rendered tool resources. Each integration has its own supported mechanisms
and prerequisites.

MCP App frames have a separate resource-policy boundary. URL-scheme filtering
does not by itself establish complete CSP source-expression validation or
browser network containment. See [MCP Apps in Station](../design/mcp-ui-host.md)
for the current construction and isolation limits; ordinary tool availability
is not rendering qualification.

## Writing a plugin: manifest, Workspace Panes, SDK hooks, validation and install

This topic introduces two Workspace Pane contribution shapes. A plugin folder
contains a `plugin.json` manifest; an entrypoint-based pane also supplies React
source. Prebuilt browser bundles are supported too, so source-only packaging
is not a universal requirement. Use [Build your first plugin](../guides/build-your-first-plugin.md),
the [plugin guide](../guides/plugins.md), and the [SDK reference](sdk.md) for
the maintained build, dependency, permission, and API instructions.

A minimal plugin folder:
```text
my-pulse/
  plugin.json
  src/index.tsx
  src/pulse.css      (imported by index.tsx; drop the import if you have no CSS)
  package.json       (optional; see BUILD below)
```

THE MANIFEST. `plugin.json` is an Agent Plugins 1.0 document. The root holds only portable fields: `$schema`, `name`, `version`, `description` (and optionally `author`, `homepage`, `repository`, `license`, `keywords`). Everything Station-specific lives under `extensions["io.kontourai.station"]`: `schemaVersion` (always "1.0"), `title` (the display name), `entrypoint` (path to the React module, starting with "./"), `capabilities` (descriptive tags such as "chat" or "navigation"), `permissions` (what the plugin asks a person to grant) and `workspacePanes` (the panes it adds). Station fields placed at the root are ignored with a warning, and a root `layout` or `layouts` makes the manifest invalid.

A complete minimal manifest, one plugin-component pane that needs a Project:
```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-pulse",
  "version": "1.0.0",
  "description": "Live agent and integration status for a Project.",
  "extensions": {
    "io.kontourai.station": {
      "schemaVersion": "1.0",
      "title": "My Pulse",
      "entrypoint": "./src/index.tsx",
      "capabilities": ["chat", "navigation"],
      "permissions": ["navigation.dock"],
      "workspacePanes": [
        {
          "version": "1.0",
          "id": "pane:plugin%3Amy-pulse:pulse:workspace",
          "name": "My Pulse",
          "rendererId": "renderer:plugin%3Amy-pulse:plugin-component:my-pulse-workspace",
          "renderer": { "kind": "plugin-component", "name": "my-pulse-workspace" },
          "placement": { "supportedRegions": ["primary"], "preferredRegion": "primary" },
          "modes": [{ "id": "default", "contextRequirement": { "project": true } }],
          "provenance": { "origin": "plugin", "pluginId": "my-pulse" },
          "lifecycle": { "stage": "stable" }
        }
      ]
    }
  }
}
```

NAMES AND IDS. `name` is the plugin id: 1-64 lowercase letters, digits, hyphens or periods, starting and ending with a letter or digit, with no "--" or "..". Capability and permission entries are lowercase too; Station disables the whole extension when one has an uppercase letter or a space. Pane ids and renderer ids are opaque strings, but they are global across every installed plugin: follow the `pane:plugin%3A<plugin-name>:<group>:<name>` and `renderer:plugin%3A<plugin-name>:<renderer kind>:<name>` pattern above so yours cannot collide, write the parts you choose in lowercase, and give every pane its own `id` and its own `rendererId`. Don't use `portable` as the group or as a layout slug. Station reserves `pane:plugin%3A<name>:portable:<view>` for Kit panes and refuses a plugin pane with that id shape.

PROVENANCE depends on the renderer kind. A "plugin-component" pane declares exactly `{ "origin": "plugin", "pluginId": "<your plugin name>" }`, with no `mcpServerId`. An "mcp-tool-ui" pane declares `{ "origin": "plugin", "pluginId": "<your plugin name>", "mcpServerId": "<serverId>" }`, where `<serverId>` is the same server id its `renderer.ref` names. Any other combination makes the pane invalid, and Station then disables the plugin's whole Station extension.

WORKSPACE PANE FIELDS:
- version: "1.0".
- name: what a person sees in Add pane.
- placement.supportedRegions: one or more of "primary", "secondary", "standalone", "docked". placement.preferredRegion, if given, must be one of them. placement.order is an optional number.
- modes: at least one entry, each with a unique `id`. A mode's contextRequirement sets any of these keys to `true` when the pane needs it: "project", "task", "session", "run", "workspace", "source". "default" with `{ "project": true }` means the pane is offered inside a Project.
- lifecycle.stage: one of "stable", "preview", "deprecated".
- Optional: description, icon, and requiredRendererCapabilities (see the mcp-tool-ui example).
- Refused: a top-level `contextRequirement` or `dockability` on the pane. Put the requirement inside a mode.

RENDERER KINDS. Use "plugin-component" when the pane is your own React UI: `renderer.name` must be a key of the `components` object your entrypoint exports, and the component runs in Station's page with the SDK available. Use "mcp-tool-ui" when the UI is served by a tool on an MCP tool server (an integration) Station has: the renderer is `{ "kind": "mcp-tool-ui", "ref": "<serverId>/<toolName>" }`, Station renders that tool's UI resource in a sandboxed frame, and no entrypoint is needed. Name the integration in `integrations.required` so the install preview shows whether it is present. Prefer "plugin-component" for panes that read Station data through SDK hooks; prefer "mcp-tool-ui" when the data and the UI already live behind an MCP server.

A complete minimal manifest, one mcp-tool-ui pane:
```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-activity",
  "version": "1.0.0",
  "description": "Session activity rendered by an MCP tool.",
  "extensions": {
    "io.kontourai.station": {
      "schemaVersion": "1.0",
      "title": "My Activity",
      "integrations": { "required": ["activity-mcp"] },
      "workspacePanes": [
        {
          "version": "1.0",
          "id": "pane:plugin%3Amy-activity:activity:panel",
          "name": "Activity",
          "rendererId": "renderer:plugin%3Amy-activity:mcp-tool-ui:activity-panel",
          "renderer": { "kind": "mcp-tool-ui", "ref": "activity-mcp/activity_panel" },
          "requiredRendererCapabilities": ["sandboxed-mcp-app"],
          "placement": { "supportedRegions": ["secondary", "standalone"], "preferredRegion": "secondary" },
          "modes": [{ "id": "default", "contextRequirement": { "project": true } }],
          "provenance": { "origin": "plugin", "pluginId": "my-activity", "mcpServerId": "activity-mcp" },
          "lifecycle": { "stage": "stable" }
        }
      ]
    }
  }
}
```

THE ENTRYPOINT AND THE COMPONENTS EXPORT. The entrypoint exports a `components` object mapping each "plugin-component" renderer name to a React component. Component names are global across plugins too, so prefix them with the plugin name. React, the SDK and @tanstack/react-query are provided by Station at runtime; import them normally and never bundle your own copy.
```tsx
import { useAgents, useNavigation, useToast } from "@kontourai/station-sdk";
import "./pulse.css";
function MyPulse() {
  const agents = useAgents();
  const { setDockState } = useNavigation();
  const { showToast } = useToast();
  return (
    <main className="my-pulse">
      <h1>Agents</h1>
      <ul>{agents.map((agent) => <li key={agent.slug}>{agent.name}</li>)}</ul>
      <button type="button" onClick={() => { setDockState(true); showToast({ type: "info", message: "Chat opened" }); }}>
        Open chat
      </button>
    </main>
  );
}
export const components = { "my-pulse-workspace": MyPulse };
export default MyPulse;
```

SDK HOOKS A PANE CAN USE (all imported from "@kontourai/station-sdk"):
- useAgents() → Agent summaries in the current host context, each with `slug` and `name`; presence is not launch-readiness proof. useAgent(slug) returns one.
- useIntegrationsQuery() → a query result whose `data` lists the configured MCP tool servers (integrations).
- useOrchestrationSessionsQuery() → a query result whose `data` lists sessions.
- useProjects() / useProject(slug) → query results for the readable Project list or one Project; inspect `data`, loading and error state.
- useSendToChat(agentSlug) → a FUNCTION. Call it with a message: it opens a new chat with that agent in the dock and sends the message.
- useLaunchChat() → an async function that opens a chat and optionally sends an initial message; accepts Agent identity and optional Project/execution context. Use the SDK signature for the complete argument list.
- useNavigation() → `setDockState(open)` to open or close the chat dock, plus the current navigation state. useDockState() wraps just the dock.
- useToast() → `{ showToast }`; call `showToast({ type: "info" | "success" | "warning" | "error", message })`.
- useAuth() → the sign-in an installed app shows (person and status), for showing only; Station's own access decides who may see what.
- useServerFetch() → a function that fetches a URL through Station's server; it needs the "network.fetch" permission.
- useHost() → `clipboard.writeText(text)`, `openExternal(url)` (http and https only), and Station's `prompt({ title, label, initial })` and `confirm({ title, message })` dialogs. Each returns a promise that resolves with the outcome and never rejects.
- useHostFacts() → `{ device: { isMobile } }`, re-rendering when it changes.
- useShortcut({ id, keys: { key, modifiers }, description, when?, run }) → registers a shortcut in Station's shortcut list and returns `{ ok: true, registryId }` or `{ ok: false, reason, message }`. Station refuses the command palette, Settings and shortcut-list chords (⌘K, ⌘, and ⌘/) and the text-editing chords (⌘C, ⌘V, ⌘X, ⌘Z, ⇧⌘Z, ⌘A, Ctrl+Y), and registers shortcuts only for a verified plugin's pane. useShortcutScope(name, active) turns on a scope that `when` can name.
Query hooks follow @tanstack/react-query: read `data`, `isLoading` and `error`, and render a loading and an empty state.

PERMISSIONS. Declare only what the plugin uses. The complete list, by what granting it takes:
- passive (granted automatically at install): "navigation.dock"
- active (the person consents at install): "ui.confirm", "layout.primaryChat", "network.fetch", "agents.invoke", "tools.invoke", "standing-agents.templates.register"
- trusted (a separate host approval after install): "events.subscribe", "events.read-payload", "providers.register", "plugin.server", "system.config", "chat.channels.register", "automations.triggers.register"
A permission Station does not recognise is treated as trusted, the strictest tier.

Grants are bound to reviewed content. Changed or unreadable installed bytes can
withhold all recorded permissions, including passive ones, until the host's
recovery/review path restores effective authority. A declared or pending
permission is not an active capability. See [plugin permissions](../guides/plugins.md#plugin-permissions).

BUILD. An entrypoint uses Station's esbuild path and produces `dist/bundle.js`
(plus CSS when imported). Without an entrypoint, the builder does not compile
source; a prebuilt bundle or a contribution with no browser UI has a different
path. Manifest-supplied shell build commands are rejected. Managed workspace
packages use the workspace's installed dependencies and `npm run dependencies:ci`;
standalone dependency setup uses a scoped npm install with lifecycle scripts
disabled. Do not run a plain npm install inside a managed Station workspace.
Follow the [build instructions](../guides/plugins.md) for the exact package
layout and commands rather than treating a dependency list as a complete build.

VALIDATE BEFORE ASKING FOR AN INSTALL. If you have `station-control`, call `validate_plugin` with the full text of the plugin.json you wrote as `manifest`. Station reads nothing from disk for an agent: reading a folder on the Station's computer needs its operator or a device allowed to run commands. It runs part of what the install preview checks and reports each problem as a diagnostic: manifest errors and an io.kontourai.station extension Station would disable (which silently drops every pane). Prompt files, the entrypoint and conflicts with installed apps are checked when the operator previews the install (`folder-not-checked` and `conflicts-not-checked` say so). It does not resolve plugin dependencies (it warns `dependencies-not-checked` when you declare any) and it does not build the bundle, so a TypeScript or import error only shows at install; typecheck locally first. `valid: true` means no error-level diagnostic, not a guaranteed install. Fix every error and validate again before handing the plugin over.

INSTALL IS A PERSON'S DECISION. Agents must not install plugins, and `install_plugin` refuses. What an agent can do is propose: call `propose_plugin_install` with the absolute folder path (or a git URL: https://host/path or git@host:path, with no credentials, port, query or fragment) and a rationale. Station records a proposal and changes nothing else. The person sees it in Needs attention, and opening it takes them to the ordinary preview, which names the agent that proposed it and warns when the folder changed after you proposed it; the person then decides. Updates and removals work the same way: `update_plugin` and `remove_plugin` record proposals the person completes from Apps › Library, and Station refuses the update and removal requests themselves from agent tools. Those refusals cover Station's agent tools only. They are not a sandbox: code with a shell that runs as the same operating-system user as Station is not stopped by them, and must not use that to act for the person. A person installs from Apps › Library → Install plugin, entering the folder path or git URL, or runs `station plugin install <path-or-url>` in a terminal. Station shows what the plugin contributes and the permissions it asks for, and installs only after the person consents. `station plugin install --yes` is that consent typed by the person, so never run it on their behalf. After installing, the person adds the pane to a Project with Add pane. When you finish a plugin, validate it, propose it, and tell the person the folder path and what you proposed.

VERIFY THE SCREEN. Give the person the expected Station name and one safe,
recognizable result to check with sample data. Check the Station menu before
opening Apps › Library. Project panes open through Add pane. For a standalone
pane with the Plugin apps preview enabled, choose What it adds → Add to my
apps, then open the sidebar entry. If extensions are off, the person can
choose Review and enable in the pane or Apps › Discover. Explain that this
trusts every extension from that Station on this device. Leave that choice
to the person. If multiple apps fail together, check the host version and
bundle media types before suggesting a reinstall. Desktop expects JavaScript
as application/javascript. Keep credentials out of diagnostics. Report what
you verified separately for the package, the rendered pane and any Chat
handoff. A ready package alone cannot prove the screen works.

COMMON MISTAKES:
- Destructuring useSendToChat. It returns the function itself: write `const sendToChat = useSendToChat(agent.slug); sendToChat("Summarize this");`, never `const { sendToChat } = useSendToChat(...)`. Take the slug from useAgents() rather than guessing one; an unknown slug does nothing.
- Uppercase or spaced names, capabilities or permissions. Keep ids lowercase.
- Reusing an id. Every pane needs a unique `id` and a unique `rendererId`, and each "plugin-component" renderer name must match exactly one key in `components`.
- Station fields at the manifest root. `entrypoint`, `permissions`, `workspacePanes` and the rest go under extensions["io.kontourai.station"].
- Provenance that does not match: `pluginId` must be the manifest `name`, and an mcp-tool-ui pane needs `mcpServerId` equal to its ref's server id.
- Bundling host-provided React or the SDK into a browser bundle. Use the host's build helpers and distinguish entrypoint-based source from supported prebuilt packaging.

## Station vocabulary

Station — the product, and also one host instance you connect to. Because there is usually more than one, prefer "a Station" or "this Station" when you mean a single instance.

Device — what you connect from: a phone, a laptop, a browser. A device pairs with a Station. Do not call a device a "client".

Engine — what executes an Agent: Station's own engine, or an external engine such as Claude Code, Codex, or a custom CLI engine. Agent — the actor a user selects to do work. Provider — what agents run on: a subscription signed in through an engine, or a key or local model Station keeps. Model — a selectable inference option.

Project — the working context an agent operates in. Task — a durable work identity owned by a project. Session — one bounded execution episode. Turn — one interaction inside a session. Run — the execution accounting for work.

Gate — a condition evaluated against evidence. Gate verdict — the reported
outcome, such as pass, wait, route-back, block, or exception. Evidence — an
artifact supporting or refuting a claim. Receipt — a record of an operation,
decision, or evidence handoff; its kind and owner determine what it establishes.
Exception — an explicitly accepted override. NOT_VERIFIED — a claim that has
not been checked.

Skill — a reusable bundle of instructions and behavior, optionally runnable as a slash command. Integration — an MCP server exposing tools. Tool — one callable. Plugin — an installable platform extension.

"Runtime" is retired as a user-facing word because it meant too many things. Say "Station's engine" for the built-in execution engine, "Station core" or "the server" for the orchestrator, and "engine connection" for a configured external engine.
