# config reference

Runtime configuration lives below the selected `STATION_HOME`. Two files drive
most behavior: `config/app.json` for runtime-wide settings and
`agents/<slug>/agent.json` per agent. Shared saved-Station metadata is separate
at `$STATION_ROOT/config/profiles.json`.

Station keeps this folder to your account, on every system. It makes a new one
private, and closes one that other accounts on the computer can open each time
it starts. On Windows, the folders with saved keys, sign-ins, settings and
Library files stay closed even when another program opens the folder around
them again. If Station can't close something, it still starts and tells you.
Commands that would save a key or a sign-in there stop instead.

On Windows, Station closes the folder only where it is clearly yours:

| The folder | With Station data in it | New |
| --- | --- | --- |
| Belongs to you, or to the administrators because Station once ran as one | Closes it | The same |
| Belongs to an account Windows no longer knows, as after a new installation | Makes it yours, with everything in it, and closes it | The same |
| Belongs to another account, or Windows doesn't tell whose it is | Works as before, leaves the folder open, and tells you | Asks you to choose a folder of your own |
| Is on a network drive, or on a drive that keeps no rights, such as many USB sticks | Works as before, leaves the folder open, and tells you | Asks you to choose a folder on another drive |

In a folder that it leaves open, Station still protects what it always has, such
as its log and the files of its service. Installing the service there closes the
whole folder.

Station's databases can be damaged on a network drive:
[SQLite's write-ahead log](https://sqlite.org/wal.html) doesn't work over a
network. Projects can be on one.

Single files inside your folder that belong to another account stay as they are,
with all their rights, and Station tells you how many there are. If that is a
folder with your saved keys, whoever uses the account can read them and sign in
to your Station as you.

On Windows, `station fresh`, `--clean`, `station home reset`,
`station home restore` and uninstalling with `-PurgeData` never delete or replace
a folder that belongs to another account. On macOS and Linux, Station doesn't
check that before a reset or a restore.

If you give another account access to a single file or folder deep in the Library
yourself, in Windows, it keeps that access.

A folder can be open for a moment on Windows while files in it are in use by
another program; the next start closes what it finds open. A backup program
that runs under another account may no longer be able to read this folder, so
check once that your backup still works.

Station changes only this folder and what is in it, never the folders above. To
let Windows pass down the rights of the folder above again, stop Station and run
`icacls "<data folder>" /reset /T /C`. On macOS and Linux, use `chmod` on the
folder. Station closes it again at its next start.

For usage context, see [docs/guides/agent-configuration.md](../guides/agent-configuration.md).

---

## Project brief and models

[ProjectConfig](../../packages/contracts/src/project.ts) holds `goal` (one line,
up to 200 characters) and `instructions` (up to 16,000 characters). Every new
Project Session can receive these fields. The operator saves them in
**Project settings → General → Instructions for agents**. When the operator
saves **Copy them here** or **Dismiss**, `legacyRulesResolution` records that
choice. Older records can also carry `instructionsMigratedAt`. A creation-time
stamp alone does not end legacy rules delivery.

Saved `coordinatorEffort`, `taskProviderId`, `taskModel` and `taskEffort`
choices apply to new coordinator Sessions and dispatched Tasks. Clear these values in
**Project settings → Chat defaults**. `PUT /api/projects/:slug` clears these
fields and the brief fields on `null` or blank text. See
[Project settings](../user/settings.md#project-brief-memory-and-models).

## Project tool defaults

[ProjectConfig](../../packages/contracts/src/project.ts) accepts optional
`toolDefaults: { mcpServers?: string[], knowledge?: boolean }`. The server list
contains up to 32 configured MCP IDs, each at most 128 characters. Omitted
`knowledge` enables delivery of `station-knowledge` when a registered Project
store or enabled attached S3 source exists; `false` disables that Project addition.

These defaults add servers while retaining Agent availability restrictions,
approval patterns and an explicit harness replacement mode. They grant no
credentials or store access. External sessions resolve them at session start;
native chats use a per-turn Agent tool view. See [Project Knowledge and tools](../guides/knowledge.md#project-tools-and-automatic-store-detection).

Claude Code and Codex engine connections can set
`agentConnections.<engine>.config.proxyConnectionId` to a saved OpenAI-compatible
provider that answers the engine's own request format (Claude Code: Anthropic
Messages; Codex: OpenAI Responses). Any write that newly sets it (the connection
route, `PUT /config/app`, `station config set`, Station Control's `update_config`)
asks the provider for that format first, in the config writer, and is refused
before anything is stored when it is not an existing, enabled provider with a
valid address and a key, or when it does not answer. `station config set
agentConnections '<json>'` sends the composite as an object. `station config set
--offline` writes the file with no Station running and cannot ask, so it refuses a
change that sets or replaces an engine's proxy route and names the live command.
A route that reaches a running Station any other way is asked once before the
engine's first launch through it, and the launch is refused until the proxy
answers. The UI exposes this as **Runs through**. The engine uses the
current saved address/key at launch, without copying credentials or changing the
global CLI configuration. See [proxy setup](../guides/connections.md#route-an-engine-through-a-model-proxy).
A [managed policy](../guides/managed-policy.md#pinned-launch-fields) that locks
the engine's environment stops `proxyConnectionId`, `env` and `configHome` from
being applied.

Claude Code, Codex, Muse Code and GitHub Copilot SDK can set
`agentConnections.<engine>.config.binaryPath` to a full path on the Station
host. A locked organization pin wins, followed by this path, then an unlocked
pin, then automatic discovery. Changing `binaryPath` needs permission to run
commands. See [engine program and environment settings](../guides/connections.md#choose-the-program-and-manage-environment-values).

## app.json

**Location:** `<STATION_HOME>/config/app.json`

Settings for this Station home. A field's scope depends on its consumer:
Station's own engine reads the model and prompt defaults below; external
engines have their own configuration and do not automatically inherit them.
Project or Agent choices can override applicable defaults. On a personal
Station, only the Station owner can change Station settings. A member's
group and device scopes do not grant access to these routes. Members can
still change their own appearance and keyboard shortcuts.

The [settings registry](../../packages/contracts/src/settings-registry.ts)
defines accepted settings, defaults, visibility, and validation used by Settings
and `station config set`. The [file loader](../../src-server/domain/config-loader-app.ts)
also validates and migrates `app.json`. Prefer those interfaces to editing a
running home's file. A machine's [managed policy](../guides/managed-policy.md#settings)
can fix or default settings: Station applies those values for every reader,
never writes them to `app.json`, and refuses a change to a locked setting. This page covers the main settings; the registry includes
additional workspace, approval, contribution, and preview settings, and the `firstRun` compatibility record. Home no longer reads it.

If `station config set --offline` or `station registry <url>` creates
`config/app.json` before the first start, it uses the same initial settings
as the server, including a pending `firstRun` record. Only
`POST /config/first-run` can change that status. When Station loads an older
file with just one setting, it supplies missing model defaults and leaves
an absent `firstRun` record absent.

### core fields

| field | type | description |
|---|---|---|
| `defaultModel` | string | Fallback model ID on the selected provider when no closer choice supplies one. New homes seed an empty string; the model must exist on that connection. |
| `modelConnectionFallbacks` | object | Maps a primary Model Connection ID to up to eight distinct fallback IDs in attempt order. Only the Station operator in person can change it, and hosted Stations refuse it. Each eligible fallback uses its configured default model. |
| `defaultLLMProvider` | string | ID of an existing provider used when no closer choice names one. This does not create a connection. |
| `newChatDefault` | `{ agent, reason }` | The Agent new chats start with when nothing closer names one; `reason` is `first-signed-in` or `chosen`. Written only through [`POST /config/new-chat-default`](api.md#default-for-new-chats): `PUT /config/app` and `station config set`, online or `--offline`, refuse it (as they refuse `firstRun`), and settings export skips it. |
| `invokeModel` | string | Preferred model for the global `/invoke` tool-calling pass; falls back to `defaultModel`. |
| `structureModel` | string | Preferred model for the global `/invoke` structured-output pass; falls back to the resolved invoke model, then `defaultModel`. This is separate from a named Agent's `/agents/:slug/invoke`. |

> **Bedrock-only:** `region` (and `defaultModel` when it holds a Bedrock model ID) apply only when you run AWS Bedrock. They are not universally required — a local Ollama setup needs neither AWS credentials nor a region. See the [Connections Guide](../guides/connections.md).

| field | type | description |
|---|---|---|
| `region` | string | Bedrock region after Agent and Model-connection overrides, before `AWS_REGION` and `us-east-1`. See the [shared resolver](../../src-server/providers/llm/bedrock-region.ts). |

### optional fields

**Keep terminal history** controls recording. Set the directory, age and size limits with `station config set`, for example `station config set terminalHistoryMaxAgeDays 14`. Changing the switch preserves those limits.

| field | type | default | description |
|---|---|---|---|
| `stationName` | string (1–64, one printable line) | the computer's name | What this Station is called on every device: the header, the Station page and the active Station's own row read it from `devicePresentation.stationName` on `/api/system/status`, whether that Station is this computer's or a remote one; a device that has just connected is told the same name in its pairing exchange. Absent, that is the computer's name. A name a device saved for a Station in its own list is that device's label for the entry and is not changed. Only the Station's local operator (or one of the owner's own devices) can change it; any other caller is refused with 403. A [managed policy](../guides/managed-policy.md#settings) can lock it. Settings → Advanced → System → Station name, or Rename on the Station page. |
| `systemPrompt` | string | Empty | Station adds this text before each Agent’s own instructions on its engine, including the Assistant. Empty adds nothing. Claude Code, Codex and other external engines receive only the Agent’s own instructions. On upgrade, Station clears an exact match for the former factory text and keeps edited text. |
| `templateVariables` | array | `AGENT_NAME=Station`, written on a new home and whenever the field is missing | Named replacements used by Station's prompt processing; built-in date/time and user variables are separate. |
| `defaultChatFontSize` | number | `14` | Chat UI font size in pixels (10–24) |
| `promptSuggestions` | boolean | `false` | Station Owner setting for [suggested follow-ups](../user/settings.md) across engines. New Claude Code and Codex sessions can use extra provider quota. Other engines that accept Station context receive an optional follow-up instruction on personal turns. |
| `titleModel` | string (≤255) | unset | Model that names a Station-run conversation after its first completed turn, in the background. Only this setting turns it on: unset, no model is called (`structureModel` is never used for titles, since the prompt quotes the conversation), and the conversation keeps the title derived from its first message that names something (a prompt like "Continue" or "ok" never titles it). A generated title replaces only a prompt-derived one, never one supplied with the start. A hosted Station never generates titles. The generator uses bounded text generation, not a structured-output pass: it truncates each source text after 500 characters, requests at most 64 output tokens, waits up to 10 seconds, and normalizes accepted titles to NFC with a 60-character limit. The timeout stops waiting, not the provider call; failure leaves the existing title. See the [runtime caller](../../src-server/services/orchestration/conversation-title-generation.ts) and [model call](../../src-server/routes/chat/chat-title-generation.ts). |
| `registryUrl` | string | bundled starter registry, if present | Plugin registry URL or path. Relative paths resolve from the process working directory (the install root under the CLI). When unset, `examples/registry/default.json` is used if present; otherwise no default registry provider is registered. Changing it takes effect after restarting Station. See [Plugin registry](../guides/plugins.md#plugin-registry). |
| `builtinAgentEngineConnectionId` | engine connection id \| `null` | unset | Which engine runs the built-in Station identity. `null` is an authored choice of Station's own engine. When unset, Station adopts the single ready control-plane-capable engine and records that adoption here, so a later readiness change does not move it; genuine ambiguity records nothing and leaves the choice to you. It looks right after opening, waits while an engine that could be the one has not answered its check, and asks again without a restart. See [agent engine unification](../design/agent-engine-unification.md#711-the-station-identitys-engine-is-app-state-not-agent-state). |
| `defaultApprovalMode` | `"connection-default"` \| `"ask"` \| `"auto"` \| `"never"` | `"connection-default"` | Approval posture applied when a session starts, below the chat's own pick, its Agent's default, its Project's new-chat approval mode ([Project new-chat defaults](api.md#project-new-chat-defaults)), and the signed-in person's per-engine default for new interactive chats; never applied to a session already running. Raising it to `"never"` (full access) needs the operator in person or an authenticated caller, such as a paired device, whose scope carries `approval:full-access` (for a device tied to a person, only while that person's Station group is Admin); an Agent can never set it. Under a [managed approval ceiling](../guides/managed-policy.md#approval-mode-ceiling), changing it to a mode above the ceiling is refused (403 `managed-policy-approval-ceiling`) for everyone, and a value already above it is lowered to the ceiling where it applies. A refused write is 403 `approval-full-access-not-granted`; when a paired device asked, the refusal names that device and the operator's grant command (`station environment access scope <device> --add approval:full-access`). When the device's person is in the Member group, the refusal names that group and People as the first step, and carries the grant command only if the device's own grant also lacks the scope. See [Device access and remote work](../guides/machine-relationships.md#what-a-paired-device-may-do-and-full-access). |
| `providerAllowanceReceipts` | Record of opaque account keys to accepted notice revisions | Absent (off) | Set through **Show allowance from…** on the engine account page. Only the operator can write receipts with `PUT /config/app`. A patch with a null entry withdraws that account's permission. See [Provider honesty](../decisions/provider-honesty.md). |
| `confinedNetwork` | `{ "mode": "full" }` \| `{ "mode": "restricted", "allowedHosts": string[] }` | `{ "mode": "full" }` | The network a confined session reaches (#4769). Absent or `full` leaves it open, as before. `restricted` applies only to starts that require confinement (for example, delegated work that inherits full access without a host grant). On macOS such a session's own connections go only to Station's per-session egress broker (outbound IPv4 TCP to this host's own addresses at the broker's port, where only the broker listens on loopback; Mach services limited to a reviewed local list), and the broker admits the engine's own model endpoint (derived from the Claude connection: an `https:` `ANTHROPIC_BASE_URL`, else `api.anthropic.com`) and the `allowedHosts`, refusing other hosts with HTTP 403; Station's in-process browser, the device tools, HTML previews, starting or steering other sessions, and operator settings are not offered to it. Changing it with `PUT /config/app` requires a verified Station Owner acting in person. Each entry is `host`, `host:port`, `*.domain` (subdomains only) or an IP literal (IPv6 in brackets), port 443 unless named; at most 256 entries. A value with an entry the broker cannot read is refused when written. A start that requires confinement and cannot run restricted is refused rather than run open: on Linux (bubblewrap), with Codex's own sandbox, with a Claude connection that uses Bedrock, Vertex, Foundry or a plain-HTTP base URL, and whenever the required sandbox cannot be applied. A missing confined credential, a folder too broad to confine, a resume bound elsewhere or an adoption pinned to the global configuration blocks a confined start under either network policy. This network setting does not apply to ordinary Ask or Auto sessions or to a start with a host grant. It does not let a Project member start a coding engine on a personal Station. A refused connection appears as a warning toast while the session is open and in its diagnostics log. Read at each start that requires confinement. No Settings row yet: set it with `PUT /config/app`, `station config set` or a [managed policy](../guides/managed-policy.md#settings). See [restricted network](../design/approval-posture-server-ordered.md#restricted-network-4769). |
| `projectParallelWriterPolicies` | Project-slug map of `isolate`, `share-with-warning`, or `refuse` | `{}` | Operator-only policy for [overlapping delegated writers](../design/isolated-agent-runs.md#parallel-station-writers). Each Project uses `isolate` unless listed here. |
| `runtime` | `"voltagent"` \| `"strands"` | `"voltagent"` | Agent framework runtime. Read once at startup, so a change applies after a restart: `station config set runtime strands`, then restart Station. |
| `gitRemote` | string | — | Not currently used. The update path reads the git remote from the Station checkout itself, never from config. |
| `serverUpdateDownloadPolicy` | `"never"` \| `"after-24h"` \| `"immediately"` | `"after-24h"` | For a Station service run by the fixed launcher (an archive install): when the server downloads an available update by itself, once a check (on boot, or when a newer client connects) finds it. Downloading verifies and stages the release and keeps the server running; only Restart, or Update when idle, applies it. Other install kinds ignore it. A [managed policy](../guides/managed-policy.md#update-control) that turns updates off, or makes this nightly ring unavailable, stops these checks and downloads whatever this says. |
| `logLevel` | `"trace"` \| `"debug"` \| `"info"` \| `"warn"` \| `"error"` | `"info"` | Server log level. Overridden by `STATION_LOG_LEVEL` when set, unless a [managed policy](../guides/managed-policy.md#settings) locks it: a lock outranks the variable — see [Logging](#logging) below. |
| `defaultEmbeddingProvider` | string | — | Not currently applied. Typed and settable, but no project-creation path reads it — new projects do not pick up this value. |
| `defaultEmbeddingModel` | string | — | Not currently applied. Typed and settable, but no project-creation path reads it — new projects do not pick up this value. |
| `defaultVectorDbProvider` | string | — | Not currently applied. Typed and settable, but no project-creation path reads it — new projects do not pick up this value. |
| `terminalShell` | string | — | Shell to use for terminal sessions (e.g. `/bin/zsh`). On macOS and Linux a shell that isn't installed is passed over for `SHELL`, then `/bin/zsh`, `/bin/bash` and `/bin/sh`; a paired device needs the `coding:exec` grant to change it |
| `terminalHistoryEnabled` | boolean | `true` | Whether terminals opened afterwards write their output to disk. Off keeps only the in-memory tail. See [Journal](../design/terminal.md#journal). |
| `terminalHistoryDirectory` | absolute path | `<home>/terminal-journals` | Where terminal history is kept. Ended terminals' history moves there on the next open, usage read or start; a running one moves after it ends. A relative path is refused, and an agent cannot change it. On Windows, a location where Station cannot keep history private to its user (a drive without Windows permissions) is refused. |
| `terminalHistoryMaxAgeDays` | integer 1–3650 | `30` | Days after a terminal ends before its history is deleted. |
| `terminalHistoryMaxTerminalMiB` | integer 1–1024 | `16` | Most disk each terminal's history may use; the oldest output goes first. Station also trims history once 5,000 newer lines exist, so with ordinary lines that applies first. |
| `terminalHistoryMaxTotalMiB` | integer 16–1048576 | `1024` | History all terminals keep together, and at least the per-terminal size; the oldest ended terminals go first. Values outside any of these ranges are refused, not clamped. |
| `attachedSessionsOutsideProjects` | boolean | `false` | Whether Station follows Claude Code, Codex, Grok and OpenCode conversations on this machine (and, with `STATION_EXTERNAL_ACP_SESSIONS=1`, the sessions ACP engines list) whose folder belongs to no project (listed under No project). `false` stops following them from the next check, including transcripts already listed (their new messages stop arriving); nothing already imported is removed from history, from the search index or from paired devices' reach. A missing value is off, so Reset Station settings turns it off. A home from an earlier version that names no value was following them; its first start with this version writes `true` once and records that in `config/outside-conversations-choice-settled`. Read every poll by [`attachedSessionsOutsideProjectsEnabled`](../../src-server/services/orchestration/attached-session-follow-service.ts); an unreadable configuration counts as `false`. Transcripts inside a project are followed either way, and a hosted Station never follows these. Settings → Advanced → Conversations outside projects (Host options). |
| `androidSdkPath` | absolute path | — | Android SDK folder Station's device tools use. Takes precedence over `ANDROID_HOME`, then `ANDROID_SDK_ROOT`, then Android Studio's default location; a folder that does not exist reports the SDK missing. Read on every device operation, so a change applies without a restart; a running device helper switches once no device is open. See [devices](browser-and-devices.md). |
| `javaHomePath` | absolute path | — | Java runtime folder (a `JAVA_HOME`) for Android's SDK tools, which Station needs to list Android emulators. Takes precedence over `JAVA_HOME`, a `java` on `PATH`, Android Studio's bundled Java and system JDKs; a folder without `bin/java` reports Java missing. Read on every device operation, so a change applies without a restart. See [devices](browser-and-devices.md). |
| `knowledgeStores` | boolean | `false` | Whether a personal Station adds past conversations to Knowledge as the read-only `root:conversations` source. Read once at [startup](../../src-server/knowledge-store/conversation-root-bootstrap.ts), so a change applies after a restart. The conversations become searchable after a Knowledge reindex, which needs an embedding connection and the local operator. Turning it off does not remove the root, and the root cannot be deleted. Hosted Stations never register it. Settings → Your knowledge → Past conversations in Knowledge. |
| `claudeArtifactsEnabled` | boolean | `false` | Turns on Claude Code's Artifact tool, which publishes a local HTML or Markdown file as a page on claude.ai. Read when each Claude session starts, so a running session keeps its value. [`claudeArtifactsSpawnEnv`](../../src-server/providers/adapters/claude-adapter.ts) sets `CLAUDE_CODE_ARTIFACT=1` when on and `CLAUDE_CODE_ARTIFACT=0` when off, overriding Station's own environment and the connection's `env`, so the setting decides. The engine offers the tool only to a claude.ai subscription login; API-key, Bedrock and Vertex sessions do not get it. A publish shows in chat as a link to its claude.ai page, taken from the tool's structured output and shown only for an `https://claude.ai` address. Settings → Agent runs → Claude Code artifacts. |
| `chatHostImages` | boolean | `true` | Whether Station copies images an agent saves on this Station and names in a finished reply (by absolute path or `file:` URL, PNG, JPEG, GIF or WebP, up to 5 of 512 KiB each, from the chat's working folder, a verified worktree of it, or its own temporary folder) into the chat's attachment storage, and gives engines started while it is on a per-session temporary folder. Read at each engine start and each settled turn by [`ChatHostImagesSetting`](../../src-server/services/orchestration/chat-host-images-setting.ts). While absent, a home's saved choice for the retired `chat-host-images` Feature Preview decides; startup writes a saved off choice here once and removes the saved entry. Only the Station operator can change it (`PUT /config/app` answers others 403). The preview catalog keeps a `graduated` `chat-host-images` entry carrying this value for clients. Settings → Agent runs → Chat images from the host. See [images saved on the host](../user/html-replies.md#images-saved-on-the-host). |
| `stationDefaultTools` | boolean | `false` | On a personal Station, gives each new chat a person starts a small set of Station tools on any Agent (find, read, fork and settle chats, and delegate work), each acting with that person's access. Read at each start, so a change applies to new chats. Only the Owner in person can change it (`PUT /config/app` answers others 403). Ignored on hosted Stations. Personal Stations list a `station-default-tools` entry with `graduated: true` and this value in `GET /api/feature-previews`, and Settings shows the setting only where that entry appears. While absent it reads off; startup sets it on once for a home that had the retired `station-default-tools` preview on. Settings → Permissions and safety → Station tools in chats. See [Station tools in your own chats](../guides/self-configuring-agent.md#station-tools-in-your-own-chats). |
| `pullRequestAgentFeedback` | boolean | `false` | On a personal Station, whether Station checks the pull requests chats and Tasks keep with the host's `gh` login every few minutes, shows their status, sends an owning agent the feedback a person turned on for a pull request or Project, runs Station's review of each new head where "Review each new head" is on, and settles a chat whose last linked pull request merged. Read at each use from the stored app config. Replaced the `pull-request-agent-feedback`, `pull-request-head-review` and `settle-when-done` Feature Previews on 2026-12-21: startup turns it on once for a home that had agent feedback on, then marks that choice migrated. Only the Station operator can change it (`PUT /config/app` answers others 403). The catalog keeps `graduated` entries for the three previews carrying this value for clients. Settings → Agent runs → Pull request agent feedback, shown only where the host lists that entry. See [Pull request agent feedback](../user/settings.md#pull-request-agent-feedback). |
| `taskTrackerFollowUps` | boolean | `false` | On a personal Station, whether Station reads new comments, reviews and check results on tracker-backed Tasks' GitHub items every five minutes with the host's `gh` login, records them in the Task brief and wakes the Task's lead. Read at each poll and wake. Replaced the `task-tracker-follow-ups` Feature Preview on 2026-12-21, migrated once at startup like `pullRequestAgentFeedback`. Only the Station operator can change it. Settings → Agent runs → Task tracker follow-ups, shown only where the host lists a `graduated` `task-tracker-follow-ups` entry. See [Task tracker follow-ups](../user/settings.md#task-tracker-follow-ups). |
| `chatServerLogApproval` | boolean | `false` | On a personal Station, lets an agent ask in its active chat to read the server logs; the Owner answers the card. Only the Owner in person can change it. Read at each log request and again when the Owner answers, so turning it off ends every session approval and cancels open cards. Ignored on hosted Stations, which also leave it out of Settings. Personal Stations list a `chat-server-log-approval` entry with `graduated: true` and this value in `GET /api/feature-previews`, and Settings shows the setting only where that entry appears; it has no writable switch. A standing `diagnostics-session` grant is separate and unaffected. See [Reading Station's own logs](#reading-stations-own-logs-station1896). |
| `codexBoundTools` | boolean | `false` | New Codex Sessions get authorized browser and device tools through a bound channel; a Session whose Agent has Station Control also gets it there, adding about 110 KB of tool definitions to each thread. Read at each Codex Session start; a change retires existing bindings. Personal Stations only. Replaced the `codex-bound-browser-device-tools` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Only the Station operator in person can change it (`PUT /config/app` answers others 403). Settings → Agent runs. |
| `durableStationAgent` | boolean | `false` | Station Agent text turns keep running after a client disconnects and resume recorded model and tool steps after a restart. Every step is written to private storage, which can add latency, and a resumed turn can spend credits. Read at each turn start and recovery. Replaced the `durable-station-agent` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Only the Station operator in person can change it (`PUT /config/app` answers others 403). Settings → Agent runs. |
| `peerDelegationRecovery` | boolean | `false` | Records portable requests sent to a paired Station, shows retained attempts on the calling Task and recovers the accepted result after a restart; delivering one can wake the calling Agent and spend model credits. Off, the Task read answers 404 `setting_disabled`; existing attempts can still recover. Personal Stations only. Replaced the `peer-delegation-recovery` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Only the Station operator in person can change it (`PUT /config/app` answers others 403). Settings → Agent runs. |
| `fleetConsumerProbes` | boolean | `false` | Sends a test request to a model another Station contributes before routing work to it; each check can spend a completion on that Station. Read before each fleet routing decision. Replaced the `fleet-consumer-probes` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Only the Station operator in person can change it (`PUT /config/app` answers others 403). Settings → Agent runs → Check fleet models before use. |
| `dynamicRoutePublications` | boolean | `false` | Discovers this Station’s private Tailscale app and approval addresses live, lets the operator save an approval origin without restarting, and names the app address in Nearby discovery. Saving a changed origin while off answers 404 `setting_disabled`; clearing one is always allowed. Does not set up Serve or grant access. Replaced the `dynamic-route-publications` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Only the Station operator in person can change it (`PUT /config/app` answers others 403). Settings → Host options. |
| `localV1Gateway` | boolean | `false` | Serves configured model routes to clients on this computer that hold an inference-scoped credential, in OpenAI or Anthropic format; requests can spend provider credits. Off, gateway requests answer 404 `setting_disabled` after the credential and loopback checks. See [the gateway](local-v1-gateway.md#local-api-gateway). Replaced the `local-v1-gateway` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Only the Station operator in person can change it (`PUT /config/app` answers others 403). Settings → Host options. |
| `memberPasskeys` | boolean | `false` | Invited people with Station accounts can create an account, sign in and recover with a passkey at the configured sign-in address. Off, passkey requests answer 404 `setting_disabled` and stored passkeys stay but cannot sign in. Replaced the `member-passkeys` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Only the Station operator in person can change it (`PUT /config/app` answers others 403). Settings → Host options. |
| `pluginToolGateway` | boolean | `false` | Codex, OpenCode, Claude and other compatible engines can call an installed Agent’s plugin tools approved for unattended use; tools can run plugin code or contact outside services. Applies to new Sessions; off blocks further calls. Replaced the `plugin-tool-gateway` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Only the Station operator in person can change it (`PUT /config/app` answers others 403). Settings → Agent runs. |
| `storageSizeSamples` | boolean | `false` | Records this Station’s database sizes once a day so the storage report in Diagnostics can show growth; each sample scans the databases in the background. The report itself is always available. Personal Stations only. Replaced the `storage-report` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Settings → Host options → Daily database size samples. |
| `desktopNearbyDiscovery` | boolean | `false` | Lets a connected Windows or macOS desktop app browse local-network Station advertisements for a few seconds when a Stations dialog opens; results still need pairing. Read by `GET /api/feature-previews/desktop-nearby/admission`, the path released desktop apps call; off, unset or unreadable answers 404 `desktop_nearby_off`. Replaced the `desktop-nearby` Feature Preview on 2026-12-21: startup writes a saved preview choice of on here once, so Reset Station settings does not bring it back. Only the Station operator in person can change it (`PUT /config/app` answers others 403). Settings → Host options. |
| `continueUnattendedAfterRestart` | boolean | `false` | After a restart, continues each Task-dispatched or delegated turn the restart cut off, once, through the conversation inbox under the chat's Continue key, oldest Task first. Never a person's own chats, Automations, or done, canceled or blocked Tasks. Read at boot and again before a queued continuation starts. Replaced the `continue-unattended-after-restart` Feature Preview: a saved on choice is written here once at startup. Only the Station operator can change it. Settings → Agent runs. |
| `coordinatorChat` | boolean | `false` | Lets each person make one chat their personal agent ([Houston](../user/houston.md)), shown on Home and woken when work they can read needs them, fails or finishes, and keeps opted-in Task supervision. Each wake is a model call. Off keeps each chosen chat and its notes; nothing is woken and queued updates are not sent. Hosted Stations do not offer it. Replaced the `coordinator-session` and `project-supervision` Feature Previews: a saved on choice for `coordinator-session` is written here once at startup. Only the Station operator can change it. Settings → Agent runs. |
| `projectSchedules` | boolean | `false` | Runs Project schedules; each run starts a new Task in its Project. Off holds every Project schedule: none runs, Run now is refused, and a body naming `projectId` is refused; the schedules are kept. Replaced the `project-schedules` Feature Preview: a saved on choice is written here once at startup. Only the Station operator can change it. Settings → Agent runs. |
| `githubAutomationObservations` | boolean | `false` | Polls configured GitHub automation sources for workflow runs, and for new issues and pull requests where a rule watches them, and accepts signed GitHub webhook deliveries for `github-webhook` sources, without starting agents. Uses GitHub API requests and bounded private delivery storage. Off stops new observation and webhook intake effects and discards in-flight results; history stays. Hosted Stations do not offer it. Replaced the `github-automation-observations` and `github-automation-new-items` Feature Previews: a saved on choice for observations is written here once at startup. Only the Station operator can change it. Settings → Agent runs. |
| `githubAutomationTasks` | boolean | `false` | Lets explicitly granted, `live` GitHub automation rules start Tasks or post into an existing chat (`post-to-thread`), including rules in steps that wait for a person between them, and lets agents watch pull requests and workflow runs (`watch_pull_request`, `watch_workflow_run`; a watch also needs `githubAutomationObservations`, whose signed deliveries wake it). A rule's message waits until the person is done in that chat. Each start can spend model tokens under the rule's budget. Off holds matching rules, stops stepped runs that are waiting and pauses watch wakes; nothing is deleted. Hosted Stations do not offer it. Replaced the `github-automation-actions` and `automation-steps` Feature Previews: a saved on choice for actions is written here once at startup. Only the Station operator can change it. Settings → Agent runs. |
| `isolatedGitHubRepairs` | boolean | `false` | Runs explicitly granted GitHub repairs in Docker and keeps each Task and exact proposal for review. Can spend provider credits. A draft pull request needs a separate single-use publication grant; turning this off ends every unused one, and turning it on again revives none. Audit and cleanup stay available. Hosted Stations do not offer it. Replaced the `isolated-github-repairs` Feature Preview: a saved on choice is written here once at startup. Only the Station operator can change it. Settings → Agent runs. |
| `pinnedLocalHost` | boolean | `false` | On a personal Station, serves the private connection for the Station app and CLI on this computer: an encrypted `127.0.0.1` listener whose certificate is signed by the identity key in the Station home. Only the Owner in person can change it. Read at every listener check (every 5 seconds) and every request on it, so turning it off closes the listener and blocks new `station open` sign-ins once the home has an identity. Ignored on hosted Stations. Replaced the `pinnedLocalHost` setting on on 2026-12-21: startup carries a saved preview choice of on into this key once. See [Private connection for the Station app](../user/settings.md#private-connection-for-the-station-app). |

### Delegation grants

On a personal Station, the operator opens **Settings → Permissions and safety
→ Delegation** and chooses **Add a grant** to set the limits. With no grant,
Delegation is one line there whose **Add a grant** opens the form; once a grant
exists the full section shows. You can review or revoke existing grants with
the form closed. Hosted Stations do not serve the
grant routes. The preview catalog keeps a `graduated` `delegation-grants` entry
(and one for `autopilot-mode`) on hosts that serve them, for clients that still
read it.
Station stores them in `config/delegation-grants.json` in the instance home.
The operator configuration endpoint is `/config/delegation-grants`. The
general `PUT /config/app` route refuses writes to `delegationGrants`.
`station config` includes active grants for the operator. A bound Agent's
`get_config` read lists the grants visible in its Project and conversation.

Settings requires at least one Agent, model and Project. Separate names with
commas. A saved grant with an empty list matches no delegation. Project is
the default scope.
A matching parent conversation takes precedence over a Project grant, which
takes precedence over a Station grant. An explicit allowlist is refused when
the engine cannot enforce it. Codex supports open network through its own
sandbox. For a delegated worktree, Station uses the Project’s configured
worktree base or the fetched default branch. Explicit additional Git paths
are relative to the repository's common Git directory. Codex requires those
paths to exist. The object store and worktree administration directories are
excluded from extra writes. Shared hooks, configuration, and refs require
separate confirmation. Settings and the child posture identify high-risk
writes when they apply. Confined Codex worktrees commit to private objects
and refs and read the common objects through a read-only alternate. Station
preserves these worktrees after session exit. Manage their output through Git
in the child checkout.

A grant made from a paired device names it in the grant list
(`madeByDevice`). A delegation grant stays when that device is removed, and the
removal names the grant so the operator can revoke it too. An Autopilot grant
counts only while the device that made it may still give full access: with less
access, after its removal, or paired again with less, it ends, and the list says
so. A turn that is running finishes. Grants made on the Station computer are not
affected.

Revocation and expiry block further turns in a child that used the grant.
Start a new session to apply the current policy. An unreadable grant file
disables standing grants and Settings shows the error.

See the [delegation grants decision](../decisions/delegation-grants.md).

### keep awake

`keepAwakeWhileAgentsWork` is a Station boolean, default `true`, saved in
`config/app.json`. A change applies at once. See
[Keep this computer awake](../user/settings.md#keep-this-computer-awake) for
what counts as work and what each system can do.

### nearby discovery

`lanDiscoveryEnabled` is a Station boolean, default `false`, saved in
`config/app.json`. Changing it requires the bound Station operator (the local
operator, or one of the owner's own devices with
[owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02)); an `access:manage` grant alone does not suffice. **Let nearby
devices find this Station**, on the Station page under Devices with access,
changes that intent without changing listener binding, ports or firewall rules.

The authorized config read also reports `lanDiscoveryStatus`, an observation
with `state` (`disabled`, `starting`, `published`, `published-app-origin`,
`loopback-only` or `unavailable`), `message`, and optional `serviceName`,
`port`, `addresses` and `appOrigin`. `localOnly` is `true` while the API
listener accepts only loopback connections, whatever the discovery choice.
`published-app-origin` means a loopback-only Station advertises its one owned
HTTPS app address instead of a LAN address; see
[loopback-only hosts](../guides/connections.md#loopback-only-hosts).
This status is not persisted configuration or authenticated identity. Publication
uses the actual bound API port and eligible private IPv4 interface; IPv6-only,
IPv6 wildcard and public-only listeners do not establish a publishable address.
See [LAN discovery](../guides/connections.md#make-this-host-discoverable-on-the-lan)
for failure and withdrawal semantics. Under a
[managed policy](../guides/managed-policy.md#network-exposure) without `remote`
clients, discovery stays off whatever this value says, its status gives the
policy's sentence, and turning it on is refused with
`managed-policy-remote-clients`.

### Wi-Fi listener

`lanListenerEnabled` is a Station boolean, default `false`, saved in
`config/app.json`. It replaced the `lan-listener` Feature Preview (Wi-Fi
connections) on 2026-12-21; the first start after that turns a saved `true`
off once unless the home's saved preview choice was on. It takes effect only
while the API listener is loopback-only: Station then also listens, over plain HTTP on the API port, on
the private IPv4 address of the interface that carries the default route, while
this computer is on the network the setting was turned on for. Turning it on
requires the operator in person on this computer (home possession) and is
refused for an agent; any other caller, a paired owner device included, gets
`403`. Turning it off requires the bound Station operator, as for
`lanDiscoveryEnabled`. Turning it on under a managed policy without `remote`
clients is refused with `403` `managed-policy-remote-clients`. Turning it off is always accepted. **Accept
connections from this Wi-Fi**, under Devices with access, changes it.

Turning it on records the network (default-route interface, subnet and gateway
MAC address) in `config/lan-listener-network.json`, owner-readable only;
turning it off removes the file. `POST /config/lan-listener/network` (**Use
this network**) records the current network. It requires the same local
operator and managed policy checks as turning the listener on. It returns
`409` while the setting is off or when this computer has no usable network.

The authorized config read reports
`lanListenerStatus`: `state` (`disabled`, `listening`, `paused`, `unavailable`
or `not-needed`), `message`, and, while listening, `addresses` and `port`;
`managedPolicy: true` when the policy refuses it. `paused` means this computer
is on a network that was not confirmed; `not-needed` means the API listener
already accepts network connections. The status is an observation, not
configuration. See
[Accept connections from this Wi-Fi](../guides/connections.md#accept-connections-from-this-wi-fi).

### telemetry destinations

Publisher keys include legacy `publisher:<id>` and signed plugin
`publisher:<24 lowercase hex digest>/<registry item id>`. Config loading, the
config route and CLI use the same bounded [publisher ID grammar](usage-telemetry.md#plugin-publishers).

These settings belong to the Station instance. They keep disclosed product
observations separate from operator metrics/traces and from personal usage
accounting. No destination is configured by default.

| field | type | default | description |
|---|---|---|---|
| `telemetryTier` | map of `kontour`/`operator`/`publisher:<id>` to `off`/`lite`/`full` | Lite for Kontour/operator; Off for plugins | Saved choices precede `STATION_TELEMETRY_TIER` and legacy boolean fallbacks. DNT forces Off. Lite stays paused until confirmed, then reports active days after the day of the confirmation. Full requires a separate current disclosure acknowledgement for each publisher. Updating one publisher preserves the other. Standard paired devices may lower tiers; raises require the operator or `access:manage`. Reset preserves choices. |
| `publicTelemetryRegistries` | array of exact registry source keys | empty | Operator classification of public catalogs eligible for plugin telemetry; verified signatures and matching public item identity are also required. |
| `telemetryPublisherPolicy` | map of publisher ID to tier | Built-in Lite / plugin Off ceiling | Operator defaults can lower a publisher to Off; Lite/Full never raise its default. Explicit choices win; distribution manifests will use the same resolver. |
| `telemetryEnabled` | boolean | deprecated | A stored legacy false migrates to both Off; stored true migrates to operator Full with a current receipt, otherwise Lite, and Kontour Lite. A legacy write of false withdraws both publishers; true requests operator Full, still gated by disclosure. Writes follow the same authorization rules, and the legacy key is never persisted beside `telemetryTier`. |
| `productTelemetryEndpoint` | HTTP(S) URL | unset | Operator product POST address; Station appends no path. A saved address precedes the environment address and does not inherit its key. |
| `productTelemetryKeyRef` | SecretBinding ID | unset | Instance-owned reference with an exact product grant for the selected destination. Missing, revoked or ungranted references fail without environment fallback. |
| `otelTelemetryEndpoint` | HTTP(S) URL | unset | OTLP HTTP base address, preceding the environment collector. Saving fences the previous process's exports; restart activates the new collector. |
| `otelTelemetryKeyRef` | SecretBinding ID | unset | Instance-owned reference with an exact OTel grant for the collector. Saving requires restart activation and never borrows a product key. |

A [managed policy](../guides/managed-policy.md#capability-switches) with
`limits.telemetry: false` forces every publisher Off and disables OTel export,
ahead of saved choices, environment and DNT. `DO_NOT_TRACK` except empty/`0`
forces every product publisher Off, including saved
choices. Legacy `STATION_PRODUCT_TELEMETRY_ENABLED` and `STATION_TELEMETRY_ENABLED`
remain fallbacks (`false` means Off). Distribution/operator policy inputs only
lower defaults; user choice wins otherwise. `STATION_AUTHOR_TELEMETRY_ENDPOINT`
is a build-time server-banner constant, empty in source, never a runtime enabling
variable. It is exposed in resolved telemetry configuration independently of the
operator address. An empty build value leaves the sender inactive. An author
address under `/v1/lite/` limits Kontour to the daily report, once chosen, and
fixed-choice feedback. See the [program decision](../decisions/telemetry-tiers.md).

URLs cannot contain embedded credentials, a query or a fragment. Destination
and key-reference writes through the live route require the operator or an
authenticated caller with `access:manage`; agents are refused. A key reference
contains an identifier, never secret bytes. Create and grant it through
Integrations → Advanced: Secret bindings; selecting or saving it does not
grant authority implicitly. Invalid destination writes fail before persistence.

Changing the product destination or reference withdraws observations queued
for the previous destination and fences its requests and probes. The mounted
configuration writer applies telemetry changes after validated persistence, before
unrelated Agent activation; a later activation failure does not undo that
withdrawal. Product telemetry constructed later during startup uses the current
saved configuration rather than the earlier Agent configuration snapshot.
Delivery status describes only the current process; a connection probe is not
delivery acceptance. See [Usage telemetry](usage-telemetry.md#delivery-status-and-connection-checks)
for consent, alias precedence, grant revocation and collector header limits.

### templateVariables

Each entry defines a `{{key}}` replacement where Station calls its
[prompt substitution function](../../src-server/runtime/agents/runtime-template-variables.ts).
These are literal replacements, not a template language. Custom entries override
same-named built-ins. External engines do not automatically run this function.
In Station Agent chats backed by VoltAgent, live dates, times and user values
travel with the current user turn. Static values are resolved when the Agent
is built and remain in its system instructions.

| field | type | description |
|---|---|---|
| `key` | string | Variable name used as `{{key}}` in prompts |
| `type` | `"static"` \| `"date"` \| `"time"` \| `"datetime"` \| `"custom"` | How the value is resolved |
| `value` | string | The value (required for `static` and `custom`) |
| `format` | string | JSON-encoded `Intl.DateTimeFormatOptions` for date/time types. For example, `"{\"year\":\"numeric\",\"month\":\"2-digit\",\"day\":\"2-digit\"}"`. Writes, file loads, and prompt expansion reject malformed JSON, non-object values, unknown option names, and invalid types or values for the chosen date/time format. Explicit options use `en-US`. Omitted or empty formats preserve the host locale and time zone. A pattern such as `YYYY-MM-DD` is not accepted. Use the built-in `{{iso_date}}` for an ISO date. |

### Ollama-first example (local, no credentials)

Sets defaults for Station's engine. First add an Ollama provider and
use its actual ID below; detection alone does not create or enable it. The model
must already be available there. No region or AWS credentials are needed. See
the [Connections Guide](../guides/connections.md) and
[startup owner](../../src-server/runtime/bootstrap/runtime-startup.ts).

```json
{
  "defaultLLMProvider": "ollama",
  "defaultModel": "llama3.1",
  "invokeModel": "llama3.1",
  "structureModel": "llama3.1"
}
```

### Bedrock example

Replace these illustrative model IDs with models available through your Bedrock
connection and account. They do not assert current provider availability.

```json
{
  "region": "us-east-1",
  "defaultLLMProvider": "bedrock-connection-id",
  "defaultModel": "selected-bedrock-model-id",
  "invokeModel": "selected-tool-model-id",
  "structureModel": "selected-structure-model-id",
  "systemPrompt": "You are working in the {{project}} project. Today is {{date}}.",
  "templateVariables": [
    { "key": "project", "type": "static", "value": "my-app" },
    { "key": "date", "type": "date", "format": "{\"year\":\"numeric\",\"month\":\"2-digit\",\"day\":\"2-digit\",\"timeZone\":\"UTC\"}" }
  ],
  "defaultChatFontSize": 14,
  "registryUrl": "https://registry.example.com"
}
```

---

`PUT /config/app` also accepts request-only `telemetryFeedbackReason` with a
`telemetryTier` change. A fixed-enum reason is sent once to each publisher whose
tier actually decreases, before applying its new choice (including Off). DNT
suppresses feedback; feedback failure does not block lowering. This metadata is
not persisted as a setting. See [Usage telemetry](usage-telemetry.md#local-ledger-and-feedback).
It also accepts request-only `telemetryConsent` (the receipts a choice records),
applied with the choice or not at all; see the [API reference](api.md).

Application config changes normally arrive through the native file watcher.
A five-second safety poll always checks the full `app.json` signature, including
ctime, to recover silent armed watchers and mtime-preserving rewrites. Setting
`STATION_CONFIG_WATCH_POLL=1` starts it before watcher readiness; watcher errors
also start it immediately. Poll observations can lag by five seconds plus
event-loop delays; foreground config reads still check the current signature.

## Conversation database retention

Set `STATION_CONVERSATION_RETENTION_DAYS` in the Station server's environment
and restart it to change the inactivity window. The default is **30 days**.
The setting accepts integers from **1 to 3650**. An invalid value prevents
the pass and is reported in the server log. Retention runs only while
the `conversationRetention` setting (**Archive older conversations** in
**Settings → Host options**) is on. It is off by default, offered on
personal Stations, and only the Station operator in person can change it. It replaced the **Conversation database retention** Feature
Preview on December 21, 2026; a home that had the preview on starts with the
setting on.

Station checks once a minute. A pass scans up to 64 candidates and moves at
most 24 conversations, 100,000 rows and 64 MiB of event and content payloads.
A conversation that exceeds 64 MiB or 100,000 rows stays in the hot database. Activity in any execution Session keeps the whole
conversation hot. Open turns,
running children, unresolved requests and approvals, pinned sessions, Task
bindings, and pending or claimed delegation results also keep it hot.
Pinned Session Board widgets also keep the Session hot.

Conversation history and its titles stay in the hot database. Canonical event
and spilled content rows are stored in
`<STATION_HOME>/data/orchestration.sqlite.archive.sqlite`. Keep both databases
together when backing up or moving an inactive Station home. Use a version
that supports the archive when reopening that home. The existing
attachment blob policy still applies to separately stored attachments.

Windowed usage reports and message-search drilldowns read only hot rows.
Archived conversations are missing from both until reopened. Retention copies
`tool.progress` rows unchanged. Draft [#5156](https://github.com/kontourai/station/pull/5156)
would compact superseded `tool.progress` rows from settled calls before
archival. The two changes are compatible and can ship independently.

Compaction runs in an idle window. SQLite can need twice the hot database size
in free space for the one-time conversion to incremental auto-vacuum. Station
defers the conversion if disk space or write access is unavailable, bounds
each worker to five minutes, and runs incremental vacuum and a WAL truncate
checkpoint on later idle passes. The server log records committed moves and compaction failures.

## Idle engine memory recycling

Set `STATION_WORKLOAD_IDLE_RECYCLE_MIB` in the server environment before
starting Station. It defaults to `2048` MiB and accepts whole numbers from
`256` through `65536`. Invalid values use the default. The idle sweep can
park a resumable Session early when its Linux engine scope's working set
exceeds the threshold. On macOS, an attributed engine process's resident
memory is a best-effort estimate. A running turn, child work, or open request
keeps the engine in place. See [workload budgets](../guides/development.md#linux-service-workload-budgets).

## Delegated child start deadline

Set `STATION_DELEGATED_START_DEADLINE_MS` in the Station server's environment
and restart Station to change how long it waits before notifying a delegating
conversation that a child is still queued or connecting. The default is
300,000 milliseconds (5 minutes). The accepted range is 10,000 to 3,600,000
milliseconds, as a whole number. Other values use the default. The deadline
sends a `not_started` notice and leaves the start under its existing lifecycle
and cancellation rules. Remote observations use the parent's Station setting.

## Logging

Station's server logger (`src-server/utils/logger.ts`) writes structured trace/debug/info/warn/error/fatal lines to stdout and, once boot has installed the sink, to a durable NDJSON store under `<STATION_HOME>/logs/server/server-YYYY-MM-DD.ndjson` (one file per UTC day). Retention mirrors the runtime event log: age- and size-bounded, with the active day always protected.

**Upgrade note for Automations.** Previously written server logs may still
contain automation names and engine errors. Upgrading does not rewrite or
redact those files. Review access to retained files and copies at external
collectors. The retention settings below remove older, inactive day files;
the active UTC day is retained even when a lower limit is configured.

The local store batches pending lines for 10 ms, draining earlier at 64 KiB.
The actual batch write is synchronous; this removes the syscall per line but
can still block briefly on slow storage. Day rollover, sink replacement, close,
the fatal handler's `flushSync()`, and process exit drain pending lines.
Failed writes/reopens retain unwritten buffered bytes for a later drain; new
lines are best effort while storage remains unavailable. An abrupt kill can
lose the pending batch. On Windows, desktop quit can use `taskkill`, bypassing
Node's exit drain and losing that pending log batch (normally up to 10 ms).
Event-loop delays can extend its age beyond 10 ms.
Completed writes reach the OS page cache, with no power-loss/fsync guarantee.
Stdout and the local store serialize separate redacted and unredacted records;
they cannot safely share the same serialized bytes.

**Repeated warnings.** The [logger seam](../../src-server/utils/logger.ts) limits
repeated identical warnings ([limiter](../../src-server/utils/log-repeat-limiter.ts)).
Two `warn` records are identical when they come from the same logger name, carry
the same message, and carry the same error identity: the error's name, code and
message, with digit runs folded so a changing pid or port does not count as a new
error. Other context fields are not compared. The first five identical warnings
in a 60-second window are written. Later ones are dropped and counted. When the
window ends, one `warn` line, `Suppressed K repeats of: <message>`, reports the
count. A graceful shutdown writes every summary still pending before it exits,
so a window open at shutdown is not lost. `error` and `fatal` records are never limited, and neither are levels
below `warn`. Suppressed records increment the `station.logs.suppressed_records`
counter, with attributes `component` (the logger name) and `level`. At most 512
identities are tracked at once, and the oldest is summarized and dropped first.

**The stdout log file.** `station start` and the service supervisor send the
server's stdout and stderr to `<home>/logs/<instance>.log`
(`station-<instance>.log` from a plain `station start`), passed to the server as
`STATION_LOG_FILE`. The server checks that file's size at boot and every 30
seconds. Once it reaches the cap, the server copies it to `<file>.1`, shifts
older copies up to the retained count, removes any beyond it, and truncates the
file in place ([source](../../src-server/services/infra/server-stdout-log-file.ts)).
The diagnostics bundle, the failed-start report and smoke diagnostics read the
tail of the current file, which always holds the newest output. They do not read
the numbered copies. The day files above are the searchable history. Output
another process writes to the same descriptor between the copy and the truncate
can be lost. Rotations increment `station.logs.stdout_file.rotations`, with
`outcome` `rotated` or `failed`.

A successful read — a 2xx/304 `GET` or `HEAD` — is logged at `debug`; every other request (any other status, every mutation, and every streaming response) is logged at `info`. Because the level is applied before the durable store is written, at the default `info` those successful reads are not recorded at all rather than filed one level down, and the Developer → Logs level filter cannot recover them: set `STATION_LOG_LEVEL=debug` (or `logLevel` in `app.json`) before reproducing if you need the full access log.

The Tauri desktop shell has a separate log and level (`STATION_DESKTOP_LOG_LEVEL`), documented with its recovery and privacy boundaries in [Recover a desktop start](../user/native-recovery.md#check-the-local-diagnosis). Do not substitute server-log output for evidence of native-window or renderer behavior.

**Stored logs and privacy.** Stdout is redacted; the durable store retains
unredacted messages and context, which can contain paths, tokens, or other
secrets. On POSIX, the store reasserts and verifies directory mode `0700` and
file mode `0600` when opening a day file. Failure leaves the durable sink
unwritable while redacted stdout logging continues. The Windows branch skips
those POSIX checks; this code is not a Windows ACL guarantee.

Diagnostics chooses its rendering from the request's bound owner authority:
[`home-possession` locality](../../src-server/security/runtime-request-security.ts)
or [owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02),
not from a caller-supplied query or the socket address alone. That locality is
minted through local-grant secret possession or a qualifying same-machine
UI-bootstrap exchange. With the `pinnedLocalHost` setting on,
[host enrollment](api.md#enroll-a-local-client) mints it too; its
`browser` and `api-docs` purposes mint only a UI-bootstrap token. After a
home's [cutover](../security/remote-access-threat-model.md#pinned-local-listener-and-host-enrollment-setting-2026-12-21),
`local-grant` credentials and browser sessions minted before it lose that
locality because they no longer authenticate. Pairing codes, access requests, operator credentials,
and remote browser bootstrap do not by themselves earn it. UI-bootstrap keeps
its distinct mint kind and does not gain the consent broker's local-grant
approval authority.

The internal server token starts with home-possession, but the
[station-control authority guard](../../src-server/security/station-control-authority-guard.ts)
withdraws it from ordinary tool requests unless their caller is a bound
operator. A tool's use of a local HTTP hop does not by itself guarantee
unredacted logs. Agent access additionally requires the session-specific grant
described below. The [mint routes](../../src-server/runtime/routes/runtime-routes.ts)
and [diagnostics handler](../../src-server/routes/system/diagnostics.ts) show the
issuance and read boundaries.

Provider checks log transport details in the top-level `diagnostic` field.
Standard output and redacted log queries replace that field with `[REDACTED]`
before printing or matching a search. Local operators with unredacted log
access can still read the stored field. Separately, third-party processes
can write directly to the captured log. Review the bundle before sharing it.

| variable | default | description |
|---|---|---|
| `STATION_LOG_LEVEL` | — | Overrides `app.json`'s `logLevel` for every logger in this process — every `createLogger()` call site resolves it at creation, and a later `app.json` change is pushed to all of them via `setGlobalLogLevel`, not just Station's own root logger. Takes precedence over the configured value, but not over a [managed policy](../guides/managed-policy.md#settings) lock on `logLevel`, which every logger applies instead, including those created before the policy loaded; an invalid value is ignored (falls back to `logLevel`/`"info"`) with a single startup warning. `"fatal"` is not a valid value here — fatal is emit-only, never a configurable filter floor. |
| `STATION_SERVER_LOG_RETENTION_DAYS` | `30` | Days of server log files retained on disk (the active day is always kept regardless of age). |
| `STATION_SERVER_LOG_MAX_BYTES` | `268435456` (256 MiB) | Maximum total bytes retained across server log files; oldest non-active-day files are removed first once the budget is exceeded. |
| `STATION_LOG_REPEAT_LIMIT` | `5` | Identical warnings written per window before the rest are counted and summarized (see Repeated warnings above). `0` writes every repeat, for diagnosing a noisy loop. |
| `STATION_LOG_REPEAT_WINDOW_SECONDS` | `60` | Length of the repeated-warning window, in seconds. |
| `STATION_LOG_FILE_MAX_BYTES` | `67108864` (64 MiB) | Size at which the server rotates its stdout log file (`STATION_LOG_FILE`). |
| `STATION_LOG_FILE_GENERATIONS` | `3` | Rotated copies of the stdout log file kept (`<file>.1` is newest; at most 20). `0` truncates without keeping a copy. |

## Chat attachments

An attachment's bytes are never stored inside the event log. `turn.started`
records the attachment's name, type and size and a content-addressed reference;
the bytes themselves live under `<STATION_HOME>/attachments/<aa>/<sha256>`,
addressed by the SHA-256 of their decoded content, so the same image pasted
into many turns is stored once (station#3374).

A file stays as long as its conversation. Deleting a conversation deletes its
attachments' bytes, not merely its access to them: the binding is dropped, and
any blob no other conversation and no message waiting to be sent still names is
removed immediately. A blob still shared with another conversation survives:
content addressing means those are the same bytes, and the other conversation
still shows them.

A file that an agent delivers (`declare_output`, or `declare_file` on another
engine, up to 5 MB) is kept here too and follows the same rules, so it stays readable when the folder it was in is gone.
Without room for it, the delivery succeeds all the same and the file stays only
in its folder.

Once a day Station removes the blobs nothing names and nobody stored or read for
a week: the file of a queued message that was taken back, one stored just before
Station stopped, or one that could not be removed with its conversation.

Station removes no other file by itself. New files are refused while the disk
would have less than 2 GB free afterwards, or less than 5% on a disk under
40 GB: a send answers `attachment_disk_low`, and a tool's image is left out of
its result with a note. A disk Station can't read refuses nothing.

For a Station that must stay small, the two variables below set a limit. The
number of days also removes files from conversations that still exist. The
transcript then still shows the attachment as a chip carrying its name and type,
without a preview, and the chat dock refuses to re-send that turn rather than
re-sending it without the image. The size removes nothing: once it is reached,
new files are refused (`attachment_limit_reached`) until it is raised or
conversations are deleted. A value that is not a positive number sets no limit.

The transcript's own reads are byte-budgeted and hand on the reference rather
than the bytes, so the browser fetches previews from
`GET /api/attachments/:ref` (station#3385) — an authenticated, same-origin
route that serves inert `application/octet-stream` and 404s once a blob is
reclaimed. The sending browser's own chips skip that fetch for the turn it just
sent: when `turn.started` records the reference, the client drops its inline
copy and caches the bytes it sent under that reference instead.

| variable | default | description |
|---|---|---|
| `STATION_ATTACHMENT_RETENTION_DAYS` | none | Days an attachment blob is kept after it was last referenced: written, re-attached to another turn, or served to a transcript. A successful blob read refreshes its filesystem timestamp; merely leaving a conversation open does not. While this is set, a file that an agent delivered keeps the agent's separate copy of the Project, as its copy with the chat won't last. |
| `STATION_ATTACHMENT_MAX_BYTES` | none | Total bytes of attachment blobs from which on new files are refused. Task rooms are counted separately. |

One conversation takes at most 64 MiB of attachments, encoded
(`CHAT_ATTACHMENT_MAX_SESSION_ENCODED_BYTES` in
`packages/contracts/src/chat-attachment.ts`); a turn that would exceed that is
refused before it is dispatched. There is no fixed total for all of them.

Task room uploads use a separate store under
`<STATION_HOME>/task-room-attachments`. A file there stays with its Task. When
admitting an upload, Station removes only blobs that a complete binding scan
shows are unbound: those a week old, and all of them when the store is over
`STATION_ATTACHMENT_MAX_BYTES`, if that is set. An unknown binding skips the
removal. With that limit set, a batch that would add unique bytes beyond it
returns 409; a batch that adds no new bytes still fits. An almost full disk
refuses a batch the same way. The number of days does not apply to this store. Project channel uploads use another store under
`<STATION_HOME>/project-room-attachments` that neither variable
applies to: it never evicts by age or size, refuses new files on an almost full
disk like the others, deletes only bytes no file names,
and stops deleting and pauses new uploads while any file record or store
directory cannot be read (a linked store directory counts) or an old
`repair/` directory holds anything, re-checked on every upload; a failed
write is refused as unavailable too (see
[Project room files](api.md#reactions-edits-deletes-and-files) for the
supported repair, which is done with Station stopped). Task downloads use the scoped room attachment route;
conversation-deletion cleanup described above applies to chat attachments, not
this separate Task store. See [Task images and files](../design/task-room-agent-requests.md#images-and-files)
for per-message limits and Task incarnation binding.

### Reading Station's own logs (station#1896)

The write side above has a matching self-read path — Station can answer "what did you just log" without an operator tailing a file by hand.

- **`GET /api/diagnostics/logs`** — query params `level` (minimum severity floor, `trace`..`fatal`; invalid values 400 naming the accepted list), `since`/`until` (inclusive bounds; send ISO 8601 timestamps, although the current route accepts any string `Date.parse` can parse and returns 400 only when parsing fails), `q` (case-insensitive substring matched against the rendering **the caller will actually receive**, never the other one — a remote caller can only search what a remote caller could see; `q=[REDACTED]` matches any redacted-path entry that had a field redacted), `limit` (default 200, hard cap 1000, clamped rather than rejected). Scans the daily files newest-first, reading each one backward in bounded chunks (never a whole-file load), and returns the **last N matches found in its bounded backward scan, ordered by parsed timestamp** (it does not scan the entire history to prove the globally newest timestamps), stopping early once `limit` is satisfied or a 32 MiB per-query scan budget (`DEFAULT_SERVER_LOG_SCAN_BUDGET_BYTES`) is spent. Response: `{ entries, truncated, scannedFiles, unreadableFiles, oldestScannedDay, skippedMalformedLines, scanBudgetExhausted, notKept? }` (`notKept: 'unprotected'` while Station writes no log because it can't keep the files to your account) — the reader is explicit about what it actually covered: an unopenable day file counts in `unreadableFiles` (and forces `truncated: true`) rather than silently shrinking coverage (a successfully-opened but 0-byte day file yields no lines and is excluded from `scannedFiles`/`oldestScannedDay`; content coverage is unaffected), and `scanBudgetExhausted` names the I/O cap specifically when it's the reason for truncation. Gated at the same pairing-scope tier as `GET /api/diagnostics/bundle` (`src-server/security/pairing-route-scopes.ts`). The pairing-scope gate still applies; agent callers also need the grant below.
- **`GET /api/diagnostics/confinement-preflight`** (#4774) — no parameters. This host's confinement facts before any start, for `station doctor`: `{ engines: [{ engine, mechanism, level, mechanismState, mechanismReason, confinedAuthentication, restrictedNetwork }], decidedAtStart }` (the `ConfinementPreflight` shape in `@kontourai/station-contracts/execution-confinement`). `mechanismState` is the start's own provider check (`available`/`unavailable`, with the provider's reason) or `engine-reported` for Codex's sandbox. `confinedAuthentication` is Claude's start-time credential check over the server's inherited environment, the Claude connection's environment and the app home of its active credential profile (`available` with `source: environment | config-dir`, `unavailable` with `fallback: confined-credential-unavailable`, or `unverified`), each with `appliesTo: starts-without-own-credential-profile`: an Agent with its own credential profile, or a credential-recovery restart, is decided at start. Engines without that check answer `not-applicable`. `restrictedNetwork` (#4769) says whether that mechanism can limit a confined start to Station's egress broker on this host (`available`, or `unavailable` with the reason: Codex's sandbox and bubblewrap never can, and an unavailable mechanism cannot either). `decidedAtStart` lists the fallbacks that depend on the workspace or conversation. Reading it creates no app-home profile and no spawn TMPDIR; the connection settings come from the ordinary app config load, which, like any config read, may write a default `config/app.json` when none exists and may rewrite an existing one when it normalizes it (for example filling missing defaults or removing legacy, internal or retired keys). The answer is states, kinds and fixed setup text, never an environment value or credential content; reason text from a provider or a failed lookup passes through Station's free-text sanitizer, which redacts known credential shapes and replaces URLs and the absolute paths it recognizes. On macOS the first call may run the Seatbelt probe a confined start would also run once per server process (on Linux, the bubblewrap probe): a synchronous spawn, in a throwaway OS temporary directory that it removes, that pauses the server for up to 10 seconds, and whose result, a failure included, is cached for the process and used by later starts. Same pairing-scope tier as `GET /api/diagnostics/bundle`; a host without it answers 404.
- **`read_logs`** MCP tool (station-control) — calls the same HTTP handler. Its caller binding determines redaction; the internal hop alone is insufficient. Its tool schema accepts integer limits 1–1000, while the HTTP route clamps an out-of-range value.
- **Redaction on egress:** without bound owner authority (home-possession or owner-device standing), the reader applies `redactDeep` to secret-named fields and secret-pattern redaction to string leaves, including message and error text. Both filtering and output use this rendering. With bound owner authority, the reader uses the unredacted stored entry. This differs from stdout, where write-time redaction remains in place.

On a personal Station, turn on **Log requests in chat** under
**Settings → Permissions and safety** (`chatServerLogApproval`) to approve a
log query from its active conversation. Only the Owner in person can change
the setting. The approval card shows the severity, time bounds, and maximum
entries. Station checks the operator's authority when the operator answers.
Choose **Allow** for one query or **Allow all read_logs calls for this
session** for subsequent active turns in the same session. The card expires
after one minute. Both choices return redacted results. The session grant is
held in memory and ends when the session stops, resets, or the server
restarts. Turning the setting off ends every session grant and cancels open
cards, and an answer admits a read only while the setting is still on and
unchanged since the card opened, so turning it back on asks again. Station
reads the saved setting at each request and again when the Owner answers.

The setting replaced the `chat-server-log-approval` Feature Preview on
December 18, 2026, by the owner's decision. At its first start after the
upgrade, a Station whose saved preview choice was on turns the setting on;
a saved off or no saved choice leaves it at its default, off. Station marks
the old preview entry in `<home>/config/feature-previews.json` with
`migratedTo`, so clearing the setting later does not bring the old choice back.

Agent log reads are denied by default, including calls made with the internal
token and no verified caller. The standing grant below is separate from
**Log requests in chat**: it keeps working with that setting off and
survives restarts. An operator may grant one verified **bound**
session through `POST /api/agents/unattended-grants` as the owner in person (the
operator credential, a home-possession credential or a device with owner-device
standing) and `access:manage`. Use `toolName: "station-control:read_logs"` and a
`principalKey` that is the JSON string for
`{"kind":"diagnostics-session","sessionId":"<session-id>"}`. Revoke the
same pair through `POST /api/agents/unattended-grants/revoke`. This grant can
expose unrelated conversation content; it is not a conversation-scoped read.
An agent cannot grant itself access, and caller-less, delegated-custody and
bearer-exposed calls remain denied even if a session has a grant. A failed or
revoked grant lookup denies the read.

### Preparing an in-app troubleshooting run (#4470)

- **`POST /api/diagnostics/troubleshoot/prepare`** — body
  `{ surface?: 'desktop'|'web'|'mobile'|'unknown', seed?: { route?, errorSummary?, conversationId?, turnId? } }`
  (strict, at most 16 KiB). Writes an owner-only run under
  this Station's home, `<home>/cache/triage/<uuid>`, and returns the run id, the Station
  Assistant id, a bounded ambient seed, an opening message and display facts.
  The `/api/diagnostics` POST tier (`orchestration:operate`) applies; every
  agent caller is refused with 403. A seed route over 512 characters, an
  error summary over 2,000 characters, a conversation id over 256 characters
  or a turn id over 200 characters is refused with 400, as is an id with
  whitespace or a control character. The response carries a closed `code`
  (`route-too-long`, `route-not-in-app`, `error-summary-too-long`,
  `conversation-id-too-long`, `conversation-id-invalid`, `turn-id-too-long`,
  `turn-id-invalid`) and every limit. Advertised by the
  `troubleshootPrepare` capability flag. Types:
  `@kontourai/station-contracts/troubleshoot`. See
  [troubleshoot with an agent](../design/troubleshoot-in-app.md).

### Correlating `read_logs` output with monitoring events (station#1897)

The [correlation helper](../../src-server/utils/logger-correlation.ts) reuses
monitoring key names from [`K`](../../src-shared/monitoring-keys.ts). The call
sites below bind them with `logger.child()`. Search `read_logs` or
`GET /api/diagnostics/logs` with `q=<id>` to find matching rendered lines within
the reader's limits, then use the same conversation ID in monitoring. This is a
substring search, not a structured join or a complete transcript.

Remote log redaction can replace a secret-shaped binding value, while the
monitoring path does not use that same log-redaction pass. Such a value cannot
be joined reliably from the remote log output; owner reads (home-possession or
owner-device standing) retain it.

| Correlation key | Log binding field | Monitoring event field | Bound at |
|---|---|---|---|
| Conversation/session id | `gen_ai.conversation.id` | `gen_ai.conversation.id` | Orchestration session start/reattach (`OrchestrationService.dispatchWithReceipt`); `POST /api/orchestration/chat` |
| Agent slug | `station.agent.slug` | `station.agent.slug` | Same call sites, when the agent is known at bind time |
| Station user id | `station.user.id` | `station.user.id` | `POST /api/orchestration/chat` |

[Scheduler attempts](../../src-server/services/scheduling/builtin-scheduler.ts)
bind `station.scheduler.job_run_id`, an opaque job id and target kind for
all jobs. Job names and engine errors remain in admitted run records. These are scheduler-local keys: a run ID is not a conversation ID. The
[execution owner](../../src-server/services/scheduling/builtin-scheduler-execution.ts)
invokes the scheduled-turn adapter after durable admission; a job with a
`target` uses the conversation runner instead, whose turn carries the key
`scheduler:<runId>`. Orbit routines use
`standing-agent:<agentId>:scheduler:<runId>`. Monitor actions have their own
Task dispatch path. Use the job's receipts to follow an attempt into its session.

---

## Notification retention

The notification feed (`<STATION_HOME>/notifications.json`) keeps a record
while it is pending or delivered, however old. A settled record (expired,
actioned or dismissed) is removed once its settle time is older than the
retention window. The settle time is the record's last change, so a producer
that keeps updating a settled record by its dedupe tag keeps it. Removal
happens inside the notification service's own locked write: every change to
the feed first drops what is due, and startup does the same for a home that
went quiet. Open inbox and history views are told to refetch. The principal
feed (`principal-notifications.json`) is separate and keeps its own 100-record
cap per person.

A removed record that held a dedupe tag leaves a tombstone (tag, id, source,
status, settle time) in `<STATION_HOME>/notification-tombstones.json`. A
producer that schedules that tag again gets the settled record's id and status
back, and nothing is created, delivered or pushed. A tombstone is kept for one
window after the removal or after the last schedule that hit it, so a tag is
forgotten only once its producer has been silent for a whole window. A record
someone clears by hand leaves no tombstone, as before.
([source](../../src-server/services/notifications/notification-service.ts))

| variable | default | description |
|---|---|---|
| `STATION_NOTIFICATION_RETENTION_DAYS` | `30` | Days a settled notification record is kept after it settled, and a dedupe tombstone after its last use. A value that is not a positive integer falls back to the default. |

## agent.json

**Location:** `<STATION_HOME>/agents/<slug>/agent.json`

Defines a single agent. The directory name is the agent's slug.

### top-level fields

| field | type | required | description |
|---|---|---|---|
| `name` | string | yes | Display name shown in the UI |
| `prompt` | string | yes | Agent instructions. Supports `{{key}}` template variables; delivered through the engine’s system channel where supported, or with the first message on first-turn engines such as Codex. |
| `description` | string | no | Short description shown in agent pickers |
| `icon` | string | no | Icon identifier for the UI |
| `model` | string | no | Legacy model selection fallback. `execution.modelId` and the selected provider determine current routing; the ID is not necessarily a Bedrock model. |
| `region` | string | no | AWS region override for this agent |
| `maxSteps` | integer or null | no | VoltAgent model steps per turn, including a turn with a model override. Valid values are 1–100. Null or absent uses 200 for custom Agents. The built-in Assistant uses the framework default. Strands and external engines use their own limits. |
| `tools` | object | no | Tool and MCP server configuration |
| `guardrails` | object | no | Model inference constraints |
| `commands` | object | no | Slash commands available in this agent's chat |
| `ui` | object | no | UI configuration including quick prompts |
| `skills` | string[] | no | Skill names. An empty list disables Station delivery. See [Skill assignment](../guides/agent-configuration.md#skill-assignment) for older records. |
| `skillBindings` | object | no | Selection mode and saved source identities keyed by skill name |
| `execution` | object | no | Runtime, provider, and optional model dispatch policy |
| `execution.sharedTurns` | object | no | Saved declaration for shared Tasks. Version `station.agent-shared-turns/v1`, mode `model-only`, and `allowedModelIds` with 1–160 distinct IDs of up to 512 characters each. Shared Task agents additionally require an eligible Project Agent, an approved browser and an exact installed local Ollama model. See [Inspect shared Task models](../guides/agent-configuration.md#inspect-shared-task-models). |
| `project` | string | no | Owning Project slug; absent means global scope. The Project must exist when the value is introduced. |
| `audience` | object | no | Who besides the operator may list, read and use the Agent (`station.agent-audience/v1`). Absent means operator only. See [audience](#audience). |
| `delegation` | object | no | Limits on the tasks this Agent delegates (`delegate_task`, `send_message`). See [delegation](#delegation). |

### audience

`audience` takes one of three versioned shapes. Absent and `operator` mean the
same thing: only the operator's own requests see the Agent. Agents saved before
this field existed need no rewrite.

```json
{ "version": "station.agent-audience/v1", "kind": "operator" }
```

To admit members with permission to discuss the Project, use the following value.

```json
{ "version": "station.agent-audience/v1", "kind": "project-permission", "permission": "discuss" }
```

To admit members by Project role, use the following value.

```json
{ "version": "station.agent-audience/v1", "kind": "project-roles", "roles": ["viewer", "contributor"] }
```

`permission` is a Project member action (`view`, `discuss`, `edit`, `execute`,
`approve`, `manage-members`, `manage-extensions`, `manage-compute`). `roles` is
a non-empty, duplicate-free list of `viewer`, `contributor`, `admin` and `owner`.
A member audience requires `project`, because membership belongs to one Project.
An invalid value is refused on save and load with the reason, for example
`/audience: audience.permission must be one of: ...`. The
[validator](../../src-server/domain/validator.ts) runs
[`agentAudienceRefusal`](../../src-server/services/agents/agent-audience.ts)
ahead of the [schema](../../schemas/agent.schema.json). A save cannot clear the
field with `null`; set `kind` to `operator` instead.

Admission is decided per request against the caller's current, active
membership in the owning Project; see
[Agent audience](../design/project-membership.md#agent-audience) for what a
member may do with an admitted Agent today.

### execution / model dispatch

An agent normally invokes its selected provider directly. To opt one
agent into ordered failover and explicit attempt/cost budgets, configure a
dispatch policy under `execution.modelOptions`. The selected `modelConnectionId`
is the first local candidate; the `candidates` array contains local fallbacks.
Omit `agentConnectionId` for Station's engine. A present value names an actual
external engine connection; `managed` is not a special selector for this example.

```json
{
  "execution": {
    "modelConnectionId": "primary-model",
    "modelId": "model-a",
    "modelOptions": {
      "dispatch": {
        "enabled": true,
        "candidates": [
          {
            "modelConnectionId": "fallback-model",
            "modelId": "model-b",
            "estimatedUsdPer1kTokens": 0.004
          }
        ],
        "budget": {
          "maxAttempts": 2,
          "maxElapsedMs": 30000,
          "maxTotalTokens": 20000,
          "maxCostUsd": 0.25
        },
        "policy": { "retryRuntimeFailures": true }
      }
    }
  }
}
```

When omitted or disabled, direct model behavior is unchanged. Both supported
agent frameworks use the same dispatch wrapper. This config does not route
external engines through that wrapper. Terminal receipts are appended to
`<STATION_HOME>/monitoring/model-dispatch-receipts.ndjson`; they contain digests,
opaque candidate identifiers, outcome, timing, token, and estimated-cost data,
but not prompts, credentials, endpoints, connection IDs, or model configuration.

#### `policy.minimumEvidence` and `policy.requiredCapabilities`

```json
{
  "policy": {
    "minimumEvidence": "confirmed",
    "requiredCapabilities": ["abort", "usage"],
    "retryRuntimeFailures": true
  }
}
```

| field | type | description |
|---|---|---|
| `minimumEvidence` | `"unavailable"` \| `"declared"` \| `"confirmed"` | Excludes any candidate graded below this level. Default `"unavailable"` (no evidence-level floor; other admission rules still apply). |
| `requiredCapabilities` | string[] | Excludes any candidate missing one of these capability strings. Default `[]` (no requirement). |

Each candidate's evidence level comes from its provider's
live readiness state (`discovered` → `prerequisite-ready` → `catalog-ready` →
`smoke-passed`, the same ladder shown in Customize → Providers), mapped onto
Dispatch's three-level scale:

| Connection evidence | Dispatch level | Meaning |
|---|---|---|
| `discovered` | `unavailable` | Connection is known; nothing about it has been checked |
| `prerequisite-ready`, `catalog-ready` | `declared` | Setup is satisfied or a catalog lists the model, but no chat turn has run |
| `smoke-passed` | `confirmed` | A bounded one-turn smoke actually completed |

A candidate with no live evidence available for this call path (connection
unknown, or evidence temporarily unresolvable) grades `unavailable` with no
capabilities — it never falls back to a claimed level. If the underlying
readiness evidence is stale, the grading is downgraded a rank as a defensive
floor; in practice this rarely fires, because the readiness producer itself
(`connection-readiness-evidence.ts`) already reverts a connection's *level*
upstream once its evidence goes stale — a smoke result that has aged out
stops being reported as `smoke-passed` at the source, rather than arriving
here as a stale `smoke-passed`. `requiredCapabilities` is judged against the
same live grading: `abort`/`usage` are present once a candidate has any live
evidence at all. `"structured-tools"` (station#1430) is present once a
candidate additionally has any live evidence AND its bound model's own
provider catalog genuinely reported tool-calling support — the same
`toolSurface` shown in the Providers item's model inventory, resolved
fresh every TTL window through the same deterministic, compute-on-demand
inventory accessor as the rest of this grading (never a cache that depends
on whether the Providers item happened to be open). It is satisfiable
today, but only for a connection whose provider adapter actually reports
this: as of station#1430, that is Ollama (`/api/show`'s `capabilities`
array) — Bedrock, OpenAI-compatible, Anthropic, and Google all leave it
`undefined` because none of their model-listing APIs expose a real
capability signal (see each adapter's own comment in
`src-server/providers/llm/` for what was checked). Set
`requiredCapabilities: ["structured-tools"]` only for an agent whose bound
provider can actually earn it; every other connection excludes with
a named reason rather than silently failing.

**Evidence is graded lazily, behind a 60-second TTL, not baked in at agent
(re)build (station#1431).** Dispatch candidates are still assembled when the
agent instance itself is built, but each candidate's evidence grade is
resolved per Dispatch invocation rather than fixed for the model's lifetime:
within a 60-second window a call reuses the last grade (still one batched
connection-readiness lookup, covering every candidate connection, not one
per candidate); once the window elapses, the next call re-resolves live
evidence the same batched way. So: running an explicit smoke on a connection
(Customize → Providers, or the smoke API) and then waiting up to 60 seconds is now
enough — no rebuild required — for an agent's `minimumEvidence: "confirmed"`
policy to start admitting that candidate. A connection or agent configuration
save still triggers a full agent rebuild as before (saving a connection
commits a launchability revision that the runtime reconciles agents
against); a newly built dispatch model has a fresh evidence cache. A
throwing or temporarily-unavailable evidence source degrades every candidate
to `unavailable` for that call. A policy requiring stronger evidence can then exclude all candidates and prevent inference. The lookup failure is
not cached — the next call retries rather than pinning the failure for a
full TTL window.

### tools

Controls integration selection and Station-engine approval. Provider delivery and
external-engine approval are separate; see the [Agent guide](../guides/agent-configuration.md).

| field | type | description |
|---|---|---|
| `mcpServers` | string[] | IDs of MCP server integrations to connect (defined in `<STATION_HOME>/integrations/<id>/integration.json`) |
| `mcpServerInstances` | object | Station-managed map from an integration ID to the reviewed installation instance. Ordinary Agent updates preserve these bindings. A replacement needs a new review. |
| `mcpMode` | `add` / `replace` | Preserve harness MCP integrations or replace their configured list. Omission retains legacy engine behavior. Harness built-in tools remain. |
| `mcpLoading` | `on-demand` / `always` | Claude native tool-search setting; omission preserves the harness default. |
| `available` | string[] | Loaded-tool filter. Omitted or `["*"]` includes all loaded tools; `[]` includes none. The VoltAgent loader matches runtime/original MCP names through its mapping; Strands matches runtime/mapped original names and trailing-`*` prefixes. |
| `autoApprove` | string[] | Tool-name grants that skip interactive confirmation after stale-generation, delegation, and config-protection checks, after the untrusted-content path check on instruction-file and git-hook locations (a best-effort early check that does not contain git hook execution, [#4860](https://github.com/kontourai/station/issues/4860)), and on the Station engine after the untrusted-content permission ([connections](../guides/connections.md#tools-after-untrusted-content)). The Station-engine hook matches runtime names and exact loader-qualified `mcp/<server>/<action>` keys; external-engine approval is separate. A grant covers plain calls only, never an escalation or a plan exit, even for `*` (see [what autoApprove never covers](../guides/agent-configuration.md#what-autoapprove-never-covers)) |
| `askBeforeUse` | string[] | Tool-name patterns requiring approval on Station and Claude. Source-qualified exact choices override wildcard defaults; Ask wins equally specific conflicts. Legacy flattened Always grants cannot override a source-qualified Ask default. Session grants, guardian allows and unattended grants cannot bypass an effective Ask. Earlier refusals still apply. Other engines refuse startup when this list is nonempty. |
| `unattendedAutoApprove` | string[] | Explicit opt-in: tools that may run with nobody to confirm (scheduled jobs, `/invoke`, CLI, delegated children whose delegating Agent sets [`delegation.denyApprovals`](#delegation)) on Station's engine. Same patterns as `autoApprove`. Earlier policy checks and existing grants run first. For calls reaching this opt-in, an enabled guardian in enforce mode blocks deny/defer (including error fallback); review mode does not block the opt-in. See [Unattended runs](../guides/agent-configuration.md#unattended-runs) |

Project source permissions are stored separately in
`<STATION_HOME>/security/tool-library.json`, keyed by exact local Project ID.
The file also holds source sharing, durable acquisition requests, and ownership
bindings for agents created through Project administration. Default policy is
`all`; `selected` is a source ceiling checked during authoring and runtime tool
delivery. Agent selection and Project defaults cannot broaden that ceiling.
Project-authored agents use `tools.mcpMode: "replace"`, disable browser tools,
and start with `execution.approvalMode: "ask"`. Their API accepts no arbitrary
command, filesystem or engine configuration.

### guardrails

Inputs to Station's framework adapters. This is not a guarantee that every
provider or external engine supports the same controls. The
[model factory](../../src-server/runtime/frameworks/framework-model-factory.ts)
and [VoltAgent adapter](../../src-server/runtime/frameworks/voltagent-adapter.ts)
show where token and sampling values are passed.

| field | type | description |
|---|---|---|
| `maxTokens` | number | Maximum output tokens per model call. Without a cap, the model’s own limit applies. |
| `temperature` | number | Sampling temperature; file schema accepts 0–2, while a provider may impose narrower limits. |
| `topP` | number | Nucleus sampling probability. On VoltAgent it is ignored, with a warning, when `temperature` is also set: several providers reject both together, so `temperature` wins. Strands passes both through. |
| `stopSequences` | string[] | Not currently applied. Typed and accepted, but no engine reads it today — do not rely on it to constrain output. |

### delegation

Limits on the tasks this Agent delegates. Each field only restricts them, and
a delegated task's own delegated tasks keep the limits (the one derivation is
[`createChildDelegationContext`](../../src-server/runtime/agents/delegation.ts)).
The Agent editor's **Delegated tasks can ask for approval** toggle sets
`denyApprovals`. A value outside the shapes below is refused on save.

| field | type | description |
|---|---|---|
| `denyApprovals` | boolean | `true`: delegated tasks never ask a person. A tool call that would need approval is denied instead, as each engine delivers it ([tool-policy delivery](../conformance/tool-policy-delivery.md)); on Station's engine `tools.unattendedAutoApprove` still applies. Absent or `false` (the default): their approval requests reach the Inbox and the task's Session, as the delegating chat's do. |
| `maxDepth` | integer 1–2 | Levels of delegation allowed below this Agent's sessions. Default 2. `1` means its delegated tasks cannot delegate again. |
| `blockedTools` | string[] | Tool patterns refused to delegated tasks, added to the built-in denials. At most 128. |

`allowedTools` is part of the delegation context but not yet storable on an
Agent.

### Retired Agent fields

Remove `streaming` and `ui.quickPrompts` from new Agent definitions. The current
authoring schema rejects both fields. Existing Agents load with those fields
omitted while their source files stay intact. An ordinary save writes the
current shape. Station also omits the fields when importing or exporting
Agent guidance. `ui.component` and `ui.workflowShortcuts` remain supported.

### complete example

This is a file-shape example. Replace connection, model, integration, and tool
IDs with configured values.

```json
{
  "name": "Code Reviewer",
  "description": "Reviews code for correctness, style, and security issues",
  "execution": {
    "modelConnectionId": "review-model-connection",
    "modelId": "selected-review-model"
  },
  "prompt": "You are an expert code reviewer working on {{project}}. Review code for correctness, security, and adherence to best practices. Be concise and actionable.",
  "maxSteps": 20,
  "tools": {
    "mcpServers": ["filesystem", "github"],
    "available": ["read_file", "list_directory", "create_pull_request", "get_pull_request"],
    "autoApprove": ["read_file", "list_directory"]
  },
  "guardrails": {
    "maxTokens": 8192,
    "temperature": 0.3
  }
}
```

## Follow the implementation

| Topic | Owners and callers |
| --- | --- |
| App settings and migrations | [Settings registry](../../packages/contracts/src/settings-registry.ts), [file loader](../../src-server/domain/config-loader-app.ts), [config routes](../../src-server/routes/system/config.ts) |
| Agent files and prompts | [Agent schema](../../schemas/agent.schema.json), [validator](../../src-server/domain/validator.ts), [Agent loader](../../src-server/domain/config-loader-agents.ts), [instruction builder](../../src-server/runtime/agents/runtime-agent-builder.ts) |
| Model selection and dispatch | [Provider resolution](../../src-server/runtime/plugins/runtime-provider-resolution.ts), [dispatch policy](../../src-server/runtime/conversation/dispatch-model-policy.ts), [framework model factory](../../src-server/runtime/frameworks/framework-model-factory.ts) |
| Tool loading and approval | [VoltAgent MCP loader](../../src-server/runtime/mcp/mcp-manager.ts), [Strands loader](../../src-server/runtime/frameworks/strands-tool-loader.ts), [pre-tool policy](../../src-server/runtime/agents/pre-tool-policy.ts) |
| Logs | [Logger](../../src-server/utils/logger.ts), [store](../../src-server/services/infra/server-log-store.ts), [reader](../../src-server/services/infra/server-log-reader.ts), [diagnostics route](../../src-server/routes/system/diagnostics.ts) |
| Attachments | [Blob store](../../src-server/services/orchestration/attachment-blob-store.ts), [event store and bindings](../../src-server/services/orchestration/event-store.ts), [authorized read route](../../src-server/routes/orchestration/attachments.ts) |
| Personal conversation roots | [Bootstrap predicate and creation](../../src-server/knowledge-store/conversation-root-bootstrap.ts), [runtime caller](../../src-server/runtime/bootstrap/station-runtime.ts) |


## Isolated repair profiles and retained runs

On Windows, the config response includes `isolatedGitHubRepairsUnavailable`
with the host’s explanation. An operator request to turn repairs on returns
`409` without applying any part of that update. A save can repeat a previously
enabled value or turn it off. A client cannot replace the host’s explanation.

On personal Stations, isolated GitHub repairs store metadata in private
`<STATION_HOME>/security/repair-profiles.json` and run records/evidence under
`<STATION_HOME>/automation/repairs/`. The API redacts profile metadata.
Profile files hold parsed Datum references,
never materialized provider/App secrets. Execution and publisher profiles have
separate revisions and start disabled; source/rule enablement has its own
configuration fingerprint. Use the [operator API](api.md#isolated-github-repair-preview)
instead of editing custody or grant records by hand.

Unarchived and archived run ceilings are sixteen and 128 respectively. An
indeterminate run remains unknown after explicit admission release; consumed
grants and its episode replay fence stay retained. Both paths fall under the
existing home-store registry's `security`/`automation` state roots. Mutable source
workspaces are separate owned temporary directories and are removed only after
verified worker stop. See [setup and recovery](../guides/agent-efficiency.md#run-an-isolated-github-repair)
for costs, budgets, cancellation and export/retention boundaries.
