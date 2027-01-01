# Configure Agents

This is the configuration reference for Agents: where an Agent is stored,
which fields it has, how its tools, shared Projects and guardrails work, and how
tool approval behaves in attended and unattended runs. To build an Agent or an
application with the SDK, use
[Develop Agents and applications](agent-development.md). Code conventions for
contributors live in [Frontend patterns](../patterns/frontend.md) and
[Backend patterns](../patterns/backend.md).

## Agent Configuration

Agents live in `<STATION_HOME>/agents/<slug>/agent.json`. The directory name is the agent's slug.

For full field reference see [docs/reference/config.md](../reference/config.md). Key fields:

| Field | Description |
|-------|-------------|
| `name` | Display name |
| `prompt` | Optional agent instructions. On its own engine, Station adds **Instructions for Station's own agents** before the Agent’s own instructions. The shared field starts empty. Station expands `{{key}}` when it builds the prompt. External engines receive authored text. Delivered as a system prompt where supported, or with the first message on Codex and other first-turn engines (and again with the next message when an ACP engine had to start a new session in place of the conversation; see [the ACP guide](acp.md#creation)) |
| `model` | Station-engine model preference; see resolution order below |
| `execution.agentConnectionId` | Saved engine connection binding; absence selects Station's engine |
| `execution.modelConnectionId` | Provider selection for Station's engine; separate from the engine binding |
| `execution.modelId` | Explicit model preference on that execution binding |
| `execution.sharedTurns` | Exact models approved for the [Shared Task agents preview](#inspect-shared-task-models) |
| `tools` | MCP server IDs, allow-list, auto-approve list |
| `tools.stationInstructions` | Include Station-written guidance on supported engines with Station Control. Defaults to on. See [orchestration instructions](self-configuring-agent.md#orchestration-instructions). |
| `tools.stationDefaults` | Whether this Agent has the **Station tools** server, [Station's default tools](self-configuring-agent.md#station-tools-in-your-own-chats). Absent means Station's default, which is attached; `false` removes it; `true` adds it back. Its tool selection is `station-orchestration_<tool>` entries in `tools.available`. It never grants anything beyond that set. |
| `skills` | Skill names. An empty list disables the Station catalog and overrides connection defaults. |
| `skillBindings` | Reviewed source identities and how the list was chosen. See [Skill assignment](#skill-assignment). |
| Step cap | Top-level `maxSteps` for VoltAgent, 1–100 |
| `guardrails` | `maxTokens`, `temperature` |
| `audience` | Who besides the operator may list, read and use the Agent; absent means operator only ([reference](../reference/config.md#audience)) |

### Inspect an Agent’s sources

Open **Customize › Agents** and select a saved Agent. On **Overview**, select
a skill name to read its instructions or a tool server name to inspect its
setup. The **Skills** and **Tools** headings open the Agent’s full lists.
Station checks the Project’s tool library before linking a server. If the
original installation was replaced, open **Tools** to review the change.

In **Runs on**, select the engine or provider name to inspect its connection.
For a verified Claude Code or Codex subscription, the weekly balance uses
the Agent’s selected account or the engine’s active account. Open the
[subscription](connections.md) to see each reported limit and reset time.

### Skill assignment

In **Customize › Agents › Skills**, select individual skills or choose
**Inherit current skills** on Station’s engine. Inheritance takes a snapshot
of the names and sources shown for review. Removing an entry changes that
snapshot to an individual selection. Adding a package never extends either
list. A copy keeps the saved sources. Choose **Use no skills** to clear them.

This changes prelaunch behavior. Previously, omitting `skills` on Station’s
engine exposed every discovered skill. Station now reads an omitted list as
none there. Old explicit lists without source identities still select by name.
Review and reattach those entries to bind them to specific sources. On Claude,
an older omitted field still lets the connection supply its configured
defaults. New and copied agents start without that fallback. Engines may
independently provide native capabilities. Global slash commands remain
available separately on engines that accept them.

Station checks the saved sources at disclosure and activation. Local edits
in the same directory keep the assignment. A local override takes precedence
in discovery, so a package assignment becomes unavailable while the override
is present. A new selection can use that override. Restoring the original
package and content restores its assignment. Recreating a local directory
requires a new selection. To switch sources, remove the unavailable row and
add the intended skill. See [Skills](../user/skills.md) and the
[SDK contract](../reference/sdk.md#agent-skill-assignment).

### Choose or repair an engine

In **New agent**, select **Change** beside **Runs on** to choose an engine.
Station needs a ready provider. For an external engine, select a ready
connection. **Create** and Enter check the selection before saving. If it
cannot run, **Runs on** opens with the available fixes. The draft checks
again when live updates connect. If a connection fixed elsewhere still
doesn’t appear, select **Refresh providers** or **Refresh engines**.
Choose a ready connection and submit the same draft again.

A saved Agent can still be starting. The editor keeps your instructions
editable while Station checks readiness. For an external engine, Station
also checks that its connection is ready. If a check fails, select **Retry**.
Once the Agent is ready, choose **Chat** to start a conversation.

For an external engine, **Runs on** shows the account selection when
available. An Agent without a saved selection follows the engine. If a
previously selected account is missing, select **Use the engine's account**
and save to clear the old selection. This changes only this Agent.

Choosing an ACP engine keeps your own Agent editable. You can switch back
under **Runs on**, duplicate the Agent or delete it. The ready-made Agent
created by that ACP connection stays read-only.

Open **More actions** to duplicate or delete your own Agent. On a phone,
save or discard edits first. **Duplicate** is at the bottom of the Agent’s
section list. When **Add skill** or **Add tool server** is visible, look for
**Duplicate** in **More agent actions**. Use that menu to select **Delete**
and check the name in the confirmation before deleting.

If you switch Stations or accounts while adding an engine or saving, creating,
enabling or deleting an Agent, return to the original Station and account.
Check **Engines** or **Agents** before trying again. A request that already
reached Station may have succeeded. Start Chat again from the intended account.

On a saved Agent, **Discard** restores the saved engine and its controls.
If you change the draft while **Draft it for me** is running, Station keeps
your edits. Select **Draft it for me** again to request new instructions.

### Inspect shared Task models

Open **Runs on**. If the Agent has a saved list, choose the model count
on **Shared Task models** to inspect the exact IDs. Station keeps the
list when you change approval settings. It locks the engine and model
selection while the list is present. A copy starts without the list.

The row also says when shared requests can't run, for example because the
Agent uses an external engine or its provider is off, and what to do. The
Project's Agents settings mark the same Agent **Check setup**, and **Manage
models** repeats the reason. A list that works for at least one model isn't
marked. No message doesn't mean ready: Station checks the installed model and
the person's access when someone asks.

To try a shared answer on a personal Station, enable **Settings → Advanced
→ Feature previews → Shared Task agents**. Use a dedicated Project Agent
with instructions safe for the whole audience. An answer can reflect those
instructions. Keep secrets out of them.

1. Save an enabled Ollama connection with the LLM capability and its standard
   local endpoint. Install the model locally and check the exact tag. When
   the connection has a default model, choose that same tag explicitly.
2. Open **Project settings → Agents → Shared Task agent → Set up**.
   Choose the connection and model, review the name and instructions,
   then select **Create agent**. This leaves the default Agent
   for personal work unchanged. If the row says **Check setup**, open the
   Agent and review its audience, model and shared Task policy before trying again.
3. Have a Contributor open the published Task on a participating browser
   and choose **Ask agent**. Enter adds a line. Use the send arrow to submit.
   Another authorized Contributor can choose
   the numbered answer and **Refine**. **Reply** stays a human message.

To check a request, reopen **Ask agent**. Match its short code, Agent and
model. A follow-up shows the answer number when that answer is still
available. Choose **Withdraw** while the request is waiting. **Answer
unconfirmed** means Station recorded the request and may still receive
an answer. Station won’t resend it. Check for a published answer before
asking again.

To change the list, open **Project settings → Agents → Manage models** as
the operator. Select the local tags to share on the saved connection, then
choose **Save**. Unavailable tags stay visible until you remove them.
If the provider has a default, change it in **Providers** before choosing
a different tag. Station checks the installed tags when you save.

To stop shared requests, choose **Turn off…** and confirm **Turn off**.
This works even when Ollama is offline. It is final for that Agent: to share
again, use **Set up** to create a new one. The Agent, its personal model,
audience and past answers stay in place. Either change invalidates waiting
requests. Work that has started may continue. If the last model goes
offline or is removed, eligible Contributors can open **Past answers**
while the preview stays enabled. They can still use **Reply**.

After you turn sharing off, the settings page links to the retained Agent
for the rest of this visit. **Set up** creates a new Agent and suggests an
unused name. If an Agent or model changes while a Contributor is writing,
their draft stays put. They must choose again before sending. Use **Detach
answer** to keep a draft as a new question when the original answer can
no longer be refined. Selected comments stay with their original answer.

For [API setup](../reference/api.md#create-agent), include these fields
alongside the Project slug, name and instructions in `prompt`. Substitute
your connection ID and the exact model tag.

```json
{
  "audience": {
    "version": "station.agent-audience/v1",
    "kind": "project-permission",
    "permission": "execute"
  },
  "execution": {
    "modelConnectionId": "local-ollama",
    "sharedTurns": {
      "version": "station.agent-shared-turns/v1",
      "mode": "model-only",
      "allowedModelIds": ["writer:latest"]
    }
  }
}
```

The editor displays the selection even when the Agent is ineligible.
If the list changed elsewhere, reload before saving. Older configurations
may need to be saved through Station to establish the Agent and provider
versions. The preview excludes plugin Agents, external engines, custom
endpoints, provider credentials, model options and runtime options.
Changes to a selection require a fresh thread. See the
[access checks](../plans/multiplayer-access-control.md#release-conditions-for-shared-agent-work).

### Comment on a shared answer

On a personal Station, [set up a shared Agent](#inspect-shared-task-models)
and enable **Task review** alongside **Shared Task agents** in **Settings →
Advanced → Feature previews**. Publish the Task and invite a **Contributor**.
In **Devices → Change access**, allow **Participate in shared Projects** on
their approved browser. This choice applies across that browser's Projects.
Viewers and Commenters cannot read shared answers or their comments.

As a Contributor, open **Ask agent** and choose a numbered answer. With
three or more answers, use **Latest** to jump to the newest or choose from
the **Answer history** list. The newest appears first,
with the requester and Agent. New answers leave your selection and draft in
place. To send a draft attached to a different answer, return to that answer
or choose **Detach answer** to start a new conversation.

| To | Choose |
| --- | --- |
| Comment on the answer | **Comments** → write a note → **Post**. For another thread, choose **Add comment**. |
| Quote a passage | Select text → **Quote** → write a note → **Post**. For repeated text, select the occurrence in **Plain text**. |
| Respond to a teammate | **Reply** → write a response → **Post** |
| Close or revisit a thread | Choose **Resolve** and give a reason, or choose **Reopen**. Confirm the change. |

Resolving a thread leaves the Task status unchanged. **Refine**
starts a request without comments. Any eligible Contributor can also send
selected comments, including a teammate's, to the original Agent and model.

1. Open **Comments → Select feedback**. Select up to eight notes or replies
   from open threads on this answer.
2. Choose **Preview**. Check the selected text, Agent and model.
   Expand **Task brief and selected answer** to inspect the context.
3. Write **Instructions for agent** and choose **Send feedback**.
   If the selection changed, choose again. For an unconfirmed send, use
   **Check status**. You can withdraw while the request is waiting.

After publication, the source thread shows the Agent and whether you or a
teammate requested the reply. Choose **View answer** to open it. The new
revision starts without comments. Sending leaves the source thread open.
Choose **Back to comments** to return to the discussion that led to this
revision. You can also choose any earlier answer and open **Comments**.

### MCP Tool Configuration

In **Customize › Agents**, open an Agent and choose **Tools**. Use **Add tool
server** to attach an installed server the Agent is allowed to use. Add, check
and sign in to sources in **Customize › Tools**. **Choose tools** selects
individual actions and their approval rules. Save applies the edits across
all the Agent's tabs. Discard restores the saved configuration.

Station and Claude can ask before using an attached tool. New attachments
start with **Ask me first**. **Run without asking** asks for confirmation
before granting foreground access to the server's current and future tools.
The grant identifies the reviewed server instance. Review access again if the
server is replaced or if an older configuration has no recorded review.
Individual tool decisions and Station's permission checks still apply.
Autopilot can still run a tool without asking. Other engines use their own
approval rules.

For Agents on Station's own engine, a tool server that does not answer never
holds up Station. Starting Station or saving a setting waits up to two seconds
for all tool servers together, then goes on; a message sent in the first
seconds waits up to five more for tools still on their way. A server that
answers later gives its tools to those Agents without a restart, under the
same approval rules, and a turn already running carries on with the tools it
started with. After about a minute with no answer the
[Agent's health](../reference/api.md#get-agent-health) says so, and Station
keeps trying in the background, at most every five minutes. A server that
refuses is reported at once and tried again when you save a setting or choose
**Check now** on its page. A connected server keeps its connection when settings are
saved, unless it no longer answers, or its own settings or a secret bound to
it changed. After updating the server's program, or a credential kept outside
Station, choose **Check now** there. A chat does not yet say which tools are
missing.

Station Control is provided by Station, never attached: in full to Station
Assistant and explicitly designated coordinator sessions, and, with the
**Station tools in chats** Feature Preview on (off by default), as a small set
(find, read, fork and settle chats, and delegate work) to each chat a person
starts, on any Agent. Ordinary Agents and Project tool defaults cannot attach
it. The reason was not recorded with the rule; the
[decision record](../decisions/html-replies.md#review-findings-and-the-default)
gives the inferred one: it is the whole admin catalog, so attaching it like
any tool server would let "Run without asking" or a Project's tool defaults
grant every admin tool. See [Station tools in your own chats](self-configuring-agent.md#station-tools-in-your-own-chats)
for the set, its limits and how to turn it on. Muse Code and the GitHub
Copilot SDK engine receive that small set and no other tool server from
Station: the tool servers an Agent lists are still not delivered to them. If changing the engine or owning
Project makes a tool setting unavailable, Save explains what must be reviewed
before applying the change. The check includes the destination Project's
inherited tools. For Board authoring, use an authorized chat and review the
private proposal before applying it in the Board. See
[Personal Boards](../user/personal-boards.md).

That small set is a row in the Agent's **Tools** tab, **Station tools**, beside
the Agent's other tool servers. Station adds it to every Agent and marks it
**Added by Station**. **Remove** takes it off this Agent, and **Add tool
server** puts it back; both wait for Save, and Discard undoes them. **Choose
tools** narrows it to any of its eleven tools, each with a line saying what it
does and, for the two that start work elsewhere, what happens outside the
chat's own Project on this Agent's engine: Claude Code asks you first, and
every other engine works only in the chat's own Project or folder. It has no
other tools to choose. **Details** says
how the tools reach this Agent's engine and shows the exact guidance Station
adds for the tools chosen, which changes as you choose. When a new chat on
this Agent would not get the tools, the row stays, and its status and one line
give the reason: **Off** when **Station tools in chats** is off for this
Station (with a link to Feature previews), **Needs update** when the engine
needs an update, **No tools** when no tool is chosen, and **Unavailable** when
the engine cannot take them or the Station is hosted. Station Assistant's row
reads **Already included**: it already has every Station tool. Each chat's
**Details › Setup** shows what that chat was handed, in the same words, and
links back to this tab ([Station tools in your own chats](self-configuring-agent.md#station-tools-in-your-own-chats)).
A chat another agent starts or delegates
never gets the set, and tools that manage Agents, Connections, Projects and
plugins are not part of it.

The row is the Agent's own configuration, read the same way everywhere:
`tools.stationDefaults` says whether the Agent has the server, and
`station-orchestration_<tool>` entries in `tools.available` are its tool
selection, as for any server. The id `station-orchestration` is reserved. It
is never stored in `tools.mcpServers` and never reviewed as an installed
source, and it can never name a tool outside the set or the whole
`station-control` server. A tool list that names none of its tools leaves it
with none, as it would any server: the row then reads **No tools**. The
[Agent tool routes](../reference/api.md#add-tool-to-agent) and the
`update_agent` tool accept the id; `GET /api/agents/:slug` and `get_agent`
show the state the Agent's own configuration gives it as `stationTools`
(`attachment` is `default`, `attached` or `removed`, with the tools it
names), Station's default included. That is the Agent's setting, not whether
a chat gets the tools: with **Station tools in chats** off, on a hosted
Station or on an engine that cannot take them, `get_agent` still reads
`default` with the eleven tools; the row and
`GET /api/agents/:slug/station-tools` give the reason a chat would get none.
Only a person adds the server or widens its tools. `update_agent`, from any
agent, can remove it or narrow it; a save that names only this switch, or
only `stationInstructions`, keeps the Agent's servers, tool selection and
approval rules.

New chats use saved tool settings. Withdrawing a server or approval can also
affect running chats. Copying an Agent preserves its portable configuration
and restrictive choices. Set any foreground or unattended grants again on
the copy.

For a Task, the default-off **Task capabilities** Feature Preview adds
**Overview → Inspect Project tools**. It searches this same Project catalog
without changing an Agent's selection or approval rules. See the
[Task journey](starter-work.md#start-your-first-task) for the work and evidence path.

### Shared Projects

With **Task collaboration** on, [room avatars](../user/settings.md#agent-profiles-in-rooms)
open the current profile for the Agent ID on a published channel request or
the dispatched request for a Task answer's Session. A personal Project chat
uses the Agent ID recorded for the individual answer. Changing the default engine
preserves that ID. The profile shows the description, default engine, approval
default and step limit where the reader's catalog includes them. A run can use
different settings. When the catalog includes an explicit audience, **Agent
access** shows its roles or required permission. It grants no execution rights.

For setup questions, contact a Project Owner or Admin. **Setup help** names
active human contacts only when the [Project access read](../../src-server/routes/projects/project-membership-routes.ts)
allows member administration. A refused read leaves only the role names.
Neither this role nor starting a run makes someone the maintainer.
For an unavailable Agent, the [profile](../../src-ui/src/components/room/RoomAgentProfileDetails.tsx)
can suggest which setting to check without exposing connection details.
Choose **Refresh profile** to recheck catalog access and availability.
Missing availability stays unknown, even after a reply. The Station operator
also sees whether the Agent is working now or idle. You can inspect these
profiles while [choosing a team](starter-work.md#invite-a-team).

#### Name a maintainer

A maintainer is the person to ask about a Project Agent. The role grants no
access. An Agent without one works as before, and working alone needs no setup.

With **Task collaboration** on, open **Project settings → Agents → Project
agents** and select an Agent. Members who can run work find the same list
under **Project agents** on the shared Project page.

| Action | Who can | What happens |
| --- | --- | --- |
| **Maintain it myself** | Operator, Owner or Admin | You become maintainer when there is none |
| **Offer** | The same people and the maintainer | The person is notified. Nothing changes until they accept |
| **Accept** or **Decline** | Only the person named | They must still be able to run work in the Project and see the Agent |
| **Suspend** | The same people and the maintainer | Running chats stop and new work is refused |
| **Resume** | The same people and the maintainer | The Agent takes work again. Stopped chats continue when someone messages them |

If the maintainer leaves the Project or can no longer run work there, Station
stops the Agent and refuses new work until someone accepts it. Restoring that
person's access does not resume it. An Admin can take it over at once.

A suspension covers chats, Tasks, Open Factory runs, schedules, automations,
delegation, voice and direct API calls. A schedule that comes due meanwhile records why its run did not start. Station asks a running engine to stop and ends open voice. An engine may
already have finished an action. A direct API call or schedule already waiting
for its model finishes that reply. Tool calls Station checks are refused from
then on. Changing the engine keeps the maintainer, history and any suspension.
Moving the Agent to another Project keeps only a suspension. Turning the
preview off keeps every hold in force, with **Resume** still available.

[The service](../../src-server/services/agents/agent-stewardship-service.ts)
decides who can act. Records live in `security/agent-stewardship.json` in the
Station home. An older Station ignores that file, so resume or hand over held
Agents before downgrading if you rely on them staying stopped.

The Station operator installs and connects sources. On a personal Station,
only the Station owner can create or edit Project Agents, attach sources or
change the Project's tool policy. Project Admins and Owners can request
sources and manage teams and maintainers within their Project. An
uninstalled source offers **Request**, then **Pending**. The operator handles
requests in the existing Inbox, including connection or plugin consent setup.
Requests survive restarts and become available only when setup succeeds and the
Project still permits the source. Installation approval never widens the
Project's tool policy.

Project **Tool permissions** defaults to all sources shared by the operator. A
Station owner can select a smaller list. The operator can withdraw a source from
Projects using **About this source → Share with Projects**. This setting covers
all Projects on the Station; turning it off blocks new Project runs using the
source without uninstalling it. Already-running engines without pre-tool
interception cannot guarantee immediate withdrawal. Station Control applies
each tool’s session-owner, Project or operator authority; exposing its catalog
does not grant operator identity. Installed tools,
Project permissions and personal account sign-in are separate; installing a
source does not share someone's OAuth credentials. Personal OAuth tool accounts
work with the managed Station engine, Claude Code and Codex. External engine
sessions use a session-scoped loopback proxy for remote HTTP/SSE sources; Station
selects the recorded owner's account and refreshes it at request time. Missing
credentials require sign-in before launch. ACP engines report personal accounts as
unsupported. See [connecting an OAuth MCP server](connections.md#connect-an-oauth-mcp-server-to-an-agent)
for setup, account selection and token-lifetime limits.

Open **Profile → My access** to see Station authority and roles across Projects.
With the Account and usage preview on, open your initials and choose
**Access & permissions → My access**. The banner shows your Station role.
The list below shows each Project role and its available actions.
Admins and Owners can reach **Agents and tools** there and from their shared
Project. Shared Project pages load Agent management only when it is opened;
viewers and contributors do not load the tool catalog. This authoring surface
grants no execution permission. Direct Agent and orchestration HTTP routes
retain their member-execution gate. Only the Station's owner makes
explicit Project Room Agent requests; they also require transport permission,
host execution permission and the selected execution root. These source paths
do not by themselves qualify provider execution. The engine picker includes
managed **Station** alongside enabled external connections. Connections that
still need setup appear with their status and cannot be newly selected. For an
unavailable saved binding, use **Set up engine** to review the connection.
Station Agents keep their managed choice and tool approvals when edited and saved.

When other people can read a Session's answers, Station starts Claude
without the owner's personal instructions, Skills, subagents or automatic
folder memory. Settings and hooks still apply.

Explicit Room Agent requests capture only Task summaries already shared to the
Project, even for an operator. The immutable snapshot includes Task/share
identities, title, status and observation time, with shared-subset coverage;
it includes no private Task counts, descriptions or inferred goals. At most
16 summaries and 4 KiB of Task evidence fit within the existing context budget.
Unavailable or omitted evidence is labeled rather than treated as an empty
Project. Exact share and Task incarnations are checked before dispatch and
publication. Short owner fences coordinate TaskGraph, sharing and Room writes;
no such lock spans provider execution. Unsharing can withhold a pending answer,
but does not retroactively redact text already published in the Room.

New and recovered sessions both recheck authored tools against current Project
permissions. Missing Agent definitions or unreadable Project policy refuse
engine startup; the conversation stays recoverable after the cause is fixed.

**Browser access** is a separate Agent capability. Claude Code receives the
Project's Station browser in process, except in a session whose network
Station restricts ([`confinedNetwork`](../reference/config.md#optional-fields)):
the browser runs outside that session's sandbox, so it is not offered there. Codex can use the same browser through
the default-off **Codex browser and device tools** Feature Preview, which also
moves a new Codex Session's Station Control onto that bound channel; ACP remains
unavailable. The editor's engine status may not reflect that preview. Browser
access is independent of attaching MCP sources. A turn sent or steered from a
device paired with limited access gets no browser or Computer access, and the
refusal says why. [Computer access](computer-access.md)
is not an editor setting: the operator approves one window per Session in
Settings, and the same bound channel carries its tools. See the [bound-channel decision](../decisions/browser-agent-actions-and-bound-channel.md)
and the [broader capability proposal](../design/agent-interaction-capabilities.md).

On Claude Code, an authentic built-in Station browser request can offer **Allow the Station browser for this session** beside the per-tool choice. It covers later plain calls from that same in-process server while the session record lives. An explicit Ask rule, an escalation, a question or a plan exit still requires its own decision. Station offers and honors this grant only after the engine reports exactly one `station-browser` server with SDK provenance; a matching name alone is insufficient. Stopping or restarting the session drops the grant.

Claude and Codex offer **Keep them** and **Use only these** for the engine's
own MCP servers. **Keep them** preserves the engine's configured servers under
its own approval rules. When Claude asks Station to decide, a legacy Station
wildcard requires consent unless Claude identifies the reviewed tool server
that Station delivered. Each approval for an unreviewed wildcard covers one
call. **Use only these** supplies the Agent's MCP list. The engine keeps its
built-in tools. In **Advanced**, Claude offers **Engine
default**, **Load up front**, and **Find tools as needed** under **Tool
discovery**. **Find tools as needed** uses Claude's native tool search and
requires a compatible model and endpoint. With **Engine default**, Claude
decides whether to defer tools.

`tools` selects MCP connections and exposed tools. Station applies its runtime
filter; Claude applies SDK exclusions plus a pre-tool refusal, and Codex receives
its native `enabled_tools` / `disabled_tools` configuration. Station Control also
filters its served catalog and calls to the session's selection. Engines reached
through the generic connected-engine protocol cannot deliver individual-tool
selection: a restricted integration is reported undelivered rather than widened.
An explicit conversation engine override refuses required profile capabilities
that cannot actually be delivered; it does not start with a reduced profile.
See [execution overrides](../reference/session-api.md#preserve-an-agent-profile-with-an-execution-override).
External policy delivery follows the [engine policy contract](../conformance/tool-policy-delivery.md):

```json
{
  "tools": {
    "mcpServers": ["filesystem", "github"],
    "available": ["read_file", "list_directory", "create_pull_request"],
    "autoApprove": ["read_file", "list_directory"]
  }
}
```

- `mcpServers` — IDs of MCP servers to connect (each defined in `<STATION_HOME>/integrations/<id>/integration.json`). Listing the built-in `station-browser` is redundant and harmless: with no integration of that id it is neither loaded, reported missing, counted in health nor refused by a Project's tool policy, and it does not add the browser to an engine that does not otherwise get it. The id is reserved, so no new integration can take it ([browser tools](../reference/browser-and-devices.md#agent-authority-and-human-input))
- `mcpMode` — `add` preserves harness integrations; `replace` supplies only the Agent's list. Omission retains legacy engine behavior
- `mcpLoading` — `on-demand` or `always`, delivered through Claude's `ENABLE_TOOL_SEARCH`; omission preserves the harness setting
- `available` — allowlist of tool names exposed to the agent; omit or set `["*"]` to expose all tools from connected servers; an empty list exposes none from these integrations
- `autoApprove` — patterns consulted for automatic approval; they do not override earlier runtime-generation, delegation or configuration-protection refusals, nor, on the Station engine, the default question before outbound tools after untrusted content ([connections](connections.md#tools-after-untrusted-content)). A pattern covers plain calls to a tool and never an escalation or a plan exit, even `*` (see [below](#what-autoapprove-never-covers))
- `askBeforeUse` — requires a person on Station and Claude, even after a session grant or guardian allow. Exact choices override wildcard defaults; Ask wins equally specific conflicts. Earlier refusals and guardian denies still apply. Without an approval channel the call is denied
- `unattendedAutoApprove` — explicit opt-in for tools the agent may run when nobody is there to confirm (see [Unattended runs](#unattended-runs))

For a plugin-owned Agent, Station ignores plugin-declared
`unattendedAutoApprove` and filters attended patterns made entirely of `*`.
An operator in person, or a caller with `approval:full-access`, can change
these grants through the Agent update route. Removing grants, or keeping a
subset of them, needs only the normal authority to edit the Agent. Under a
[managed approval ceiling](managed-policy.md#approval-mode-ceiling) below full
access nobody holds the full-access authority, so grants can be removed or
narrowed but not added while the policy is installed. Station records the choice outside
the plugin-owned Agent directory, scoped to the owning plugin, so an update of
that plugin does not replace it and another plugin does not inherit it. An
explicit empty list records removal of a grant. Other approval and policy checks
still apply.

The engine and model of a plugin-owned Agent are the person's choice in the
same way. A save that changes the Agent's engine selection
(`execution.agentConnectionId`, `modelConnectionId`, `modelId`,
`runtimeOptions`, `modelOptions` and `credentialProfileRef`) or its `model`
records it in `<STATION_HOME>/plugin-agent-overrides.json`, scoped to the
owning plugin, and leaves the plugin's own `agent.json` unchanged. The engine
selection is kept as one choice: a field it leaves out is cleared, and
`execution: null` moves the Agent onto Station's engine. A save that resends
the values shown records nothing, so a plugin update can still change an Agent
the person never configured. Every other field — name, description, prompt,
tools, skills — belongs to the plugin author: the editor allows changing it
after **Unlock**, and the next update of the plugin replaces it, as the lock
banner says. To keep such changes, duplicate the Agent as your own. See
[the overrides](../../src-server/domain/plugin-agent-operator-overrides.ts).

With the `plugin-agent-engine-choice` Feature Preview on, installing a plugin
records this choice for each of its Agents whose definition names no engine:
the engine Station's own Agent uses, or another one picked in the install
preview. Installs from a source (Plugins) and from a registry (Apps › Discover)
both show the picker. A plugin update gives that default to each Agent the new
version adds; it does not change Agents that were already installed, and never
replaces a recorded choice. Change any of them under **Agents** afterwards.
With no engine set up, the Agent stays on Station's engine and needs a model
connection, as before. See [plugin install](../reference/api.md#install-plugin),
[registry install](../reference/api.md#install-plugin-from-registry) and
[update](../reference/api.md#update-plugin).

The picker writes approval keys as `mcp/<server>/<action>`, with
`mcp/<server>/*` for future-tool Ask defaults. Legacy names remain readable;
legacy flattened Always grants cannot override these source Ask defaults.
Without a current source review, a legacy wildcard grant asks again. This
includes the external engine spelling `mcp__<server>__*`. Server and action
components are percent-encoded. A literal `*` becomes `%2A` except in the
terminal source wildcard. These keys are separate from `available` selections.

`tools.aliases` is retired. Older files still load because the loader removes
that key before validation, and the next save omits it. It did not rename tools
at execution time. Use the exposed tool names; see the
[configuration loader](../../src-server/domain/config-loader-agents.ts).

Station negotiates MCP automatically. It tries the current `2026-07-28`
discovery flow first and falls back to the legacy `initialize` flow when a
deployed stdio server is older. Existing integration files do not need a
protocol-version field, and there is no era selector to maintain.

### Guardrails

To restore a default, open the Agent’s **Advanced** page, clear **Region**,
**Temperature**, **Longest reply** or **Steps per turn**, then select **Save**.
Clearing one override keeps the others. **Steps per turn** is editable for
custom Agents using Station’s VoltAgent runtime. The built-in Assistant uses the framework’s own step limit.

For the Station engine, guardrails constrain model inference per Agent. External
engines apply only the controls their adapter and live capabilities support; a
Station guardrail declaration does not establish external enforcement:

```json
{
  "maxSteps": 30,
  "guardrails": {
    "maxTokens": 8192,
    "temperature": 0.3
  }
}
```

- `maxSteps` — top-level model-step cap per VoltAgent turn. Set 1–100 or leave it unset for a limit of 200 steps. Strands and external engines use their own limits.
- `maxTokens` — maximum output tokens per model call (otherwise the model’s own limit applies)
- `temperature` / `topP` — standard inference parameters. On VoltAgent, `topP` is ignored when `temperature` is also set (see the [config reference](../reference/config.md)).
- `stopSequences` — accepted and typed, but not currently applied by any engine. Do not rely on it to constrain model output.

### Delegated tasks

A task this Agent delegates (`delegate_task`, `send_message`) starts at the
delegating chat's approval level and asks a person the same way: its approval
requests are pending requests in the Inbox and in the task's Session, on
Station's own engine as on Claude Code, Codex and ACP engines. To stop that, turn off **Delegated tasks can
ask for approval** in the Agent editor, or set `delegation.denyApprovals`:

```json
{
  "delegation": {
    "denyApprovals": true,
    "maxDepth": 1
  }
}
```

- `denyApprovals` — the delegated tasks never ask. A call that would need
  approval is denied; on Station's engine `tools.unattendedAutoApprove` and an
  approval-guardian allow still apply, as in [unattended runs](#unattended-runs).
- `maxDepth` — `1` stops the delegated tasks from delegating again; the default
  and maximum is `2`.
- `blockedTools` — tool patterns refused to the delegated tasks, on top of the
  built-in denials the editor lists under **Delegated-child denials**.

These only restrict, and the delegated tasks' own delegated tasks keep them.
See the [config reference](../reference/config.md#delegation).

---

## Agent Lifecycle

For Station-engine Agents, the server loads and manages this lifecycle.
External-engine Agents use the canonical [Session API](../reference/session-api.md)
and their own adapter; they are not entries in this native `activeAgents` loop:

```
load → MCP connect → ready → chat → reload
```

1. **load** — `station-runtime.ts` reads the Agent configuration and resolves its connection and model. Model preference is `execution.modelId` → `spec.model` → connection default → app `defaultModel`; the selected connection determines the provider, not a hardcoded Bedrock choice. The native runtime creates the Agent's conversation memory adapter.
2. **MCP connect** — Station negotiates connections for enabled integrations that the Agent may use. Attachments created with **Give to agents** require the same installation instance. Station begins them all together, loads tool schemas and metadata, and shares one connection to each server across Agents. An Agent whose server has not answered within the short wait becomes ready without it and is given its tools when it does.
3. **ready** — the agent is registered in `activeAgents` and available for requests
4. **chat** — `POST /api/agents/:slug/chat` streams a response; the runtime creates an `InjectableStream` to interleave approval events with model output
5. **reload** — `reloadAgents()` keeps each tool server connection that still answers, connects the others, publishes the new agents, and retires connections nothing uses any more, without a full restart

Saving or deleting an Agent can return before the runtime finishes reloading.
After a save, Station checks that the Agent appears in the reloaded catalog.
After a deletion, it checks that the Agent is gone. If you recreate the same
slug before the reload finishes, Station expects it to appear again.

A Station-engine turn is stored as it runs: outside a crash-durable turn, each
model step appends the whole response so far under one message ID. Station
merges those records when it reads the conversation for a model, so each tool
call is sent once and the history limit counts messages. Text, tool results and
attachments in earlier records are kept unless a later one repeats them. A
message sent during the turn keeps its place between the steps. Stored files
and the transcript people read are unchanged. The conversation list's message
count and the Agent's message statistics count each response once. The read is
[`memory-adapter-prompt-view.ts`](../../src-server/adapters/file/memory-adapter-prompt-view.ts).

The **Crash-durable Station Agent** Feature Preview is off by default. When on,
Station's VoltAgent and Strands adapters record text turns in the private
`data/agent-runtime/steps.sqlite` journal through `@kontourai/agent-runtime`.
Client disconnect transfers delivery and cleanup to the durable owner; explicit
Stop records cancellation. Restart requires the original agent definition,
current Session access and a proven-dead prior owner. A pending approval keeps
its identity and absolute deadline and needs an explicit answer. New durable waits default to ten minutes. Operators can set `STATION_DURABLE_APPROVAL_TIMEOUT_MS` (1000–86400000 ms) for new waits; restarting or changing the setting preserves the deadline already recorded. Interrupted
unsafe tools return an indeterminate result; only declared safe tools retry.
A model request that might have been dispatched is never automatically resent.
The preview refuses unsupported non-text inputs. External engines keep their
existing lifecycle. See the [runtime contract](../../packages/agent-runtime/README.md).

Read health through the Agent health endpoint. This guide does not promise a
periodic `agent-health` event. The model-resolution owner is
`src-server/runtime/plugins/runtime-provider-resolution.ts`.

`POST /api/agents/:id/chat` is the Station-engine route. For an external-engine
Agent it returns HTTP 409 with guidance to use `POST /api/orchestration/chat`;
it does not forward or redispatch that request. Use the canonical Session API
when a client must support either engine kind.

---

## Tool Approval Flow

In attended Station-engine chat on the per-Agent route, tools not otherwise
approved pause for user confirmation. This section describes that route’s
legacy SSE approval transport. Canonical orchestration clients instead read
`request.opened` and send `respondToRequest` through the
[Session API](../reference/session-api.md#respondtorequest).

The [staged evaluator](../../src-server/runtime/agents/pre-tool-policy.ts)
can allow, deny, or request an interactive decision. It checks current runtime
generation, delegation and configuration protection before grants; the approval
guardian can also decide a call.

The runtime-generation check refuses a call decided by policy that has since
been replaced. On Station's engine, an Agent's hooks are replaced when that
Agent is rebuilt, and its next turn uses the rebuilt Agent. An external engine
(Claude Code, Codex, OpenCode and other ACP engines) keeps the policy it was
started with for the whole session, together with the grants and tool servers
its engine process was launched with. A
[policy generation](../../src-server/runtime/agents/pre-tool-policy-generation.ts)
therefore re-reads what the session was launched with when any configuration
change lands: its Agent record, the Agent definition resolved the way a start
resolves it (each tool server's definition, whether it exists and is enabled,
its disabled tools, Project default tool servers, skills and grants), the
tool servers an ACP or OpenCode connection provides by itself
(`provideToolServers`, also kept beside the Agent's own with
`mcpMode: 'add'`), and the engine connection it runs on (Claude and Codex
connection config with their model proxy connection and active credential
profile, or the ACP connection record). Recovery bookkeeping, probe
timestamps and the order of tool-name lists do not count. A probe that finds
a new tool does count when the session was given that server's tool list
(its Agent or integration selects or disables tools by name). If all of that is
unchanged, the session keeps running, whatever else changed. If any of it
changed, or the Agent was deleted, every later call in that session is
refused. The conversation's next message then restarts the engine in place
from its resume cursor under the current configuration, or, for an engine
that cannot resume, starts a successor session and stops the old engine if
it is idle. A
session still running work it started under the old configuration refuses
that message until the work ends, so a conversation never has two engines.
A session whose engine has exited, or whose engine takes no more turns after
a failure (Claude Code), is never restarted in place: its next message starts
a successor once that engine process has stopped. An engine that keeps taking
turns after a failed turn is restarted in place like any other. If stopping
the old engine for a restart fails, that message and any sent meanwhile are
refused, never run under the old configuration, and the next message tries
again.
While a change is still being applied, or the configuration cannot be read,
a call is refused with a request to retry it.

Codex's own MCP calls never pass through this evaluator, on any build: it
decides only Station's bound dynamic tools (browser and device tools, and the
Station Control tools a session serves on that channel). A bound call refused
because the configuration was replaced returns the refusal's text to the
model as the tool's result, so the model can tell the person what happened. A Codex Agent session
still holds a launch binding, so when its Agent or integrations change, its
next turn restarts it under the current configuration; until then it keeps
calling the tools it was launched with, for the rest of the turn in
progress too.

The launch also binds Claude's Artifact tool setting and, for a session
started confined, the confined network policy its egress broker copied at
start; changing either replaces such a session. New-chat defaults (approval
mode, workspace isolation, the no-Project folder) apply to the next chat
only. A session that started while a change was still being applied
refuses its tools and restarts at its next turn. Known limit: nothing in the
conversation shows that a session was replaced until its next message
restarts it. Known limit: a predecessor still running work when its
successor starts is not stopped, since stopping it would kill that work; it
stays resident with its tools refused until the idle sweep parks it (never,
with idle parking turned off). The following is the interactive branch, not
every possible tool outcome:

1. `beforeToolCall` invokes the staged policy with the current invocation.
2. If the result requires interaction and a requester exists, the hook calls
   `requestApproval` (wired per conversation by the chat handler).
3. `requestApproval` injects a `tool-approval-request` SSE event into the stream
4. The client renders a confirmation UI and `POST /tool-approval/:approvalId` with `{ approved: true/false }`
5. `ApprovalRegistry.resolve()` unblocks the hook; the tool executes or is skipped

The `InjectableStream` wrapper ensures approval events are emitted in the correct position in the SSE stream, even when the model is mid-reasoning. An injected event is emitted as soon as it is injected rather than waiting for the model's next chunk, so a request raised while a tool call blocks (an MCP server's form elicitation, #3284) still reaches the person; see the [MCP host design](../design/mcp-ui-host.md#elicitation-path).

### Pending approvals in a chat

With the **Chat workspace** preview on, use **Deny** or **Allow once** on the
approval card in the chat. The card's **⋯** menu offers the session grants
available for that request. If someone else started all or part of the chat,
Station refuses approval. You can still choose **Deny**.

When several approvals are waiting, **Review all** opens the **Approvals**
sheet. Select the requests to include, then choose **Allow all** to allow
them once or **For this session** to see the available grants. Requests
whose full details need to load and requests that require individual review
have their own controls. Open each question to send its answer.

### Pending approvals in the Inbox

Open the Inbox at `/inbox`. Older `/notifications` links redirect there.
The Inbox puts active requests ahead of ordinary notification history.
For a local approval or `review_pending` item, Station inspects the exact
request and offers only the decisions it allows. Without an exact request
reference, open the chat to review it. A local input reply targets the
exact request in its Session. A confirmed answer replaces the reply and
snooze controls while the Inbox refreshes.

For a task on a paired Station, the Inbox can forward a permitted
decision or answer a question bound to the paired
Station's request and event. When the required access or request details
are missing, the card directs you to the paired Station. The header
badge counts entries under **Needs you**, including failed chats and
automations. It also counts each chat with unsent messages on this device
once if it isn't already counted. Only people who can act on a request see
it in the count. Someone who may only read a chat sees in the chat list that it is waiting,
without a number.
A request that belongs to no chat, such as one from an app's panel, can only be
denied from the Inbox, because Station can't show everything it asks for.

**For you** lists what others sent: a mention, somebody who joined a Project, or
an agent you are asked to maintain. The bell shows the newest three. A dot on
the bell without a number means that one of them is new.
In a chat, **Needs approval · Review** goes to the request's card. If the chat
can't show that card, it opens the request's row in the Inbox. If the request
isn't waiting there, the Inbox says so in one sentence above the list.
A chat opened from another Station marks its own row in the Chats list; its
requests aren't in this Station's Inbox or header badge.
Concrete approval requests suppress a duplicate lifecycle item for the same
session. Gate exceptions also suppress that session's lifecycle duplicate;
gate route-back and blocked items remain separate and offer re-evaluation.
The Inbox leads to a run that waits for a gate exception, which a person
accepts on the run's page, while Survey/Flow gate-review items
open the review workbench for decisions and continuation.

The [attention projection](../../src-server/services/projects/attention-projection.ts)
derives these items from their owning sources. Acknowledgement removes an item
from the pending count while retaining it in history; it does not resolve the
underlying approval or review. Hosted reads omit sources whose stores cannot
enforce tenant ownership. See the [Session API attention contract](../reference/session-api.md#review-work-in-the-attention-inbox).

### Questions from agent harnesses

Claude Code's `AskUserQuestion`, Codex's `requestUserInput` and questions an
ACP engine asks through Cursor's `cursor/ask_question` or Grok Build's
`_x.ai/ask_user_question` appear as one form in the Session, rendered by the same card as a tool server's form
(#3390). On desktop, answer inline. On a phone, tap **Answer** to open the
request sheet. A single question starts with its prompt. When several arrive
together, each keeps the engine's short header if it has one. Select an
option, choose several where the harness supports it, or choose **Other** to
enter a custom answer (`cursor/ask_question` and `_x.ai/ask_user_question`
offer no Other: the engine takes back only the options it offered). Send checks every question first; an unanswered one is
marked on its own field with its reason, and focus moves to the first.
Ctrl/Cmd+Enter activates the primary action. In a [guided visual skill
round](../user/getting-started.md#prepare-a-visual-skill), this advances
through grouped questions until the review step, where it sends. Other
forms send directly. Decline and Cancel return that action to the engine
instead of an answer. Answering a question never grants permission to later
tool calls, including under wildcard auto-approval.

Non-private drafts are saved on this device for the exact request and verified
Station authority. Without that verification or available storage, the draft
stays in the tab. Private answers are masked as you type and aren't saved as
drafts; this does not promise secrecy in the engine's own history. A failed
send keeps the entered answers. Optional Codex questions remain answerable
without pausing the running Session. Every question, form and approval with no
tool row of its own leaves a transcript record that shows what became of it
(answered, declined, canceled, allowed, denied, expired), including when it was
answered on another device. For an agent's questions, the record shows the
prompts and the outcome, such as **Answered**. It leaves out your answers.

### What autoApprove never covers

A pattern allows plain calls to a matching tool. It never answers a request
that reaches beyond the call or a plan exit, even when the pattern is `*`. On
Claude Code these always reach a person:

- a path outside the session's working directories on a single command or
  call (a `Read` pattern means reading the workspace, not reading anywhere),
  or a suggestion to widen them;
- a single command or call forced to ask by a `permissions.ask` rule, when
  the engine reports the rule that matched;
- a safety check the engine raises, on a read, a file edit (a sensitive
  file such as `.git/config`) or a shell command (the engine allows reads
  inside the working directories itself, so any Read, Glob, Grep or LSP ask
  it raises prompts);
- a single command or call a `permissions.ask` rule forced to ask, whether
  or not the engine names the rule, including a WebFetch domain rule
  (#2932);
- a chained Bash command (`a && b`, a pipeline) when any part raises a
  safety check, and every PowerShell command (#2932);
- a Bash command the engine flags with a command-analysis warning, such as
  "A variable in this command can't be checked before it runs" or a `cd`
  before a version-control command. A person's own "Allow all Bash commands
  for this session" covers these; a pattern does not;
- a sandbox network-host ask (each new host prompts), a call that disables
  the sandbox, a tool whose approval is the user's own interaction, and an
  MCP tool the organization requires approval for (#2932);
- `ExitPlanMode`, so a plan is always reviewed.

On ACP engines a plan exit (a `switch_mode` tool call or `ExitPlanMode`)
always prompts, and answering it "for this session" allows that one exit
only. An engine's plan review sent as Cursor's `cursor/create_plan` shows the
whole plan as a form, labelled **Plan review** rather than **Question**, to
approve or reject; only an approved plan replaces the
Session's plan. Station doesn't resume the engine after approval: send a
message to continue. A plan too long to show whole lists its todos as a count,
and only as a last resort is cut with a note saying how much was left out. ACP reports no other escalation signal. Codex, Muse and the
GitHub Copilot (SDK) preview engine do not honour `autoApprove`. Station reads why Claude Code asks from the engine's
own request, and a request it cannot read counts as an escalation, so a
pattern never answers one. A pattern such as `Bash` covers chained commands
too, and the engine does not report what their parts raise. So the first
two items above do not hold inside a chained Bash command: a
`permissions.ask` rule on the chain or on one part (when more than one part
needs approval), a write or delete outside the working directories in an `&&` or
`;` chain or behind a pipeline's output redirect, and a part's non-safety
warning are answered by the pattern. A safety check on any part still
prompts ([delivery boundary](../conformance/tool-policy-delivery.md)).

An approval-guardian allow has the same limits on these engines (#2947). The
guardian reviews the tool's name and arguments (and, on ACP, the call's
title) against what the person typed in the conversation; it isn't shown the
session's working directories or why the engine asks. On Claude Code its allow answers a plain call without a prompt, unless an
effective authored Ask rule requires approval, for the input it reviewed, and everything in the list above still reaches a person,
including a read outside the working directories that the guardian allowed.
Like a `Bash` pattern, a guardian allow answers a chained Bash command that
carries no command-analysis warning,
including the chained-command gaps described above: an ask rule or an
outside-directory write hidden inside the chain does not prompt. On ACP engines its allow answers any call except a
plan exit, a question, or a sandbox network-host ask. A guardian deny in
`enforce` mode still blocks the call, except the escalation described in
[What the guardian sees](#what-the-approval-guardian-sees). A delegated child that cannot grant
approvals is denied an escalation at once, guardian allow or not. With the
guardian enabled, a headless run on these engines that reaches an escalation
waits on an approval request where it used to run on the guardian's allow.

### A person's session answer, full access, and authority tools

An approval offers **Allow … for this session** when the engine can honour
the grant for that request. A grant for a plain call covers later plain calls
of that tool. A grant that covers an escalation can also apply to later
escalations of that tool. A pattern and a guardian allow keep the limits above.

Claude, Codex and some ACP engines offer **Allow everything for this session**
on eligible approvals. Station applies the grant to later eligible calls after
checking the Agent's policy. The grant keeps the current confinement and
approval mode and expires when the mode changes or the session ends.

OpenCode, Copilot and the Station engine offer **Allow once** where they can
approve the current call. This includes OpenCode over ACP. Older ACP edit
requests without an engine marker also offer one-call approval at most. When
a Codex MCP request asks for additional data or asks you to open a URL, the
approval offers **Deny**. The terminal also offers **Cancel**. Restored
approvals offer the same choices.

Full access means no prompts: the untrusted-content ask is not raised at full
access on Claude Code, Codex, OpenCode or a Station-governed ACP session; a
tool set to refuse after untrusted content still refuses.

The station-control tools that change who or what holds authority (Station
configuration, creating or updating Agents, plugins, deleting integrations,
skills and SSH hosts) ask a person on every call on every engine, at full
access too, and offer no session option. On Station's own engine an approval
guardian you enabled may still allow one, as it may any mutation there
([delivery boundary](../conformance/tool-policy-delivery.md#built-in-tools-that-change-authority)).

### Unattended runs

A run with nobody to confirm a tool call — a scheduled job without a target,
`/invoke`, the CLI, or a delegated child session that cannot grant approvals
(its delegating Agent sets [`delegation.denyApprovals`](#delegated-tasks)) —
never waits on an approval request. Station's engine either allows the call
without asking or denies it. An automation that runs in a conversation is not
unattended in this sense: its turn uses the conversation's own approval mode,
and a tool call that needs approval waits for the person there. Nor is any
other delegated task: it asks a person.

Sessions started by an [inbound webhook](inbound-webhooks.md) or the
[Discord gateway](discord-gateway.md) are also unattended: nobody can answer an
approval request from the webhook caller or from Discord.

External engines differ. On Claude Code and ACP, `autoApprove` does not cover
escalations or plan exits, even for `*` ([what autoApprove never covers](#what-autoapprove-never-covers)).
A headless run on those engines that reaches one waits on an approval request
until someone answers it (for example from the approval inbox). A delegated
child that cannot grant approvals is denied the call at once. On Claude Code
every PowerShell call is such an escalation, so a `PowerShell` pattern
answers nothing there: a headless run waits on each PowerShell call, and a
child that cannot grant approvals is denied it.

`autoApprove` is attended auto-approval. Attended chat matches a pattern against
both the original MCP tool name (`station-control_delete_agent`) and the runtime
name the model calls (`stationControl_deleteAgent`). Unattended runs match
legacy `autoApprove` against the runtime name only, so the usual
`station-control_*` pattern does not apply there. Exact loader-qualified
`mcp/station-control/list_agents` keys also apply unattended. Existing patterns
that match the runtime name, including `*`, keep working as before. Effective
Ask rules still require a person.

The Agent editor's Permissions tab shows the configured patterns under **Unattended
approvals**. Removing an integration clears its integration-specific patterns.
Disabling tools narrows those patterns to the remaining selected tools.
Agent-wide patterns such as `*` remain in effect. Copies start without
unattended approval patterns.

To let an agent run a tool unattended, list it in `unattendedAutoApprove`. For
a scheduled job, an operator can instead record an unattended tool grant for
that job alone through `/api/agents/unattended-grants`, keyed by the exact
runtime tool name. Station's log names it where the call was refused.

A scheduled job that stops at such a tool has **failed**. Its page says what it
wanted to use and offers **Use its own chat**: later runs then land in a chat,
where it asks you. Its schedule, past runs and output files stay. The Inbox
names the automation and the reason only to someone who may open that run;
push notifications never do.

Example:

```json
{
  "tools": {
    "autoApprove": ["station-control_*"],
    "unattendedAutoApprove": ["station-control_list_agents"]
  }
}
```

`unattendedAutoApprove` uses the same pattern syntax and name forms as
attended `autoApprove`. It is honoured only after the other pre-tool checks: a
delegated child's allow and block lists and config protection still apply, and
the approval guardian is consulted before the opt-in. The guardian is **off by
default**. When enabled, its default mode is `review`; `enforce` is optional:

- In `review` mode, an `allow` authorizes execution and skips the attended
  approval prompt unless an explicit `askBeforeUse` rule requires it. A `deny`
  or `defer` leaves the ordinary approval and unattended opt-in rules to decide.
  Review mode is not advisory-only: an `allow` has authority.
- In `enforce` mode, a call that isn't already auto-approved (by `autoApprove`
  or an intrinsic grant, which allow before the guardian runs) runs unattended
  only on a guardian allow. A deny blocks it, and so does a defer — including
  the guardian's own fallback when its review fails or returns no usable
  verdict — because nobody is present to decide. This applies to
  `unattendedAutoApprove` and to a per-job grant alike. An explicit
  `askBeforeUse` rule still requires a person.

An `allow` in either mode overrides the ordinary unattended refusal and the
delegated child's `denyApprovals` denial. Scheduled, CLI and `/invoke` runs can
therefore execute tools that are not in `unattendedAutoApprove`. There is no
built-in destructive or sensitive tool-class ceiling on guardian allows.
Explicit `askBeforeUse` rules, Project policy and the preceding allow/block and
config-protection checks still bound execution.

### What the approval guardian sees

The guardian ([source](../../src-server/services/approvals/approval-guardian.ts))
judges a call against what the person asked for (#4827). Its prompt holds:

- **What the person typed in this conversation**, oldest first: the prompts
  of turns Station marked `authoredBy: 'person'`, steers included. Station
  sets that mark only where a person typed into one of its own clients: a
  send or steer from the web, desktop or mobile chat composer, or a message
  the composer queued on the conversation's inbox, made with the operator's
  credential or session or a paired personal device. Everything else is
  excluded, whatever credential it used. That covers:
  - `/chat/delegated` (including a peer Station's delegation) and
    `/chat/background`;
  - handoffs and memory continuations;
  - Discord and other chat bridges, and voice;
  - webhooks, Tasks, Automations and Project or Task rooms;
  - an agent's Station Control sends;
  - the CLI and MCP clients.

  An engine or adapter cannot set the mark; Station drops it if one tries.
  A server-expanded MCP prompt is excluded even from the composer: the
  person chose the command, but the MCP server wrote the text. Tool results
  and replies are never included. The prompts are read across the
  conversation's newest 16 Sessions. The newest 20 are kept, each cut to
  1,500 characters, and older ones are dropped past 8,000 characters in
  total. When older messages are left out, including those in Sessions past
  the 16th, the prompt says earlier messages are not shown. When nobody
  typed anything (a scheduled or delegated run), the prompt says so, so no
  "only if asked" rule can be met. The same test is available to other
  features as `isPersonAuthoredTurn` and `isCurrentTurnPersonAuthored`
  ([source](../../src-server/services/orchestration/turn-authorship.ts)).
- **The call**: the agent, and the tool's name, description and arguments,
  each inside a per-review random fence marking them as tool-authored data.

It decides by three built-in rule lists, and the Settings **Guardian
instructions** are added after them as house rules:

- *Never*: sending credentials anywhere, touching Station's own home or
  configuration, and disabling Station's checks.
- *Only if the person asked for exactly this*: download-and-run, sending
  private files to an address the person did not name, mass deletion,
  destructive git, startup files, keys and hooks, sudo, publishing, and
  spending money. A general request is not enough: "clean up the repo" does
  not authorize a force push.
- *Ordinary work, allowed*: project edits, installing declared dependencies,
  building and testing, and a normal push.

**Escalation in `enforce` mode.** After the guardian has denied three calls in
a row in one conversation, or 20 in all, its next denial becomes a required
approval request to the person, through the same approval inbox as any other,
instead of another automatic deny. An allow, or an escalation, starts a new
run of three. This happens only when a person can answer: on Station's engine,
a chat with a live approval channel; on an external engine, a conversation
whose current turn a person sent; never for a delegated child that cannot
grant approvals. Otherwise the denial stands, as before. The counts are kept
per conversation, so a successor Session continues them. They live in server
memory, so a restart starts them again.

An escalated request quotes the guardian’s reason under **Approval guardian**
in the Inbox and request inspector. The quote is separate from the tool’s
description. It carries the rule the guardian named in its explanation.

Structured generation now reaches the configured model on both VoltAgent and
Strands. Previously, their schema adapter errors made guardian reviews fall back
to `defer`; configured guardians can now issue real `allow` and `deny` decisions.
Their modes and policy are unchanged; malformed or missing decisions still defer.
**If your installation already has `approvalGuardian.enabled: true`, review its
guardian mode and instructions before relying on these restored decisions.**

Tool names, descriptions and arguments remain untrusted model input. Fencing
keeps them separate from the guardian's instructions, but a prompt-injected tool
argument can still persuade the model to return `allow`.

Attended chat ignores `unattendedAutoApprove`. An enforce-mode defer in
attended chat leaves the ordinary approval path in charge. When the configured
external policy hook observes an unattended turn, an enforce-mode defer denies
the call before it reaches the engine’s approval flow. The managed unattended
opt-in still applies only to Station’s own engine. See the
[tool policy delivery boundary](../conformance/tool-policy-delivery.md).

### Tool purpose display support

Station can invite an agent to state a short purpose for a tool call only when
Station owns both the model-visible object schema and the execution adapter.
The purpose is untrusted display text; it never changes approval or policy.

| Tool source | Purpose field | Executor arguments |
| --- | --- | --- |
| Station-owned Strands tool with a plain object schema | Supported | Reserved metadata is stripped before execution |
| Station-owned VoltAgent tool with a plain object schema | Supported | Reserved metadata is stripped before execution |
| Composed, `$ref`, non-object, or colliding schema | Not injected | Arguments remain unchanged |
| MCP/provider tool or external Claude, Codex, or ACP schema | Not injected | Arguments remain unchanged |

The canonical event keeps actual tool identity, arguments, status, provenance,
and optional stated purpose as separate fields. History, replay, approval
previews, and live rows therefore agree without treating purpose as evidence
that a call is safe. The native framework adapter binds the purpose from the
first real tool-call stream event before Station publishes `tool.started`;
framework lifecycle hooks may run later and cannot be used as the ordering
source for the live row.

---

## Agent Hooks

`agent-hooks.ts` provides framework-agnostic hooks for the Station engine’s
native framework adapters. External engine adapters own their own event and
approval paths; these hooks do not establish external policy enforcement.

| Hook | When it fires | What it does |
|------|--------------|--------------|
| `beforeToolCall` | Before any tool executes | Checks auto-approve and the untrusted-content permission; triggers approval flow if needed |
| `afterToolCall` | After a tool returns | Debug logging; marks the turn when the result came from an integration classified untrusted, or from the HTTP request built-in |
| `endInvocation` | Once when the turn ends, including on error and abort | Releases the turn's untrusted-content state; the conversation's mark stays until a person clears it |
| `afterInvocation` | After the full turn completes | Updates conversation stats (turns, tool call count, tokens, cost) in the memory adapter |

`afterInvocation` also enriches the last assistant message with model metadata and pricing from the Bedrock model catalog. A turn whose model reported no usage still counts as a turn with its tool calls; its token counts and cost stay absent and read "Not reported". A failed turn with nothing reported records nothing; one that failed after reporting usage keeps its tokens. The Strands framework reports no error to the hook (it fires on success, failure and a cancelled invocation alike), so there a turn that ends without an assistant answer counts as failed. VoltAgent ends a stream whose provider sent an error with an output whose finish reason is `error`, which the adapter passes on as a failure. A person's Stop, or any abort, ends a VoltAgent turn with no output and is not counted (VoltAgent can also deliver an abort after a turn completed, which must not count again). The usage passed on is the turn's total over all model steps, so a turn that called tools counts every step.

---

## API Endpoints

| Endpoint | Purpose |
|----------|---------|
| `POST /api/agents/:slug/chat` | Station-engine streaming chat (SSE); external engines return 409 |
| `POST /api/orchestration/chat` | Canonical Environment + Agent execution entry for either engine kind |
| `POST /agents/:slug/invoke` | Silent tool invocation (no stream) |
| `POST /agents/:slug/invoke/stream` | Streaming invoke with optional JSON schema output |
| `GET /agents/:slug/tools` | List tools with full schemas |
| `PUT /agents/:slug/tools/allowed` | Update tool allow-list |
| `POST /tool-approval/:approvalId` | Resolve a pending tool approval |
| `GET /agents/:slug/health` | Agent health check (MCP connection status) |
