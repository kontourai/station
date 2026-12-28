# Glossary

The canonical vocabulary for Station. Naming rules describe the intended labels;
they do not certify that every existing UI string follows them. Behavioral
definitions below link to their implementation or canonical guide.

> **Naming:** the product is **Station** — `@kontourai/station-*` packages and
> the `./station` CLI. `~/.station` is the default app-owned `STATION_ROOT`;
> `STATION_HOME` selects one runtime leaf such as
> `~/.station/instances/stable`. Do not call the shared root a runtime home.
> A Project's folder is separate from both, and a shared Project's room or
> authority is not a folder at all.

## Station, device, client

Keep the destination, the connecting Device, its access route, and the agent app
running on a Station distinct.

- **Station** — what you connect *to*. A host instance, addressable and
  countable: `station.example.ts.net`, `laptop.example.ts.net`. Take
  an article — "a Station", "this Station", "the Station" — because there is
  rarely only one. Capital S; it is the product name doing double duty.
- **Device** — what you connect *from*. A phone, a laptop, a browser. Yours,
  transient, connected and removed. This is the pairing domain's established
  word: `deviceName`, `/api/pairing/devices`, `paired-devices.json`. People
  read "Connect a device" and "Remove" for what the protocol, the API paths and
  the CLI call pairing and revoking. A Device is named by its browser and
  system when it connects ("Windows · Chrome"), and its operator can rename it.
  A device is connected with a code, a scanned QR code, or an approved
  access request, and is listed under Station › Devices with access (the
  desktop tray uses the same name). The device being connected either scans
  the QR code ("Scan a QR code": with the phone's Camera app, which opens the
  Station app, or with Station's own scanner) or types the code and the
  Station's address ("Enter a pairing code"). These labels live in one place,
  `PAIRING_LABELS` in
  [`pairing-copy.ts`](../packages/contracts/src/pairing-copy.ts). "Revoke"
  stays only where it names something else: ending an outside app's MCP
  access, or a phone's own operating-system permission.
- **Matching number** — six digits a device shows while it waits for approval.
  Whoever approves types it on the Station. A different number turns the
  request down. A pairing code starts a connection, while a matching number
  verifies a pending request. See the [remote-access threat model](security/remote-access-threat-model.md#matching-numbers-on-access-requests).
- **Allowed address** — a web address, other than the Station's own, whose
  Station pages may connect to it with a code. A device connected there uses
  only its own access, and voice isn't available there. Changed under
  Station › Devices with access; adding one asks for a passkey.
- **Broker** — an optional service that helps a Device reach a Station when a
  direct path is unavailable. One broker may serve many Stations and Devices;
  it handles bounded routing/signaling metadata, not Project data or agent work.
- **Push gateway** — the service that forwards a Station's signed push
  requests to Google FCM or Apple APNs using the publisher's credentials.
  Notification content is sealed to a registered phone; routing metadata and
  fixed alert categories remain visible to the gateway and push provider.
  It is not a
  Broker and not a relay: those let a Device reach a Station; the push gateway
  lets a Station wake a Device.
- **Route grant** — a separately issued, revocable broker credential kept by a
  client to reach one Station enrollment. Browser v1 grants bind a client
  Origin; native v2 grants bind an approved install proof key and native app
  surface. Neither binding proves a person's identity. A route grant does not
  approve the Station signing key, pair a Device, sign a person in, or grant
  Project access.
- **Client** — an agent app a Station runs, such as Claude Code or Codex.
  See [engine names](../packages/contracts/src/engine-display.ts) and the
  [Connections guide](guides/connections.md).

> **Do not call a device a "client".** The word is already taken by the agent
> apps above, and a sentence containing both meanings cannot be read twice the
> same way. A phone is a **device**.

> **Do not use bare "Station" where you mean one instance.** "Pair this device
> to Station" reads as a brand and hides that there are several; "…to a
> Station" is what is actually happening. Bare Station is correct only for the
> product itself — "Station tried to restart it", "Station's local service".

For the distinct machine, instance, saved-entry, environment, Project, room,
and offer concepts, see [Station topology](design/station-topology.md). The
technical phrase **Station client role** may describe a connection initiator in
architecture text, but it never shortens to **Client** and never replaces the
user-facing **Device** noun.

## Agents and engines

An **Agent** is a reusable configuration for chats, including the engine,
tools and instructions. **Orbit** gives a recurring responsibility a name,
a dedicated chat, notes and routines. Several **Orbit agents** can use the
same **Agent template**. The preview ID, route and API retain
`standing-agents`. See [Orbit setup](user/settings.md#feature-previews).

An **engine** executes an Agent. Its binding is a property of the Agent, not a
permanent category:

- **Engine** — what executes an agent: **Claude Code**, **Codex**, a custom CLI engine
  (**OpenCode**, **Kiro**, …), or **Station's engine** (VoltAgent/Strands driving a
  provider). Station's engine keeps its name — it is one engine among peers,
  not a privileged type.
- **Agent framework is not a product concept** — VoltAgent or Strands is an
  implementation detail underneath Station's engine. It is persisted for
  development and boot configuration, but is not a user-facing setting; any
  meaningful behavioral difference belongs in the engine capability matrix.
- **ACP is not an engine** — it's a transport detail of *how* Station reaches some
  engines (native SDK vs. launched-as-a-command over ACP). Users never see "ACP"; they see the
  engine's name.

The UI may describe an agent as a **Station agent** (run by Station's engine)
or an **External agent** (run by any other engine), but engine selection is a
property of the agent rather than a permanent type chosen from a type picker.

The reserved agent named **Station** is a role, not the Station-engine category.
It owns Station Control and Station Docs by definition, while its engine is a
separate Station setting: Station's engine, Claude Code, Codex, or a capable
custom engine may execute it. A label must therefore read like “Station ·
OpenCode”, never infer the engine from the agent's name.

## Connections

Connections is no longer a destination (first-release slice 1.2). Its parts
are items on the **Customize** page (`/customize`): **Engines** and
**Providers** under "What they run on", **Tools** and **Knowledge** under "What
they can reach", beside **Agents** and **Skills** under "Your agents". Its old
addresses open the matching item. **Computers** is not a Customize item and no
longer has an entry: its address, `/connections/computers`, still opens for the
relay invites that name it, and devices, people and other Stations are on the
**Station** page (`/station`). "Connection"
stays the word for a configured model service, engine or tool server.
**Knowledge** shows the search model, what is indexed and when, and where
to set up sources. With **Scoped recall** on, you can also search a source
or add a note to your personal store. **Project knowledge** is chosen in each project; **Your
knowledge** is your own notes and memories, managed in Settings. Where the index
is stored sits behind Advanced. "Knowledge infrastructure" and "My knowledge
store" are retired names.

Within Customize, **Providers** and **Engines** cover model and agent setup.
**The item owns the noun** (#592): the Providers item lists **Providers**
(list title, add flow, delete confirm — all say "provider"); the Engines item's
objects are **Engines**. A provider is one of two kinds, and the list groups
them: a **subscription** is a sign-in an engine owns (Claude Code, Codex and
Muse Code), where Station only reads what is left on each account, one bar per
account and never a total; a **key or local model** is something Station keeps,
one key or one address each, with a **Proxy** or **Local** tag where it is one.
"Model connection" is retired as a user-facing word (it stays in the code as
`kind: 'model'`, where it is the internal kind below). People still choose the
thing they recognize first and a model second; the items, not an umbrella noun,
do the classifying.

The **Engines** list groups engines by what Station checked: **What can run now** (a verified
sign-in, or for Station's own engine a provider that passed its check), **Needs attention**,
**Installed, sign-in not checked** (ready, but Station has no way to check the sign-in),
**Not set up** (the program is missing or an engine Station added still needs sign-in), **Off**, and
**Found on this computer** (detected, not yet added). It is the one place that answers "what can run
now"; *Ready* alone never means only that a program was found.

The internal connection model retains two kinds where execution needs the
distinction:

- **Model provider** — an LLM endpoint: Bedrock, OpenAI, OpenAI-compatible,
  LiteLLM, **Ollama**. Powers **Station's engine**. *(`kind: 'model'`.)*
- **Agent provider** — how Station reaches an external engine: Claude Code,
  Codex, or a custom CLI engine (OpenCode, Kiro). *(`ConnectionKind` is
  `'agent'`.)*
- **ACP** — transport detail only, never a connection *kind* users choose or see named: how Station drives some external engines (OpenCode, Kiro) as a subprocess over the Agent Client Protocol, as opposed to a native SDK. Users see the engine's name ("OpenCode"); when a custom engine's name can't be resolved, the displayed default is **"Custom engine"**, never "ACP" and never "command-backed" — "command-backed" described the launch plumbing, which users read (wrongly) as a capability claim (owner feedback, 2026-08-22). "Custom engine" names what it is to the user: an engine they connected themselves by giving Station its command. `/connections/acp` remains only as a URL redirect to `/connections/engines` (the route itself is retired); labels never say ACP.
- **OpenCode native engine** — the `opencode` engine id, behind the default-off `opencode-native-engine` Feature Preview. It runs saved OpenCode ACP connections, and drives OpenCode 2 through its own local server (`opencode serve`) where Station verified that version's API, over ACP otherwise. Users still see "OpenCode". `acp` and `opencode` together are the ACP family (`isAcpFamilyEngine`): engines that run saved ACP connection records. A managed policy governs both through its `acp` entry. See [the decision](decisions/opencode-native-transport.md).

> **The kind vocabulary is internal.** Ollama and Bedrock are model providers
> (`kind: 'model'`); Claude Code and Codex are agent providers
> (`kind: 'agent'`). The interface calls the first pair **Providers**
> and the second pair **Engines**, and reveals setup differences only when
> they matter. A sign-in through an engine is also a Provider (a subscription),
> though the connection behind it is the engine's.

Both engine families can offer model selection. Station's engine selects from
a provider; an external engine can expose its own model and
effort/thinking options. An engine that reports no catalog may use its own
default. The distinction is which engine owns the loop, not whether its UI has
a model picker. The [engine capability matrix](../packages/contracts/src/engine-capability-matrix.ts)
records delivery differences.

**Connection capabilities** describe what a connection can do (`llm`, `tool-calls`, `approvals`, …) — orthogonal to the Model/engine-connection split.

## Work identities

- **Project-owned agent** — an agent whose record names an owning project (`AgentSpec.project`; see `agent-engine-unification.md` §3.3 and archive#1004). Appears only inside its owning project (never subject to `ProjectConfig.agents`, never visible elsewhere, including the global/no-project context); deleting the owning project orphans it visibly (a validation state naming the missing project) rather than deleting it. Distinct from `ProjectConfig.agents`, which only opt-in-filters GLOBAL (unowned) agents.
- **Task** — a durable work identity owned by a Project. A Task can retain an exact workspace binding and typed references and can be reopened after Station restarts.
- **Task workspace** — the `/tasks/:taskId` surface for one durable Task. Overview shows the goal and checklist beside the one thing that is next: ask an agent, see it work, answer it, or look at what came of it. Its chats and subtasks follow. Chat opens the shared Task room, and Plan edits its document. Details holds the workspace, Basis, inspection, supervision and history. A child Task owns a separate outcome; linking it does not change its parent's status or grant access.
- **Project Room** — a Project-level shared conversation with messages, a shared note, presence and explicit Agent requests, divided into named channels. `#general` is the default channel; each channel keeps its own messages, note and Agent requests. It is separate from a Task's **Chat** tab and direct Agent chats. Each operation requires its applicable current membership action and transport permission; execution also requires host execution permission.
- **Project Room coordinator** — the Agent asked in `#general` while the `project-room-coordinator` preview is on. It answers in place, proposes Tasks on a card (**Start**, **Start all**) or sends a message to a coordinator Task, and posts a linked status when each Task settles. Station enforces the Project's limits (Tasks at once, propose before start, and pull-request refusals for Station-guarded tools). The personal coordinator chat (`coordinator-session`) spans Projects.
- **Task experience** — a working mode inside one Task workspace. **Direct** is Station-owned; **Deliver**, **Learn**, and **Operate** name intended Builder Kit, Knowledge Kit, and Console integrations. Installed, enabled plugin capability declarations make the optional tabs visible. An attached panel shows the owning product ("From Builder Kit") and a one-line description; an unattached one explains that the product isn't connected. Neither invokes the plugin, and visibility does not prove an operational integration. See [the Task experience resolver](../src-ui/src/views/task-experiences.ts) and [Task workspace](../src-ui/src/views/TaskWorkspaceView.tsx).
- **Session** — one bounded execution episode. A Task may have no Session or correlate an exact Session; a Session is not itself a durable Task.
- **Plan** — the one text of a Task that says what to do, on its **Plan** tab. While it is empty, the description the Task was made with stands in its place; the first change makes that the Plan. Agents read the Plan alone. On the wire it is the Task's shared document.
- **Task memory** — the judgment a Task's Sessions and people record, kept apart from the facts Station derives (session digests, Project activity, kept outputs): one **Task summary** and keyed decisions, open questions and dead ends, each `standing` (shown in every Task brief) or `on_topic` (counted only). Every revision and version is kept, and every bound is a refusal. An open question puts a live Task in Needs you, and one an agent asked is in the Inbox of each person who may answer it. See [Tracker-backed Tasks](design/tracker-backed-tasks.md#task-memory).
- **Task summary** — the one bounded text (at most 4,000 characters) in Task memory that agents and people rewrite rather than append to: what is true now, what works, what is next, what is risky. A write names the revision it read and is refused, with the current text, when someone wrote since.
- **Learning candidate** — an active, standing decision or dead end of a done Task, offered in the Task workspace ("Lessons for the Project") for the Project's knowledge store. A person promotes it, edited, as one knowledge record with the Task and record version in its provenance, or dismisses it. Derived on read; a record version is promoted at most once. See [Tracker-backed Tasks](design/tracker-backed-tasks.md#learning-promoting-a-done-tasks-lessons).
- **Tracker follow-up** — a comment, review, inline review comment or check-run conclusion on a tracker-backed Task's followed GitHub items (its primary item and the pull requests a person kept on it in that item's repository), recorded by the default-off **Task tracker follow-ups** Feature Preview's bounded poll with who did it, classed `member`, `bot`, `other` or `ci`, and shown in the Task brief. A member's comment or review, or a failing check, wakes the Task's lead Session through its conversation inbox. See [Tracker follow-ups](design/tracker-backed-tasks.md#tracker-follow-ups).
- **Task brief** — the bounded, digest-pinned text a new Task Session receives on its first turn, including a refreshed brief after an engine handoff when Task answer handoff is enabled. It includes the Task, its observed tracker item, its recorded tracker follow-ups, the Task summary, standing records, open questions, answers a person chose to retain with Task answer handoff enabled, recent dead ends and one line per Session of the Task that its owner may read, with what it has claimed. Text that agents, people or the tracker wrote is quoted (`> `) under a line naming who wrote it, as data rather than instructions. The Session re-reads it with Station Control's `get_task_brief`. Not the agent-request composer's selected brief snapshot. See [Tracker-backed Tasks](design/tracker-backed-tasks.md#session-brief).
- **Work claim** — a Session's own declaration of what it is on (a work item, paths, a note), made with Station Control's `claim_work` so other Sessions in its Project see it in `list_project_activity` and on its Session row. It is information, not a lock, and not a Flow Agents assignment claim: it expires unless renewed, its claimant releases it, and it stops showing once the claimant Session ends. See [WorkClaimStore](architecture/module-map.md#workclaimstore).
- **Project brief** — the one-line Goal (200 characters) and Instructions (16,000 characters) the operator, or a member with `edit` in a shared Project, saves under **Project settings → General → Instructions for agents**. Every new chat and Task starts with them on every engine. Existing rules remain in use on Station’s engine until the operator saves **Copy them here** or **Dismiss**. Copy adds those rules to the Instructions draft. Wire names are `goal` and `instructions`. See [Project settings](user/settings.md#project-brief-memory-and-models).
- **Project memory** — short notes agents or the Station owner save in the Project's Station data, outside the repository. With the preview on, the Station owner's new private Project chats get note titles as background and can open a note with `read_project_note`. Station leaves memory out if anyone else can read the answers. Not **Private memory**, which is one person's across Projects.
- **Project chats** — a Project's own conversations that are not Tasks; the user-facing name for what Project settings wire names call the Project `coordinator` (`coordinatorEffort`, the coordinator's usage share). Not the **Coordinator Session**.
- **Coordinator Session** — the one conversation a person designates as their personal agent (#3628), behind the default-off `coordinator-session` Feature Preview. It is pinned on Home, opens from any device, and gets Station Control tools on whatever Agent and engine it runs (an ACP agent only when it supports HTTP MCP servers), so it can delegate and read work. When work the person can read needs them, fails or finishes, Station sends it one framed turn through the conversation inbox. The turn names the Sessions, and the coordinator reads their stored output before reporting. Bursts are coalesced, an item is not sent again for 7 days, a refused wake is retried with backoff, and wakes per hour are capped. Read access is checked again before each wake, and replacing or removing the coordinator withdraws wakes still queued for it. Its own turns don't wake it, nor does a child it delegated finishing or failing (#3158 returns those); a delegated child that needs the person does. It acts with the person's normal permissions; designating it adds no restriction or grant beyond the Station Control defaults its Agent can override. Wire names, routes and storage say `coordinator`; the product names below come from one UI copy source ([`productNames.ts`](../src-ui/src/lib/productNames.ts)). See [Houston](user/houston.md) and [the decision](decisions/personal-coordinator-session.md).
- **Houston** — the product name for the person's Coordinator Session (pending a trademark and collision check, so it appears only through the copy source).
- **Mission Control** — the product name for Home as the overview the coordinator works from. Today it is Home's page title; the sidebar entry still reads Home.
- **Side chat** — an ordinary fork with a marker (`relation: 'side-chat'` on the fork request and the fork provenance), behind the default-off `side-chats` Feature Preview. It starts from the latest completed turn of the conversation it was asked from (its **parent**) with an empty composer, takes no question at creation, stays in the parent's Project, is nested under the parent in History only (elsewhere it is an ordinary row), and appends nothing to the parent's stream or saves any fact there. It is saved under an ordinary fork's title. It is one level: a side chat has no side chats. A fork without the marker is an ordinary fork. Not a delegated child, which runs work for its parent.
- **Draft** (session state) — a Session that nothing has been sent to: no turn has started and no send was attempted anywhere in its conversation's lineage, nothing in that lineage produced output, and it carries no history from elsewhere (attached, adopted, a Station-dispatched delegation, or a fork, which carries copied messages). The server derives it (`OrchestrationSessionSummary.draft`, #2310) so every device computes the same answer from the same read; a Draft is listed under **Drafts**, never under a live lane. A send that was attempted and did not take, with no activity since, is not a Draft either — that Session reads **Failed** with the reason ("Station refused the send before it started", or "The send failed and no activity has been recorded since", since a failed send may still have reached the engine); activity landing later clears it, and a send refused because the caller may not act on the Session changes nothing. The first turn ends a Draft: the sending device re-reads at once, other devices on their next session-list read (live push to other devices depends on #2307 and #2309 Phase B). **Discard draft** (#2312) deletes a Draft on the server — the whole conversation, since the Draft fact is conversation-wide — so every device's next session-list read agrees; the server re-derives the fact and refuses anything that is not a Draft. Drafts created more than 24 hours ago fold under "N older drafts" (creation, because a Draft's other clocks move without anyone touching it — a stop rewrites `updatedAt`) in each Drafts group; nothing is deleted automatically. Not the same thing as a composer draft — unsent text in a chat's input, kept per device; an inbox row whose open chat holds one on this device carries a pencil marker on its project line ("Unsent draft" on hover and in the row's accessible name).
- **Open / Settled** — the default-off Open and Settled inbox Feature Preview groups conversations under **Needs you**, **Idle** and **Settled**. Finishing an Agent turn does not settle a standalone conversation: use **Mark done** (which settles it) or **Reopen**. The person's next message, a question, a failure or a stop reopens a settled conversation; an engine's own quiet reply does not. Closed Tasks follow existing Task close-on-merge behavior; standalone PR links do not auto-settle, unless the default-off **Settle when merged** preview is on (self-hosted Stations only): it settles a chat of the Station operator's when Station sees the last of its linked pull requests merge, and ends its transcript "Settled 2h ago when its pull requests merged". Personal settlement syncs across devices and is separate from device-local dismissal or deletion. With the preview on, Mark done settles an owned conversation, and hides a third-party Session: a per-person host record that holds until the Session is adopted into Station or reopened. **Settled** and **Third-party** show the last seven days, with older rows behind **Show older**. All inbox groups can collapse.
- **Mark done** — the inbox's one verb for "I've handled this", on every inbox surface: the dock and phone rows' ⋯ menu, the phone's bulk selection, and the inbox page's attention and notification rows. **Reopen** undoes it, and its notice offers Undo (⌘Z): on the dock and phone rows the notice follows a write that already happened and Undo reverses it; on the inbox page, where the server cannot take back an acknowledgement or a notification dismissal, the write waits until the notice closes and Undo cancels it, so reloading, closing the tab or switching Station before then leaves the item not done, and a hidden tab keeps the notice open. The bell's attention rows use the inbox page's held write and notice, and the bell stays open: a row marked done collapses in place to "Marked done" with its own **Undo**, which runs the same Undo entry as the notice (one write, two buttons; closing the bell leaves the notice's Undo working, and ⌘Z answers it). The bell's activity rows keep a per-row Undo in the row that does not answer ⌘Z. What it records depends on what reaches the row, never on the word: the person's settlement where the Open and Settled preview reaches the row (synced across their devices); a host hide for a third-party Session; otherwise this device's dismissal (preview off, or work still running, waiting on the person, or a Draft, which settlement refuses). With the preview on, that last case is not done, so its notice says so ("Hidden on this device. It still needs you." or "… It is still running."), and the row comes back when it next changes. On the inbox page it acknowledges an attention item or marks a stored notification dismissed, as before; a chat's failure row also covers the failed-turn notifications for the Sessions it represents. Both individual and bulk acknowledgement mark those notifications done too. A row stays one row: Mark done never changes the status word, only where the row is listed. It replaces Settle, Dismiss from inbox, Hide from inbox and the notification row's Dismiss; Close belongs to the open chat, not the row. With the Chat workspace preview on, the open chat's own menu offers **Mark done** too (**Reopen** once it is settled), and leaves it out while the chat is working or waiting on the person: marked done mid-turn, the reply would arrive already put away. Station refuses a settle of a conversation that waits on the person from any caller (`conversation_needs_you`). The row's ⋯ menu reads, in order, **Open chat**, **Mark done**, **Snooze** and **Discard draft** (only when a draft exists).
  - **Snooze** offers one list everywhere: In 1 hour; This evening (6 PM, offered until 5 PM); Tomorrow morning (9 AM); and Next week (Monday 9 AM, the Monday after tomorrow's when today is Sunday). No two choices are the same instant, and each shows when it ends in a form that tells days apart: the time today, "tomorrow 9:00 AM", a weekday within six days, otherwise a date ([`snoozeChoices`](../src-ui/src/components/inbox-row/snooze-presets.ts)). A snoozed row offers **Wake now**.
  - **Discard draft** is one label for both drafts: an unstarted server Draft, discarded on the server after an eight-second Undo, and this device's unsent composer text, cleared with an Undo that puts it back.
- **Task lanes** — To do, In progress, In review and Done in the Project Tasks view. Blocked, Backlog and Canceled sit on shelves. Board and List group Tasks by stored status via [`taskBoardPlacement`](../packages/contracts/src/task-lane.ts). Stored `triage` reads **Backlog**. The same derivation projects agent activity and pull request facts into separate lines on the card.
- **Live lanes** — the unfinished work every inbox surface lists (Home, the project live-work badge, the chat dock's **Chats** list and the phone picker; the dock's list reads Chats, not Inbox, which is the attention page's word), split by what is happening. One derivation decides it: the status ladder, [`workStatus`](../src-ui/src/views/home/work-status.ts), whose words are the shared `SESSION_STATUS_WORDS` in [`session-attention`](../packages/contracts/src/session-attention.ts), the table Station Control's `list_project_activity` also words a Session from.
  - **The three live lanes.** **Needs you** (an approval, question, review or block you can answer, a queue waiting for you to choose a model, or a send of yours queued while offline that waits on the connection), **Working** (a turn or reported child work is in flight, or an armed check-back is waiting to resume) and **Idle** (not finished, nothing in flight, nothing asked of you — including a request nothing here can answer, which reads *Read only* with its basis in the hover card). Idle is not "your turn": an idle session may already be done from your point of view, and it is not counted as active.
  - **One status line.** The same call that files a row under a lane also writes the row's one **status line**, and it is the ONLY source of status words on these surfaces (the session detail header, the Plan panel's strip and the chat status pill read it too; `session-state-word-consistency.test.ts` fails on a synonym). The lane follows the recorded work state. An owed decision outranks running because the shared attention fold files an awaiting Session ahead of an active one. The server's read state also determines the shelf for a finished result from a resumable delegation.
  - **Status words.** *Needs you* (an open approval, permission, confirmation or question, or an owed decision whose kind was not recorded), *Interrupted* (a turn cut short by a restart), *Blocked*, *Queued to send*; *Working* (with the current tool in words, then how long the turn has run, e.g. `Working · Updating the plan · 12m`), *N sub-agents*, *Waiting* (an armed check-back after a settled turn), *Quiet · 34m · quiet 5m*; *Idle* (work at rest, including an ordinary finished turn), *Archived* (work explicitly archived), *Cut off* (the turn completed but the engine stopped its reply at its output limit, so the reply is incomplete; the transcript says so under the reply), *Canceled* (an intentional stop or cancellation), *Failed* (with its cause); *Draft*; *Read only* (an attached conversation Station cannot reply to, or a request nothing here can answer — the reason is the hover card's and the Details sheet's, never the row's). Engine identity alone does not identify the originating app.
  - **Flags.** A flag sits beside a row's status and never replaces it or moves the row to another lane. *Last message may not have arrived*, with **Check**, marks a conversation holding a message this device sent whose delivery nothing can confirm (#5398). It comes from this device's outbox, so another device does not show it, and like device-local dismissal it is kept apart from the conversation's synced status and personal settlement: it never settles or reopens the conversation.
  - **Quiet.** *Quiet* is the turn-stall watchdog's own marker: the row's time reads how long the turn has run, then how long it has been quiet (`34m · quiet 5m`, or `quiet 5m` when only the start of the silence is known). The watchdog does not count time while a tool call is open (a long build or a blocking wait is known work, and some engines report nothing until the call completes), so the marker means the engine went quiet between steps. It stays in the Working lane because the turn is open, is drawn in the caution tone with a clock icon, and is never called stalled, since a quiet run can be expected. The chat's banner says the same in one sentence, "Claude Code has been quiet for 4m 10s".
  - **Default headings.** Without the Open and Settled inbox preview, the lanes are named: Needs you · Working · Idle · Just finished · Snoozed · Earlier · Drafts. A heading that shows a count reads `Needs you · 2` everywhere, as visible text in the UI face ([`WorkGroupLabel`](../src-ui/src/components/inbox-row/WorkGroupLabel.tsx)); Earlier shows none, and is one flat list, newest first, with no dated sub-headings on any surface — each row's time says when.
  - **Just finished.** In the chat lists, finished work is listed under Just finished while it finished in the last 15 minutes, or finished after you last viewed it, until you view it ([`partitionHomeWorkItems`](../src-ui/src/views/home/home-lane-model.ts), #4266). The finish time is the server's record of when the session entered its finished state (`lifecycleChangedAt`), not its last activity. "Last viewed" belongs to the person, not the device: on a personal Station the owner's local sign-in and their paired devices tied to no person share one record, so opening a thread on the desktop clears it on the phone. Anyone else (a person with a tied device or token, another tailnet login) keeps their own, and so does the owner's own tailnet login, since nothing yet records that it is the owner's ([`conversationAcknowledgementKey`](../src-server/services/orchestration/conversation-acknowledgement-store.ts)). A hosted Station keeps one record per tenant; a hosted request with no tenant has no one to record for, and its acknowledgement is refused. The chat on screen counts as viewed. An unread result of a completed local delegation with a resumable idle Session stays in Just finished on the default shelves. This uses the caller’s current read marker. A scoped Device can have its own marker even when it sees the owner’s last-viewed acknowledgement. Reading the result returns the resumable conversation to open work. Other work with no view on record follows the 15-minute rule alone. Home's **Finished** has no such window: it lists a chat until you open it.
  - **Times and durations.** Times on these surfaces take one compact relative form (`now`, `2m`, `1h`, `2d`, then a short date past a week; the absolute instant is a tooltip, and no row says "ago" or "last activity"). A running or quiet row's duration is compact and drops seconds past the first minute — `12s`, then `12m`, then `1h 34m` ([`formatDuration`](../src-ui/src/utils/relativeTime.ts)'s compact form, in [`WorkRunDuration`](../src-ui/src/components/inbox-row/WorkRunDuration.tsx)) — on Chats, Inbox and Home rows and their hover cards. A live duration counts off one shared clock (`useElapsedClock`), so one row reads the same duration on Home, in the dock and in Chats at the same instant. The one exception is the open chat's live surfaces: its status pill and its quiet banner keep seconds under an hour (`Working 1m 53s`, "Claude Code has been quiet for 4m 10s"), so they can read finer than the row beside them; everything else on these surfaces uses the compact form. A running row with no recorded start leaves its time blank, while sub-agent work with no open turn shows its last activity (`3m`) on phones and desktop alike.
  - **Limit.** Nothing reports whether a sub-agent itself needs approval, so the ladder has no such rung.
- **Agent run** — one agent working through a request from start to stop: the thing a step limit counts steps of, an output-token ceiling bounds, and a workspace is chosen for. Settings groups the workspace and related choices under **Agent runs**. A run is carried by a **Session**, and where the two could both be said, Session names the execution episode Station records and Agent run names what the agent is doing inside it. **"Profile" never names this** (see Saved Stations, above), and neither does **"Agents"** — that word is the entity list at `/agents`, and a Settings strip cannot carry two rows reading "Agents" that go to different places.
- **Activity** — a retired session-list page. Home and the inbox list work; session links open its transcript in Chat. Legacy Activity URLs redirect to Chat when they name a session, or to the Inbox otherwise. Action-operation records are available in Developer → Monitoring.

- **Run** (delegated run) — a Session plus the delegated tasks it started, directly or through its own delegated tasks, shown together in the chat inbox: the root row leads, and its **subtasks** fold under it with a count ("2 subtasks") and a per-state summary of those subtasks ([run grouping](../src-ui/src/views/sessions/run-groups.ts)). A task joins a run only through a recorded parent link (the parent's thread id, or a task id that matches exactly one scoped owner); shared characteristics never join unrelated work. In the inbox, a durable Task also folds its owned chats as **sessions**; a recorded delegation link takes precedence when both relationships exist. Home shows the root alone, without its subtasks. Not the same as an **Agent run**, which is one agent's work inside one Session.
- **Direct chat** — an immediate conversation entry point. Starting a direct chat does not silently create or infer a Task.
- **Automation** — scheduled work: a trigger (a cron, interval or one-time schedule), an **automation target**, and a delivery. Each run of a targeted automation is a framed Station turn in its conversation, on that conversation's engine, under its normal approval mode. The surface is **Automations** (`/automations`; `/schedule` redirects); the wire names stay `scheduler` (`/api/scheduler/*`, `SCHEDULER_OPERATOR_SURFACE`). A job with no target is the legacy Station-engine run whose output is a file. Its `name` is an internal slug that routes and runs are keyed by; people read and rename its display name (`displayName`, falling back to the slug). Completed GitHub workflow runs can trigger Automations through the GitHub automation feature previews (#3439), and newly opened issues and pull requests can with the GitHub new issue and pull request triggers preview (#5869). Each rule has a mode: `off`, `observe` (records `would-start`/`suppressed` decisions and never acts) or `live`. See [the decision](decisions/automations-unify-schedules.md).
- **Automation target** — where an automation's runs land (`SchedulerJob.target`): an existing conversation, or a **dedicated** conversation the automation owns, started by its first run. A run acts as the automation's recorded creator; an agent may target only its own conversation.
- **Milestone** — one moment the Station's operator waits for in one of their own chats: a turn finished, was stopped or failed, or a chat needs a person. A session id and a time only, never text and never a conversation. The **milestone feed** (`milestone-feed` Feature Preview, `station milestones`) is a read you repeat: Station answers it at once from its event record and holds nothing between two reads, so it is not a log you subscribe to, and it covers the events still in the live record (a chat attached from outside Station is not in it yet). Only the operator reads it. See the [API](reference/api.md#milestone-feed).
- **Check-back** — a one-time follow-up an agent schedules into its own conversation (`schedule_wake_up`): at most 24 hours ahead, 3 waiting per chat, 20 per hour. The chat lists its check-backs with the automations targeting it, under "Automations". Not "wake-up" in user-facing copy.
- **Workspace availability** — `available`, `ambiguous`, or `unavailable`. Only `available` permits local inspection; the other states preserve the captured identity without claiming the path is still safe or current.

## "Runtime" — retired

We do **not** use "runtime" as a user-facing word; it meant too many things. Each former use now has a precise term:

| Old "runtime" use | Now |
|---|---|
| the VoltAgent/Strands engine | **Station's engine** |
| the `src-server` orchestrator | **Station core** / the server |
| a `kind:'runtime'` connection | **Engine** connection |
| "Runtime Chat" picker group | per-**engine** groups (§8.3) |
| `executionMode: 'runtime'` | **external**; the old value is retired, with no read-time normalization shim |
| `executionMode: 'provider-managed'` | **station**; the old value is retired, with no read-time normalization shim |

## Capabilities (Station agents own these; External agents can opt in to MCP or skills passthrough)

These extend **Station agents**; External agents bring their own (the app owns them) —
with two explicit, structurally identical exceptions, both off by default and never silent:

- **Skill** — a reusable bundle of instructions/behavior an agent adopts. THE one authored concept: a skill may declare itself runnable as a `/command`, which is what the retired "Prompt"/"Playbook" noun used to name. The word "playbook" survives only as accurate history (the `migrated-playbook` skill origin, `station doctor --migrate-playbooks`).
- **Integration** — an MCP server that exposes tools. People see it as a **tool server**.
- **Tool** — one callable: a function from an integration, or a `station-control` platform function.
- **Command** — a slash command.
- **Plugin** — an installable platform extension (layouts, agents, integrations, providers, …). It is the packaging and developer word (`plugin.json`, `station plugin`, the developer docs). A plugin with a screen of its own is what people see as an **App**; one that only adds skills, agents or providers is found where those are used. The **Registry** is the catalogue infrastructure behind sources, never a place people go: its plugin catalogue is shown as **Apps › Discover**, and its other catalogues are pages entered from where their kind is used (**Browse** from Skills, **Add tool server › From the list** from Tools, **Browse layouts** from a project's Add Layout; the agent catalogue is gone). Copy never sends a reader to "the Registry" or to "Plugins".
- **Personal access token** — a credential a person makes for a script (`stp_…`): it acts as them, carries Read and optionally Operate, never exceeds their own access, and can expire or be revoked (#3557); one made from a paired device ends with that device. It is not a paired device: it cannot manage Station access or a Project's members.
- **Telemetry producer token** — a credential the operator makes for a program that only reports activity (`sti_…`), such as Flow Agents' telemetry hooks. It is accepted only on `POST /v1/agent-events`, `/v1/traces` and `/v1/logs`, works from this machine unless created with remote access, can expire or be revoked (one made from a paired device ends with that device), and names itself on every row it writes (`station.telemetry.producer`). It is not a personal access token or a paired device: it reads nothing.
- **Station group** — Admin or Member: what any device tied to a person may do at most, Station-wide (#3557). Not a Project role: Project roles (Viewer, Contributor, Admin, Owner) say what a person may do in one Project, and neither grants the other. The operator is the Owner, outside both.
- **Plugin visibility** — which installed plugins one principal may see and compose a Board or a personal agent from (#2067). Installation stays instance-wide: visibility is a *projection* of that one installed set onto one person, derived from the operator's grant record plus the live inventory, never a stored `visible` label. The operator sees everything; anybody else sees only what they have been granted, and a plugin outside their projection is absent from their plugin list rather than flagged. It is a listing, composition and bundle-delivery projection (a hidden plugin's `bundle.js` answers like an absent one) — the execution authority for a plugin remains its permission grants, which every invocation rechecks.

> **MCP passthrough (exception 1):** an ACP-connected External agent's connection can
> explicitly opt in to receiving Station's stdio MCP tool servers inside its own
> sessions (`ACPConnectionConfig.provideToolServers`, off by default — never silent). See
> `docs/design/connections-onboarding.md` §5. This is provisioning, not ownership: the
> agent app still owns behavior, permissioning, and which passthrough tools it actually
> calls — Station is not executing inside its loop.
>
> **Skills passthrough (exception 2):** a `claude` connection can explicitly opt
> in to a list of Station skill ids (`AgentConnectionSettings.config.provideSkills`, off
> by default — never silent). Station materializes the opted-in skills into
> `<cwd>/.claude/skills/<skill-id>/` so Claude Code's native skill loader discovers them
> with no Station involvement at chat time
> (`src-server/providers/adapters/claude-skills-materialization.ts`, wired in
> `station-runtime.ts`). Same shape as MCP passthrough: provisioning, not ownership.

## Tasks & work items

- **Task** — Station's friendly label for a work item plus its dispatch affordance (the Tasks board on a project's page): create it, assign an agent/skill, and dispatch it into a session. Its statuses (`TaskStatus` in `@kontourai/station-contracts/task-graph`) are aligned to the flow-agents neutral work-item vocabulary — `todo`, `ready`, `in_progress`, `blocked`, `review`, `verification`, `done` — with `triage` (local intake) and `canceled` (a task a user abandons before completion) kept as explicit **Station-local extensions**. Neither has an automatic mapping to a shared status.
- **Pull request watch** (Task-owned pull requests, #5066) — a Task watching the pull requests kept on it until they land: woken only when CI fails or a reviewer writes, a per-pull-request **fix attempt** budget after which the Task shows **Fix attempts used** under Needs you, **Ready for you** when checks pass and reviews are answered, and refused agent actions (merge, auto-merge, force-push; CI configuration asks a person). A Project setting (**Pull requests**) with a per-Task override; the control that turns it off for one Task is **Stop watching**. See `@kontourai/station-contracts/pull-request-watch`.
- **Work item** — the provider-neutral unit from `@kontourai/flow-agents`' work-item contract (`schemas/backlog-provider-settings.schema.json`, published by that package — not a file in this repo): a piece of backlog work identified independent of any one tracker (e.g. a GitHub issue). A Station `TaskRecord` may carry `sourceProvider`/`workItemRef` to reference the work item it originated from, without Station reaching into that provider's internals. The [tracker sync handoff](plans/task-tracker-sync-upstream-gaps.md) describes verified issue imports, reviewed changes and ChangeProvider close-out.
- The direction of travel from the Session Board to a Console board (a work-item-aware view) is governed by epic **#580** — this glossary entry documents the vocabulary alignment (issue **#581**); the board convergence itself is tracked separately under that epic.

## The three "planes"

"Plane" names three unrelated things across Station's docs and the Kontour suite. Keep them apart (issue **#587**, `docs/design/work-plane-composition.md` Decision 10):

- **Console operating plane** — Console's own read-only, cross-product aggregation: `OperatingState` (processes, gates, claims, evidence, timeline) folded from product-owned Console events/projections (console ADR 0001, "Console owns the integrated operating plane"). Console never holds semantic authority here — the producing product does (Surface owns claim trust state, Flow owns gate/run state, ...); Console only aggregates, correlates, and routes through that authority (console ADR 0002). Station builds this in-process via `@kontourai/console-core`; no hub is required at runtime. Not the same split as Console's separate **view plane / act plane** (`docs/design/work-plane-composition.md`): the operating plane is the projected *data*; view/act are how a host renders and routes intents against it.
- **Emitter-sink control/record plane** — a data-taxonomy distinction inside a Console producer's emission pipeline, not a service boundary: every record is either **control-plane** (semantic, product-owned — events, projection snapshots, evidence refs, identity links, decisions, gates, `learning.*`) or **telemetry-plane** (operational — traces, metrics, logs, delivery diagnostics; never authoritative for product truth). Defined in console's Emitter/Sink/Plane contract (`docs/specs/emitter-sink-plane-contract.md` in the `kontourai/console` repo); `KontourEmitter`/`LocalFileSink`/`CompositeSink` are control-plane-first delivery roles. A shared `correlationId` may link a control-plane record to its telemetry without transferring authority between the two planes.
- **Station's control plane** — the `station-control` execution surface: Station's own MCP-exposed platform-management tools (`src-server/tools/station-control-*.ts`) that let a Station agent inspect/reshape the workspace (projects, agents, skills, integrations) the same way the UI does. Unrelated to both Console planes above — it is Station-local execution authority, not a suite-wide projection or a data-classification scheme. Station's board/task act-plane handlers instead use the in-process host-command catalog in `src-server/capabilities/station-descriptor.ts` and Console's `HostIntentBinding` resolution. They do not claim a CLI-routable executable until Station ships one.

## Saved Stations — how a device reaches a Station

A device keeps a local, renameable entry for every Station it can reach: a
name, one endpoint origin, and a reference to a credential held by the
platform credential store (internally `StationProfile`,
`packages/contracts/src/station-profile.ts`). The entry answers "which
Station am I talking to, and as whom" — it deliberately does not describe
where an agent executes (an **Environment**) or how it is executed (an engine
connection). Permission to load remote extension bundles is stored **per
Station on this device**. That key is not an isolation boundary. Code loaded
into the app has app-wide authority. Paired native Stations use separate frames,
but that native boundary is not yet qualified; the review conservatively asks
the person to treat enabled code as having access to app data and saved
credentials. The consent dialog explains the applicable loading mode.

- **The user-facing noun is just "Station."** The Station menu, the Station
  page's saved Stations and the manager list *Stations*; the affordances are "Connect a Station", "Edit Station", and
  **"Forget Station"** — the Wi-Fi pattern: *forget* says the removal is
  local to this device, so no separate record-noun ("profile", "host",
  "connection") is needed to distinguish the entry from the server.
- **"Profile" never names this record.** That word belongs to the user's own
  account surface (`/profile`, `ProfilePage`). The internal identifiers
  (`StationProfile`, `SavedConnection`, `useConnections`,
  `activeConnection`) are the pre-vocabulary names — migrate them
  opportunistically; new code says `station`/`savedStation` for the concept.
  A qualified technical noun may still use the provider's established term,
  such as an AWS, Apple provisioning, SSH, engine app-home, or
  credential-recovery profile; never shorten one of those to an unqualified
  “profile” in user-facing Station copy.
- **"Connection(s)" never names this record in user-facing copy either.**
  That word is taken by the provider hub (provider and engine connections,
  above). The plain-English *connectivity* sense stays legitimate where it
  means reachability, not the record: "checking the connection to this
  Station" is fine; "Edit connection" for the saved entry is not.
- **"Host" is not introduced.** It would be a user-facing synonym of Station
  (the glossary already defines Station as the host instance), and one
  concept gets one word. Nothing scans copy for it, so it drifted back in
  three times: the pairing states are now worded once, in
  `packages/contracts/src/pairing-copy.ts`, whose own test asserts this rule
  over every entry (station#3849). Copy shared across the package boundary
  belongs there — it is the only module both `packages/connect` and `src-ui`
  may import.
- Every surface that introduces the concept carries a one-line, plain-language
  explanation at point of use (the manager: "Stations this device can reach.
  Forgetting one only removes it from this device."). The glossary is the
  source of truth; the UI is where users actually learn the vocabulary.

## Placement: Region, Surface, Layout, Pane, Pane host, Arrangement, Panel

Seven words for seven levels of the interface. Each names exactly one thing
that exists in source; [`docs/design/placement.md`](design/placement.md) is the
design record and `src-ui/src/__tests__/placement-vocabulary.test.ts` pins the
retired names.

- **Region** — a fixed shell slot: `main`, `left`, `right`, `bottom`
  (`REGION_IDS`). The shell owns their placement and chrome.
- **Surface** — a thing registered to occupy a region, with an id, title,
  icon, optional keyboard chord, default region and who offers it
  (`REGION_SURFACE_REGISTRY`; `exposure`). Chat and, since #2047,
  the docked Terminal, Diff and Files are surfaces; the last three are
  **catalog-only** — offered by a dock region's "+" (the **dock catalog**)
  rather than the toolbar, and bound to the dock's active project. "Surface"
  means this in the region model and its chrome; older prose still uses the
  lowercase word for any page or area, and the Kontour product Surface is
  always written with its product name. The navigable places the
  palette and sidebar send you to are **destinations**
  (`APP_DESTINATION_REGISTRY`).
- **View** — a named project destination in the project bar and sidebar.
  Tasks is built in. App views come from stored layouts.
- **Layout** — the developer and storage term for a named view: Tasks,
  Session board, or a plugin's (`LayoutConfig`, a server record whose `type`
  selects the renderer). A Layout is owned by a project, a principal, or the
  Station instance (`LayoutOwner`; derive it with `layoutOwner`, never by
  reading `projectSlug`). A principal-owned Layout without a Project subject is
  a **Board** or reusable template. With `subject: {kind: 'project', projectSlug}`,
  it is a personal Project layout; derive that binding with `layoutSubject`
  ([design/shell-ownership-and-boards.md](design/shell-ownership-and-boards.md),
  decision D1). Use **Layout** for the product object and its
  chooser, editor, sources and persistence. Do not use it for the map of
  which surface sits in which region (that is the arrangement) or for the
  split/tab tree inside a view (that is a pane host). Lowercase "layout" may
  still describe spatial arrangement in developer prose, and internal widget
  names such as `SplitPaneLayout` describe implementation, not another
  product object. A project Layout may also be held by a dock region as a
  pane (`layout:<projectId>/<layoutId>`, #2157;
  [design/placement.md](design/placement.md)) — Coding and Chat kinds render
  in the main region only.
- **Board** — a Layout owned by a principal: the viewer's own, project-less
  page, listed in the left panel's **Personal Boards** section after Projects
  and rendered by the same layout renderer a project Layout is
  (#2062; [design/shell-ownership-and-boards.md](design/shell-ownership-and-boards.md),
  decision D1). A Board can be **promoted** — MOVED into a project, where it
  becomes that project's Layout under the same id; the personal record is gone
  afterwards, so promote is never a copy. A Board may also be held by a dock
  region as a pane beside Chat (`board:<layoutId>`, #2157;
  [design/placement.md](design/placement.md)). Its dashboard editor supports
  live sections, notes and links. Chat proposals require explicit preview and
  Apply; see [Personal Boards](user/personal-boards.md).

  Board has other qualified meanings in this codebase: the **Session Board** (`BUILTIN_SESSION_BOARD_LAYOUT`,
  a layout `type`) and the **board face** (`NavigationView`'s `board` member at
  `/board/task/…`, archive#4079) are unrelated objects that share the English
  word. A Board in the D1 sense routes at `/boards/:slug` and its view type is
  `personal-board`; prefer the qualified name in code.
- **Personal scope** — the fourth ownership scope, keyed by principal and
  stored server-side under the Station home (`layouts/personal/<principal-key>/`),
  so what a person owns follows them across their devices. It is the scope
  Boards live in, and it is neither of the two things "personal" used to mean
  in Station: not **instance** scope (which only reads as personal on a
  single-operator Station) and not **device** scope (the arrangement, which is
  a property of the screen you are sitting at). Reached over HTTP at
  `/api/me/*`, where no path segment, body field or query parameter names a
  principal — the owner comes from the request's own authentication, which is
  what makes one person's records unaddressable by another.

  Instance-owned Layouts are a sibling scope that exists in the contract
  (`LayoutOwner`'s `{kind:'instance'}`) and in storage (`layouts/instance/`)
  and has no route, no client and no UI: "instance-shared Boards" are designed
  (D1) and not shipped.
- **Pane** — the smallest addressable UI unit; what plugins contribute
  (`WorkspacePaneDescriptor` and its instances). A pane hosts content such as
  chat, files, terminal, or a plugin contribution, and knows nothing about
  where it is. Use **Workspace Pane** when a developer contract needs to
  distinguish this extension point from an ordinary UI area.
- **Pane host** — a tree of panes arranged as `split` and `tabs` nodes, inside
  a region or a layout (`WorkspacePaneHost`; persisted as a
  `WorkspacePaneHostDocument`). A tab group is a container inside a pane host,
  not a layout. The legacy plugin `layout.json` `tabs` array maps onto a pane
  host whose root is one tab group.
- **Arrangement** — the user's placement choices: which surface occupies
  which region, each region's size and visibility, which region (at most one,
  never `main`) is maximized, and each pane host's tree
  (`RegionArrangement` for the region half). It is persisted per device (the
  `regionArrangement` device setting): a property of the screen you are
  sitting at, never of a project or a layout. A maximize is the exception: it
  belongs to the page where it was made and is not persisted.
- **Panel** — a bounded visual grouping of controls or information within a
  page or pane, such as a Trust panel or inspector panel. A Panel is not
  persisted and is not a synonym for a pane.
- **Work** — in the **Chat workspace** preview, the Chats inspector tab
  for a chat’s outputs, observed file changes, tool outcomes and decisions.
  **Details** holds **Setup** for chat settings and **Usage** for resource
  information. **Changes** can show the whole checkout, while **Work** links
  observations to the turns in the open chat.
- **Session context card** — the Chat dock's compact "what is the state of
  this chat" panel, titled **This chat** where users see it
  ([SessionContextCard](../src-ui/src/components/chat-dock/SessionContextCard.tsx)).
  Its rows are the workspace (project and directory), the branch with its
  changed-file count, the activity line (the inbox row's status-ladder word,
  background tasks and pending messages) and any linked pull requests; its
  footer opens Chat inventory. Each row shows a fact the dock already holds
  and opens a surface that already exists; it computes no state of its own.
  It sits beside the transcript when the dock body has room for it, a 640px
  transcript and anything else open beside the transcript (Chat inventory),
  and is otherwise one tap away: a header chip on a desktop
  dock, a row of the Chat actions sheet on a phone. It is a Panel, not a
  pane, and is not persisted.

> **Composition:** the **shell** has regions; a region holds a **surface**;
> a surface or a layout holds a **pane host**; a pane host holds **panes** in
> tab groups and splits; a pane or page may hold **panels**. The user's choices
> across all of that are the **arrangement**.

## Shell kernel and distribution manifests

These terms name accepted design in
[design/shell-plugins-distributions.md](design/shell-plugins-distributions.md).

- **Distribution** — always qualify it. **Release distribution** is how Station
  binaries reach users: trains and channels
  ([ADR 0020](adr/0020-distribution-two-trains-channels-as-pointers.md)). A
  **distribution profile** is the layout-catalog policy that exists today
  (`DistributionProfile`; [guide](guides/distribution-profiles.md)). A
  **distribution manifest** is a designed plugin package. It pins plugins and
  keys, and sets defaults, setup, branding and policy for a Station. Its
  catalog section produces a distribution profile.
- **Kernel** — the fixed part of the shell: the plugin host and installer,
  trust and grant records, sign-in, pairing and connection recovery, Settings
  and the plugin manager, server-side authority over agent actions and
  approvals, safe mode, and the required slots. Everything else a user works
  in is a plugin contribution. Do not use "core" for this.
- **Required slot** — a kernel position that always has a filler, such as
  Home. A distribution manifest or the operator may override the default
  filler but never remove it. A failed or removed override falls back to the
  default filler. Today's Home-role grant is the existing partial case
  ([`workspace-home-role.ts`](../packages/contracts/src/workspace-home-role.ts)).
- **Safe mode** — a kernel boot state that loads no plugin browser code and
  gives the Station operator access to installed-plugin recovery.
  [Safe mode guide](guides/plugins.md#safe-mode)
  [`station triage`](../packages/cli/src/commands/triage.ts) passes its own
  `--safe-mode` flag to the Claude CLI for the triage subprocess.
- **Layout subject** — the project a Layout is *about*, separate from its
  owner (`LayoutOwner`). A project layout's subject is its project; a Board
  has none; a personal project layout is principal-owned with a project
  subject. `LayoutConfig.subject` stores an explicit personal binding;
  `layoutSubject()` also derives the subject of legacy Project-owned records.

## Browser pane, live surface, control lease

The design began in
[ADR 0019](adr/0019-host-the-browser-pane-server-side-behind-a-host-adapter.md).
The current code composes the Browser pane and live-surface routes on personal
hosts; hosted tenant runtimes do not mount those routes. The ADR retains its
original design and verification gaps and is not a current availability report.

Use the [Browser workspace guide](guides/browser-workspace.md) for acquisition,
profiles, target access and Agent permissions, the
[Device guide](guides/mobile-device-workspace.md) for simulator/emulator setup,
and the [module map](architecture/module-map.md#shared-live-surface) for shared
frame, input and lifecycle ownership.

- **Browser pane** — a Workspace Pane that displays a browser session running
  on the Station host. Authorized Devices view its streamed frames. The
  Station operator can view and control sessions across profiles; the operator’s
  own current paired Device can view within its scope, and one that already has a
  host shell acts as the operator (owner-device standing). A Project role alone gives no access to the Browser.
  Agent operations need a separately verified grant. Pane state `2.0` stores
  the Project ID and browser-session reference. Opening a legacy `1.0` Browser
  Preview record restores or opens a server session for its URL and saves the
  new reference after attachment.
- **Live surface** — the host-neutral primitive behind a streamed pane: one
  producer's frames fanned out to any number of viewers, a typed input
  channel, and a control lease. Browser and Device sessions use it. It is a
  developer-contract term. Always write it as the
  two-word phrase. It is **not** a placement **Surface** (a thing that
  occupies a region) and it is not the Kontour product Surface. Never shorten
  it to "surface".
- **Control lease** — the right to send input to a live surface. At most one
  holder (a human on one Device or an agent Session) controls it at a time;
  watching needs no lease. Human input can claim control when its observed
  **epoch** is current; a stale epoch is refused. The epoch advances when a
  different controller takes over, not when the same holder renews or returns
  after a lapse. A separate **fence** advances on every holder change,
  including release and expiry, so work from an earlier claim cannot become
  valid when the same agent reclaims control. An agent cannot preempt a live
  human lease. The holder can release it explicitly (the Browser pane's driver chip,
  **Hand back to agent**); otherwise a human hold lapses. A keep-alive (sent
  while a person is shown a page's held dialog) is not input: it extends only
  their own current hold, capped from their last real input. Viewing and
  controlling are authorized separately.

Follow the implementation through
[runtime composition](../src-server/runtime/routes/runtime-routes.ts),
[pane state and migration](../src-ui/src/workspace-panes/BrowserPreviewWorkspacePane.tsx),
[browser authorization](../src-server/services/browser/browser-live-surfaces.ts),
and the [lease state machine](../src-server/services/live-surface/control-lease.ts).
The [runtime route tests](../src-server/runtime/routes/__tests__/runtime-routes-live-surface.test.ts)
exercise caller admission and the hosted-mode boundary; the
[lease tests](../src-server/services/live-surface/__tests__/control-lease.test.ts)
cover takeover, stale input, renewal, release, and expiry. These checks do not
establish physical-device operation, browser availability on every host, or
release delivery.

## User-facing labels

- **Ready-made agent** — an agent Station provides: Station Assistant and one per engine you have added. Use **Copy to customize** to make your own.

| Concept | Show to users |
|---|---|
| agent run by Station's engine | **"Station" engine chip** + agent name |
| agent run by an external engine (incl. ACP) | **engine chip** naming the engine ("Claude Code", "Codex", "OpenCode · GLM-4.7") |
| A configured LLM endpoint, key or local model | **Provider** (Customize › Providers, group **Keys and local models**) |
| An engine sign-in Station reads the allowance of | **Provider** (Customize › Providers, group **Subscriptions**), one bar per account |
| A configured agent CLI or custom engine | **Engine** (Customize › Engines) |
| The page that lists the agents, what they run on and what they can reach | **Customize** (`/customize`), six items in three groups: **Your agents**, **What they run on**, **What they can reach** |
| A Customize item kept in the sidebar for one person | **Pinned** item (verbs: **Pin** on its Customize card; **Unpin from sidebar**, **Move up**, **Move down** on its row) |
| A selectable inference option within a connection | **Model** |
| This device's saved binding to one Station | **Station** (verbs: Add / Edit / **Forget**) |
| A project's named view | **Layout** |
| Something installable with a screen of its own | **App**: **Apps › Discover** finds them and **Apps › Library** manages what is installed. Not the Project's **Library** of files. "Plugin" stays the packaging and developer word |
| The sidebar section after Projects | **Apps**: one row for each Layout you own, each with its own icon, then **Discover**, which opens **Apps › Discover**. Today's Boards are such Layouts, so both meanings of Apps are one: things with a screen of their own. An installed app reaches a row through **Add to my apps** on its detail or **Where it goes** in its install review; chat steps about plugins say "app" too ("Proposed adding an app"). |
| An app row's menu, with Plugin apps on | **Open**, **Open beside chat**, **Add to a project as a view…** (an installed app that brings a layout), **Move up** and **Move down** (the order is yours, kept by Station), **Rename**, **About** (the app in **Apps › Library**) and **Remove…**. There is no **Turn off** yet: an app turned off would come back from Library's "Off" list, which is not built. A chat an app starts is labelled **Sent from** the app. |
| An MCP server that provides tools | **Tool server**. Status can show Connected, Needs sign-in, Needs setup, Needs attention, Not checked yet, Off, or Restart Station to apply. |
| A catalogue of one kind of installable thing | Skills opens **Browse**. Tools opens **Add tool server › From the list**. Projects open **Browse layouts**. |
| A place at the edge of the window a surface can occupy | **Region** |
| A thing that can occupy a region (Chat, Agents) | **Surface** |
| The smallest addressable unit of workspace UI | **Pane** (developer contract: **Workspace Pane**) |
| Visual grouping inside a page or pane | **Panel** |
| The Chat dock's summary of the open chat's workspace, branch, activity and pull requests | **This chat** (the **session context card**) |
| Approvals, questions, device requests and finished or failed work | **Inbox** (`/inbox`). The bell counts what **Needs you** holds for the current viewer: requests, chats that failed or were cut off, Tasks that wait for them, and automations that need them (`needsYouCount` and `automationsNeedingYou`). |
| The Settings section that decides what may interrupt you | **Notifications** |
| Durable work identity | **Task** |
| A named tab in a Project, such as Tasks or an installed app view | **View**. Order and hide views under Project settings → Views. Overview and Files are built-in pages. |
| One list of the files people add to a Project and the files its Tasks keep | **Library** (on the Project's **Files** tab). A file whose Task was deleted is **Orphaned**, still listed and readable. Developer contract: `@kontourai/station-contracts/project-library`, station-control `list_project_library` / `read_project_library_file` |
| Creating a Project or a Project Task from a chat | **Save to Project…** (the chat's More menu) |
| Execution episode | **Session** |
| The navigable record of what one chat drew on and produced (inputs, execution, sources, outputs, kept results), whole or scoped to one answer | **Chat inventory**, part of **Basis**. An answer's **Basis** chip opens it scoped to that answer; the dock's More menu opens the whole chat. In Chats with the **Chat workspace** preview on, **Work** replaces that menu entry for editable chats on this Station. Never "Session inventory" in Station's UI. The developer contract keeps the name: `@kontourai/station-contracts/session-inventory`, the SDK's `useSessionInventoryQuery`, and the portable MCP App's server identity (its visible text says Chat inventory) |
| One agent working through a request from start to stop | **Agent run** (the Settings card is **Agent runs**) |
| An authored instruction a user or agent can reuse (some are runnable as `/command`) | **Skill** — the page is **Skills** (`/skills`, with a Has a command filter) |
| The live transcript's map of user turns, and stepping between them | **Conversation turns** (the desktop gutter's name; contributors call it the turn rail); **Previous turn** / **Next turn** on desktop, or **Browse turns** in the chat More menu on desktop and phones. History replay's separate view is **History** |
| An automation's state | **Active**, **Paused** or **Running**, as a word beside the row, never a clickable "on"/"off"; **Done** for a one-time automation that has had its run, and **Missed** for one whose time came while Station was off and was recorded missed (more than 6 hours late) instead of run; neither runs again. Station turning one off after repeated runs that didn't work (failed, or ended unknown) is **Paused** with the flag **Paused itself after N runs that didn't work**, and its own page opens with the notice **Paused itself after N runs in a row that didn't work** and the reason they shared; such runs that have not paused it are the flag **Last N runs didn't work**. Not "failed" for that count: it includes runs whose outcome is unknown |
| `missing_prerequisites` | name what's missing (e.g. "AWS credentials required") |
| What a person talks to an agent in | **chat** ("New chat", "this chat"). Use **Chat** for the Task tab. Keep **Conversation turns** for the turn navigator. Avoid "thread" and "conversation" as synonyms for chat |
| What acts in a chat | **agent**, lowercase in running text; the reserved agent is **Station**. Never "the AI" or "your AI" |
| What runs an agent, in UI copy | **engine** (Claude Code, Codex, OpenCode, **Station's engine**); never "AI app", "agent app", "built-in assistant", "default assistant" or "harness" |
| When to say **Session** | only where the execution record is the subject (Activity, session detail); a chat in general copy is a **chat** |
| Casing in running text | **Task** and **Project**, capital first letter; **Station** with an article ("a Station", "this Station"); **Station Assistant**, **Station Control** and **Orbit** keep their names |
| The person who runs a Station | In what people read, "you" or "whoever runs the Station". **Station operator**, then "operator", is for references and code. Never "Station owner" or "administrator". Project roles keep their names: Viewer, Contributor, Admin, Owner |
| The computer running Station | **Station**, or "computer" when the physical machine is meant; not "host", "server" or "machine" where Station or the computer is meant |
| The phone and device control helper | **device helper**; never "device hub" |
| An engine's sign-in credentials | **account**; never "credential entry" or "credential profile" |
| Usage number choices | the `SHARING_LABELS` names in `src-ui/src/components/UsageSharingChoices.tsx` ("Send nothing", "Daily report", "Detailed") and **Do Not Track**. Together they are **usage numbers**, never "anonymous"; never "Off / Lite / Full" or "DO_NOT_TRACK" |

The wording rules that sit beside this vocabulary, and the gates that keep
retired terms out of UI copy, are in the [UI copy guide](guides/ui-copy.md).

## Evidence, reviews and gates

The words for what was checked and by whom. The
[evidence guide](architecture/modules/verification-and-evidence.md#evidence-reviews-and-gates)
links the code that owns each one.

- **Approval, review, gate** — three different things. An **approval** authorizes an action. A **review** assesses output and names who assessed it. A **gate** evaluates evidence under a policy. A review receipt has no gate verdict, and deciding on a proposed change is a review, not an approval.
- **Receipt** — a record that binds an operation or evidence to its identity and observed outcome. Some support an authorization or a gate decision; invocation, revision and independent-review receipts need not contain a verdict. Read its type and scope first. Not a summary.
- **Evidence** — an artifact used to support or refute a claim: command output, readiness records, files, human attestations, tool calls from hosted panels, trust artifacts. A **log** records observations and a **report** presents them; neither shows that they are complete or correct.
- **Flow run** — the evidence-gated process record for work. It owns gates, verdicts, route-backs, exceptions and reports. Not a Task's status.
- **Gate verdict** — the outcome of evaluating a gate or Flow run: pass, wait, route-back, block, or exception path.
- **Route-back** — a verdict that sends work back to an earlier step and keeps the process path. Not a failure when a retry is expected.
- **Exception** — an accepted deviation recorded for a gate, with a reason and a declared authority. It keeps the missing or failing evidence instead of turning it into a pass. The authority is a label; it does not prove that a person approved it. Not a skip.
- **NOT_VERIFIED** — a claim nobody has checked, written together with what remains to be checked.
- **Done** — for gated work, name the pass verdict, the exception or the NOT_VERIFIED state, with its receipt. A finished review can contain failed reviewers, and a finished run does not prove that a gate passed.
- **Merge readiness** — what Veritas derives: whether a repository change satisfies the configured standards and evidence requirements. Not the same as green CI.
- **Readiness evidence** — a Veritas readiness record attached to Flow as the Station-asserted claim `governance.merge-readiness`. A ready result is attached as `assumed`; Station's own assertion is never relabelled as independently verified.
- **Repo standard** — an expectation about a repository that Veritas governs. Changing a protected one needs an attestation.
- **Governance surface** — the Veritas artifacts, standards, evidence and checks Station uses to govern itself.
- **Policy class** — a Flow Agents enforcement category, such as workflow steering, quality gate, stop-goal-fit or config protection.
- **Trust bundle** — an artifact of the Kontour product Surface with claims, evidence, policies and events. A **trust report** is its readable form, with each claim's status. A **transparency gap** is missing, stale, conflicting or insufficient evidence shown there.
- **Readiness panel, Trust panel, Flow run console** — the Station panes for merge readiness, for trust bundles and reports, and for live Flow run and gate state. State across Kontour products is a **Console projection**; avoid "dashboard" for either.
- **Commit chooser** — the list above the diff of every file a commit would record, each ticked or not. Not Git's staging area.
- **Proposed change** — a file or content change suggested by an agent or the system and waiting for a decision. The **decision** approves, rejects or supersedes it.

## Extension packages and catalogues

People see **App**, **Skill** and **Tool server**. These are the developer
words behind them; the [plugin guide](architecture/modules/plugins.md#follow-an-extension-through-station)
follows a package through the code.

- **Plugin manifest** — `plugin.json`. In Agent Plugins `1.0` the root is portable and closed, and Station's declarations live in `extensions["io.kontourai.station"]`; the older format is still read. See the [format reference](reference/agent-plugins.md).
- **Plugin provider** — a server-side contribution from a plugin to one of Station's provider registries, such as embeddings or notification polling. Always write "plugin provider": a bare **Provider** is what agents run on.
- **Consent tier** — how a requested permission is reviewed: passive, active or trusted. An unknown permission counts as trusted. A declaration or a tier is not a grant; a grant binds the installed content and the host's current decision.
- **Registry** — the catalogue infrastructure behind sources, not a place people go. Its **items** are plugins, skills, integrations and layouts; the API also lists agents, which have no catalogue in the app. An item can be a draft, installable, installed, disabled, updatable or removed; that state does not say whether an installed plugin is ready to run.
- **Capability** — always qualify it. **Connection capabilities** are defined under [Connections](#connections). An **Agent capability** is an instruction, tool source or feature an Agent can use; whether it reaches the engine depends on the [capability matrix](../packages/contracts/src/engine-capability-matrix.ts), the permissions and the transport.
- **Platform mutation** — an operation an agent can see that changes Station, a Project, a plugin or an Agent.
- **MCP-UI server** — an MCP server that also serves panels for a host to show.
- **MCP-UI host** — what shows them in a contained frame and mediates their resource and tool access. Interactive Apps need the configured proxy on a different origin; the static fallback is not the same bridge.
- **Host bridge** — the message channel between such a panel and Station, for start, size, resource reads, tool calls and display mode.

## Knowledge, automations, alerts and checks

- **Knowledge namespace** — a named knowledge collection with a scope and a behavior. A **RAG namespace** is searched by meaning and returned as context; an **injected namespace** is added as rules. Project and personal knowledge have different owners.
- **Knowledge document** — a stored item with its source, namespace, path, chunk count and metadata.
- **Scheduled run** — a run an automation produced. A targeted run ends with its turn's final event; an occurrence that came too late is recorded missed instead of run.
- **Job log** — the scheduler's record of a run: state, and any attempt, output or error. Missing output or an unknown outcome is not success.
- **Notification** — a stored item for the user, with its own status and optional actions. It informs; an **approval request** asks for a decision. Storing it, delivering it and seeing it are separate events.
- **Notification provider** — a built-in or plugin source of notifications. It can supply them when polled and handle status and actions for its own items. Not a delivery channel such as Web Push.
- **Voice session** — a speech-to-speech interaction with a voice service. Not a chat's Session.
- **Terminal process** — a terminal Station manages, with its Project, folder, status, exit code and history. Not just a shell.
- **Telemetry** — OpenTelemetry counters, histograms and traces about observed operations. Defining an instrument does not prove that anything records or delivers it.
- **Verification lane** — a named command or test group. Its result covers only what its checks exercised. A **static gate** checks source, types, formatting, contracts and generated output; `npm run full:regression` is the **full verification gate**. The [testing guide](guides/testing.md) defines both.
- **Generated artifact** — a file or report a tool produced. Some are tracked and regenerated, others are kept as runtime evidence. Change its source, not the file.

## Words of the Workspace Pane contract

For developers. The [workspace guide](architecture/modules/workspace-surfaces.md#regions-panes-and-hosts)
defines the Pane descriptor, renderer reference, host adapter, host document,
runtime, instance and provenance, with the rules between them.

- **Working directory** — the folder a Project uses for file-backed work. Not another word for the Project.
- **Task workspace binding** — the server's snapshot of a Project's working directory and its Git top level, worktree and branch. Reopening checks it again and reports it `available`, `ambiguous` or `unavailable`.
- **Project agent scope** — the Agents available in a Project. Without a saved scope, all Agents stay available.
- **Layout tab** — the older `layout.json` shape: a named area hosting one Pane. It maps onto a pane host with one tab group and is migration input only.
- **Layout component reference** — says whether a tab hosts a plugin component, a built-in pane or an MCP-UI panel.
- **Layout action** — an action attached to a layout or tab. Not a slash command.
- **Navigation restore** — returning to the last Project and layout, remembered per saved Station together with the route a Station switch left.

## Persisted identity records

- **`config/agent-registry.json`** — the sole authority for engine-connection identity and its owned default Agent. An external connection and its default Agent intentionally share the same clean text ID while remaining distinct typed namespaces (`EngineConnectionId` and `AgentId`).
- **`station`** — the persisted, non-deletable default Agent. Its engine is selected in Station settings, separately from the Agent record. There is no hidden `default` alias.
- Default Agents are records, not readiness projections. Disabled, degraded, disconnected, and unprobed engines retain their Agent; availability is an explicit field and reason.

## Rename status

This is the current vocabulary. The
[home-schema gate](../packages/shared/src/station-home-schema.ts) checks
compatibility before application data is loaded. At schema version `2`, a
home with existing data but no valid marker, or a version below `2`, requires
explicit archive-and-reset (`STATION_HOME_RESET_REQUIRED`). A home from a
newer schema instead fails with `STATION_HOME_SCHEMA_DOWNGRADE_REFUSED`; it
is not treated as a reset candidate. Fresh, recognized bootstrap scaffolding
can receive the current marker. The production migration registry is empty.
See the [schema tests](../packages/shared/src/__tests__/station-home-schema.test.ts)
and [reset command](reference/cli.md#home-reset) for the separate outcomes.

- **User-facing labels:** the Customize item owns the noun (#592) —
  **Provider** in Providers (it replaces **Model connection**, retired by the
  first-release design; the `noun-consistency-gate` enforces it), **Engine** in
  Engines, **Model** for the option selected within a provider. Station/external and model/agent
  distinctions remain execution properties.
- **Skills:** `/skills` opens the same page from Customize and the command
  palette. The **Your skills** tab includes **Has a command**. The **Browse**
  tab shows published skills from the sources used in Apps › Discover.
  Older Guidance, Prompts, Playbooks and Commands addresses redirect to
  Skills.
- **Data model:** `ConnectionKind` is `'model' | 'agent'`; Agent execution uses
  `agentConnectionId`; execution mode is `'external' | 'station'`; and adapter
  capability derives from `engineId` plus the engine capability matrix. Agent
  and engine-connection identifiers use one clean grammar with distinct
  branded types. Synthetic slugs, alias maps, promotion callbacks, and
  load-time identity normalization do not exist.
- **Engine vocabulary and identity (current):** user-facing labels, engine chips,
  the Engines item, and new-chat grouping all name the engine. Persisted Agent
  IDs and engine-connection IDs use the clean grammar in
  `packages/contracts/src/agent-identity.ts`; the branded namespaces may share a
  text ID without becoming interchangeable types. The registry owns default
  Agents even when their engine is unavailable. The zero-tolerance inventory
  (`npm run agent-identity:inventory -- --require-zero`) rejects supported
  synthetic prefixes, alias maps, promotion callbacks, and load-time identity
  normalization.

**Routes:** canonical URLs and accepted aliases are implementation detail. See
[docs/guides/connections.md](guides/connections.md#route-aliases) for the
maintainer reference; user-facing navigation uses the labels above.
