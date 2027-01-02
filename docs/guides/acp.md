# Agent Client Protocol (ACP) guide

Station uses the Agent Client Protocol (ACP) to run external engines such as
Kiro CLI. Station starts the engine as a subprocess and exchanges messages
over standard input and output. An [Agent](agent-configuration.md) selects
the engine through its saved connection.

For the built-in choices, see [Supported engines](../user/engines.md).
This guide explains how to connect an engine and how Station runs a chat
through it.

---

## Set up an engine from chat

On a personal Station, an Agent with Station Control can call
`list_engine_setup`, then `open_engine_setup` with the chosen entry's id. The
same read is available as `station acp setup`. On an older host without these
tools, use Customize › Engines or update the host.

The tool opens the existing engine-specific pane. Complete the steps there:

1. If the CLI is missing, choose **Install … on** followed by the Station
   computer’s name, and review the exact installer command. A terminal shows its progress on the Station computer;
   **Stop installation** ends that attempt. Successful completion re-checks
   detection; an exit alone does not claim that the CLI is installed.
   When an installer ends badly, Station reads the end of what it printed and
   says why above the terminal: a missing `npm` or Node.js, another program
   the installer could not find (named only when it is on a short list of
   known programs, since the text is the installer's own), no network, no
   permission to write to its install folder, Windows blocking a PowerShell
   script the installer needs, a question nobody can answer here, or, for
   output it does not recognise, "the installer stopped (exit N)". Only whole lines are read, and npm's own
   warnings are set aside when it printed an error. The next steps are
   **Try again**, **Get Node.js** (for a missing `npm` or Node.js) and
   **Choose another engine**; for a blocked script or a question they are
   **Install guide**, **Choose another engine** and, under the menu, **Try
   again**, since Station leaves the Windows setting alone and can’t answer. The terminal keeps the raw output, folded behind
   **What the installer printed**, and says when earlier output was not kept. After a good install the output stays on
   the page, folded, and read only. The cause comes from the install-terminal read's `failure`
   field (`EngineInstallFailure`); a host that does not send it keeps the plain
   "Installation ended" line. An installer can also end badly after it has done
   its work, for example because it could not edit a shell profile. When the
   program was missing before, is there now and answers `--version`, the read
   says `installed` instead, and setup goes on as after a good install.
2. Choose **Connect**. If sign-in is required, open the sign-in panel and use
   its offered method. Grok and Kiro CLI offer a device-code terminal login
   only after the installed CLI's help advertises the reviewed flag.
   Antigravity advertises its terminal login through ACP. These complete on
   the Station host while the person uses their current device. A completed
   CLI login is verified with the engine's own status command, then setup
   checks the connection again.
3. If an existing connection needs the supported launch arguments, choose
   **Use recommended setup** and review them. The connection id, authored Agent
   and history stay in place. A connection with multiple possible variants is
   left for the person to choose, rather than silently selecting another mode.
4. Choose **Add knowledge and docs** if this Agent should search your Station
   knowledge and read Station's docs. The tools for chats and delegated tasks
   are the Agent's own **Station tools**, on its Tools tab. This is an explicit choice; it preserves the Agent's
   prompt, existing tools and tool restrictions. Selection is not delivery
   proof. Then start its chat, or return to the originating chat for a check.

Closing setup leaves the chat intact. Only the Station operator can start,
watch or stop an installer. Use the Station computer or the operator’s own
paired device with permission to operate chats and run and view terminals.
Station checks the credential on each request, so a program holding the
operator’s credential can do the same. Agents, Station Control and automations
can read setup and open this page, but never start an installer. The terminal
permission notice links to **Device access**.
Only Station’s own reviewed recipes (built-in engines, Claude Code and Codex)
can run this way. Public/plugin listings retain their own inspection/install
paths. Installers run in the system’s own shell (`/bin/sh`, or Windows
PowerShell in System32), and a `winget` recipe starts App Installer’s own
program by its full path. Station looks for them when you press Install. If one
isn’t there, nothing starts and the engine’s install guide is offered. Every
installer starts with a clean environment, so it doesn’t see Station’s
keys or the tokens in your shell, and npm reads empty user and global config
with the public registry; only your npm `prefix` carries over. An installer
still runs as the account Station runs as, with that account’s access to your
files. Station installs one thing at a time, whatever it is. While something is
being installed, another **Install** says what is, and can be pressed again as
soon as that is over. Every device of the operator shows the same installation
and can stop it, also when it was started on another one. Stop ends the process
and everything it started. When Station can’t tell whether that has worked, it
says so and offers **Check again**; you can also say yourself that the installer
has ended. An installer goes on while Station restarts where its terminal host
does, and Station doesn’t restart for its own update while one runs. After a lost
connection the page looks how it stands and starts nothing by itself. Signing in
to an engine waits only while that engine is being installed.
Station’s own recipes tell an installer not to ask where it has a way to.
One whose last line is a question, and that prints nothing for 20 seconds, is
stopped, since the terminal is read only. On Windows the installer doesn’t get
the `PSModulePath` of the PowerShell that started Station: PowerShell 7’s
folders keep Windows PowerShell from loading the command most installers check
their download with.
Git is installed the same way, as the id `git`, when **Changes** needs it and
the computer has none: Apple's own window on a Mac, winget for the person's
account on Windows, and on Linux the distribution's command behind the system's
password window. The card says beforehand what else comes with it. Where Linux
has no such window Station shows the command to copy and starts nothing. The
command finds only the system's own programs. Git counts as
there only when it answers, asked with the same small environment: on a Mac whose licence for Apple's tools isn't
accepted, Station shows the command that accepts it.
The terminal host enforces a 30-minute lifetime even while no core is attached;
an older host that cannot negotiate that bound refuses before the installer
starts.
The catalog is an owner-scoped projection, not a dump of commands,
configuration paths, accounts or credentials. Hosted Stations refuse this read.

Use Station's built-in entry for supported engines. Antigravity uses
`agy acp --process-per-session` so it can receive HTTP MCP servers. A custom
`agy acp` connection answering a prompt does not establish that Station Control
was delivered. A browser on a phone is not the browser on the Station computer.
Complete sign-in through the pane's offered method, rather than pasting OAuth
codes into chat.

After setup, the Agent re-reads the catalog and `list_agents`. Detection,
recorded initialize handshake, sign-in, a successful chat turn and tool delivery
are separate observations. `httpTools: advertised` reports the handshake's
channel capability, not a tool invocation. Run the intended bounded work only
after the selected Agent is available and report these limits explicitly.

The catalog reports `connectionId` and related saved connections. It reuses an
unambiguous saved alias rather than creating a duplicate. It does not replace
custom arguments that already deliver the required HTTP channel.

A saved connection can be checked with `station acp connections reconnect <id>`
even if its live probe is absent. This preserves its saved setup and authored
Agent. Disabled connections must be enabled in their engine page. A generic
`station acp commands` listing does not start or test a named engine.

A warm background check gives session creation up to 30 seconds. When the
engine is still running at the deadline, the first miss shows **Slow to answer**.
A second consecutive miss makes it unavailable. A successful check clears the
streak. An exit, closed connection, refusal, sign-in requirement, or missing
command makes it unavailable on the first check.

## What is ACP?

On a personal Station, both the person asking and the chat owner must be the
Station owner for an ACP turn to run. An ACP engine runs its own agent loop.
Station manages the conversation,
routes approval requests and streams updates to the UI. Each saved engine
connection has one [default Agent](#agent-list). Session modes are choices
on that connection.

During a chat, Station’s [ACP adapter](../../src-server/providers/adapters/acp-adapter.ts)
starts an [engine process](../../src-server/services/acp/acp-process.ts) for
the thread, handles supported file and terminal requests through the bridge,
and translates engine updates into Station runtime events. The orchestration
event store keeps the [Session history](../reference/session-api.md).

The engine needs to speak ACP v1 over standard input and output. Station uses
the [TypeScript SDK](https://github.com/agentclientprotocol/typescript-sdk)
on its side of the connection. The engine can use its own implementation.

ACP messages do not require access to Station’s HTTP API. If the engine
advertises `mcpCapabilities.http` during `initialize`, Station can also supply
a credentialed loopback endpoint for [Station Control over HTTP MCP](#station-control-over-http-mcp).
The engine connects to that endpoint as an MCP client.

---

## Architecture

Station uses the SDK 2 app API through `@agentclientprotocol/sdk/unstable`
while continuing to speak ACP v1. That profile retains the provider routing
and session features Station already consumes; it does not select draft ACP v2.
`ACPProcess` sends requests and notifications through the app connection, and
`createACPClientApp` registers the file, terminal, approval and session callbacks.
Vendor extension request fallbacks still pass through Station's inbound-extension
policy; notification fallbacks keep their existing adapter path. Selecting this
SDK profile grants no additional engine authority.


```mermaid
graph TD
    UI["Station UI\n(React)\nOrchestration chat"]
    Server["Station Server\n(Hono)"]
    Orchestration["Orchestration Service\n(session lifecycle)"]
    Adapter["acp provider adapter\n(ProviderAdapterShape)"]
    Bridge["ACP connection substrate\n(ACPProcess + ACPProbe)"]
    Runtime["External engine process\n(e.g. kiro-cli)"]

    UI -- "GET /api/orchestration/events\n(SSE)" --> Server
    UI -- "POST /api/orchestration/chat\n{target: Environment + Agent, message, clientTurnId}" --> Server
    Server -- "resolve Agent binding" --> Orchestration
    Orchestration -- "internal provider:'acp'" --> Adapter
    Adapter -- "ACP over stdio\n(ndjson)" --> Bridge
    Bridge --> Runtime
    Runtime -- "sessionUpdate\ntool callbacks\nextNotification" --> Bridge
    Bridge --> Adapter
    Adapter -- "CanonicalRuntimeEvent" --> Server
    Server -- "SSE stream" --> UI
```

There is no `.station/agents/` write path in this pipeline — that was the
pre-cutover chat-SSE substrate's persistence, retired (see
[ACP adapter cutover](../adr/0008-drive-acp-through-the-canonical-adapter-seam.md)). Orchestration session/turn
events are persisted through the orchestration event store instead, replayed
via `GET /api/orchestration/sessions/:threadId/events` (see
[docs/reference/session-api.md](../reference/session-api.md)).

ACP chats use the orchestration Session/event pipeline. The UI sends an
Environment + Agent target, the server resolves the persisted Agent's ACP
binding, and `src-server/providers/adapters/acp-adapter.ts` drives the external
process using the ACP SDK. Supported protocol updates become canonical events
for shared chat rendering. The publication path can reject or coalesce updates;
persisted history is not a recording of every raw protocol emission.

[Availability probes](#connection-lifecycle-connections-hub) use their own
short-lived `ACPProcess`. A successful probe updates connection status.
The chat adapter starts its own process for the thread.

---

## Sessions

### Creation

When Station resolves a new execution for an ACP-bound Agent, the adapter:

1. Receives the server-resolved ACP connection binding (the raw connection id never comes from the UI request)
2. Spawns the configured command as a subprocess via `ACPProcess`
3. Calls `connection.initialize()` with `clientCapabilities`: terminal, plus fs read/write for every engine except OpenCode, which is offered no file methods ([why](#file-system-and-terminal-tools-station--runtime))
4. For a fresh start, calls `connection.newSession()`. A restored Session uses
   its persisted resume cursor only after validating the connection identity
   and execution fingerprint, and that the engine advertises a way to
   reattach. When the engine advertises `sessionCapabilities.resume`, the
   adapter calls `session/resume`, which restores the native session without
   replaying it. It falls back to `connection.loadSession()` when `resume` is
   not advertised, or when the engine answers it with method-not-found and
   advertises `loadSession`. Any other resume failure fails the start rather
   than loading: the fallback is closed, so an unexplained resume failure is
   reported instead of hidden behind a replayed load.
   The `session/resume` or `session/load` answer carries the same `modes`,
   `configOptions` and `models` as `session/new`, and the adapter adopts them
   by the same rule, so a reopened session can still change mode and effort.
   A field the answer leaves out keeps what the session already holds. An
   engine need not keep a conversation's model or options across processes
   (Antigravity 1.5.8 resumes on its account default), so the start's
   explicit mode, model and effort are applied again, in that order, where
   the resumed session differs. A value the session no longer advertises is
   skipped rather than refusing the reopen, and a model or effort the engine
   refuses or will not confirm is logged and leaves the engine's own; a mode
   that fails still refuses the start, and so does an engine that exits
   meanwhile. `session.configured`'s
   `reportedModel` says what the engine runs (`effectiveModel` stays what was
   requested). No governed default mode is applied; a
   governed start refuses a mode outside build and plan before launch, for
   a reopen as for a new chat.
   ACP's load and resume answers carry no session id, so the protocol cannot
   say when an engine answered by starting a new, empty session instead.
   Where an engine names the session it attached in its own `_meta`, a small
   table in
   [acp-reattach-identity.ts](../../src-server/providers/adapters/acp-reattach-identity.ts)
   reads that name, keyed on the engine's
   handshake: Hermes (`agentInfo.name` `hermes-agent`) names it in
   `_meta.hermes.sessionProvenance.acpSessionId`. `hermes acp` up to
   v0.22.0, and in v0.22.2, answers a resume of an unknown id by creating a
   session and returning success (seen live on 0.17.0). From v0.22.1 its
   gateway viewer errors instead. When the named session is not the one Station asked for, the
   start fails like any other resume failure (counted as `other-session` on
   `station.acp.resume_sessions`) rather than running the conversation
   against an engine that holds none of it. The same check applies when the
   approval-floor relaunch reattaches. An answer without the field, or from
   another engine, decides nothing. That leaves one Hermes case it cannot
   catch: a `session/load` of an unknown id answers `{}` with no `_meta`
   (seen live on 0.17.0). Station loads Hermes only after `session/resume`
   answers method-not-found, and Hermes advertises and answers resume, so
   that path is not reached today.
   The same module names the one refusal after which Station starts a new
   engine session instead of failing. Gemini CLI (`agentInfo.name`
   `gemini-cli`) creates sessions with its saved sign-in method, or with the
   API key when none is saved, but reloads them only with a saved method: a
   key-only connection gets `Authentication required` (-32000) on
   `session/load`. When the engine process actually received a non-empty
   `GEMINI_API_KEY` (stored in Station or inherited from the host
   environment, and not emptied by a locked managed pin) and Gemini refuses
   exactly that way, Station starts a new Gemini session and says so in the
   conversation (`acp.session-started-fresh`, counted `started-fresh`). The
   notice names the fix: choose Gemini's API key sign-in once, after which
   Gemini can reload conversations. A connection without the key can only be
   on a saved Google sign-in, so the same refusal there (for example a
   passing Google token-refresh failure) fails the resume and keeps the
   conversation's pointer. With both a key and a Google sign-in Station
   cannot tell the two causes apart, and the notice says a passing Google
   sign-in failure is possible. Station never calls `authenticate` to switch
   Gemini to the key: authenticating would clear a saved Google login and
   change the person's own Gemini CLI settings. A new session uses the saved
   method when there is one, so a broken sign-in still fails the start.
   The new engine session holds none of the conversation, including what its
   first turn delivered. Orchestration therefore treats the notice as a new
   start of the engine's context: the next turn carries the Agent's authored
   prompt, Station's instructions, any Task brief, the workload budget and
   the Chat images from the host line again, once
   (`turnStartedSinceEngineContextBegan`). The notice says the instructions
   follow only when the start carries any. The note about work a previous
   engine left running keeps its own rule, since it describes a predecessor
   Session, not this engine's context. The approval-floor relaunch has no
   such fallback: a key-only Gemini session refused there keeps its old
   engine process and the switch fails visibly.
   On `session/load`, ACP has the agent replay the whole conversation as
   `session/update` notifications before it answers. Station already stored
   that history, so while the session reattaches the adapter does not publish
   message, thought, tool or plan updates; commands, mode, config and usage
   updates still apply. A turn sent before the start finishes waits for it
   (up to 15 seconds, before orchestration takes the thread's turn-start
   claim, so Stop is never held behind it) instead of racing it. A Stop or
   an explicit cancel ends the wait with nothing sent. Past the wait it is
   refused with the retryable code `provider_session_starting`, which the
   client queues and re-sends. If the start fails, the send is refused with
   `provider_session_start_failed` and stays queued with a Retry.
   Station's restore eligibility upstream of the adapter still requires
   `loadSession` (`src-server/runtime/bootstrap/acp-resume-cursor-support.ts`).

`OrchestrationService` reconstructs the start input with `existing.resumeCursor`
when it must re-establish an adapter Session. A malformed cursor, changed
connection fingerprint, or unsupported loading capability refuses restoration.
It never silently substitutes a fresh native session with empty engine context.
See `src-server/providers/adapters/acp-adapter.ts` and
`src-server/services/orchestration/orchestration-service.ts`.

### Connection Lifecycle (Connections Hub)

Independently of any chat session, each configured connection that is added and turned on, while Station's ACP switch is on, is periodically probed for availability by spawning a short-lived subprocess, completing `initialize` and opening a session to read its modes and config options, then tearing it down. This is what backs the Connections Hub UI and `GET /acp/status`, and is unaffected by chat activity. A connection that is turned off, or saved after a failed first add and so not registered, is not probed at boot, on a registry reload or by the periodic sweep, and the sweep reads the saved ACP switch before every round and starts nothing while it is off. Under a [managed policy](managed-policy.md#engines) that does not allow ACP engines, or that stops agents added from the public ACP registry, `ACPProcess.start()` refuses before anything is spawned, so the probe, a session and sign-in start nothing.

When the engine supports session deletion or reattachment, Station limits how many probe sessions accumulate in the engine’s store (#3411). Otherwise an engine that persists sessions can collect about 240 a day per connection. If the agent advertises `session/delete`, the probe deletes its session after reading it. Otherwise, if it advertises `session/resume` or `loadSession`, the background sweep reattaches to the session the probe created earlier.

A reattached session can answer from its own stored state rather than the agent's current defaults. Grok Build, for example, reports the model and reasoning effort saved in the session. The probe therefore mints a fresh session, and reattaches to that one from then on, in four cases: every user-initiated probe (Reconnect, a connection edit, a provider change), a change in the agent name or version reported at `initialize`, a retained session six hours old, and a Station restart or connection re-registration. A changed default can therefore show up to six hours late unless the user presses Reconnect.

With reattachment, a connection typically adds a few stored sessions a day. Reattaching can still write to the engine’s store. Grok appends about 670 bytes to the session's update log per resume, roughly 160 KB a day per connection, compared with about 30 MB a day before. An agent that advertises none of these methods still gets a new session on every probe, and Station logs a warning once per connection. `session/close` is not used, because it frees runtime resources and does not remove the stored session. Station does not delete sessions that leaked before this change; remove them with the agent's own tooling. The owner is `src-server/services/acp/acp-probe-session.ts`.

With `STATION_EXTERNAL_ACP_SESSIONS=1`, a successful probe of an engine that advertises `sessionCapabilities.list` also calls `session/list` on the process it already runs, before tearing it down, so the inbox can list sessions the engine ran outside Station ([AcpSessionListSource](../../src-server/providers/sessions/acp-session-list-source.ts)). The read is bounded (`ACP_SESSION_LISTING_BOUNDS`: four pages, 256 sessions, and the probe's remaining handshake budget; a background probe gives it at least two seconds, while a probe someone is waiting on gives it no extra time). A page with more than 256 entries is refused unread. The read never fails the probe: an agent that refuses it, as signed-out Cursor Agent does with `Authentication required`, records a failed listing. Sessions in the probe's own managed workspace folder are left out, and so are the session ids the probe minted, which it remembers in a private file under Station home so a restart does not turn them into external sessions; as are engines Station reads from their own stores (Grok, OpenCode). Only the id, folder and last-activity time are kept. Station does not call `session/load` to read messages, because loading resumes the session inside the agent; these sessions are list-only and cannot be continued. Captured answers from Antigravity 1.5.8, Factory Droid 0.190.0, Hermes 0.17.0, Cursor Agent and Kiro CLI 3.3.0 (which advertises no listing) are the test fixtures ([frames](../../src-server/services/acp/__tests__/fixtures/acp-session-list-frames.jsonl)). The owner is `src-server/services/acp/acp-session-listing.ts`.

Each successful probe also records what the engine declared about itself at `initialize`: its protocol version, `agentInfo` (name, title and version, when sent), the core session methods named under `sessionCapabilities` (`list`, `resume`, `close`, `fork`, `delete`), its `authMethods` reduced to `id`, `name`, `description` and `type` (a terminal method's `args`, `env` and any `_meta` are not served), and any extension methods listed under an `agentCapabilities._meta.<namespace>.extensionMethods` list (ADR 0013). These are bounded (`ACP_DECLARED_FACT_BOUNDS`: 256 characters per identifier or label, 1024 per description, at most 32 sign-in methods, 256 extension methods and 1024 listed models). A fact beyond a bound is refused whole, never shortened: it is left out, named in `declaredHandshake.refused`, and logged as a warning; the probe itself still succeeds. A `models` list beyond its bound is named `models` in `refused`, offers no catalog, and a start that requests a model from it is refused. These appear as `declaredHandshake` on the connection status and as `capabilityInventory.declaredHandshake`, dated by the handshake. They are the engine's own claims, never proof that a surface works, and are not written into the capability matrix. The inventory's `displayName` is the connection's configured name and its `version` is the declared `agentInfo.version`.

| Status | Meaning |
|---|---|
| `available` | Last probe succeeded — command found, handshake completed |
| `unavailable` | Last probe failed (command not found, handshake error, etc.) |
| `probing` | No probe has completed yet (first probe still in flight) |

## Agent List

Each configured ACP engine connection owns **one persisted default Agent** in the picker, not one per mode. For a connection configured with `id: "kiro"`, both the `EngineConnectionId` and its distinct `AgentId` have the clean text value `kiro`.

This is a deliberate, adapter-inherited scope reduction: per-mode virtual agents (the previous `{connectionId}-{modeId}` slug shape, e.g. `kiro-chat` / `kiro-agent`) could not be routed through the orchestration seam regardless of slug format, so collapsing to one agent per connection is the shape the adapter can serve today.

Advertised session modes are honored on that one agent (station#1945). `ProviderSessionStartInput`/`ProviderSendTurnInput` carry the requested id as `modelOptions.mode`. The adapter prefers `session/set_config_option` when the fresh session advertised a `category: "mode"` config option, and otherwise calls `session/set_mode`. Ids and labels are whatever the agent advertised — Station does not map them onto `ask`/`auto`/`never`. In replies, **Agent & model** lists the modes the live engine reports. Choosing one on an idle session sends a dedicated mode request and applies it without sending a message. Station checks the same confinement and managed approval limits before applying a full-access mode. OpenCode's `build` and `plan` select a session mode, while the footer's approval control says who decides [which actions ask](#which-side-decides-which-calls-ask). Remaining permission-policy gaps (engines that never advertise modes, ACP v2 dropping `session/set_mode`, `_meta.permission`) are tracked in station#1944.

The current Agent catalog reports `engineId`, `engineDisplayName` and
`engineConnectionType` for engine grouping and connection-method display. For an
ACP-bound Agent `engineConnectionType` is always `acp`, and `engineId` is `acp`
unless an engine that runs saved ACP connections claims the connection (an
OpenCode connection reads `opencode` while the OpenCode native engine Feature
Preview is on). Both are read from the connection record even when the live
inspection fails, so its icon keeps its initials.
`execution.agentConnectionId` is the persisted binding. The Agent ID remains
independent of how the connection is implemented; do not use a legacy
`source: 'acp'` discriminator. Model choices and image support depend on the
connection's current capability observations, not the name of its default Agent.

Image support is **not** carried on the Agent row. It was, as `supportsAttachments`, but no server code ever wrote that field — the composer read `undefined` and refused every image while the adapter declared `image-input` and built real image `ContentBlock`s (station#3344). It is now derived from two places that are actually written: the connection's `capabilities` (the adapter's own declaration, spread from `ACP_ADAPTER_CAPABILITIES`) and, for the per-connection answer, `capabilityInventory.sessionSurfaces.promptImage` — this connection's live `initialize` handshake reporting `agentCapabilities.promptCapabilities.image`.

Both the chat dock and the ACP chat panel read that handshake answer from the engine connection inventory (`useEngineConnectionsQuery`); the model picker's connection projection does not carry it. A reported `false` refuses images at attach time. Images already in the draft are marked on their chips and block Send until they are removed, and when nothing else can be attached the paperclip explains the refusal when tapped. For OpenCode the selected model's own answer is known when available: after a successful handshake Station reads OpenCode's `models --verbose` listing off the request path (the connection's configured binary, argv only, bounded by a timeout and an output cap, launched as an owned child so its whole process group is killed on timeout, cached per connection, cleared on reconnect or removal, and ignored for a connection whose launch settings changed; a failed refresh keeps the last good answers) and publishes `capabilities.imageInput` on each model option in the runtime catalog. `true` shows no note, `false` refuses images before Send with the model named. Until the handshake has answered, or when it answers yes for an engine whose catalog spans several model providers (OpenCode) while the selected model's own image support is unknown (not listed, or the listing failed), the composer still accepts images but shows a note saying what is unconfirmed (`ComposerImageSupport.caveat` from `resolveComposerImageSupport`, `modelSupportVaries`). The adapter checks again at send time. A send carrying images to an engine whose handshake did not advertise image support, or carrying any non-image file, is refused before anything reaches the engine with `attachment_input_unsupported` (`ATTACHMENT_INPUT_UNSUPPORTED_CODE`). The same send would be refused again, so the chat error offers **Remove attachments** instead of Retry, and the client re-reads the engine inventory so the composer shows the engine's answer.

The default exists independently of probe/readiness state. The Agent row carries explicit availability and reason fields; Station never encodes connection kind into the Agent ID.

---

## Message Flow

Sending a message to an ACP-connected agent is identical, from the UI's perspective, to sending a message to any other External agent:

1. The UI selects the persisted Agent profile. An explicit conversation override can additionally name a receiver-owned default execution Agent; it does not submit engine URLs or credentials.
2. The UI posts the profile and any explicit execution binding through `POST /api/orchestration/chat`; the server resolves and validates that binding and supplies the ACP adapter with its connection ID — see [`docs/reference/session-api.md`](../reference/session-api.md).
3. A later turn uses the bound continuation endpoint. The `acp` adapter forwards it to the runtime via `connection.prompt()`.
4. The runtime's ACP session-update and extension notifications are translated by the adapter into [Canonical runtime events](../glossary.md) and streamed back over `GET /api/orchestration/events` (SSE), exactly like any other provider.

The chat composer reads the live session's steering declaration and defaults
to Queue. Switch to Steer for a native channel or a declared interrupting
fallback. On the fallback, Station cancels the active prompt, waits
up to ten seconds for its terminal answer, then sends the additional instruction
with a short continuation instruction on the same session and Station turn.
The continuation keeps the current task unless your instruction changes it.
If cancellation fails or times out, Station stops the session and sends no
replacement prompt. Attachments are queued for the next turn. See the
[composer contract](../design/chat-composer.md#turn-activity-and-follow-up-delivery).

The adapter `steerTurn` command steers the open turn. The channel follows the live session's own `initialize` answer, never the launch command: a declared `_session/steer` or `_x.ai/interject` extension method is used by whichever engine declares it. Kiro, Grok and OpenCode 2.x answer methods they do not declare as extension methods, so a small table in `acp-steer.ts` matches them on exact facts their handshake states (Kiro's `agentInfo.name` `Kiro CLI Agent`, or Kiro `--v3`'s `_meta.kiro` capability namespace; Grok's `_meta.grokShell` flag; OpenCode 2.x's `_meta.steering.supported`, steered through `_session/steering`, where an answer of `promptRequired` means no turn was running and the steer fails as ended). Antigravity (`agentInfo.name` `Antigravity ACP Server`) takes a second core `session/prompt` sent mid-turn as a steer: it answers the running prompt at once and carries the work on under the new one, so Station sends the steer as a prompt on the same turn and moves the turn's settlement to it (`prompt-handoff`), cancelling nothing. Goose (`agentInfo.name` `goose`) is steered with its undeclared `_goose/unstable/session/steer`, which joins a named run: each Goose prompt announces its run as `_meta.goose.activeRunId` on a `session_info_update`, and Station sends that id as `expectedRunId`. With no run announced, Goose would refuse the steer, so Station uses the fallback below. A run is forgotten when its prompt ends, and a steer Goose refuses with -32602 (its run ended or was replaced) also falls back. Known gap: Goose drops steers it accepted but had not yet read when the run ends (`discard_pending_steers`), without reporting the drop. A steer it did read reappears as a user message chunk whose `messageId` matches the steer's and whose `_meta.goose.steer` is `true`. Station has no consumer for steer delivery status yet (the `session.steer-status` binding consumer is a placeholder), so such a dropped steer is not reported. That row is read from Goose's source (v1.59.0), not a live run. Every other ACP engine, including OpenCode 1.x, and a native method that returns JSON-RPC -32601, is steered by cancelling the in-flight prompt, including any tool call it was running, waiting for its terminal answer, and re-prompting with the continuation instruction on the same turn. That fallback's steer `turn.started` carries `steerInterruptedRun: true`, and the transcript notes under the steer that it was sent by stopping the step that was running. See [queue vs steer](../design/session-tape-replay.md#queue-vs-steer) for every engine's mechanism.

### Canonical Event Vocabulary

There is no bespoke ACP SSE-chunk vocabulary anymore. The adapter emits the same canonical event methods every provider emits — see `packages/contracts/src/runtime-events.ts` (the source of truth for shapes) and `docs/adr/0008-drive-acp-through-the-canonical-adapter-seam.md` for the design rationale. The methods most relevant to ACP sessions:

| Method | Purpose |
|---|---|
| `session.started` / `session.state-changed` / `session.exited` | Session lifecycle |
| `turn.started` / `turn.completed` / `turn.aborted` | Turn lifecycle |
| `content.text-delta` | Streaming text chunk from the agent |
| `content.reasoning-delta` | Streaming thought/reasoning chunk |
| `tool.started` / `tool.progress` / `tool.completed` | Tool execution |
| `request.opened` / `request.resolved` | Tool approval / permission requests |
| `plan.updated` | The agent's current ordered plan, as a full replace (see Plan Rendering below) |
| `token-usage.updated` | Context occupancy (`usage_update`); per-turn token figures from the prompt answer's `usage` (input, output, cache read and write, thought, total), published only for an engine recorded reporting per-turn figures (`ACP_PER_TURN_PROMPT_USAGE_ENGINES`: Antigravity), so ACP is declared `per-turn`; no cost is read; an engine's own context reading (`contextPercent`) and cost in its own unit (`reportedCost`) |
| `model.rerouted` | The engine moved work to another model (see Kiro extensions below) |
| `engine-mcp.status` | The engine's own MCP servers and their state |
| `extension.notification` | Namespaced, app-specific payload (see Extension Rendering below) |
| `runtime.error` / `runtime.warning` | Unrecoverable or recoverable error/warning |

Do not re-document per-field shapes here — read them from the contract file directly so this guide cannot drift out of sync with the code again.

### Plan Rendering

`plan.updated` events carry the agent's full, ordered plan (`entries: { content, status }[]`, a full replace, not a delta — mirroring ACP's own `plan` session-update shape without leaking ACP vocabulary into the canonical contract). Station feeds these events directly into the existing typed Plan surface: the CodingLayout's "Plan" inspector tab renders `ChatUIState.planArtifact`, which `plan.updated` populates with `source: 'canonical'` steps (no regex/heuristic text parsing — the entries are structured data end to end). A plan too large to keep inside one event, or an entry whose text is, arrives with a reference in its place ([event content spill](../design/event-content-spill.md)); the Plan tab shows the preview and offers Load full content. Plain prose does not clobber a typed plan artifact, and neither does the turn completing (a plan sent mid-turn, before the answer is committed, stays on the surface). Prose that itself reads as a plan (for example a numbered list in the answer) does replace it, while streaming or when its turn completes, the same rule the heuristic parser applies to every provider; a later turn without a plan leaves the typed plan in place.

### Extension Rendering

`extension.notification` events carry a namespaced, app-specific payload the canonical contract does not interpret (`namespace`, `type`, `payload: unknown` — ADR-0008: the canonical contract carries no app-specific semantics). For ACP/Kiro, Station renders two functional cases from Kiro's `_kiro.dev` namespace as ephemeral system messages in the transcript:

- `_kiro.dev/mcp/oauth_request` → a clickable **Open authentication page** link to the supplied URL when an MCP server the engine depends on needs the user to sign in.
- `_kiro.dev/compaction/status` → kiro-cli 3.8.2's v2 engine sends `{sessionId, status: {type: "started"}, summary: null}`, then `{sessionId, status: {type: "completed"}, summary}` (observed, #5963). `started` shows one ephemeral line, `"Compacting context…"` (or the payload's `message`). `completed` removes it, and the adapter also publishes a Station-minted `kiro-acp/context-compacted` notification, which the transcript projection draws as the durable **Context compacted** marker. The summary is never rendered.
- `_kiro.dev/clear/status` → `{sessionId}` with no status; one ephemeral `"History cleared."` line (or the payload's `message`).
- An engine notification in a namespace Station mints markers under (`kiro-acp`, `codex-rollout`, `grok-session`, `station-workload`) is dropped with a warning, so an engine cannot draw a marker Station never observed.

Cursor's `cursor/update_todos` notification is not rendered as a message: the adapter folds its todo list (`merge: true` updates entries by id, `merge: false` replaces the list) into the same typed Plan surface as `plan.updated`. Station's plan has no cancelled state, so a cancelled todo is left off the plan. A malformed or oversized update (over 200 todos, or 256 KiB of JSON) leaves the plan as it was. The binding's evidence is Cursor's published ACP contract (cursor.com/docs/cli/acp), not a live observation.

Within this ACP/Kiro transcript branch, other notifications are transcript no-ops unless the exact shared binding table assigns a handler. Other engines have separate evidenced bindings, including Claude Code API retry activity and the context-compaction and rewind markers attached-session sources record (drawn by the transcript projection as a quiet line, not an ephemeral message); namespace similarity never grants those semantics. A separate, narrower mechanism (below) does read one more shape of extension notification, but not to render it — only to enrich a later, otherwise-generic turn failure.

### Reply output during Stop

ACP reply chunks carry a session identity without naming a prompt. Station
publishes message and reasoning chunks only while it can attribute them to an
active turn. If a cancelled prompt is still settling while a successor turns
active, Station drops the ambiguous chunks until the earlier prompt settles.

### Turn-failure enrichment from a co-reported notification

station#4084: a rejected `prompt()` can surface as a bare, uninformative error — a JSON-RPC `-32603` resolves to the literal string `"Internal error"` with no detail. Live evidence (kiro-cli, station#1860 verification): the engine had already sent `_kiro.dev/error/rate_limit` with `{ message: "The monthly usage limit has been reached" }` milliseconds earlier in the same turn, and that message was silently dropped.

The adapter retains an extension notification for this purpose only when it is bound to the `acp.turn-error-cause` consumer in the same **exact-tuple, evidence-backed registry** every other extension-notification behavior is driven from (`src-shared/extension-notification-bindings.ts`; see [Extension Rendering](#extension-rendering) above — "namespace similarity is never authority" is that registry's own rule, not a special case for this feature). Today that registry has exactly one such tuple: `_kiro.dev/error/rate_limit`. A structurally similar but unobserved tuple — a different `_kiro.dev/error/*` code, or an analogous notification from a different vendor — is **not** matched until it is itself observed and added with its own evidence, the same discipline `commands/available`/`oauth_request`/`compaction`/`clear` already follow. Sibling Kiro extensions that only carry an opaque `error: unknown` (e.g. `_kiro.dev/mcp/server_init_failure`, `_kiro.dev/agent/config_error`) were never candidates: there is no human-readable text to quote, exact tuple or not. The payload is still null-checked before its `message` field is read — a notification's `params` are not validated by the JSON-RPC layer, so a malformed or missing payload is treated as "no message," never as a crash or a fabricated cause.

Retention is also **suppressed** for a turn that starts while any interrupted (`interruptTurn`) prompt from this session has not yet settled. Extension notifications carry no turn id, so a notification arriving after a cancel cannot be proven to belong to the turn that is active when it arrives, or to the one that was just cancelled.

- **Decided once, when the turn starts.** If any interrupted-but-unsettled prompt exists for the session at the instant a turn starts, that turn's entire retention window is suppressed for its full duration. It is a snapshot, not re-checked per notification. A live per-notification check would let suppression lapse mid-window: the cancelled prompt's settlement handler deletes its bookkeeping entry as soon as that prompt settles (only so the bookkeeping set does not grow without bound), and that deletion can land partway through a *later* turn's window. A notification delivered after it would then read as unquarantined, although its provenance is exactly as ambiguous as one delivered before it.
- **Only enrichment is withheld.** The ordinary `extension.notification` transcript event still fires. Retention is withheld only for the turns whose provenance was ambiguous when they started; nothing blocks the user from starting such a turn, and a later turn, begun once the ambiguity has cleared, retains normally.
- **Bounded.** Retention is capped at the last few notifications per turn, so a turn that never settles cannot grow the tracked list without bound.

If the turn then fails, the adapter's `runtime.error` message is enriched with the most recently retained notification's message, framed as **co-occurrence, not causation**: `"<original error> — engine also reported during this turn: <notification message>"`. Station observed the two events in the same turn window; it did not verify that the notification caused the failure, and the wording says exactly that. This mirrors the credential-refusal `runtime.warning` mechanism above — track what was actually received, then say so — rather than inventing a parallel path: nothing here is synthesized. A bare `-32603` with no prior bound notification in that turn's window still reports the generic error unchanged. The tracked notification list is reset to empty at the start of every turn and explicitly cleared again when a turn resolves — succeeds or fails. It is deliberately NOT cleared when a turn is interrupted: an interrupted turn's stray notifications are simply overwritten by the next turn's own start-of-turn reset, and the interrupted turn's suppression-snapshot mechanism above (not this list) is what stops a late one from being read in the meantime — so a notification never enriches a turn it wasn't received during.

### Inbound extension requests (agent → Station)

An agent may also send **extension requests** to Station over the same
mechanism. Station's answer is a spec-conformant refusal:

| Inbound | Station's response |
|---|---|
| `cursor/ask_question`, `cursor/create_plan` (chat sessions only) | Answered with what a person decided; see [Cursor's blocking requests](#cursors-blocking-requests) |
| `_kiro/userInput`, `_kiro/mcp/elicitation`, core `elicitation/create`, `_kiro/openExternalUrl` (chat sessions only) | Put to the person as one `station.input-request/v1`; see [Engine questions and links](#engine-questions-and-links) |
| `_x.ai/ask_user_question` (chat sessions only) | Grok's model asking the person; the harness-question form, see [Grok Build extensions](#grok-build-extensions) |
| `_kiro/terminal/shell_type` | `{ shellType: 'sh' }` (`client.terminal-facts`); see [Engine questions and links](#engine-questions-and-links) |
| A reviewed engine-credential or engine-secret binding's method, on a process it was registered for | Answered from Station's engine host-auth vault; see [reviewed credential bindings](#reviewed-credential-and-secret-bindings) |
| Unrecognized extension **request** | JSON-RPC `-32601` (Method not found), plus a `warn` log naming the method and a `station.acp.inbound_extension_requests` increment |
| Unrecognized extension **notification** | Ignored (per spec) |
| Any other request naming a token or credential | `-32601`, always — see below |

The policy lives in `src-server/services/acp/acp-inbound-extension-policy.ts`
and is wired into both the chat adapter and the availability probe. There is
no default answer: **Station never returns a value it did not compute.** The
previous behavior (`onExtMethod: () => ({})`) replied to every inbound
extension request with an empty JSON-RPC *success*, which an agent reads as
"handled."

**Credentials only through a reviewed binding.** Station answers an agent's
token or credential request only through a reviewed engine-credential or
engine-secret binding ([decision](../decisions/engine-credential-provider.md),
which supersedes ADR 0013's blanket ban). What enforces it, most
load-bearing first:

1. **The allowlists are reviewed tables** (`REVIEWED_INBOUND_EXTENSION_REQUESTS`,
   `REVIEWED_ENGINE_CREDENTIAL_BINDINGS`, `REVIEWED_ENGINE_SECRET_BINDINGS`),
   and extending one takes a reviewed code change. A credential responder is
   registered only for a table entry itself, never a copy, and only for a
   built-in descriptor launch that carries the binding's delegation
   arguments.
2. **Each call site owns a private registry** (one per session, one per
   connection) that no other code holds a reference to, so nothing can add a
   handler at runtime. Pinned by test.
3. **A credential-name tripwire**: `AcpInboundExtensionRegistry.register()`
   throws for a credential-shaped method name, and `resolve()` serves one
   only from a reviewed responder.

(3) is a **tripwire on the obvious vocabulary, not a proof of
completeness** — it misses `_vendor/session/refresh`, `_vendor/getAPIToken`
(the camelCase splitter breaks at `t|A`), non-English names, and
`_x/session/bootstrap`, which could return a credential without naming one.
It can only ever *deny*, never grant, so over-matching is free and
under-matching costs nothing while (1) holds. Do not read it as the
guarantee; (1) and (2) are.

Live motivation — this is a user-visible bug fix, not hygiene.
`_kiro/auth/getAccessToken` is Kiro's **host-mediated token-refresh
callback**: in ACP mode Kiro asks the *client* for a fresh access token
instead of re-reading its own still-valid on-disk credential
(kirodotdev/Kiro#10416). Under `--agent-engine v3` it asks eagerly, before
answering `initialize`; in the v2 release tested below it asks lazily, **on
expiry** — so a long Station chat previously received `{}` *as its refreshed
token* and then failed downstream in a confusing way.

Station holds `STATION_INTERNAL_API_TOKEN` and model-connection credentials
in the same process; an external agent is a less-trusted principal. Station
never reads or bridges an engine's own login tokens or any of its own
principals. Where an engine owns its credential (kiro-cli
`--auth-method cli`), Station leaves it there. Only for a process launched
to delegate its credential to the host (the Kiro agent-service bundle,
`--auth=acp-callback`) does a reviewed binding answer, from Station's
engine host-auth vault.
A person may separately save an API key for a connection; Station stores it
in its engine credential store and passes it through that connection's process
environment (see [Sign an engine in](connections.md#sign-an-engine-in)).

After refusing the credential callback on the wire, the adapter attempts at
most one bounded re-establishment from its own validated resume cursor. It
requires the same connection/fingerprint and live `loadSession` support; it
does not read, refresh, or forward the engine's own login tokens. A missing safe cursor,
failed recovery, or repeated refusal falls back to one `runtime.warning` per
session per method (`code: acp.credential-request-refused`) telling the user
to sign in with the engine's own CLI and start a new chat, since a fresh
engine process re-reads the saved credential. It surfaces as a **5-second
toast plus a session-diagnostics row** — not a transcript message — so the
body is kept short and the method/connection ride `details`. The message
names that cause as *typical* and never asserts a diagnosis Station did not
compute.

### Measured effect of the refusal (live, `kiro-cli 2.16.0`, 2026-08-03)

This dated observation is retained as history, not qualification of a current
CLI release. `initialize` and `session/new` were driven against a real `kiro-cli` with
the client answering each way:

| engine | inbound ext requests | old `{}` | `-32601` refusal |
|---|---|---|---|
| v2 (the default in 2.16.0) | **none** | initialize OK, session/new OK | initialize OK, **session/new OK** |
| `--agent-engine v3` | auth callback + `_kiro/terminal/shell_type` | initialize OK, session/new OK | initialize OK, **session/new FAILS** |

Two things follow, and both matter more than the intuition they replace:

- **Refusing the credential callback is survivable.** `initialize` completes
  fine after `_kiro/auth/getAccessToken` gets `-32601`.
- **What breaks `v3` is `_kiro/terminal/shell_type`** — an ordinary,
  non-credential extension request. Kiro propagates the client's `-32601`
  for it as the failure of the entire `session/new`. Station declares
  `terminal: true`, so Kiro is asking a follow-up about a capability
  Station really does advertise; Station has no contract for the response
  shape, and guessing one would be the fabrication this policy exists to
  remove. Tracked as a follow-up, where a reviewed allowlist entry is the
  correct home for it once the shape is known.

The v2 path was unaffected on 2.16.0. On that release, the v3 engine
failed in both the probe and the chat path under this policy.

**Superseded on kiro-cli 2.35.0 (live, 2026-11-13).** `_kiro/terminal/shell_type`
is a request with params `{sessionId}`, sent during `session/new`. Answered
`-32601`, `session/new` now **succeeds** on `--agent-engine v3`, so it is no
longer a blocker. The chat adapter now answers it `{ shellType: 'sh' }`
through the reviewed `client.terminal-facts` entry, the grammar Station's
terminal bridge reads (see
[Engine questions and links](#engine-questions-and-links)). The availability
probe answers it the same way, through the same handler, since it is asked
during the probe's own `session/new`. With
`--auth-method cli`, kiro-cli keeps its own credential and sends no
`_kiro/auth/getAccessToken`. The frames are in
`src-server/services/acp/__tests__/fixtures/kiro-v3-2.35.0-session-frames.jsonl`.

Answering any inbound extension method at all requires a reviewed registry
entry: Cursor's two blocking requests (below), the engine question, link and
terminal-facts entries, or a reviewed credential or secret binding (next
section).

### Cursor's blocking requests

Cursor sends `cursor/ask_question` and `cursor/create_plan` to the client and
waits for the answer (cursor.com/docs/cli/acp). Cursor does not declare them at
`initialize` (checked against `cursor-agent` 2026.05.01), so the reviewed
table keys them by exact method name. Only the chat adapter registers them;
the availability probe has no person to ask and refuses them like any other
request. Any ACP engine may send them, so every label names the connection
that did (its display name), never Cursor. Every answer uses Cursor's
documented nested `outcome` shape.

| Request | What the person sees | Answers |
|---|---|---|
| `cursor/ask_question` | The harness-question form (`station.input-request/v1`, source `harness:cursor`), one choice or multi-choice field per question | `answered` with the chosen option ids; `skipped` when declined; `cancelled` when the prompt ends, the turn is interrupted, the engine exits or the session stops |
| `cursor/create_plan` | A plan-review form: the plan's name, overview, Markdown and todos (each phase's todos listed under the phase name) as its message, rendered as Markdown without raw HTML, and one Approve/Reject choice. When that is longer than one form message (8000 characters), the todo list becomes a count; only if the plan text alone is still too long is it cut, with a note saying how many characters were left out | `accepted` on Approve, then the todos replace the Session's plan; `rejected` on Reject or decline, with the plan left as it was; `cancelled` as above |

Both forms are published under their method name, so no surface offers a
session grant, and the approval inbox card offers no Allow/Deny decision: a
form is answered on its own card, from the Session.

A session with nobody to ask (a delegated child that may not ask a person) is
answered at once, never left waiting: the question `skipped`, the plan
`rejected`. A request Station cannot show (malformed, over 256 KiB of JSON,
over 16 questions or 32 options per question, an option id that is blank or
repeated, over 200 todos including phases) gets the same refusal outcome, a `warn` log and a
`runtime.warning` (`acp.extension-request-unreadable`). Accepting a plan
answers the request only: Station does not switch the engine out of plan mode
or send a follow-up prompt, so the Approve option says "Station doesn't resume
<engine> after approval; send a message to continue." Notifications name the
connection: "<engine> asked a question." or "<engine> wants you to review a
plan: <name>".

**Error codes are emitted, never inferred.** Station emits `-32601` because
the spec says so, and derives nothing from the codes it *receives*: the
convention is not reliably observed in the wild (one vendor answers `-32603`
with vendor-internal detail for unknown methods; an older build of the same
binary answers `-32601` to everything, including its own documented methods).
See `docs/adr/0013-bind-agent-extensions-to-the-declared-mechanism-not-method-names.md`.

---

### Reviewed credential and secret bindings

An engine can be launched to ask the client for its credential rather than
keep one itself. Station answers that request only through a binding in
`REVIEWED_ENGINE_CREDENTIAL_BINDINGS`
([inbound extension policy](../../src-server/services/acp/acp-inbound-extension-policy.ts);
contract `@kontourai/station-contracts/engine-credential-provider`).

- `registry.registerCredentialResponder(binding, issuer, launch)` accepts only
  a table entry itself (an identical copy is refused) whose wire is ACP. The
  `launch` facts must show a built-in descriptor launch whose argv contains
  the binding's `delegationArgv`.
- The issuer is scoped to one connection and credential profile. It returns
  `{ accessToken, expiresAt, attributes? }` and never a refresh token.
  Station keeps one sign-in per connection it signs in itself, under the
  `default` profile: the sign-in routes, status, the probe and sessions all
  use it. A session start asking for another profile on such a connection is
  refused before launch with `engine-credential-profile-unsupported`
  (`ENGINE_CREDENTIAL_PROFILE_UNSUPPORTED_CODE`, kind `input_unsupported`).
- A refusal answers `-32000` with fixed text. An issuer's own error message
  never reaches the engine.

The server side is `src-server/services/engine-host-auth/`. Every client
that builds a registry for an engine process calls
`installEngineHostAuthResponders(registry, { connection })`
([responder](../../src-server/services/engine-host-auth/responder.ts)). It
registers the Kiro `getAccessToken` responder, and beside it the
`_kiro/secret/*` responders, only when the connection's launch qualifies.
The launch facts come from the connection and the validated built-in table
(`engineLaunchFactsFor` in
[acp-engine-descriptors](../../src-server/services/acp/acp-engine-descriptors.ts)),
never from the caller. `ACPProcess` tells the client it builds whether a
managed policy pin replaced the command or arguments the connection resolves
to (`ACPSpawnedLaunch.launchReplacedByPolicy`); the adapter and the probe then
install no credential or secret responders, because those facts no longer
describe the spawned process. The availability probe calls it too, because the
bundle asks for its token before it answers `initialize`. The issuer reads
the engine host-auth vault, shares one in-flight issue per connection,
refreshes inside a cross-process lock and audits without values. At most 30
issues an hour that refresh or hand the engine a token it was not already
handed are allowed; re-handing the unchanged cached token (each probe and
relaunch asks once) is not counted. Each SSO-OIDC request is abandoned after
15 seconds (`OIDC_REQUEST_TIMEOUT_MS`), so a stalled endpoint cannot hold the
refresh lock; the issue is then refused `unavailable`. An import-boundary test keeps the issuer, the
responder and the vault from reaching Station's own principals. See
[Sign in to Kiro without kiro-cli](connections.md#sign-in-to-kiro-without-kiro-cli).

Observed on the pinned bundle (`@kiro/agent` 0.66.104, installed by Station
and launched with its managed argv, 2026-11-13, signed out): the engine stays
silent until `initialize`, then sends `_kiro/auth/getAccessToken` (params `{}`)
before it answers it. Its `authMethods` are `aws-builder-id` and
`aws-iam-identity-center`. With every token request refused (`-32000`,
"Station has no signed-in credential for this engine"), `initialize` and
`session/new` still succeed, so Station's readiness, not the handshake,
holds a chat until the person signs in. The scrubbed frames are the
`kas-bundle` scripted profile
(`src-server/providers/__tests__/fixtures/acp-scripted-profiles/kas-bundle.json`).
The engine reads custom agents from the launching user's `~/.kiro`, so its
mode list includes them.

Engine-held secrets use `registerSecretResponder(binding, store)` with an
entry of `REVIEWED_ENGINE_SECRET_BINDINGS`
(`@kontourai/station-contracts/engine-secret-storage`). For Kiro's MCP OAuth
grants, `_kiro/secret/get|store|delete` accept only keys matching
`kiro.mcp.<sha256>.(client|tokens|verifier|discovery)`, values of at most
65,536 characters, and persist only `client` and `tokens`. `get` of an absent
key answers `{}`. A refusal answers `-32602` without the value.

### Client capabilities Station announces

`initialize` announces, beyond `fs` and `terminal`:

- each `ACP_ANNOUNCED_CLIENT_META_FLAGS` entry
  ([acp-process.ts](../../src-server/services/acp/acp-process.ts)) under
  `clientCapabilities._meta.<namespace>`, only while every method it promises
  answers through the session's registry (`answersExtensionMethod`). Today:
  `kiro.userInput`, `kiro.openExternalUrl`, `kiro.secretStorage`. A flag
  without a working handler is worse than none: Kiro's agent service reads
  an unanswered `_kiro/userInput` as "yes".
- `elicitation` with `form` and/or `url`, only when the client answers core
  `elicitation/create` in those modes.

`newSession` and `loadSession` take an optional `_meta` (for example Kiro's
`{ kiro: { customAgents } }`), sent only when given. The
[process test](../../src-server/services/acp/__tests__/acp-client-announcements.process.test.ts)
records what a real agent process receives, including the withdrawal of a
flag whose handler is removed.

### Kiro extensions: bindings and mechanisms

Every engine-to-client Kiro extension Station binds is a row of
`ENGINE_EXTENSION_BINDINGS`
([bindings](../../src-shared/extension-notification-bindings.ts)). Each row
names:

- the wire shape: a notification, a request, a
  `session_info_update._meta.kiro.kind`, a `_kiro.dev/session/update`
  `sessionUpdate`, or a `tool_call` / `tool_call_update` `_meta.kiro.kind`;
- its basis: `declared`, `client-announced` or `undeclared-engine`;
- what it was observed against: the scrubbed kiro-cli 2.35.0 capture, or a
  kirodotdev/kirocrew fixture path;
- its consumer.

A notification row binds only once its consumer, and every consumer it names
in `also`, is marked implemented in `ENGINE_EXTENSION_CONSUMERS`. The ACP mapper
([acp-engine-extension-events.ts](../../src-server/providers/adapters/acp-engine-extension-events.ts))
reads each bound row through one reader per row id and publishes the
generic event; the opaque `extension.notification` envelope is still
published beside it. A `session_info_update` kind no row names is logged once
per process and otherwise ignored, like an unbound notification.

Each consumer is a generic Station mechanism any engine can feed:

| Mechanism | Contract | Kiro wire shapes |
|---|---|---|
| URL input request | `station.input-request/v1` body `{ kind: 'url', url, purpose, elicitationId? }`, answered `{ action: 'accept' \| 'cancel' }` (the same words as every other answer; the transcript records an accepted link as `opened`); https only, no user info, at most 2,048 characters, never opened automatically | `_kiro/openExternalUrl`; `_kiro.dev/mcp/oauth_request` has a row, but `input-request.url` is not marked implemented and the older binding still renders it as the **Open authentication page** link (see [Extension Rendering](#extension-rendering)) |
| Form and choice input requests | existing `form` body | `_kiro/mcp/elicitation`, core `elicitation/create`, `_kiro/userInput` (always answered `answered`, with explicit text for decline or no person); Grok `_x.ai/ask_user_question` |
| Engine MCP status | `engine-mcp.status` event: `servers[]` with `starting \| ready \| failed \| needs-auth \| disabled \| configured`, and `complete`; `configured` means the engine's configuration enables the server and the engine reports no connection state | `_kiro.dev/mcp/server_initialized\|server_init_failure` (partial), `_kiro/mcp/status` (full; `failedAuthorization` reads `needs-auth`, `_meta.kiro.resource.source.origin: client` reads scope `session`); Codex `mcpServer/startupStatus/updated` (partial); Grok `_x.ai/mcp/server_status` (partial); Muse `muse mcp list --json` at session start (full, scope `engine-config`, enabled servers `configured`) |
| Model reroute | `model.rerouted` event: `fromModel`, `toModel?`, `trigger`, `scope`, `childWorkId?` | v2 `_kiro.dev/session/update` `model_fallback` (the hop is scope `turn`; the `promoted: true` notice is scope `session`); v3 `model_fallback` kind (declared by `modelFallbackReporting`); Codex `model/rerouted` (scope `turn`, trigger `other`); Muse `session/modelChanged` with `source: policy` (scope `session`) |
| Reported cost and context | `token-usage.updated` `reportedCost { amount, unit, scope }` (never converted) and `contextPercent` | v3 `turn_completion` (credits, scope `turn`), `session_usage` (scope `session`), `context_usage`; v2 `_kiro.dev/metadata` `contextUsagePercentage`; core ACP `usage_update.cost` (scope `session`, unit = its `currency`); Grok `turn_completed` (USD, scope `turn`); Muse `session/tokenUsage.cumulative.cost` (scope `session`, USD, only when not `partial`) |
| Child work | `child-work.updated` (subagents, background commands, monitors); a session whose engine reports none states `not-reported` once at start | Grok's subagent, background-task and monitor frames; see [Grok Build extensions](#grok-build-extensions) |
| Engine-opened turns | `turn.started` / its terminal with `metadata.trigger: 'provider'` (`PROVIDER_TURN_TRIGGER`) | Grok's wake prompts (`_x.ai/queue/changed` `runningPromptId`, ended by `turn_completed`) |
| Engine commands | `@kontourai/station-contracts/engine-commands` routes | see [agent extension bindings](../decisions/agent-extension-bindings.md) |
| Managed runtime | built-in descriptor `managedRuntime { installId, argv }`, with exactly one `{script}` argument; plugin entries carrying one are refused. The entry's command is `station-managed:<installId>`; `ACPProcess` resolves it at launch to the installed runtime and the argv (refusing extra arguments, and failing before spawn when not installed). Descriptor lookups key it by install id, never by the runtime's executable name. Installs: [`services/engines/managed-install.ts`](../../src-server/services/engines/managed-install.ts) | the Kiro agent-service bundle (`kiro-kas-bundle`, install `kiro-kas` 0.66.104) |
| Declared features | `declaredHandshake.engineVariant`, `declaredFeatures`, `logChannels` (names only; paths stay server-side) | `agentCapabilities._meta.kiro` |
| Effort | `modelOptions.effort`, applied through a `thought_level` config option the session advertises (or Kiro's `effortLevel` id), and read back. A session without one refuses `effort`, at start or for the turn, and never drops it. The connection catalog offers that option's values, with the engine's names, as each model's effort levels (`supportsEffort`, `supportedEffortLevels`, `effortLabels`); an engine with no such option offers no effort field | none on 2.35 or 3.3.0 with model `auto`; see below |

How the events behave:

- **Model reroute.** A session-scope reroute sets the session's model to
  `toModel`. A reroute inside an engine subagent (Kiro `agentSubtaskId`, or a
  Codex thread other than the session's) carries `childWorkId` and never
  moves the session's model. A model id outside one bounded token
  (`[A-Za-z0-9._:/@-]`, at most 200 characters) drops the notice. The
  transcript shows a reroute as a quiet marker line after the turn it
  happened in.
- **Cost.** A turn-scope cost is that turn's whole cost: a repeat of the
  same figure for the same engine turn is not published again, and the
  usage fold assigns per turn rather than adding reports. A session-scope
  figure is a running total; when a unit has one, it is the total for that
  unit and turn figures are not added on top. A subagent's
  `turn_completion` is not the turn's cost. Costs are folded per unit and
  never added to the USD `reportedCostUsd`; the context meter's label and
  Details › Usage show them in the engine's unit (`0.0745 credits`).
- **Context reading.** `contextPercent` feeds the context meter and
  Details › Usage when the engine reports no token pair; a token pair outranks it.
- **MCP servers.** Details › Setup lists the engine's servers.
  A `needs-auth` server offers Sign in and a `failed` one Reconnect on a live
  session whose engine can reconnect: the adapter marks an
  `engine-mcp.status` report `reconnect: true` only when the session's engine
  declares the reviewed reconnect binding, and the panel offers the actions
  only then (Codex reports its servers without it). A handoff or a newly
  opened conversation drops the predecessor session's server list along with
  its live usage. A reopened conversation reads the list from its
  statistics (`engineMcp`): the server folds the persisted reports with the
  same reducer the live chat uses (`foldEngineMcpStatus`), starting again at
  each Session of the lineage as a handoff does, and the reconnect bit comes
  from the same report. Partial reports that arrive after the reopen update
  that list; once a complete one arrives it replaces the list. Both actions call
  `POST /api/orchestration/sessions/:threadId/mcp-servers/:serverName/reconnect`
  ([session API](../reference/session-api.md#engine-mcp-servers-sessionsthreadidmcp-servers)),
  Sign in with `startOAuth: true`, and the panel says what the engine
  answered. The engine's own sign-in link is never shown, because its
  callback listener has already closed; the new consent link arrives as a
  URL input request in the chat.
- **Replayed history.** An update marked `_meta.kiro.replay: true` (Kiro's
  `replayMarking`) is dropped whole, so a `session/load` replay never
  republishes a cost, a reroute or a tool call.
- **Host chrome.** `focus_update`, `turn_start`, `turn_end`,
  `pending_interaction`, `interaction_resolved`, `_kiro/tools/didChange`,
  `_kiro/governance/state`, `_kiro/steering/documents_changed` and
  `_kiro/progressive_context/items_changed` publish nothing: Station has no
  title-suggestion event, its turns start on its own `session/prompt`
  (an engine-started turn needs the adapter to own provider-triggered
  turns), and there is no engine-policy or engine-loaded-context surface yet.
- **Subagents.** ACP has no subagent concept, so the ACP capability-matrix
  subagent cell is declared and observed per connection
  ([acp-child-work.ts](../../src-server/providers/adapters/acp-child-work.ts)).
  On an engine whose handshake identifies a reporter, its frames become
  `child-work.updated`: kiro-cli's `_kiro.dev/subagent/list_update` roster
  (`subagents[{sessionId, sessionName, agentName, initialQuery, status:
  {type}}]`; each terminal entry is settled and the running ones are the
  authoritative running set) and the agent service's `tool_call` /
  `tool_call_update` whose `_meta.kiro.kind` is `agent-subtask` (named by
  `agentSubtaskId`; the call is still shown as a tool call). Each wire is read
  only on a session whose handshake identifies that reporter (kiro-cli's
  `agentInfo.name` for the roster, the `kiro` capability namespace for
  `agent-subtask`). Any other ACP engine's session publishes `not-reported` at
  start, and the same frames from it are ignored, so a surface never reads
  its silence as nothing running. A roster restating a finished child settles
  it once. A roster with more than 64 running children
  (`CHILD_WORK_ITEMS_MAX_PER_REPORTER`) publishes no running set, since a cut
  one would mark the rest ended; an `agent-subtask` past 64 running is not
  tracked. Each is logged through the adapter's logger once per session while
  it stays over the bound. No ACP subagent can be stopped on its own. The
  cell is marked per connection (`perConnection`), so an ACP session this
  Station process has not seen report (after a restart, before the engine
  starts again) reads `not-reported`, and the Agents pane says subagents are
  not shown rather than that none are running.
  The roster's opaque `extension.notification` stays host chrome. Neither wire
  has a live capture (kirocrew's live captures omit the roster because it names
  the host's agents); the shapes are kirocrew's test vectors. Grok Build is
  the third reporter, with two wires keyed on `_meta.grokShell` (background
  tasks, and subagent lifecycle; see
  [Grok Build extensions](#grok-build-extensions)). Its frames report a
  child's start, progress and end separately, so they are folded through the
  child-work registry: a re-sent start changes nothing, and every end settles
  a child a running set listed. The cell's signals are the union: Kiro's
  wires carry `lifecycle` only, Grok's also `progress`, `usage` and `result`.
  The fourth reporter, Qwen Code (`agentInfo.name` `qwen-code`), carries
  `lifecycle` only and runs each subagent inside one Agent
  tool call. The subagent's own tool calls carry `_meta.provenance:
  'subagent'` and name that call as `_meta.parentToolCallId`. Its progress
  notes on the call itself carry the marker with `subagentProgress: true`.
  Station lists the subagent running from its first such frame, named by the
  Agent call and labelled by `_meta.subagentType`, and ends it with that call's
  own outcome. A subagent inside a subagent is its own child. One still
  listed when its prompt ends is settled with it: `cancelled` when Station
  cancelled the prompt (an interrupt, a steer by cancel and re-prompt, an
  engine restart), `unresolved` when the prompt ended without closing the
  Agent call. Nothing else would end it, since the child-work projection
  does not read turn ends. These frames
  stay tool calls too. The shape is read from Qwen Code's source, not a live
  capture. Bound past 64 running like `agent-subtask`.
  Not bound, with the reason:
  - **Cursor's `cursor/task`.** Its documentation describes a completion
    notification only, with no start, no session id, and no handshake
    identity, and it also gives the notification a response type. A child
    cannot be listed running from it.
  - **Copilot CLI.** Its changelog says ACP clients receive subagent IDs, but
    the wire shape is not public.
  - **Goose `subagent_id`.** It appears only inside an MCP log entry relayed
    as `_meta.toolNotification` on the parent call, with no start or end.
    The emitter in Goose's current source could not be pinned.

Observed on kiro-cli 2.35.0 `--agent-engine v3`:

- **Session options.** The `session/new` answer lists no `models`. Its
  config options are `mode` (category `mode`), `memoryReflection`,
  `autopilot` and `contentCollection`. A later `config_option_update`
  advertises a `model` option. No option has category `thought_level`, so
  `effort` has nothing to apply to on this route.
- **`autopilot` is not an approval bypass.** With it on (the default) and
  with it set off, the engine still sent `session/request_permission`, and a
  reject was honored. Its `pending_interaction` and `interaction_resolved`
  info updates mirror that request and are bound as host chrome, not as a
  second approval.
- **Modes.** Each mode carries `_meta.kiro.source` (`bundled` for the
  engine's own; a person's agents appear too).

### Engine questions and links

[acp-input-requests.ts](../../src-server/providers/adapters/acp-input-requests.ts)
reads four wires into one `station.input-request/v1`, put to the person
through the adapter's pending-request path (the request is cancelled when
the turn that opened it ends, is interrupted or is steered, or when the session
stops; one opened outside any turn, such as the consent link an MCP reconnect
asks for, stays open until it is answered or the session stops):

| Wire | Request | Reply |
|---|---|---|
| core `elicitation/create` (fields flat) | `form` from `requestedSchema`, or `url` (`purpose: 'elicitation'`) | MCP's `{ action, content? }` |
| `_kiro/mcp/elicitation` (fields under `params.elicitation`) | the same | the same |
| `_kiro/userInput` `{ question, options[{ title, description, recommended }] }` | one `choice` field with `allowCustom` (a required text field when there are no options) | always `{ action: 'answered', answer }` |
| `_kiro/openExternalUrl` `{ url }` | `url` (`purpose: 'mcp-sign-in'`); Station never opens it | `{ success: true }` once opened; otherwise a `-32000` error, so the engine's sign-in attempt ends instead of waiting |

Every parser fails closed: a request Station cannot show (an unknown property
type, a link that is not https, carries user info or is over 2,048
characters) is answered `decline` without asking, never with a JSON-RPC
error, because Kiro's agent service turns an error into cancelling the whole
tool call. A session that may not ask a person (`delegation.denyApprovals`)
declines the same way.

`_kiro/userInput` never gets a decline. Its tool tells the model to read any
reply other than `answered` with a non-empty answer as "yes". A decline, a
cancel, or a question nobody could see is sent as `answered` with text
saying it is not agreement.

`elicitation/create` is taken unparsed through the bridge client's fallback
route, not the SDK's typed one, which would answer a malformed ask `-32602`.

`_kiro/terminal/shell_type {sessionId}` arrives during `session/new`. Kiro's
agent service reads `{shellType}` as the grammar for its shell-command
policy. Station's terminal bridge starts no shell: it runs a command directly
and reads a composed one-line command with POSIX quoting. So the answer is
`sh` (POSIX), not the person's login shell. On Windows nothing is answered,
and the engine falls back to `unknown`. Live on kiro-cli 3.3.0 v3, the engine
logged `shellType.resolved source: client`.

### Engine session actions

Each action is keyed on the live session's own `initialize` answer
([acp-session-actions.ts](../../src-server/providers/adapters/acp-session-actions.ts)).
The ACP adapter's `metadata.continuity` stays `none` because most ACP engines
declare neither rewind nor fork. `sessionContinuity(threadId)` reports a live
session's own continuity, which
`GET /api/orchestration/sessions/:threadId/continuity` serves
([session API](../reference/session-api.md#engine-continuity-and-rewind-sessionsthreadidcontinuity-rewind)).

- **Rewind** (`rewindSession(threadId, turnId)`) is the generic "Rewind
  conversation to here" on a past user turn, offered only while the live
  session declares `rewind: 'in-place'`. On ACP that needs
  `_meta.kiro.checkpoints`, or the Grok Build handshake (below). Kiro is sent `_kiro/checkpoint/revertMultiple
  { sessionId, messageId }`, where `messageId` is the prompt id the engine
  reported for that turn as `user_message_id_assigned`. A steer that cancels
  and re-prompts gets a second id in the same turn; the rewind uses the turn's
  first (its own prompt), a fork its last. The adapter keeps these ids for the
  last 500 turns (`ACP_TURN_MESSAGES_MAX`). The engine hides that turn and
  every later one from the model, and restores files its write tools changed
  in them; it reports them as `affectedFiles`, and the outcome and marker say
  how many. A rewind is refused, with nothing sent, while a turn runs
  (`turn-running`), for a turn whose prompt id this engine process did not
  report or an earlier rewind already hid (`unknown-turn`), on an engine that
  declared none (`unsupported`), and on a session no process holds
  (`not-live`). While the engine answers, the session starts no turn: a send
  is refused retryably with `provider_turn_in_progress` ("Station is
  rewinding this conversation; send again when it finishes."), which the
  inbox holds and resends, and a second rewind is refused `rewind-pending`.
  A rewind is refused `send-preparing` while a send is still preparing its
  turn (a mode or effort change, or an approval relaunch of the engine
  process). The wait is bounded at 30 seconds: an engine that has not
  answered by then gets `failed` ("did not answer the rewind in time"), no
  turn is marked rewound yet, and sends are accepted again. The request stays
  open, and other rewinds are refused `rewind-pending` until it settles or
  for at most 5 more minutes. If the engine then applies it, no turn has
  started since, and those 5 minutes have not passed, it is recorded as if on
  time (the turns are marked rewound). Otherwise the transcript cannot say
  which turns the engine now hides: a `runtime.warning`
  (`acp.session-rewound-late`, `ACP_SESSION_REWOUND_LATE_CODE`) is drawn as
  its own marker row ("Rewound late") and nothing is marked. The same warning
  says the engine may have applied the rewind when its process ends (an exit
  or a relaunch) with the request unanswered; a stop someone asked for only
  logs it, since that conversation's session is ending. A late refusal or error is
  logged, and so is the 5-minute give-up. Held follow-ups are looked at again
  as soon as the rewind ends, whatever its outcome. The marker names only turns whose prompt id the engine
  reported; a later turn with none (an engine that skipped the report) is
  still hidden by the engine but is not marked rewound in the transcript.
  The transcript keeps every turn. A `runtime.warning`
  (`code: acp.session-rewound`, `ACP_SESSION_REWOUND_CODE`, details
  `beforeTurnId`, `hiddenTurnIds`, `affectedFileCount`) records the rewind;
  the transcript draws it as a marker row and shows each hidden turn dimmed
  with a Rewound badge, never as a toast. Checkpoint restore stays the
  file-level action; the two are separate.

  Grok Build names its rewind points by its own prompt index, not a message
  id. Observed on grok 1.0.77: every prompt Grok runs takes an index, a wake
  included, but it lists a point only for a prompt a client sent (points 0,
  1, 2 and 4, the wake having run as 3), and a mid-turn steer takes neither.
  So counting points cannot locate a turn. Each point carries `created_at`,
  the time Grok made it: in a raw live capture on one host (not checked in;
  the scrubbed fixture keeps the points' times but not the capture's), 10 to
  22 ms after the `_x.ai/queue/changed` notice first naming that prompt
  running, and later when a prompt hook runs first. Grok runs one prompt at
  a time, so for each turn it remembers the adapter keeps when it first saw
  Grok report the turn's prompt running and when it first saw the next
  prompt Grok ran (a wake's too), and a turn's point is the one point made in its
  window: from its prompt's first notice to the next prompt's, both moved a
  quarter second earlier for Station reading a notice late, so consecutive
  windows tile time and a point belongs to one turn at most. Only a prompt's
  first notice counts: Grok restates the running prompt, and while a cancel
  finishes it still names the old one. A point's time is read on Station's
  clock, less how far Grok's clock is from it, measured from the
  `_meta.agentTimestampMs` Grok stamps on its frames (the largest recent
  reading, since transit, Station's own lag and a load's replayed frames
  only lower it); a reading more than half a second off, or none at all,
  fails the rewind before anything is sent. That point's preview must also
  be the one Grok lists for the turn's text (its first non-empty line, cut
  to 57 characters plus `...` when longer than 60); Station puts the same
  ambient line (the timezone) first in every prompt, so the preview alone
  rarely tells turns apart. Every turn the adapter remembers must resolve
  the same way, each to its own point at a rising index, because a turn
  shorter than the quarter second can lose its point to the next window,
  and that chain always leaves some turn with none. The one exception is a
  turn other than the chosen one that is a slash command, which may have
  none (Grok can run one itself). Otherwise the rewind fails with nothing
  changed: no point in a window, two, or a preview that differs. So, while
  the adapter remembers it, any one of these stops every Grok rewind and
  fork in the conversation: a turn Grok made no point for (a prompt hook
  blocked it), a notice Station read more than about a quarter second late,
  or a step of more than about a quarter second in Grok's clock after the
  turn. A point copied into a fork carries no time and
  never matches, and a prompt that opens with a tag block Grok strips from
  its preview never matches either.
  The chosen point's `prompt_index` is the one sent. It then sends `_x.ai/rewind/execute { sessionId,
  targetPromptIndex, force: false, mode: 'all' }`, Grok's dry run. When that
  names `conflicts` (files changed outside Grok since the turn, which
  applying would overwrite), the rewind fails, naming them, and nothing is
  changed. Otherwise it sends the same request with `force: true`, and Grok's
  `reverted_files` are the restored files. Unreadable points, a preview that
  does not match, or a step that does not answer within 30 seconds each fail
  with nothing changed. Only the applying request gets the late-answer
  handling above.
- **Fork** (`forkSession(threadId, atTurnId)`) needs
  `sessionCapabilities.fork._meta.kiro.messageId`, or the Grok Build
  handshake. Kiro is sent core `session/fork` with `_meta.kiro.messageId`,
  and the fork keeps that turn whole. Grok's turn is located as a rewind
  locates it, and Grok is sent `_x.ai/session/fork { sourceSessionId,
  sourceCwd, newCwd, targetPromptIndex }`; it copies the conversation through
  that prompt, inclusive (live: a fork at index 0 of a two-prompt session
  loads with one rewind point), into the `newSessionId` it answers. Either
  way the new session is returned as a resume cursor. Nothing calls it yet:
  conversation fork is a Station replay seed for every engine. Binding a fork
  to the engine's forked session needs the native-fork effect protocol in the
  event store (`reserveNativeForkEffect`, still `activation: 'unwired'`),
  which seals the source by native identity and resume binding; the ACP
  adapter reports neither yet.
- **Reconnect an MCP server** (`reconnectMcpServer(threadId, name, { startOAuth })`)
  sends `_kiro/mcp/resetServer` on a session whose handshake has the `kiro`
  namespace. Kiro does not list the method, so it is a vendor-attributed
  table entry. With `startOAuth`, the consent link arrives as
  `_kiro/openExternalUrl`. Grok Build's only MCP call,
  `_x.ai/session/update_mcp_servers { sessionId, mcpServers }`, replaces the
  servers the client passed: the adapter sends the session's list without
  the server, then the whole list again, and Grok stops and restarts that
  server (live: `unavailable` `config_removed`, then `initializing`
  `config_added`). Only a server Station passed can be reconnected that way;
  one from Grok's own configuration, or a reconnect with `startOAuth`, fails
  before anything is sent. When the second send fails, the list is sent once
  more and the failure is reported; if that fails too, the outcome says Grok
  may be running the conversation without the server until it restarts.
- **Steer retract** (`retractPendingSteers`) sends `_session/steer/clear`.
  Only kiro-cli's own engine gets it: its drop report names exactly the
  unread steers. The agent service's report also names steers the turn
  already read. Nothing calls it yet: the clear drops every unread steer on
  the session, whoever sent it, while the inbox withdraws only its own
  sender's entry, and an already-sent steer has no inbox row to withdraw.
- **Delete**: the adapter does not delete the engine's stored session.
  Station refuses deleting a runtime conversation, and the only caller of an
  adapter's `discardSession` is attached-session adoption, which ACP does not
  support, so ACP has no `discardSession`. The connection probe still deletes
  its own probe session where `session/delete` is declared.

### Session agent on the agent service

On a session whose handshake identifies Kiro's agent service (`kiro-v3`),
`session/new` and `session/load` carry
`_meta.kiro.customAgents: [{ id: 'station-<slug>', description, prompt: '', tools: ['*'] }]`
and `modeId` ([acp-agent-projection.ts](../../src-server/providers/adapters/acp-agent-projection.ts)):

- `tools: ['*']`, because an absent `tools` means no tools.
- No `permissions` block. Without one, the engine asks before every tool
  call, so each call reaches Station's own approval policy. Live: a
  `tools: ['*']` agent asked before `fs_write`.
- `prompt` is empty. Station already delivers the agent's prompt on the
  first turn, and sending it here would deliver it twice.
- The list holds at most 50 entries. A longer list is refused, not cut.

Station reads KAS tool identity and consent metadata when KAS asks for approval.
Interactive and delegated KAS sessions can automatically read files, list
directories, search for files, and grep using KAS's built-in tools. Station
checks its tool policy first and verifies that the requested path and its
resolved target are within the session workspace and outside sensitive paths.
Directory requests can target the workspace root. Station checks the requested
directory itself without scanning its descendants.

Writes and commands can use an authored auto-approval rule or an approval
guardian allow. Calls that still need approval can prompt in interactive
sessions. Delegated sessions with approvals disabled decline those calls and
send Station's reason when KAS offers a one-time deny option.

Interactive session grants stay in Station and each allowed call receives a
one-time ACP response. Station can enforce its policy on calls that KAS sends
through the permission gate.

The session must report the mode as `_meta.kiro.resource.source.origin`
`client`. If the engine started in a mode of that id with another origin (for
example `bundled`), the start is refused. If the engine did not take the
agent at all, a `runtime.warning` (`code: acp.agent-projection-unapplied`,
`ACP_AGENT_PROJECTION_UNAPPLIED_CODE`) says it runs its own default agent,
shown as a transcript notice in the chat.

### Kiro extensions Station does not support

| Extension | Why not |
|---|---|
| `_kiro.dev/session/terminate` | Station runs one engine process per session and ends it itself. |
| `_kiro/mcp/toggle` | It stops the engine's whole MCP subsystem, Station's control server included. |
| `_kiro/hooks/*` | Station would become a command runner for the engine; Station's own tool-policy seam governs instead. |
| `_kiro/workflow/*` | Pre-release, and Station has its own workflow noun. |
| `_kiro/permissions/presets/add`, `remove` | They let the engine approve calls without asking, bypassing Station's `requestPermission` policy. `list` is read-only and stays. |
| `executionTargets` `cloud-sandbox`, `sessionSources` `remote`, `_kiro/environment/*`, `_kiro/sourceProviders/*` | They leave the host's confinement; Station pins `local` where it can. |
| `_kiro/memory/create\|update\|delete\|import\|export\|sync` | Station's knowledge stores stay authoritative (ADR 0009); `list` and `get` are read-only and engine-attributed. |
| `_kiro/session/rename` | No consumer. |

### Google Antigravity

The built-in `antigravity` entry runs `agy acp --process-per-session`, the
ACP server inside Google's Antigravity CLI ([Google's ACP
guide](https://antigravity.google/docs/cli/acp)). It replaced
`agy_acp_server.par`, Google's earlier editor download; a saved connection
keeps its own command. Evidence is a live run of CLI 1.5.8 on 2026-11-13,
recorded in
[`antigravity-1.5.8-session-frames.jsonl`](../../src-server/services/acp/__tests__/fixtures/antigravity-1.5.8-session-frames.jsonl)
and the scripted profile
[`antigravity-1.5.8.json`](../../src-server/providers/__tests__/fixtures/acp-scripted-profiles/antigravity-1.5.8.json).

- **Detection and version.** Station looks for `agy` on `PATH`. `agy acp`
  first shipped in CLI 1.5.0; 1.4.4 has no such command and answers nothing
  ([recorded](../../src-server/services/acp/__tests__/fixtures/antigravity-1.4.4-acp-help.txt)),
  so the entry's `minimumVersion` (`agy --version`, 1.5.0) names an older
  install and says to run `agy update`. The CLI also updates itself when it
  runs interactively.
- **Sign-in.** Signed out, `session/new` answers ACP `auth_required`
  (`-32000 Authentication required`), which Station records as a sign-in
  refusal. `agy models` is the status command: signed out it exits 1 with
  "Please sign in to view available models"; signed in it exits 0. The
  engine lists `oauth-personal` and `oauth-business`, which open a browser
  on the computer Station runs on, so they suit a Station on your own
  computer; `terminal-login` (offered because the sign-in process announces
  `auth.terminal`), which Station runs as `agy acp --process-per-session
  --login` in a terminal and which prints a link and takes the pasted code,
  so it works for a remote Station; `gemini-api-key`, which reads the
  `GEMINI_API_KEY` stored for the connection; and `agent-platform`, which
  reads Google Cloud credentials from the host. The CLI's own sign-in is
  shared with `agy acp`.
- **Station's tools.** Without `--process-per-session` the engine declares no
  `mcpCapabilities`, and Station's HTTP tool servers are skipped. With it, it
  declares `http` and called a client HTTP MCP server with its headers.
  When Antigravity uses `call_mcp_tool`, the transcript shows the server and
  tool named in the call along with the tool's arguments.
- **Upstream errors with a dedicated profile.** On macOS and Linux, set
  `GEMINI_HOME` in the Station service environment to the absolute path
  `<Station home>/engine-profiles/antigravity` to enable diagnostics for the
  built-in launch. Create that directory with mode `0700` and use it only
  for this Station instance. Sign in through Station with that environment.
  Station passes the dedicated directory to Antigravity's native CLI
  arguments for chat and sign-in. An opted-in launch requires a private
  profile directory and a managed launch policy that allows these arguments.
  Station excludes the provider-owned profile from home backups and update
  snapshots. During update rollback the profile stays in place.
  Station checks a bounded interval in the active CLI session's SQLite log
  for a 404 or 502 when Antigravity reports the turn ended. It shows a
  fixed failure message and retains the reported token usage. If a prompt
  still has no answer at 15 minutes and has a matching gateway error,
  Station can show the diagnostic while the active turn remains open.
  The warning leaves replay and Stop under the operator's control.
  Unavailable or ambiguous records leave the ordinary ACP outcome in place.
- **Questions** arrive as core `elicitation/create` forms (a `oneOf` choice
  and a free-text `q1_other`) because Station announces `elicitation`.
  Without it the engine prints the question as text and takes the next
  prompt as the answer.
- **Modes** (`default`, `accept-edits`, `auto`, `plan`), the `model` option,
  `thought_level` (offered as the effort picker), `available_commands_update`,
  `usage_update` (context), images, cancel, `session/resume` (whose answer
  re-advertises modes and options) and `session/load` use the generic ACP
  paths above. Permission requests use string IDs, which the SDK answers as sent.
- **Token counts.** The ACP SDK removed `usage` from prompt responses in 2.16.
  Station still reads it when Antigravity sends the per-turn counts observed
  in 1.5.8. Session totals in `usage_update.cumulativeUsage` stay separate
  from those counts.
- **Approvals.** Antigravity's own settings decide which actions run and which
  ask. With **Full access** granted for the chat, Station answers ordinary
  permission requests automatically. Questions, plan exits and policy
  approvals still reach the person. Selecting **Ask first** takes effect on
  the next turn. Station keeps the same Antigravity process.
- **Delegation.** For an appearance handoff, `delegate_task` can request
  `appearanceProposal: true` on a new local child. A chat acting for the person
  can grant that child a read and proposal for the first turn. The person still
  previews and keeps the proposal. Use a child that can call Station Control
  without an engine permission prompt. If the child cannot call it, it can
  return the design so the parent can propose it. The result carries the
  child's reply, including any blocker.
- **Steering** is a mid-turn prompt (`prompt-handoff`, above; capture
  `mid-turn-steer`). Station's composer queues follow-ups for ACP engines,
  so the hand-off runs through Station's steer command. While the engine
  waits for an approval or question answer it refuses a new prompt, and the
  refusal would end the turn, so the adapter refuses that steer before
  sending anything and the turn and its request stay open. A direct steer
  call receives the refusal; a durable steer (one with a `clientInputId`)
  is recorded as unconfirmed, as orchestration records any steer an engine
  refuses.
- **In an open chat**, Station's composer does not send a changed mode, and
  the effort picker is fixed after the chat starts. Both are Station limits
  for every ACP engine; a new chat applies its chosen mode and effort.

#### Antigravity features Station does not support

| Feature | Why not |
|---|---|
| Managed install of the CLI | Google publishes it with its own installer and self-updater, and its release manifest is a moving "latest" document, so there is no versioned manifest for a reviewed pin. Station shows Google's install command instead. |
| `_meta.antigravity.systemPrompt.append` on `session/new` | Station delivers an agent's instructions in the first turn for every engine; appending them to the engine's system prompt as well would send them twice. |
| `_meta.antigravity.tier` (`session/new` names the account's plan) | No consumer; it describes the Google account, not the session. |
| Subagents (`invoke_subagent`) as child work | The tool call carries the role and prompt but no child session id, and the child finishes inside the parent's turn, so the tool card already shows all there is. |
| Rewind and fork | The engine declares neither. |
| Effort levels that differ by model | The connection catalog offers the probe session's `thought_level` values on every model; a model with other levels refuses one it lacks when the turn applies it. |
| Text and data file attachments | The engine declares `embeddedContext` and answered from text sent as `resource` blocks (capture `embedded-resource`). Station offers file input per adapter, not per engine, so every ACP engine refuses files today; offering them needs a per-connection gate in the composer and in orchestration. Images work. |
| Signing out (`auth.logout`) | Station has no sign-out for any ACP engine. Run `agy`, then `/logout`, on the computer Station runs on. |
| Usage limits and cost | ACP carries no quota or cost; Google's quota service is not a published contract. |
| Engine-suggested titles (`session_info_update.title`) | Station has no event that carries an engine's title. Whether it may replace a Station-generated title, re-title itself, or title a continuation's root conversation is an open product decision. |
| Text arriving after a turn's answer | 1.5.8 can send the last text chunk of a turn after answering its prompt. It has no message id to tell turns apart, so that chunk joins the next turn's reply. |
| `/goal`, `/schedule`, `/swarm` and other engine commands | Offered as the engine lists them and sent as prompt text; their background work is the engine's own and is not tracked by Station. |
| The older `agy_acp_server.par` | Superseded by `agy acp`. Add it as a custom engine if you still need it. |

### Grok Build extensions

Grok Build (`grok agent stdio`, connection `grok-build`) sends no `agentInfo`
and lists no extension methods. Its `initialize` result sets
`_meta.grokShell: true`, which resolves the engine variant `grok-build`
([acp-handshake-facts.ts](../../src-server/services/acp/acp-handshake-facts.ts)).
Every Grok row of `ENGINE_EXTENSION_BINDINGS` is therefore
`undeclared-engine`, and each was observed in a live grok 1.0.77 run, scrubbed
into
[`grok-1.0.77-session-frames.jsonl`](../../src-server/services/acp/__tests__/fixtures/grok-1.0.77-session-frames.jsonl).
A test checks every such row against that capture, and that every
notification the engine sent there is bound.

| Grok wire (engine to client) | Station mechanism |
|---|---|
| `_x.ai/session_notification` `subagent_spawned`, `subagent_progress`, `subagent_finished` | Child work: one `agent` child per `subagent_id`, with its type, description and model (`spawn-result`), and no depth (a subagent's own subagents stream on its session, so nesting is unobserved); progress carries its tokens, tool calls, duration and latest tool; the end carries `completed`, `failed` or `cancelled` (anything else is `unresolved`) and its output as the result |
| `_x.ai/task_backgrounded`, `background_tasks`, `_x.ai/task_completed` | Child work: one backgrounded `command` (or `monitor`) child per `task_id`, parented to the tool call that started it; exit 0 is `completed`, a non-zero exit or a signal `failed`, a kill `cancelled`, anything else `unresolved`; the output, redacted and cut to 4,000 characters, is the result |
| `_x.ai/monitor_event` | That monitor child's progress line |
| `_x.ai/queue/changed` `runningPromptId` | A prompt Station did not send, run while no turn is open, opens a provider turn: Grok wakes itself after a monitor line (`notifications-<id>`) or a finished task or subagent (`task-completed-<id>`, `subagent-completed-<id>`) |
| `_x.ai/session_notification` `turn_completed` | Ends that prompt's provider turn (`end_turn` completes it, `cancelled` aborts it, `error` fails it with the engine's `agent_result`, and a request the wake opened is settled), and states its cost once: `costUsdTicks`, 10^10 ticks to the dollar, scope `turn`; 0 means the price is unknown, not free. The figure includes its subagents' calls; two engine prompts in one Station turn publish their sum |
| `_x.ai/mcp/server_status` | `engine-mcp.status` for that server: `initializing` as `starting`, `ready`, `unavailable` as `failed` with Grok's `detail`, and `unavailable` with reason `config_removed` (a server taken out of the client's list, as a reconnect does) as `disabled`. Grok calls every server `local`, so a server Station passed on `session/new` is scope `session` by name |
| `_x.ai/session/setup`, `_x.ai/session/interjection`, `_x.ai/models/update`, `_x.ai/settings/update`, `_x.ai/announcements/update`, `_x.ai/sessions/changed`, `_x.ai/session/prompt_complete`, the other `_x.ai/session_notification` kinds | Host chrome: forwarded as `extension.notification`, no fact derived |
| `_x.ai/mcp/init_progress`, `_x.ai/mcp_initialized`, `_x.ai/mcp/servers_updated` | Host chrome for the MCP status display (counts only; no per-server state). `servers_updated` lists each server's launch shape; for every engine, a published extension payload's `mcpServers` keep each server's name, command and transport, while `env` and `headers` values and its `args` read `[redacted]` and a `url` keeps only its scheme and host, since the envelope is durable |
| `_x.ai/ask_user_question` (request) `{ toolCallId, questions[{ question, options[{ label, description }], multiSelect }], mode }` | The harness-question form (source `harness:grok`), one choice or multi-choice field per question. Answered `{ outcome: 'accepted', answers: { <question>: [<label>, ...] } }`; a decline, a cancel, a question Station cannot show (two with the same text, one without options) or one no person may answer goes back `{ outcome: 'cancelled' }`, which Grok tells its model is a decline. Before this binding Station's `-32601` failed the tool and the model asked in plain text instead |

| Station to Grok | Use |
|---|---|
| `session/set_config_option` `model`, `reasoning_effort` (category `thought_level`) | Model and effort selection, through the generic config-option path |
| `_x.ai/interject` `{ sessionId, text }` | Steer: answered `{ result: { status: 'queued' } }`, echoed as `_x.ai/session/interjection`, read by the model at its next step |
| `_x.ai/rewind/points`, `_x.ai/rewind/execute` | Rewind in place (see [Engine session actions](#engine-session-actions)) |
| `_x.ai/session/fork` | Fork after a turn, into a session a resume loads |
| `_x.ai/session/update_mcp_servers` | Reconnect one MCP server Station passed |
| `authenticate` `grok.com` | Engine sign-in. Grok runs its own browser sign-in; a signed-out engine lists only `grok.com` and answers `session/new` `-32000 Authentication required`. The descriptor reads `grok models` for the sign-in state ("You are logged in with" / "You are not authenticated") |

A subagent runs as an engine session of its own on the same connection, and
Grok streams that child's prompt, replies and usage there under the child's
`sessionId`. The adapter drops any session-scoped frame naming another
session than its process's own, for every ACP engine, so a child's
transcript and spend never land in the parent; the child reaches Station only
through the parent's child-work frames. The first such drop in a session is
logged as a warning, so an engine that renamed its own session would not go
silently dark.

A failed Grok prompt answers `-32603 Internal error` and puts the reason in
the JSON-RPC error's `data.message`. Station quotes `data.message`, redacted
and bounded to 1,000 characters, after the error's own message for every ACP
engine.

A wake turn holds the session like any turn: a send while it runs is refused
`busy`, and an interrupt aborts it as a provider turn. Live, the
`session/cancel` an interrupt sends ends the running wake at once
(`turn_completed` `cancelled`) and leaves its background task running, so it
wakes again later. An ended or interrupted wake's prompt id is remembered, so
Grok restating it never opens a second turn. A wake whose engine exits ends as
a failed provider turn: its own end can no longer arrive. Credential-refusal
recovery, which replaces the engine process, aborts an open wake as it does
Station's own turn (`engine-restarted`, or `stopped` when the session is
stopping). A wake still open when the
session stops ends with the session (`session.exited`). A turn cost that names
no engine prompt is not published. An ACP session whose handshake names no
subagent reporter (any engine but Kiro and Grok today) publishes one
`child-work.updated` `not-reported` at start, so the ACP capability cell can
be `declared` without any other engine reading "nothing running".

### Grok extensions Station does not support

| Extension | Why not |
|---|---|
| Rewind `mode` `conversation_only` and `files_only` | Station's rewind hides the turns and restores their files together (`mode: 'all'`); it has no conversation-only or files-only rewind to offer. |
| `x.ai/session/rename`, `x.ai/session/delete`, `x.ai/commands/list`, `x.ai/plugins/reload`, `x.ai/compact_conversation`, `x.ai/prompt_history` | Station names, keeps and compacts its own conversations and lists commands from `available_commands_update`; none of these has a Station caller. |
| `grok agent serve`, `headless`, `leader` | The same ACP over a WebSocket, a relay or a shared local process (Grok's agent-mode guide; `serve` answered the same `initialize` live). Station launches and owns the process over stdio, so it needs no listening port or secret. |
| `x.ai/exit_plan_mode` | Grok lists an `exit_plan_mode` tool, but no live capture shows the request it sends. A plan approval needs evidence of the request and the answer Grok reads before it is bound. |
| `x.ai/fs/*`, `x.ai/git/*`, `x.ai/git/worktree/*`, `x.ai/search/*`, `x.ai/terminal/*`, `x.ai/fs_notify`, `x.ai/fs/index` | Client-side services for Grok's own IDE clients. Station announces none of them, and its own terminal bridge, file tools and worktrees govern the host. |
| `x.ai/auth/get_url`, `x.ai/auth/submit_code` | Station signs Grok in through ACP `authenticate`; it never relays a sign-in code or token. |
| `x.ai/hooks` (`agentCapabilities._meta`) | Station's tool-policy seam governs instead of engine hooks. |
| `_meta.yoloMode`, `_meta.autoMode` on `session/new`; the `/always-approve` command | They let the engine approve calls without asking, bypassing Station's `requestPermission` policy. |
| `x.ai/feedback`, `x.ai/telemetry/*` | Telemetry to xAI; no Station consumer. |
| A context reading | Grok reports no context occupancy for the session; deriving one from `totalTokens` and a model's `totalContextTokens` would be Station's claim, not the engine's. |
| Token counts (`turn_completed.usage` `inputTokens`, `outputTokens`, ...) | Station publishes ACP token totals only from the prompt answer's `usage`, and only for engines recorded reporting per-turn figures there (`ACP_PER_TURN_PROMPT_USAGE_ENGINES`). Grok states its counts in `turn_completed` instead, which has no recorded mapping to a turn's totals yet. |
| Subagent nesting | A subagent's own subagents stream on the child's session, which the adapter drops, so Station cannot tell a child from a grandchild. Child work carries no depth. |
| Grok's own prompt queue (`_x.ai/queue/changed` `entries`) | Station queues its own sends; only the running prompt is read, to find wake turns. |

## Tool Execution

### Tool Calls (Runtime → Station)

When the runtime invokes a tool, the adapter translates the ACP `tool_call` session update into a `tool.started` canonical event, and subsequent `tool_call_update` notifications into `tool.progress`/`tool.completed` events — rendered by the same tool-activity UI every provider uses.

Station publishes a revised `tool.started` for the same call when its projected
name, kind, or arguments change. Repeated metadata with the same values keeps
the existing event.

The ACP `kind` the runtime reports (`read`, `edit`, `execute`, `search`, …) rides those events as `toolKind` and is kept across an update that omits it, so the terminal still says what the call was; a value outside the ACP vocabulary is dropped rather than coerced. The chat classifies a row by that kind first. A runtime that reports no programmatic `name` has its human `title` published as `toolName` — for OpenCode's shell tool the whole command line — and the chat shows such a title as written, never humanizing it the way it does an identifier-style name like `shell_exec`.

### Tool Approval (Runtime → User)

When the runtime needs permission, it calls `requestPermission`. Station's
staged policy and the Agent's `autoApprove` patterns can answer a plain call.
An explicit Kiro request or plan exit goes to the person each time. The
adapter publishes `request.opened` with the tool call and the choices
supported for that request. See [tool policy delivery](../conformance/tool-policy-delivery.md).

For a named tool that supports a session answer, Station remembers the grant
under the programmatic tool name and sends `allow_once` to ACP. Later calls
that match the grant also receive `allow_once` after Station's policy checks.
An unnamed tool can qualify for the session-wide choice when ACP offers
allow-once. A request that offers only allow-always can be denied in Station.
OpenCode over ACP offers approval for the current call. Older unmarked ACP
edit requests use the same one-call limit. See
[what Ask and Auto cannot govern on OpenCode](#what-ask-and-auto-cannot-govern-on-opencode).

**Allow everything for this session** uses `sessionGrantScope: 'all'`. The
adapter marks eligible requests with `sessionGrantAll: true`. Station holds
this grant for later eligible requests, with the existing approval posture
and confinement. The grant ends when the Session ends or its mode changes.


#### Which side decides which calls ask

ACP standardizes how a client answers `session/request_permission`. An
engine's rules decide which calls ask. Station uses the same approval picker to
answer those requests, and configures OpenCode's launch rules when supported.
The connection reports which path it uses through `acpApprovalControl` in the
engine capability matrix.

**OpenCode (`station`).** A connection whose command is the `opencode` executable (any directory; a wrapper such as `npx opencode-ai` is not recognized) is governed by Station once Station applies an approval mode to the chat. Until then it is left on its own configuration, as Claude Code and Codex are: while a chat is at Default with no Agent or Station default and Station has set no mode on it, the server sends none, OpenCode launches without Station's rules, and your OpenCode permission settings decide (including `"permission": "allow"`). The approval sheet says so ("Uses OpenCode's own permission settings until you pick a mode here"), and the chip reports no applied mode.

When Station applies a mode (a pick, or an Agent or Station default at start), OpenCode runs with `OPENCODE_CONFIG_CONTENT` carrying rules for its agents ([launch configuration](../../src-server/services/acp/opencode-approval-launch.ts)), in one of two floors:

- **Ask and Auto.** `bash`, `edit`, `webfetch`, `websearch`, `codesearch`, `external_directory` (any path outside the project) and every MCP tool ask before they run. Reads are left to OpenCode's defaults and your own rules; OpenCode asks before reading a `.env` file. `task` is denied, so no subagent starts: OpenCode never forwards a child session's permission request over ACP (a child that asked would wait forever), so a subagent can run only where nothing it does can ask.
- **Full access in a `host` session.** Everything is allowed, so nothing asks. `task` may start OpenCode's built-in `general` and `explore` subagents, whose rules are restated so they cannot ask either: `general` allows everything except `question` (a question asks a person) and any subagent but `explore`, `explore` keeps its read-only limits with each tool it has allowed, and `external_directory` is allowed on the parent because a child inherits that rule. Your own subagents stay denied, because their rules could ask.
- In both, `plan` keeps edits denied (except a plan file under `.opencode/plans/`), and only the built-in `explore` subagent is open to it under full access, as OpenCode's own `plan` allows.
- In both, `default_agent` is pinned to `build`, and a governed session runs only `build` or `plan`. Your own primary agents (and a project's `default_agent`) keep their own rules, so the Mode picker offers only `build` and `plan` while Station governs (once OpenCode reports running a Station mode; before that it lists every agent), the server refuses the others, and refuses to take over a chat that is running one, naming the agent. Pick Default to use them on OpenCode's own settings.

The value is merged into any `OPENCODE_CONFIG_CONTENT` Station itself was started with (an unquoted `{env:NAME}` in it is substituted first, as OpenCode does; an unquoted `{file:…}` still refuses the launch), and OpenCode still loads your configuration files.

OpenCode evaluates an agent's rules last-match-wins in key order and merges inline content over your files key by key, so a key you already have keeps your position: with `{"edit": "allow", "*": "allow"}` in your `agent.build.permission`, a plain `edit: ask` from Station would be overridden by your later `*`. Station therefore writes each rule under the permission's name with its last character as `?` (`bas?`, `edi?`, `tas?`), which OpenCode's wildcard matches against that one name and which is a key you do not already hold, so it lands after yours. The MCP rule is written under `*_**`, which matches the same names as `*_*` (an MCP tool is `<server>_<tool>`), so your own `*_*` or `github_*` allow does not land after it.

That is not relied on. Before Station claims to govern, at a start with a mode and at a takeover, it reads the rules OpenCode actually resolved for each agent it covers, with `opencode debug agent <name>` in the session's environment and directory ([verification](../../src-server/services/acp/opencode-approval-verify.ts)), and checks them per permission over every request pattern: below full access nothing it governs may resolve to allow (for MCP tools, no allow evaluated after Station's MCP rule whose pattern can match a `<server>_<tool>` name), and no subagent may start; at full access only `general` and `explore` may start, and nothing they can do may ask. The check models OpenCode's wildcard matching, and does not rely on that model alone: OpenCode hides a tool whose last matching rule denies it, so below full access Station also requires `debug agent` to report `task` (shown by default) hidden under its `tas?` deny. An agent whose own rules deny `task` shows nothing about Station's key and is not counted; if neither `build` nor `plan` can show it (for example a global `"task": "deny"`), Station does not govern. An OpenCode that reads the key otherwise is not governed, whatever its version. Nothing is observed at full access, where Station hides no tool OpenCode shows by default; a misread key there can only leave OpenCode's own stricter rules in force. If the rules are not effective (your own rules evaluated later, an organisation's managed configuration, or a binary that ignores inline content or cannot report them), Station does not govern: a start is refused, and a takeover is refused with the turn, each with the code `acp_approval_governance_refused` (no Retry is offered) and naming the cause (for example "your OpenCode configuration overrides Station's approval rules for bash in the build agent (it would run without asking)"). The start check runs before Station claims the start, so a refused start is reported as not started, never as a start that may have happened. The refusal then says what Default would do in this chat: keep OpenCode on its own settings, or, where an Agent or Station default is set or Station already applied its rules in the chat, apply a mode that needs the same change. A refused mode is not counted as applied, so after a refused first pick Default still means OpenCode's own settings. The reads add about a second per agent to such a start or takeover.

Station answers each request that does arrive by the chat's approval mode ([answer rules](../../src-server/providers/adapters/acp-approval-mode.ts)):

| Approval mode | What Station does with a request |
|---|---|
| Default, before Station takes over | Shows it to a person; your OpenCode rules decided it should ask |
| Ask | Shows it to a person. Plugins and custom tools send no request ([below](#what-ask-and-auto-cannot-govern-on-opencode)) |
| Auto | Allows a file edit (ACP kind `edit`) inside the project; shows anything else to a person, including an edit of OpenCode configuration or outside the project ([below](#what-ask-and-auto-cannot-govern-on-opencode)) |
| Full access | Allows it on a host session. Station refuses a Full access workspace start because ACP has no process sandbox. Revoking host access caps later turns at Auto. |
| Default, after Station took over | Ask, reported as "Ask — Ask first", as on other engines (`resolveDefaultPick`). For OpenCode this survives the engine exiting (an idle park, a crash): the takeover is read from the engine's own durable report that it ran a Station mode, not only from memory, so a respawned OpenCode is not silently handed back to its own settings. The chip learns the applied mode from the engine's reports, which a reloaded page has not seen yet: until the next turn starts, it reads "Engine default — OpenCode's own settings" there while the server applies Ask |

A pick takes effect from the next turn, like every engine's: it is recorded as a `session.approval-mode-set` decision and reaches the adapter with that turn. Moving between Ask and Auto needs no restart. OpenCode reads its rules only at launch, so Station's first mode on a chat, and every move into or out of full access, relaunches OpenCode and resumes the same ACP session in the new process: `session/resume` when the engine advertises it (OpenCode does; no history is replayed), otherwise `session/load` with its replay dropped. The new process is started and the session resumed in it first, while the old process keeps running (two `opencode acp` processes can hold one session at once); only after the resume succeeds does the new process take over and the old one stop. The session's Mode (`build`/`plan`) and model are then re-applied if the resumed session reports others, so the conversation, Mode and model carry over.

If the switch fails (Station's rules are not effective, the chat runs your own agent, the engine cannot resume the session, refuses or fails the resume, or start plus resume outlasts the 60-second cold-start bound an engine probe already allows), the new process is discarded and the chat keeps its old one. A notice says what happened and why (`runtime.warning` code `acp-approval-takeover-failed`, for example "Couldn't switch OpenCode to Station's approval rules; it's still using its own settings: …"), and the chip marks the pick not applied ("Own settings", or "Ask · kept"). A turn runs only under rules at least as strict as the pick:

- From OpenCode's own settings, the turn is refused: those settings are not known to be as strict as the pick (OpenCode's defaults allow shell commands and edits). Pick Default to keep going on them (the refusal says so only where Default would).
- From full access toward a stricter mode, the turn is refused rather than run with full access.
- From Ask or Auto toward full access, the turn runs at the stricter mode it already had, and its `turn.started` carries `approvalTakeoverFailed`.

The recorded pick stays the conversation's decision, so the next turn tries the switch again. Authored policy (`autoApprove`, the staged evaluator, session grants) still runs first, and a plan exit or a question still goes to a person. A rule OpenCode itself denies never reaches Station, so no approval mode can allow it.

#### What Ask and Auto cannot govern on OpenCode

OpenCode runs some code without any permission request, so no approval mode reaches it. Station keeps the agent from adding such code without a person, and refuses to govern a project that already has it (#3924, checked against OpenCode 1.18.18):

- **Project configuration that runs code.** OpenCode loads `opencode.json`, `opencode.jsonc` and `.opencode/` from every directory between the session's directory and the git root (with no git root, upward from the session's directory). It imports plugins (`.opencode/plugin/`, `.opencode/plugins/`, a config `plugin` list) and custom tools (`.opencode/tool/`, `.opencode/tools/`) as it loads, `opencode debug agent` included, and starts the local MCP servers, formatters and language servers that configuration declares. Before a governed start or takeover, and before Station reads OpenCode's rules, Station checks those places without running OpenCode ([project scan](../../src-server/services/acp/opencode-project-config.ts)). ACP checks before approval-rule discovery. Native OpenCode checks the launch directory before acquiring a server and checks the effective session directory before admitting the session. A start that reuses a preflight check still checks the project again. If any such code is declared, or Station cannot inspect the configuration paths or parse a configuration file, Station does not govern the chat: the refusal (`acp_approval_governance_refused`) names each file. A cloned repository's own plugins count the same as ones written in the chat. Your home directory and OpenCode's global configuration are not scanned.
- **Edits of OpenCode configuration.** In Ask, in Auto, and in full access outside a `host` session (which applies Auto), an edit of a path through a `.opencode` directory, or of a file named `opencode.json` or `opencode.jsonc`, at any depth and in any letter case, goes to a person. So do these edits:

  - an edit outside the project (the git root of the session's directory), which is where OpenCode's global configuration usually lives;
  - an edit of the global configuration locations themselves (`$XDG_CONFIG_HOME/opencode` or `~/.config/opencode`, `OPENCODE_CONFIG_DIR`, `OPENCODE_CONFIG`), for a project that contains them. On macOS and Windows these are matched in any letter case;
  - an edit whose target Station cannot read;
  - an edit whose path goes through a symbolic link in the project, whether or not the link resolves. Such a link can point anywhere, and the write follows it;
  - an edit whose path is not already normalized, such as one with a `.` or `..` segment or a repeated separator. OpenCode passes an absolute path on as written, and the file system resolves `link/..` through the link, so Station judges the path as written instead of simplifying it.

  Links above the project are resolved. No approval mode, session grant or authored allow answers these edits.
- **Your own plugins and custom tools.** Plugins and custom tools from your global OpenCode configuration still load, and their tools do not ask in any mode.
- **Tooling that runs project files.** Auto allows ordinary project edits, and OpenCode's formatters and language servers can run project tooling on edited files without asking. So a file Auto allows can change what that tooling runs.
- **Approved commands.** A shell command a person allows can change anything, OpenCode configuration included.

The `build`/`plan` agents are overridden in place rather than given approval copies selected through `session/set_config_option`: OpenCode attaches plan behaviour to the agent named `plan` (its plan-mode reminder, and `plan_exit` switching to the agent named `build`), so a renamed copy would lose plan mode.

#### OpenCode 2 and OpenCode 1

Everything above about how OpenCode is governed over ACP was checked against
OpenCode 1.18.18 (npm `opencode-ai`). OpenCode 2.x behaves differently, and
Station reads the binary's `--version` to tell the two apart
([version probe](../../src-server/providers/adapters/opencode-version-probe.ts)).

- **Approval rules.** Station's confined-mode check reads 1.x's
  `opencode debug agent <name>`. 2.x has no such subcommand; its `debug agents`
  lists configured rules but omits saved approvals. Station therefore refuses
  Ask and Auto over ACP on 2.x. A workspace start with Never ask fails before
  transport selection because neither ACP nor native OpenCode provides a
  workspace sandbox. **Never ask in a host session is supported on 2.x** on
  start, takeover, and resume. Station sends
  no 1.x launch overlay and answers the permission requests OpenCode makes;
  OpenCode's own denies still apply, and rules or saved approvals may let an
  action run without asking. Default keeps OpenCode's own settings.
- **Steering.** 2.x's `initialize` declares `_meta.steering.supported`, and
  Station steers it through `_session/steering`
  ([steer channels](../../src-server/providers/adapters/acp-steer.ts)). 1.x
  declares nothing and keeps cancel and re-prompt.
- **Native engine.** New chats on an OpenCode connection run on the
  `opencode` engine. It drives 2.x
  over its own `opencode serve`, where Station verified the served API, and
  governs it through the session's permission rules. An edit of OpenCode's
  own configuration asks you there under Ask and Auto. OpenCode approval
  prompts offer a decision for the current call. OpenCode's own tool for moving
  the chat to another folder is turned off, because OpenCode loads the new
  folder's plugins as it moves; a chat moved there anyway, into a folder whose
  OpenCode configuration runs code, is stopped with a warning. A chat started
  as an Agent runs there too: Station's tool policy for the Agent is checked
  on each permission OpenCode asks for, as over ACP. That path does not
  need `debug agent`, so it is where #4435 is resolved. 1.x and an unverified
  2.x still run over ACP. A local `opencode serve` runs per connection and
  folder, and a chat with Station tool servers gets its own; one unused for 5
  minutes stops. Chats from before the engine existed keep running over ACP. A 2.x chat that
  falls back to ACP supports host Never ask. Station still refuses Ask and
  Auto over ACP on 2.x. Without a Station mode, OpenCode's own approvals apply. The design,
  fallback rules and limits are in
  [the OpenCode native transport decision](../decisions/opencode-native-transport.md).
  #4435 stays open until this ships.

**Other ACP engines (`requests`).** A confirmed connection can use the same
approval modes for its standard ACP requests. Ask first leaves ordinary
requests for the person, Auto answers ordinary edit requests, and granted
Full access answers ordinary requests of any kind. Engine allow and deny
rules still apply, and questions, plan exits, network-host requests and
required Station policy decisions can still ask. Older Stations report
`Set by engine`. The separate Mode control still shows the engine's own
advertised modes, including any engine-native permission levels.

A permission request belongs to the prompt that raised it. When `session/prompt` settles while one is still open — the turn completed or failed without waiting for the answer — the adapter settles it as `cancelled` (`request.resolved`) before the turn's terminal, the same way an interrupt does, so no approval surface keeps offering a decision nothing will read.

The turn outcome follows the engine’s reported stop reason. A refusal or
request-budget limit ends the turn with a failure explanation. An unrecognized
or missing stop reason records an unconfirmed result. Station retains the
bounded provider reason when the engine supplied one, and these outcomes carry
no automatic retry authority. A person can send a new turn in the same
attached chat. History with an older ACP `other` completion is interpreted
using its stored reason at read time. When that reason is absent, the result
remains unconfirmed. OpenCode shares a provider ID across ACP and native
Serve, so its older completions require a retained ACP stop reason before
Station applies this interpretation.

### File System and Terminal Tools (Station → Runtime)

The adapter reuses `createACPBridgeClient`'s file-system and terminal callback handlers, so the runtime can read/write files on the Station host and ask it to run commands. A command (`terminal/create`) runs on the host only in a session whose server-derived confinement is `host`, one started by a caller who may grant full access (#2497). A session confined to its workspace is answered `-32600` with the reason and nothing starts, because Station has no sandbox for agent terminal commands. On a personal host the commands are terminal sessions the operator can watch ([terminal design](../design/terminal.md#session-kinds)).

The client file-system methods (`fs/read_text_file`, `fs/write_text_file`) act in Station's own process (#3957). Station serves them only for absolute, normalized paths: a relative path would resolve against Station's working directory, so it is refused for every engine (on Windows, `/` counts as a separator). Station does not offer the methods to OpenCode, because OpenCode's own tools write every edit. OpenCode 1.18.18 still sends `fs/write_text_file` after each allowed edit, at the permission's path, which for `apply_patch` is worktree-relative. It does not wait for the answer, so Station refuses that call and reads or writes nothing for it. The edit is still applied by OpenCode's tool, and the refusal does not end the engine (checked against OpenCode 1.18.18). An engine that decides for itself keeps the methods for absolute paths anywhere, as before.

### Station-control over HTTP MCP

Station's built-in `station-control` MCP server is what lets the built-in
assistant operate Station itself (list agents, read config, and so on). It is
normally a child process Station spawns, authenticated with a process-local
env credential — a mechanism that cannot cross to an external agent app,
because an ACP `session/new` payload is handed to that app rather than
confined to a Station-spawned child.

Since station#1684 Station can deliver it to an ACP-connected external engine instead, over
HTTP. The rules, in full:

- **Whole integrations only.** Authored individual-tool selection or integration
  disablement cannot be enforced through this protocol. Station reports the
  restricted integration as undelivered (`engine-unsupported`) instead of
  widening its selection.

- **Gated on the live handshake.** Station delivers it only when *this*
  connection's `initialize` result advertises
  `agentCapabilities.mcpCapabilities.http === true`. There is no static
  per-CLI allowlist; the answer is read from your own handshake every
  session.
- **Delivered as an ordinary ACP MCP server entry.** It arrives in
  `session/new` (and `session/load`) `mcpServers` as
  `{ type: 'http', name: 'station-control', url, headers }`. Your runtime
  connects to it with an MCP HTTP client, exactly as it would any other HTTP
  MCP server. Nothing ACP-specific is required beyond supporting the
  transport.
- **The same list on reattach, except the token.** `session/load` and
  `session/resume` carry `mcpServers` resolved exactly as for `session/new`,
  in the same order. A relaunch inside one Station process (the approval-floor
  switch) resends the session's own list unchanged. A fresh engine start
  (after a Station restart, or a credential recovery) resolves the list again
  from the current configuration and mints a new token, which revokes the
  previous one. A Station restart loses every token anyway, since they are
  held only in memory. So the list matches the first one except for the
  `Authorization` header, plus any configuration change made since. Station
  does not persist tokens to make the lists identical: that would keep a
  bearer valid across restarts. Hermes's gateway (from v0.22.1) fingerprints
  the whole list, headers included. On a changed list its ACP viewer re-binds
  the session's servers while the session is idle, and fails the load while a
  turn is running, which Station reports as a failed resume.
- **`Authorization: Bearer <token>`.** The credential is in the header list,
  never in the URL — the URL carries no token at all. Present the header on
  every request to that endpoint.
- **Per session, and short-lived in a specific sense: 12 hours.** The token is
  scoped to one Station session, revoked when that session stops or fails to
  start, and otherwise expires 12 hours after it was minted. It is not a
  Station API key: it authorizes opening that one MCP endpoint and nothing
  else.
- **Loopback only.** The URL is always `http://127.0.0.1:<station-port>` —
  the runtime reaches it as a process on the same host, never remotely.
- **No retry if the capability is absent.** A runtime that does not advertise
  `mcpCapabilities.http` simply does not receive the entry. Station does not
  fall back to spawning the server over stdio, does not re-issue
  `session/new` with a narrower payload, and does not fail the session — the
  chat works, `station-control` is absent, and an
  `engine-capability-absent` receipt records why. Rejecting `session/new`
  because of this entry therefore ends the session start; it is not retried.

Authored (user- or agent-configured) tool servers are unaffected by this and
remain stdio-only. This is one named built-in server on its own reviewed
mechanism, not a general HTTP passthrough channel.

---

## Slash Commands

Your own commands come first: Station fills them in and sends their text (see
[Commands](commands.md)). `/engine:<name>` always means the engine's own.

An engine's slash command is sent as **plain prompt text** unless the live session
routes it as the engine's own request
([acp-command-routes.ts](../../src-server/providers/adapters/acp-command-routes.ts),
contract `@kontourai/station-contracts/engine-commands`). A route applies only
when the session's `initialize` answer backs it:

| Command | Request | Basis |
|---|---|---|
| `/compact` | `_kiro/session/compact` | declared |
| `/context`, `/context show` | `_kiro/session/context` (`subcommand`, default `show`) | declared |
| `/knowledge`, `/knowledge show` | `_kiro/knowledge` (default `show`) | declared |
| `/code`, `/code status` | `_kiro/codeIntelligence` (default `status`) | declared |
| `/memory`, `/memory list`, `/memory get <id>` | `_kiro/memory/list`, `_kiro/memory/get` | declared |
| `/config-template` | `_kiro/config/template` | declared |
| `/permissions`, `/permissions list` | `_kiro/permissions/presets/list` | declared |
| `/settings` | `_kiro/configuration/getState` with `observer: 'session'` | declared |
| `/export` | `_kiro/session/export` | declared |
| kiro-cli's `help`, `context` (`show`), `compact`, `usage`, `mcp`, `tools` (`schema`), `knowledge` (`show`, `status`), `prompts` (`list`), `code` (`status`), `stats`, `guide` | `_kiro.dev/commands/execute { sessionId, command: { command, args } }` | `undeclared-engine`, keyed on `agentInfo.name` `Kiro CLI Agent` |

Each entry names its read-only subcommands (in brackets above; the bare
command is always one). A subcommand outside them, on a session where the
command routes, is refused on the turn ("Station runs only the read-only forms
of /tools …") and sent nowhere, not even as prompt text: an engine may run a
slash command it receives as a prompt, and the forms left out change what it
trusts (`/tools trust-all` would stop kiro-cli asking
`session/request_permission`), what it reads (`/context add|rm|clear`) or what
it knows (`/knowledge add|update|remove|clear`, `/memory` writes).
Command names and subcommands match in any letter case, and a routed form takes
no words beyond its subcommand (and its one argument, where it has one), since
the whole argument text is forwarded: `/tools schema trust-all` is refused.
On a session whose handshake identifies Kiro, `/tools trust|trust-all|untrust|reset`,
`/context add|rm|remove|clear` and `/knowledge add|update|remove|rm|clear` are
refused even where no entry routes the command (KAS declares no `/tools`).

`declared` means the method is in the session's
`_meta.kiro.extensionMethods`. kiro-cli's other commands stay prompt text:
`quit` ends the engine, `chat`, `clear` and `rewind` change history Station
keeps, and `agent` and `model` change what Station reports. kiro-cli 3.3.0
refuses the string form (`command: '/help'`) and an unknown command name with
`-32700`. That refusal, like `-32601`, runs the command as prompt text
instead. The engine's answer is shown on the turn as its own output. A
`{ success: false, message }` answer is shown as the engine's failure line,
not as a Station error. A command is routed only when it is the whole input
of a turn with no attachments.

### Static command listing

A static list of available commands is exposed through the generic, provider-agnostic orchestration route:

```
GET /api/orchestration/providers/acp/commands
```

This calls the adapter's `getCommands()` (`ProviderAdapterShape`), aggregating
commands advertised by Sessions currently held in that adapter, deduplicated
by command name. It is not a durable catalog of every configured connection;
with no held Session it can be empty. Each entry's `connectionIds` names the
engine connections that list it. The UI's command-autocomplete hook reads this
generic provider surface when the chat opens and again when the `/` menu opens,
and offers only the commands of the chat's own engine connection.

### Accepted gap: per-keystroke argument autocomplete

`ProviderAdapterShape` has no equivalent of the old per-keystroke, per-agent argument-autocomplete endpoint (no `getCommandOptions`-style method exists on the shape). The UI offers no per-keystroke option-fetching for ACP-connected Agents; the static command list is the only ACP command surface. This is an explicitly accepted, adapter-inherited gap — filed as a follow-up, not silently absorbed into the static command list.

---

## Configuration

### acp.json

ACP connections are configured in `<station-home>/config/acp.json`:

```json
{
  "connections": [
    {
      "id": "kiro",
      "name": "Kiro",
      "command": "kiro-cli",
      "args": ["acp"],
      "icon": "🤖",
      "cwd": "/path/to/project",
      "enabled": true
    }
  ]
}
```

| Field | Required | Description |
|---|---|---|
| `id` | ✓ | Clean unique engine-connection identifier; the owned default Agent uses the same text ID in the Agent namespace. It may not be an id a native runtime engine already answers to (such as `codex` or `claude`): `POST /acp/connections` and `POST /acp/registry/:id/install` refuse one with a 400 that names the engine already using it, because engine attribution keys on the connection id and would label the native engine's Agents `acp`. A connection stored with such an id before this check still loads; attribution keeps the native engine for that id and the server logs a warning naming it, so delete that connection and add it again under a different id (an update cannot change a connection's id). |
| `name` | ✓ | Display name shown in the UI. |
| `command` | ✓ | Executable to spawn. Must be on PATH. |
| `args` | | Arguments passed to the command. |
| `icon` | | Emoji or string shown next to the agent name. Defaults to `🔌`. |
| `cwd` | | Working directory for a Session that has no workspace of its own; a Session's own working directory takes precedence. A leading `~` is expanded and a relative path is resolved. When unset, Station prepares a private managed workspace instead of inheriting its own directory. A [station-control dispatch](self-configuring-agent.md#dispatch-authority) with no workspace from an Agent in the global space, or in a Project with no working directory, starts here and is scoped by this directory; an Agent in a Project with a working directory starts it in that Project instead. |
| `enabled` | ✓ | Set to `false` to disable without removing the config. |
| `publicRegistry` | | Set by Station on a connection added from the public agent registry: `{ id, version }` of the listing it was added from. Used only to report a later listing change. |

### Catalogue descriptors

`GET /acp/registry` lists the catalogue engines from every
`acpConnectionRegistry` provider: the built-in list in
[builtin-acp-engines.ts](../../src-server/providers/llm/builtin-acp-engines.ts)
and any a plugin contributes. Besides the launch fields above, an entry
(`ACPConnectionRegistryEntry` in
[the ACP contract](../../packages/contracts/src/acp.ts)) may carry:

| Field | Description |
|---|---|
| `install` | Per platform (`darwin`, `linux`, `win32`): a copyable `command`, an https `docsUrl`, and a `note`. The response adds `hostInstall`, the recipe for the platform Station runs on. The Station operator can review and run one of Station’s own recipes (built-in engines, Claude Code and Codex) in a bounded host terminal; plugin/public recipes remain guidance. Detection never runs a recipe. |
| `launchEnv` | Built-in entries only. Non-secret variables set when Station starts a connection whose executable has the entry's command name, by name or full path (`/opt/homebrew/bin/goose` gets Goose's; on Windows `C:\tools\Goose.EXE` matches too, case-insensitively and without `.exe`/`.cmd`/`.bat`). Names must start with an engine-scoped prefix (`GOOSE_`, `DROID_`, `FACTORY_`, `AUGMENT_`, `KIRO_CLI_`). The environment Station already launches with wins a conflict. |
| `platforms` | The host platforms the entry launches on; absent means all. Elsewhere it is reported as not detected and `POST /acp/registry/:id/install` refuses it. |
| `auth` | Sign-in, matched like `launchEnv` and read from built-in entries only. `statusCommand` (argv) runs only with a `statusRule` (`signedInJsonField`, `signedOutText`, `signedOutExitCodes`, `signedInText`, `exitZeroMeansSignedIn`); anything the rule does not name reads as unknown. `signInHint`; `credentialEnvVars`, the variables whose values a person may store for a connection; `hiddenAuthMethodIds`, advertised methods Station does not offer; `subscriptionTermsNotices` (`provider`, https `termsUrl`, optional `authMethodIds`); and a reviewed `terminalLogin`, offered only after its required flag is observed in the installed CLI's bounded help output. See [Sign an engine in](connections.md#sign-an-engine-in). |
| `homepageUrl` | An https link to the engine's docs. Data only; nothing renders it yet. |
| `minimumVersion` | Built-in entries only. `versionCommand` (argv) prints the installed version, `minimum` is the oldest working `major.minor.patch`, and `updateHint` says how to update. Read only after a check of the engine fails for a reason other than sign-in: the command runs bounded like a status command, and a version below `minimum` makes the failure `engine-update-required` with Station's own sentence naming both versions and the hint. A failed run or output without a version leaves it unnamed. |
| `managedRuntime` | Built-in entries only. `installId` names a pinned install Station downloads with consent and verifies from its manifest digest (`@kontourai/station-contracts/managed-engine-install`); `argv` are the runtime's arguments, exactly one of them `{script}`, the install's entry script. |

`validateACPEngineDescriptor` checks these fields and the entry's `name`,
`description` and `sourceName`. An entry that fails is left out of the
catalogue and logged rather than shown with some fields dropped: an unknown
platform, a URL that is not https, an over-long value, text with
control characters, line breaks, bidi override marks or characters that render
as nothing (zero-width and directional marks, the byte order mark, tag
characters, variation selectors), a `launchEnv` name
without an engine-scoped prefix (so `NODE_OPTIONS`, `LD_PRELOAD`, `PATH` or a
proxy variable is refused), or one that looks like a credential (a `KEY`,
`TOKEN`, `SECRET`, `PASSWORD`, `AUTH` or `SESSION` segment, or a name the entry
lists as a credential variable). A plugin entry is also refused when it
carries `launchEnv`, `managedRuntime` or `minimumVersion`, reuses a built-in entry's id, or has a name that reads as
a built-in's (compared after NFKC, case-folding and mapping common Cyrillic and
Greek look-alikes), and every entry from a plugin provider registered as
"Station", "Kontour" or a built-in engine's name is refused; the built-in card
stays.
A plugin entry's `sourceName` is always the identity its provider registered
under, whatever the entry says, and its install recipe is shown with
"Provided by" and that name.

`POST /acp/registry/recheck` re-reads the login-shell `PATH`, then answers
like `GET /acp/registry`, so an engine whose installer added its own bin
directory to the shell rc after Station started can be found. Because it runs
the host user's shell it needs `orchestration:operate`, while the `GET` never
re-reads anything. **Check again** requests a fresh PATH each time, even
immediately after another check. A device without that scope still gets the
plain list and an explanation.

Checks take turns. Each one reads the PATH before requesting engine discovery.
The answer includes `detection`. An observed result carries `observedAt` and
only the engine lookups completed by that scan. A slow cloud credential or
local model probe cannot discard completed engine and PATH checks. An engine
turned off is detected on its path and never started.

A failed PATH read, an earlier scan already in progress or a timed-out engine
lookup cannot establish that a program is missing. Home and the engine page say
Station could not check in the absence of a fresh row. See the
[API reference](../reference/api.md) for the time limits and failure reasons.

### Public agent registry

When this Station reads the public agent registry
([public-agent-registry.ts](../../src-server/services/acp/public-agent-registry.ts)),
`GET /acp/registry` also lists its listings with `source: 'registry'`, mapped
by
[public-agent-registry-catalog.ts](../../src-server/services/acp/public-agent-registry-catalog.ts).
The registry is a catalogue source of the routes, not an
`acpConnectionRegistry` provider: a provider is either a built-in, whose
`launchEnv` is trusted, or a plugin, whose clashing ids are refused, and a
listing is neither.

- The index at `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`
  is fetched with no credentials, a 10-second timeout and no redirects; an
  answer from any other address is refused. An index over 1 MiB
  (counted as it arrives), listing more than 500 agents, not JSON, or not
  format version 1 is refused whole; the last good copy, saved in
  `<station-home>/cache/public-agent-registry/registry.json`, stays in use. A
  listing with a malformed id, an over-long or control-character field, a
  non-https URL, an https URL with a user name or password, or a malformed
  distribution is refused with every reason.
  Unknown fields and unknown platform keys are ignored.
- A listing whose id is a built-in's, or one of `antigravity-acp`,
  `github-copilot-cli` and `pi-acp`, adds a `publicRegistry` object (id,
  version, publishers, licence, links, distributions) to the built-in entry and
  is not listed again. Nothing else on the built-in changes. `claude-acp` and
  `codex-acp` are listed unavailable, naming the native engine. A listing
  whose name reads as a built-in's, as "Station" or as "Kontour", or whose id
  a plugin entry holds, is refused. A plugin entry's own `publicRegistry` is dropped.
- What can run is bounded by a reviewed list in Station's source,
  `REVIEWED_REGISTRY_LISTINGS` in
  [public-agent-registry-catalog.ts](../../src-server/services/acp/public-agent-registry-catalog.ts):
  for each reviewed registry id, the program and exact arguments its vendor
  documents, with the citation. Today it holds `cortex-code` (`cortex acp
  serve`), `crow-cli` (`crow-cli acp`), `stakpak` (`stakpak acp`) and `vtcode`
  (`vtcode acp`). A listing is connectable only when all of these hold:
  - its id is on the reviewed list;
  - it has a `binary` build for the host's `os-arch` key (`darwin-aarch64`,
    `linux-x86_64`, `windows-x86_64`, …);
  - the program name in that build's `cmd` (`./dist-package\cursor-agent.cmd`
    is `cursor-agent`; only `.exe`, `.cmd` and `.bat` are dropped, and only on
    Windows is case ignored) is the reviewed program;
  - its arguments are at most 4, each a plain word or flag
    (`^--?[a-z][a-z0-9-]*(=[A-Za-z0-9._:/-]*)?$` or `^[a-z][a-z0-9-]*$`), and
    equal to the reviewed ones.

  Then `command` is the reviewed program, looked up on `PATH`, and `args` are
  the reviewed arguments. Station never downloads a program, never runs `npx`
  or `uvx`, and runs nothing without the confirm step below. Every other
  listing, a listing not yet reviewed included, is listed with an empty
  `command`, `detected: false` and `publicRegistry.unavailableReason`. A
  build's `env` is returned as `publicRegistry.recommendedEnv` and never
  applied (VT Code reads the same switches from its own `vtcode.toml`).
- `POST /acp/registry/:id/install` for a listing requires the `coding:exec`
  grant on a paired device (`403 command-not-granted`) and a JSON body
  `{ "confirmCommand": { "command", "args" } }` equal to the listing's
  `hostLaunch`; otherwise it answers `409` with
  `code: 'registry-listing-not-confirmed'` and saves nothing. An unavailable
  listing answers `400` with its reason. The saved connection records
  `publicRegistry: { id, version }`.
- For an added connection with that record, a listing whose version, or whose
  command or arguments, differ from the saved ones gets `publicRegistry.update`.
  The saved connection is not changed. Changing the connection's `command`
  or `args` removes its `publicRegistry` record, so it is no longer compared.
- Reading `GET /acp/registry` or `GET /acp/registry/source` starts a
  background download when the copy in use is more than 24 hours old (or
  dated in the future), at most
  once every 15 minutes after a failed attempt. `GET /acp/registry/source`
  returns `ACPPublicRegistrySourceStatus`: `origin` (`network`, `cache` or
  `none`), `fetchedAt`, `checkedAt`, `lastError`, `refreshing` and the refused
  listings with their reasons. `POST /acp/registry/source/refresh` downloads
  now (`orchestration:operate`), joining one already running and reusing a
  result less than 30 seconds old. `STATION_PUBLIC_AGENT_REGISTRY` set to `off`,
  `0`, `false` or `no` (any case), or the deterministic first-run mode, turns the source off; the status then reads
  `enabled: false`.

### Runtime API

Connections are managed at runtime via the REST API — unchanged by this cutover, since it only manages connection lifecycle, not chat turns:

```
GET    /acp/connections                List all connections with live status
POST   /acp/connections                Add a new connection
PUT    /acp/connections/:id            Update connection configuration and its probe
DELETE /acp/connections/:id            Remove and shut down a connection
POST   /acp/connections/:id/reconnect  Request an availability probe
GET    /acp/status                     Get status of all connections
GET    /acp/registry                   List catalogue engines, with host detection and install recipe
POST   /acp/registry/recheck           Re-read the login-shell PATH, then list as GET does (orchestration:operate)
POST   /acp/registry/:id/install       Add a catalogue entry as a connection; a public listing needs its confirmed command
GET    /acp/registry/source            Where the public agent registry listing comes from, and how fresh it is
POST   /acp/registry/source/refresh    Download the public agent registry index now (orchestration:operate)
GET    /acp/connections/:id/sign-in    Sign-in status, offered methods and key names (orchestration:read)
POST   /acp/connections/:id/sign-in/check   Run the status command and a sign-in handshake again (orchestration:operate)
POST   /acp/connections/:id/sign-in/start   Start a sign-in by method id (engine:login; a terminal method also coding:exec and terminal:operate)
GET    /acp/connections/:id/sign-in/attempt Read the running or last sign-in, with links the engine printed (engine:login)
DELETE /acp/connections/:id/sign-in/attempt Cancel it (engine:login)
PUT    /acp/connections/:id/credentials/:name  Store a key for one of the engine's credentialEnvVars (engine:login)
DELETE /acp/connections/:id/credentials/:name  Remove it (engine:login)
```

The operator in person (the operator credential, or a credential minted by
proving possession of this Station's home, such as the host browser's sign-in
link) needs no `engine:login` grant for these routes, as the view's
`allowed.signIn` reports.

Creating a connection, or changing its `command`, `args` or `cwd`, chooses a
command for Station to run, so a paired device needs the operator's
`coding:exec` grant (the operator in person never does); otherwise the route
answers `403` with `code: 'command-not-granted'` and saves nothing. Renaming or
toggling a connection, listing, removing and reconnecting keep their ordinary
tier. Reconnect only re-probes the stored command and cannot change it.

### SSE Status Events

The `/events` SSE stream replays ACP connection status on connect and emits updates as connections change:

```
event: acp:status
data: {
  "connections": [
    { "id": "kiro", "name": "Kiro", "status": "available", "sessionId": null }
  ],
  "activeSessions": 0
}
```

This is a shortened status example: entries also carry model/config options,
capability observations and, when unavailable, the latest `lastError`. The
probe manager currently supplies `activeSessions: 0`; it does not count the
ACP adapter’s execution Sessions. There is no top-level `connected` boolean.
The `agents:changed` event reports Agent registry changes separately.

---

## Troubleshooting

### Connection stays `unavailable`

Read the connection’s `lastError` first: unavailable can mean a missing command,
a handshake failure, or another probe failure. For a missing binary, verify it
is installed and accessible to the Station process:

```bash
which kiro-cli
```

If the binary is installed but not on the server's PATH, use an absolute path in `command`.

On Windows npm installs a program as a `.cmd`. Station reads which program is
behind it and starts that one, never a shell. It knows npm's launchers,
Cursor's and Junie's; for any other it says so, and `command` needs the program
itself.

### Probe does not establish availability

The reason shown in Station (`lastError.message`) is written for people: it names the engine, says a time-out as the wait that ran out ("didn't answer within a minute"), and says a command that cannot be found or run, including one with its arguments typed into the command, in words. The raw error is in the server log. An engine whose built-in entry sets a `minimumVersion` and whose installed version is older says so instead (`lastError.code` `engine-update-required`), with the update step. Check server logs for `[ACPProcess]` entries and `ACPProbe failed` warnings. Common causes:

- The subprocess exits immediately — run the command manually to see its output
- The runtime doesn't speak ACP ndjson on stdio — verify it implements the ACP SDK server side
- Protocol version mismatch — the adapter sends `PROTOCOL_VERSION` from the ACP SDK; ensure the runtime supports it

### Agent not appearing in the New Chat picker

A connection surfaces as an External agent with the same clean ID once its probe has handshaked at least once. Adding or installing a connection saves its config first and registers the engine and its Agent only when that probe succeeds; a failed first add keeps the config, answers with the probe's `status` and `lastError`, and stays out of `GET /api/acp/connections`. Repeat the same add (the setup dialog's **Connect again**) after fixing the cause: it re-probes and registers on success. Saved connections that never registered are listed by `GET /api/acp/connections/unregistered` (shown as **Not connected yet** cards), and `POST /api/acp/connections/:id/check` re-probes one from its saved config, also after a restart, registering it on success; an edit through `PUT /api/acp/connections/:id` re-probes and registers the same way. When the first probe of a never-connected engine runs out of the request budget (a cold start), the add answers `status: probing` and the same probe continues in the background on the cold first-contact budget, outside the configuration queue; `GET /api/acp/status` reports its progress. A background probe that gives a saved, unregistered connection its first handshake (that continuation or the periodic sweep) registers the engine and its Agent through the configuration queue, and only if the saved config still matches the config it probed; otherwise the result is dropped. A registry reload keeps a continuation that is still running for an unchanged config. Startup probes only registered connections, so after a restart a saved, never-registered connection is not checked until something adds it to the probe set again: adding it again, its **Connect again**, or a registry reload, which re-reads every saved connection (from then on the periodic check can register it). Once registered, probe state changes availability, never Agent existence. If a connection that has handshaked is missing, inspect `config/agent-registry.json` and the connection lifecycle error.

### Sign-in shows as not checked

The login prerequisite reads only the engine's documented status command
([engine-auth-status.ts](../../src-server/services/acp/engine-auth-status.ts),
supplied as `detectAuthState`). Without one, or when it is inconclusive, the
row says sign-in is not checked; that row is optional and never blocks a chat.
A command answer of signed out is a required, missing prerequisite. A
successful probe proves the engine started a session, not that it is signed
in: some engines refuse only at the first prompt. An `auth_required` refusal
(from a chat or a probe) and a finished Station sign-in are shown in the
engine's sign-in panel but never gate readiness, because only a later answered
prompt clears a refusal.

A first contact the engine refuses for its sign-in ends with
`lastError.code: 'engine-sign-in-required'`, so adding it opens the sign-in instead
of reporting a failure. When a sign-in Station ran ends well, Station contacts the
engine again by itself and registers one that never answered before, whichever
screen started the sign-in.

Some engines refuse to start at all when signed out: Kiro CLI prints "Not
logged in. … run `kiro-cli login` first." on stderr and exits before
answering `initialize`, so it never handshakes and never appears as an Agent.
The probe and a chat launch pipe the engine's stderr (still passed through to
Station's own) and, when the connection closes before `initialize` is
answered, wait up to half a second for stderr to end. The failure then quotes
the engine's last non-empty stderr line: "Kiro CLI stopped before it finished
starting. It said: …" instead of "closed the connection". When that line
contains the built-in descriptor's `statusRule.signedOutText`, it is recorded
as a sign-in refusal like `auth_required`, and a chat start fails with
`engine-sign-in-required`
([probe-messages.ts](../../src-server/services/acp/probe-messages.ts)).

The sign-in handshake is a separate short-lived process that advertises
`clientCapabilities.auth.terminal`, so an engine may list `type: "terminal"`
methods; their `args` and `env` stay on the server. A terminal method is never
passed to `authenticate`
([engine-sign-in.ts](../../src-server/services/acp/engine-sign-in.ts)).

### A previous ACP session cannot be restored

Fresh starts use `newSession`; restoration uses the persisted ACP session ID
and connection fingerprint with `loadSession`. Inspect the refusal when the
CLI does not advertise loading, the cursor is missing/invalid, or the connection
identity changed. Visible Station history alone does not prove that the engine
can restore its private context. Start a new conversation explicitly if safe
restoration is unavailable.

### Refreshing an unavailable connection

Reconnect requests a probe and may join an already-running probe. It does not
restart every chat Session. Background refresh also reprobes stale observations;
status remains `available`, `probing`, or `unavailable`. Read `lastError` and the
server’s `ACPProbe` diagnostics instead of looking for a connection-level
`maxReconnectAttempts` counter or `error` state. The owners are
`src-server/services/acp/acp-manager-orchestration.ts` and
`src-server/services/acp/acp-manager-view.ts`.

### Delegate from a connected engine

An Agent connected over ACP can use Station Control to call `list_delegation_targets` to see
available Agents, their engines, and the model IDs this Station offers for
them. Use those IDs with `delegate_task` when the work needs a separate Agent.
Station records the returned Task and Session under the caller and delivers the
child's result. The caller can also use `wait_session` with
`until: "turn-settled"` and read `get_task_events` for the recorded outcome.

A delegated Agent can start a child in its current Project on this Station
when its inherited tool policy and depth permit. Approval requirements still
apply. If the engine could not receive Station Control, review its launch
arguments and start a fresh chat after repairing the connection.

If a connection's execution configuration changes, Station refuses to resume
a Session bound to the previous configuration. In the chat, open **Reset
agent context** and choose **Continue with chat history**. The next message
starts a new Session with the current connection settings and carries the
retained transcript.

### When delegation reports an unavailable ACP connection

A discovered model catalogue does not establish that an ACP engine can accept
work. If `station delegate targets --json` reports an unavailable engine, inspect
its current handshake result with `station acp connections list --json`. Retry
initialization with `station acp connections reconnect <connection-id>` after
addressing the reported failure. A failed reconnect returns an explicit error;
its bounded diagnostic describes the latest attempt. A missing connection
returns not-found.

An engine offers models in one of two ways (#352). Most send a `session/new`
config option of category `model` and switch with `session/set_config_option`;
Station reads the applied value back and refuses a mismatch. Some, such as
earlier Grok releases, send no model option and instead a `models` list
(`availableModels`, `currentModelId`) switched with `session/set_model`, a
method the pinned ACP SDK no longer declares. Station uses the config option
(category `model` with a non-empty `id`) when one exists, and the `models` list
otherwise, by one rule (`acpAdvertisedModelCatalog`) for the connection's
`advertisedModels` and `currentModel`, the model picker's catalog, and a session
start. The current model falls back to the list's `currentModelId` when the
option reports none. `session/set_model` answers with no current
value, so for that dialect the engine's success answer is the only confirmation
Station gets. Either way the model is chosen at session start only.

kiro-cli 3.3 can answer `session/new` before its model list has loaded and send
the `model` option in a `config_option_update` afterwards. A start that asked
for a model therefore uses a model option such an update already delivered, or
waits up to 5 seconds (`ACP_MODEL_ADVERTISEMENT_WAIT_MS`) for one, before it
treats the model as not offered. Only an engine that speaks config options (its
`session/new` answer or an earlier update carried some) is waited on; one with
neither config options nor a model list is refused at once.

A new session on a model the engine's fresh `session/new` options did not offer
is refused by the adapter with the `model_not_advertised` code
(`SessionStartRefusedError`). The start is settled rather than uncertain: the
receipt is `rejected`, the thread is not fenced behind "Station may already have
started this session", and a fresh start's session ends with the engine's
refusal as its cause (lifecycle `failed`, which survives a reload). In the chat
composer the
error offers no Retry (the same model is refused again), re-reads the Agent
catalog, the ACP connection list and the engine inventory, because the
composer's snapshot of those is what let the model be chosen, and keeps the
draft: choose another model and send again, and the conversation continues in a
successor session. This is the case where the Agent's engine changed after the
snapshot was taken (the built-in Station Agent re-binds to an external engine
once its ACP handshake completes). The engine is still spawned and handshaked
before it can refuse: Station does not refuse from the connection list's cached
model options, because those come from a probe session that can differ from the
session a start actually creates. A refusal whose process teardown cannot be
confirmed stays an uncertain start.

An engine that answers `session/new` or `session/load` with ACP's
`auth_required` error (code `-32000` with a message beginning "Authentication
required", the ACP SDK's `RequestError.authRequired` shape; any other `-32000`
stays a generic error) is refused the same settled way, with the
`engine-sign-in-required` code (kind `auth`): the announced session ends with
that cause and the thread is not fenced. The same error on a prompt is that
turn's `runtime.error` with the same code. Claude Code and Codex report a login
they can no longer use with it too. Chat says that the engine needs you to sign
in, or that its sign-in has expired, with a **Sign in** action: for Claude Code
and Codex it opens the sign-in right there, for the others the engine's page.
Any other `session/new` failure keeps the
uncertain-start behaviour.

OpenCode's own model listing and Station's ACP model listing are different
observations. Station obtains model options through its ACP connection. An
initialization timeout can therefore leave Station's model list empty even when
`opencode models` works. Do not treat that listing as a readiness override.
