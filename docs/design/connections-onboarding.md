# Design: Connections onboarding & capability passthrough

> **Reading status: current onboarding direction with dated engine-delivery audits.**
> [Provider catalog](../../src-ui/src/views/provider-settings/providerCatalog.tsx),
> [app-home profiles](../../src-server/providers/app-home/app-home-profiles.ts),
> and [credential-profile registry](../../src-server/providers/app-home/credential-profile-registry.ts)
> own the named setup mechanisms. Historical CLI probes and security-review
> dispositions below are not fresh qualifications of installed providers,
> imported credentials, or every filesystem race. Use the
> [Connections guide](../guides/connections.md) for the current user journey.

> Status: **direction recorded; onboarding slices shipping**. This doc captures the owner-set
> direction (2026-07-25/26 working sessions) for how the Connections surface onboards users,
> which connection types may be auto-surfaced by detection, how provider add-flows get their
> shapes, and the capability-passthrough path (MCP tools, skills) for External agents. It is the
> contract for follow-up slices; revise it — not just the code — when direction changes.
>
> Connections is no longer a destination (first-release slice 1.2): **Engines, Providers,
> Tools and Knowledge** are items on the Customize page, owned by `connection-sections.ts`,
> and old `/connections` addresses open the matching item. Devices with access,
> people and other Stations moved to the Station page (`/station`); Computers is no
> longer listed, and `/connections/computers` still opens for the relay invites that name it. Resting states (such as a
> saved, untested model connection or an engine the managed policy refuses) do not mark an
> item. The earlier unified Providers overview and its delivery tables
> below are historical interface direction. Model setup uses the Models detail pane;
> engine setup has its own Add engine flow. Legacy URLs redirect to the corresponding
> section. Provider presets and explicit configuration remain shared design rules.

## Connection status placement

The Station control owns connection repair and pairing state. **Station details**
(opened from a Station notice, the workspace's Review Station action or the phone
connection control; the Station menu no longer lists it) keeps these facts and
local-service recovery readable when the Station is offline;
work-blocking restrictions also appear in the workspace. Routine reconnects use
the connection indicator, which says **Offline** on every page; no toast
repeats it. After three failed checks, a toast adds only what the indicator does
not say: that the Station limits sign-in checks, or that a paused
reconnect needs attention. It leaves as soon as the Station answers, and the
notice that the connection is restored waits for any active event stream to
catch up. If the stream is terminally closed, no recovery is claimed. Decisions shown in Station details take
over an existing loss notice and do not also raise a toast. Setup-return guidance is inline on the current page,
and short action outcomes use toasts. No global banner stack is mounted.

A fresh phone without a real saved Station instead shows the welcome before
the protected workspace mounts: the phone Camera app steps for the computer's
QR code first, then an inline pairing-code card, then Station's own scanner,
nearby Stations and the sample (#6048). Its connection manager and pending
pairing owner retain their stable recovery lifetime. Once a saved Station exists,
including an offline one, the normal Station control and details own recovery.
Selected-Station changes fence live toast callbacks through the scoped provider;
this does not clear or replay an uncertain one-time pairing exchange.

## Intent-first work entry

Home accepts the task before configuration choices. A submitted request uses the
canonical ready default, can materialize an already-ready engine, and can connect
an installed, unconnected app through the existing owning APIs. Detection alone
is not success: warned preparation does not launch the request, explicitly
disabled apps are excluded, and the catalog is refreshed before dispatch.
Credentials, account permissions, and a necessary target remain real user
decisions. The full picker and configuration editors are optional customization.

Usage numbers are a separate decision, asked once by a card under the Home composer
that never blocks starting work (`first-run-01` change 6). It does not lead
into engine or personalization questions. There is no setup run to open afterwards: Home lists what Station
found (section 4.1), and About you is an optional section in Settings.

On a personal Station, the following setup steps are for the Station owner.
Project members don't load the owner's engine connections or skill experiences.

New chat opens the start composer (Agent & model, Project and Start) as a draft
in the chat dock. Once the list of Agents has loaded, a person without a
ready local engine can [choose a connected Station](chat-composer.md#paired-station-foreground-chats)
if the **Paired Station chats** preview is on and a suitable Station is
available. They can also set up an engine here.

Without that choice, a setup card appears after the list loads if no Agent
can respond or the selected Agent needs setup. If the local engine only
needs a sign-in, a single **Sign in** line appears under the message field
in place of the card. On the card, each Agent's **Details** shows the
server's reason, server-supplied prerequisites and links
to engine installation instructions, existing account sign-in, or **Add a
model connection**. For Station's own agent, **Choose AI for Station** opens the
existing engine chooser, including ready external engines, before requiring a
new model connection. Detection never runs installation commands. The person
can review a built-in installer and run it in a host terminal from the focused
Add engine journey.
The journey keeps installation, connection, sign-in and explicit Station-tool
selection together; Done returns to Engines with a connected engine selected.
See the [ACP setup guide](../guides/acp.md#set-up-an-engine-from-chat) for
permissions, retained attempts and evidence limits. The
existing setup-return owner retains the draft and revalidates the same Station
access before returning. Choosing a ready replacement in the draft still waits
for Send. Home’s automatic goal path starts only on an Agent that can run; when
the saved default cannot start, it opens the draft on that default with what it
needs and starts no other Agent.

## 1. The detection principle: observe infrastructure, never read secrets

Detection exists to shorten onboarding, not to configure on the user's behalf. The line:

- **Detect freely (no secret handling):** an installed CLI binary on PATH (`opencode`,
  `kiro-cli`, `cursor-agent`), a reachable local server (Ollama), a local trace of
  AWS credentials (environment variables, a saved credentials file or a sign-in with
  the AWS tools; Station opens none of it), or the *names* of AWS profiles. These are suggestion data only; they can
  prefill or annotate an explicit Add choice, but do not create or change a Connection.
- **Never auto-read:** API keys from environment variables (`ANTHROPIC_API_KEY`,
  `OPENAI_API_KEY`, …) or any other secret material. We don't know whose key it is, which
  account it bills, or whether the user wants Station using it. Silently importing credentials
  is the kind of magic that erodes trust in a receipts-first product.

Consequences:

- Key-based model providers (Anthropic, OpenAI-compatible, Google) are **always explicit
  add** — the assist is a good prefilled form (see §3), never a pre-created connection.
- Detected entries are *suggestions*, not state: nothing is written to configuration until the
  user explicitly adds the Connection.
- Detected providers may appear in the overview as **Found, not connected** or **Setup required**. Detection means Station observed a provider-specific setup signal on this computer: an executable, a reachable local service, or a local trace of AWS credentials. It does not prove that credentials are authorized for that provider; a connection is separate Station configuration.
  A detected row is still only a suggestion: it creates no Station connection until the
  user takes its explicit action.

## Connect an engine through a saved proxy

In **Customize → Engines**, Claude Code and Codex offer **Runs through**.
The operator can choose **Add a hub or proxy** on an enabled, unmanaged engine
or select a saved provider. Station opens the address from its own computer.
Each hub has its own name and address. Routing requires a key. The engine
stores a reference to the selected provider. After adding a hub, the
originating engine appears first. A failed or inconclusive check after saving offers **Open provider**
for recovery. Changing the address, format or key retires the old format
answers. Only current saved evidence can offer a route from the add page.

Station does no translation between request formats, so a proxy is offered
only when it answers the engine's own (Claude Code: Anthropic Messages; Codex: OpenAI
Responses): the server asks (`POST /api/connections/:id/formats`, the operator's own
check) and keeps the answer with the provider, the engine's **Provider** list reads the
stored answers (it asks nothing on its own) and shows the proxies that answer apart from a
disabled group with a reason for each that does not (a service preset reads "only through a
proxy address"), and every write that routes an engine (the connection route,
`PUT /config/app`, `station config set`, Station Control's `update_config`) meets the same
prerequisites in the config writer (an enabled provider with a valid address and a key),
asks again, and refuses before writing. A route that arrives any other way is asked once
before the engine's first launch, and `station config set --offline` refuses to set one. Station never edits the user's global CLI configuration. A managed policy that
locks the engine's environment (#4520) makes the route and custom launch settings inert.

Confirm the route change to save it and discover its models. This applies to
every chat on that engine and clears saved environment variables, the config
folder setting and the default model. Returning to the engine's own sign-in
also asks for confirmation. **Cancel** keeps the existing route and settings.
Choose a **Default model** in
**Models** and use **Check connection**. The check sends one short, potentially billable message. It can retry an old
authentication failure, but cannot bypass missing binaries or other prerequisites. A failed
or timed-out check leaves failure evidence; only a proven successful turn restores runtime
health. **Refresh** in **Models** re-reads the connection catalog without sending a chat turn.

Claude uses the proxy's Messages root. Codex uses child-process provider overrides and its
native model catalog, preserving the existing config home and resume history. A selected
proxy that is missing, disabled, or lacks a key refuses launch rather than falling back to
the direct account. Credential rotation is read from the saved model connection on the next
launch and invalidates the prior connection-check receipt.

New execution sessions capture a safe route label and endpoint. Chat headers, engine
choices and work lists show **via <proxy name>**; later configuration changes do not rename
an idle session's recorded route. A relaunched execution records the route it actually uses. Older sessions without a captured route keep their existing labels.

## 1.1 Engine config ownership: the overlay model

Shipped: the audit that grounds the overlay model, the global-config refusal guard, and the
app-home profile channel — wave 1 (archive#896) shipped claude; wave 2 (archive#896) closes the
Codex spawn/import/auth/registry gaps the wave-1 audit named and adds bounded profile GC
(both below). The binding contract is `docs/design/agent-engine-unification.md` §6.1 —
Station never installs into the user's global CLI config; base config stays read-only, and
Station-managed additions stack per-session through three channels (wire > app-home >
workspace overlay). This section records the per-engine audit that fed that contract and
the shipped slices.

**Recorded per-CLI config-surface audit** (the original wave's observations).
Current spawn code additionally layers Station's augmented process environment and
connection environment. The ACP process also supplies an explicit augmented child
environment; the old “no env key” row is not the current spawn contract. Since #2932
For answers other people can read, Station asks Claude Code to leave out
personal instructions, skills, subagents and automatic memory. It keeps
settings and hooks in force.

Station makes the Claude Code spawn call itself, through the SDK's
`spawnClaudeCodeProcess` option (`claude-code-spawn.ts`), to read permission requests
from the engine's stdout. The SDK still builds the command, arguments and environment
from `Options`, so the environment column below is unchanged. External SDK
and CLI behavior below retains the probe's original version scope.

| Engine | Spawn path today | Env at spawn | Config-home override | Station read paths of that config |
|---|---|---|---|---|
| Claude Code | SDK `query()` in `claude-adapter.ts` (`startTrackedSession` → `buildOptions`) — **verified-in-code** | Inherited full server env until this wave; now optionally layered with the app-home profile — **verified-in-code**. SDK contract: `Options.env` REPLACES the subprocess environment entirely (never merges with `process.env`) | `CLAUDE_CONFIG_DIR` (plain env var; default `~/.claude`) — **verified-in-code** | `claude-auth.ts` (injectable `env` param); `claude-transcript-session-source.ts`; in-process SDK helpers `listSessions`/`forkSession`/`deleteSession` resolve the config root from the *server's* `process.env` and have no per-call config-dir override — **verified-in-code** |
| Codex | `spawnCodexProcess()` in `codex-adapter-transport.ts` (via `CodexAdapter.startReservedSession` → `resolveAppHomeEnv`) — **verified-in-code** | Full inherit by default; layered with the app-home profile (`{ CODEX_HOME: dir }`) when the `codex` connection's `config.useAppHome` is `true` — **verified-in-code** (archive#896 wave 2). Model discovery (`listModelCatalog`) deliberately keeps the byte-identical global env — the profile is scoped to the session's own process only | `CODEX_HOME` (plain env var; default `~/.codex`) — **verified-in-code**, now wired end-to-end (spawn seam, import allowlist, auth detection) | `filesystem-skill-registry.ts`'s `defaultSkillRoots()` now also lists both engines' app-home profile `skills/` dirs (`<STATION_HOME>/app-homes/{codex,claude}/skills`), alongside the pre-existing `~/.codex/skills`/`~/.claude/.agents/skills` — **verified-in-code** (archive#896 wave 2, closing §1.1's previously-named gap) |
| Muse Code | `muse serve` host per session (`createMuseServeHost`) or a `muse exec` process per turn, both in `muse-adapter.ts` — **verified-in-code** (#1942) | Full inherit, layered with the selected credential profile's `{ XDG_CONFIG_HOME: dir }` through the shared `createCredentialProfileAppHomeEnvResolver`; a named profile that cannot be prepared refuses the start. A profile run drops an inherited `META_API_KEY`, which would otherwise sign every profile in as the key's account. Muse has no per-connection env layer. `XDG_DATA_HOME` (sessions) is not moved, and every tool the session runs inherits the overridden `XDG_CONFIG_HOME` — **verified-in-code** | `XDG_CONFIG_HOME` is a ROOT; the binary reads `<root>/muse` (default `~/.config/muse`). `MUSE_AUTH_PATH` is launcher-only — **verified-in-code**, live-observed on 1.4.18 | `muse-auth.ts` (credential presence only, never opened); import allowlist `settings.json` and `skills/`, `auth.json` opt-in, `trust.json` refused (`app-home-profiles.ts`) — **verified-in-code** |
| opencode / ACP CLIs | `ACPProcess.start()` in `acp-process.ts` — `spawn(bin, args, {stdio, cwd, windowsHide, detached})` (on Windows the program behind an npm `.cmd`), no `env` key ⇒ full inherit — **verified-in-code** | Full inherit — **verified-in-code**. #3290: once Station applies an approval mode to an OpenCode 1.x chat, its `opencode` command additionally gets `OPENCODE_CONFIG_CONTENT`, the inherited value merged under Station's approval rules (OpenCode 2.x host Never ask sends no overlay; confined 2.x modes over ACP are refused; until a mode applies, and for other commands, the environment is unchanged) ([`opencode-approval-launch.ts`](../../src-server/services/acp/opencode-approval-launch.ts)) | XDG (`XDG_CONFIG_HOME`/`XDG_DATA_HOME`) + `OPENCODE_CONFIG` — **to-probe**: spawn the CLI with overridden `XDG_CONFIG_HOME`/`XDG_DATA_HOME` in a temp home and observe where config/auth are actually read/written; Windows XDG honoring is unknown and also **to-probe** | none |

**The profile-dir contract:** `<STATION_HOME>/app-homes/<engineId>/`, keyed by the stable
engine id (`claude`, `codex` — also the built-in `AppConfig.agentConnections` keys and
each adapter's `engineId`). Created lazily on first opt-in / first profile-run session,
never at startup (`ensureAppHomeProfile`, `src-server/providers/app-home/app-home-profiles.ts`).
`claudeAppHomeEnv`/`codexAppHomeEnv` map a profile dir to the engine's env override; both
are wired to a live spawn path (archive#896 wave 2 wires Codex, mirroring wave 1's Claude wiring):
`ClaudeAdapterOptions.getAppHomeEnv`, threaded through `startSession` → `buildOptions`, and
`CodexAdapterOptions.getAppHomeEnv`, threaded through `startReservedSession` →
`processFactory` (`spawnCodexProcess`) — each applied only when that connection's
`config.useAppHome` is `true` and a valid explicit `configHome` is absent.
An explicitly selected credential profile takes precedence over both for a
fresh session. Both adapters report `appHome: 'profile'|'global'` on
`session.configured` and record the `station.providers.app_home_sessions` counter
(attrs: `provider`, `applied`). A legacy base-profile lookup failure (or an absent `getAppHomeEnv`) degrades to
`undefined` — global config — on both adapters, never blocking session start (the one
exception is a first send that was shown an account: its expectation is judged here, and
a lookup that fails or cannot be checked refuses the start with
`execution_credential_changed` instead of running on an account it was not shown). Adoption
(continuing a discovered Claude transcript) deliberately never applies the profile env — the
server-process SDK helpers it calls (`forkSession`/`listSessions`/`deleteSession`) are bound
to the server's own global config root with no per-call override, so running the forked
child under a different config home would orphan it there. Codex had no analogous
transcript-adoption path in that original wave. Current Codex adoption and resumes
carrying source affinity resolve the recorded source home and refuse an unavailable
home; that `CODEX_HOME` overrides profile and connection settings. When the
source home is a credential profile's own home, that profile's env overlay is
applied with it. An invalid overlay refuses the continuation, as does an app
home that is not the legacy app home, the connection's config home or a
current profile's (a deleted profile keeps its directory and credentials). The legacy
toggle-boundary caveat below applies to cursors without that affinity.

**Import-from-global rules (claude):** an explicit, dedicated user action —
`POST /api/connections/agent/claude/app-home/import` — never automatic, never
triggered by the `useAppHome` toggle or a connection save. This is permitted under §1's
detection principle *because* it is explicit, not detection: the user affirmatively asks
Station to copy specific files. Allowlist (top-level entries of the global config dir
only): `settings.json`, `CLAUDE.md`, `skills/`, `agents/`, `commands/`. `.credentials.json`
copies only when the caller sets `includeCredentials: true` (a separate, explicit checkbox
in the UI) — on macOS, Claude Code's OAuth credentials actually live in the system
Keychain. Current saved-profile launches and enrolment bind its secure-store
namespace to the profile config directory; file absence alone does not establish
authentication. The engine-account page asks the CLI for status. Connection
readiness first checks explicit token environment overrides and, on macOS, the
selected Keychain namespace before its credential file. Unreadable or malformed
secure-store state remains `unknown`; another namespace's login cannot supply
readiness. When the selected entry and file are absent, an installed Claude CLI
of 2.1.41 or newer can answer `auth status --json` under the connection env
(#3303). Both the selected storage directory and the CLI config directory must
already exist: a readiness check must not create them. A failed, timed-out or
unparseable probe is `unknown` (the login prerequisite then reports an error,
which still blocks), never authenticated. Always refused, never on any allowlist: `projects/`, `todos/`,
`statsig/`, `shell-snapshots/`, anything not listed above, any symlink anywhere in a
copied tree (refuse, never follow — same posture as the skills-materialization module
below), and a file whose opened descriptor reports more than 5 MiB before reading.
The read does not impose a second streaming or post-read byte limit, so concurrent
growth after that size observation is outside the bound. Re-import is a snapshot overwrite of the profile's
prior imported copy at each name, never a merge (Station owns the profile dir). The
import module (`importClaudeGlobalSnapshot`) checks that the resolved profile lies
strictly inside the app-homes root and directs writes there. It reads the separate
global source. These path checks do not make directory traversal atomic; the
ancestor-swap limits below remain part of this contract.

**Import-from-global rules (codex, archive#896 wave 2):** `POST
/api/connections/agent/codex/app-home/import`, the same explicit-action contract as
claude, sharing `importGlobalSnapshot`'s transactional/security machinery
parameterized over a codex-specific allowlist (`AppHomeImportProfile`). Allowlist: config =
`config.toml`, `AGENTS.md`, `prompts/`, `skills/`; secret = `auth.json` (holds ChatGPT OAuth
tokens / an API key) — copied ONLY under the same explicit `includeCredentials: true`
checkbox contract as claude's `.credentials.json`. Always refused, never on any allowlist:
`sessions/`, `archived_sessions/`, `history.jsonl`, `session_index.jsonl`, `log/`,
`shell_snapshots/`, `*.sqlite*`, `models_cache.json`, `installation_id`, `version.json`, and
any third-party addition — this machine's real `~/.codex` is heavily third-party-contaminated,
which is exactly why the allowlist stayed narrow rather than growing to cover everything
observed there. `rules/` is deliberately excluded pending evidence it is codex-owned config,
not a third-party addition. Disclosed caveat: `config.toml` may itself carry
`[mcp_servers.*.env]` secrets and `[projects]` trust entries — accepted under the same
explicit-user-action reasoning as claude's `settings.json`. Auth-state detection
(`detectCodexAuthState`) reads `<profileDir>/auth.json` for file-backed sign-in.
On macOS, it also reads the Keychain entry tied to the profile's canonical path
when its `config.toml` selects `keyring` or `auto`. Importing a profile does
not copy the original profile's Keychain entry.

**The global-config refusal guard — workspace-overlay channel policy.** Any materializer
using the workspace-overlay channel (today: Claude skills materialization,
`claude-skills-materialization.ts`) MUST refuse a target that resolves — by real path, so
a symlinked session cwd cannot dodge it — into or across a boundary with any known global
engine config directory (`defaultClaudeGlobalConfigDirs()`: the resolved `CLAUDE_CONFIG_DIR`
and `~/.claude`, both checked). This guard runs BEFORE any directory is created — even an
empty `mkdir` inside the user's global config is already a violation. On refusal, every
requested id is skipped with the named reason `'global-config-target'` internally and
receipted to the capability-delivery contract as `'global-config-target-refused'`
(`CapabilityUndeliveredReason`, `packages/contracts/src/provider.ts`) — zero filesystem
writes occur. This is a live hazard, not a hypothetical one: a dirless project or global
agent defaults the session cwd to the user's home, where `.claude/skills/` *is* global
config. Wave 1 ships the guard as **receipt-only** — see the wave-2 defer below for the
designated fallback wiring.

**Wave-2 defers** (tracked in `agent-engine-unification.md` §6.1/§9, still not shipped —
CODEX_HOME wiring, the registry fix, and profile GC all shipped THIS wave, see above and
the GC mechanism below):

- **Auto-fallback of a refused workspace materialization into the app-home channel.** Wave
  1/2 stay receipt-only for the `'global-config-target-refused'` refusal — the reason is
  stable so wiring the fallback later is purely additive, never a breaking change to the
  reason taxonomy. Bounded design recorded for wave 3
  (`docs/design/agent-engine-unification.md` §6.1): `MaterializeSkillsInput` gains an
  optional `targetSkillsRoot` (the profile's `skills/` dir; containment + manifest +
  cleanup anchored there); `ClaudeSessionRecord` remembers the delivering root for
  `stopSession` cleanup; `CapabilityDeliveryChannelReport` gains an optional
  `channel?: 'wire' | 'app-home' | 'workspace' | 'flag'`; the fallback fires only when
  `materializeSkills` returns all-`global-config-target` AND `appHomeEnv` resolved.
- **opencode/ACP XDG overrides** — still blocked on the to-probe row above; no new evidence
  gathered this wave (this repo's ethos is probe behavior, not assert capabilities).
- **Per-agent (vs per-connection) app-home opt-in** and any editor-derived defaults defer to
  the §6.2 follow-up wave, matching the shipped `provideSkills` precedent.
- **Codex system-prompt delivery over `thread/start`'s `developerInstructions` wire param**
  — evidence-gated in wave 2 (`codex app-server generate-json-schema` against codex-cli
  0.145.0 confirms the param on `ThreadStartParams`/`ThreadResumeParams`/`ThreadForkParams`),
  but NOT shipped: the app-server protocol's `InitializeResponse` carries no version or
  server-capability field at all (only `codexHome`/`platformFamily`/`platformOs`/
  `userAgent`), and `InitializeParams`/`InitializeCapabilities` are client-declared only —
  so the version-skew honesty guard §5 requires (never send a wire param an older
  app-server would silently ignore) has no signal to gate on yet. `SESSION_DELIVERY_MAP`
  stays `codex: { systemPrompt: false }`; ships once a genuine version/capability signal
  exists (a `codex --version` CLI-level probe is the likely next mechanism — deliberately
  not built this wave, since it wasn't reviewed and needs its own design work).

**Profile GC (archive#896 wave 2, shipped — deliberately minimal, no daemons):** an app-home
profile was previously created lazily but never reclaimed. This wave ships a bounded,
on-request usage report (`readAppHomeProfileUsage` — an iterative, symlink-non-following
walk, hard-capped at `APP_HOME_USAGE_MAX_ENTRIES` = 10,000 entries, `truncated: true`
past the cap) surfaced on the existing `GET .../app-home` status response, plus an
explicit `DELETE .../app-home` clear action (`clearAppHomeProfile`). Containment is checked
BEFORE any `rm`, both by resolved-path comparison (same guard as `ensureAppHomeProfile`) AND
by an unresolved-path ancestor walk (`hasSymlinkAncestor`, security review 1a028fde HIGH)
that refuses if ANY component from the station home down to the profile dir is itself a
symlink — the resolved-path check alone cannot catch a symlinked app-homes ROOT, since both
sides of that comparison resolve through it consistently and still report "contained." The
clear route 409s with `Turn off "Run sessions in a Station-managed app home" for this
connection before clearing its app home.` while the saved connection still
opts in and has no valid explicit `configHome`. The same precedence controls
availability in **Advanced → App home**, where a configured home disables the
toggle and snapshot import. The server guard checks the saved settings. Active
sessions can still exist (Ambiguity F, accepted gap below). That 409 check is also not atomic with
a concurrent connection save (security review 1a028fde MED, accepted — no serialization
built): the window self-heals, since `getAppHomeEnv` recreates the profile lazily at the
next session start, and the only actor able to race it is the user's own UI acting on their
own Station-owned config. No background job, watcher, or timer exists or is planned — this
is the deliberate non-machinery direction under this repo's over-engineering guardrails; GC
is always a human's explicit action.

**Toggle-boundary resume caveat (codex, archive#896 wave 2, cursors without source affinity):** a codex `resumeCursor`
(`{ codexThreadId }`) recorded while `useAppHome` was on lives under that profile's
`CODEX_HOME`; recorded while off, it lives under the global `~/.codex`. Toggling `useAppHome`
between a session's start and a later `thread/resume` attempt points the resume at the WRONG
`CODEX_HOME` — the codex app-server's `thread/resume` fails visibly (the thread id is not
found under that config home) rather than silently resuming the wrong state; sessions and
rollout files simply live under whichever `CODEX_HOME` wrote them. This is codex's analogue
of claude's "adoption never applies the app-home env" caveat above — codex has no
transcript-adoption path to carve an exception for, so the caveat is a documented resume
failure mode instead of an adapter-level design choice.

### 1.2 Credential-profile groups and verified recovery (archive#1237)

Credential profiles extend the app-home boundary without turning it into a second
credential vault. The persisted connection record carries only an opaque profile `ref`,
an optional **management-only** label, an optional non-secret env overlay (#2966;
credential-shaped names and values are refused by a heuristic, except an empty
masking value — see the
[connections guide](../guides/connections.md#give-a-credential-profile-its-own-routing)),
explicit group/enrollment metadata, default-off
automatic policy, and the current non-secret application projection. The dedicated
engine sign-in read exposes only refs, labels, auth state and observed device-code
support to an explicitly granted device; management metadata stays restricted. Credential material
stays in the selected engine credential owner rather than the recovery registry; it is never copied into
the connection registry, response, CLI output, receipt, log, or metric. A ref is not an
account selector or an account identity.

**Filesystem boundary.** Legacy base app homes remain at
`<STATION_HOME>/app-homes/<connectionId>/`. A credential-profile ref is deliberately *not* a
path component: Station validates it (bounded, no separators/control characters) and
maps `(engineId, ref)` to a deterministic SHA-256-derived storage id before resolving the
profile home. Routes and UI return the ref/label only, never the profile directory. This
keeps a profile usable even when the legacy `config.useAppHome` toggle is off: an active
credential profile has precedence for ordinary future starts; only if there is no active
profile does Station use the legacy base app-home opt-in or the engine's global config.
A selected-profile environment failure — an explicit ref or the connection's active
profile, including an invalid persisted env overlay — fails closed rather than silently
falling back to global credentials. Normalization reduces an invalid saved overlay to a
value-free `envInvalid` marker holding the offending variable names only: its values are
not retained by the next registry write or a `PUT /config/app` that includes the
profiles, and the marker keeps the profile refused (an unrelated write cannot silently
un-route it) until a valid overlay replaces it.

**Capability matrix and application.** Capability is adapter-declared, never inferred
from a provider name. Codex currently declares `restart_resume` and does not claim
`hot_apply`. Claude Code projects `unsupported`: changing `CLAUDE_CONFIG_DIR` cannot
isolate or prove a different macOS Keychain OAuth identity, so a successful turn would
not be authoritative adoption evidence. Codex application restarts the affected provider
process in the selected credential profile's app home and resumes/replays through the existing
recovery boundary. All other adapters also project `unsupported`: manual apply and
automatic policy are disabled, and Station does not guess at a safe credential switch.

**Manual-first operation.** Users add refs and optional labels, then explicitly import a
global snapshot into a selected credential profile when desired. The import's credential checkbox is
off by default; UI and CLI success reports expose only bounded copied/skipped counts and
provenance, never entry names or paths. The management API retains the existing app-home
import report of relative copied/skipped entries, but never returns the profile-home
directory or an absolute path. Applying a profile is a separate confirmed action: the
confirmation names one potentially billable provider verification turn. Station stages
the candidate while leaving the active ref unchanged; it commits only after that
provider-backed adoption succeeds. Failure, cancellation, conflict, or a stale terminal
event requests rollback of the matching attempt and reports its outcome. The durable
uncertainty cases below can require reconciliation rather than a confirmed restore. A
pending candidate is visible as pending, an adopted candidate is success, and
`rolled_back`/`failed` are failure states that must never be rendered as successful
adoption. Active or pending/enrolled refs cannot be deleted.

**Automatic recovery is deliberately narrower.** It is off by default, and a profile must
be explicitly enrolled before it can be considered. Selection is fail-closed: only an
*observed*, account-scoped `rate-limit` or `capacity` failure may stage a different
enrolled profile; authentication, provider/server/unknown scope, a same-profile candidate,
a candidate whose env overlay differs from the active profile's (`environment_mismatch`),
or an unsupported adapter all refuse. The selected recovery restart/resume follows the
same stage → commit-on-live-success / rollback-on-failure protocol as manual adoption.

**A person's "Continue on <label>".** A usage-limit stop still waiting offers each
enrolled profile the same selector would choose, with the person's click replacing
only the `automatic` opt-in (`consented`); every other refusal above still applies,
and the stage, restart and replay are the automatic path's. Its list and action
(`/api/orchestration/sessions/:threadId/usage-limit/continue-on`) take the
`access:manage` pairing tier like the profile-management routes, are refused on a
hosted Station, and need the Session's own person. The application metric records it
as `source: recovery`, like the automatic path. Station does not know whether the chosen
account is limited too.

**Privacy and telemetry.** The bounded `station.credential_profile.application` metric
contains only source, declared capability, outcome, classified scope, and bounded reason.
It excludes profile refs, labels, profile paths, provider/engine identity, account identity,
credential material, raw runtime errors, prompts, and attachments. The same exclusions
apply to logs and recovery receipts. Profile refs and management-only labels appear only
on explicit profile-management UI/API/CLI surfaces and the `access:manage`
"Continue on" list on a usage-limit banner; those surfaces still exclude
profile-home paths, account identity, credential material, and raw runtime data.

**Current recovery boundary.** This is recovery from an observed failure, not proactive
quota polling. The durable SQLite application ledger and `CredentialRecoveryModule`
own exact-attempt settlement; connection-file pending fields are legacy input. A failed
rollback can remain `compensation-required`, and an uncertain commit remains unresolved
until the same intent is reconciled. A request failure does not prove the prior provider
process or credential binding was restored. The original archive#1247 stack relationship is
history, not a current prerequisite or application fallback.

Automatic staging waits until startup reconciliation succeeds. An unreadable scan or
unresolved obligation blocks staging across connections; the coordinator retries an
armed recovery while it remains running. Exact scoped cleanup can still proceed.

**Accepted gaps (disclosed, not defects — security review rounds 2-4, orchestrator-accepted):**

1. **Case-insensitive containment on darwin/win32 is a platform proxy.** The global-config
   refusal guard's case-insensitive comparison (`isPathContainedOrEqual` in
   `claude-skills-materialization.ts`) keys off `process.platform`, not an actual per-volume
   filesystem probe. A case-SENSITIVE APFS volume, or a Windows volume mounted
   case-sensitive, with a user who has legitimately distinct `.claude`/`.CLAUDE` paths
   would see a conservative false-positive REFUSAL from the guard on that platform — the
   guard fails closed (refuses a legitimate materialization target) rather than ever
   opening a bypass. Accepted: the failure direction is always the safe one.
2. **Source-side directory ancestor-swap TOCTOU during import remains path-based.**
   `importClaudeGlobalSnapshot`'s directory walk re-`lstat`s each entry at copy time and its
   file reads are descriptor-guarded (item 2 above), but the WALK itself still resolves
   nested paths by string concatenation, not by holding an open directory descriptor at
   each level — an attacker who can swap an ancestor directory component mid-walk (e.g.
   replacing `skills/pizza/` with a symlink to elsewhere between two `readdir` calls) is
   not fully closed by path-based re-`lstat`ing alone. Accepted because exploiting it
   requires an attacker with write access to the user's own home directory, concurrent
   with an explicit, user-triggered import action — at which point that attacker already
   controls the global config being imported in the first place, and the descriptor-side
   type/size checks (item 2) still bound what content is actually read even inside a
   swapped ancestor. Revisit if imports ever run unattended (a schedule, a background
   sync) rather than always as an explicit foreground user action.
3. **`ensureAppHomeProfile`'s marker-identity check has a post-check swap instant
   (security review round 3, honesty fix — not a new gap, a stated one).** Both identity
   checks (the initial `lstat`, and the post-`EEXIST` re-`lstat`) correctly refuse a
   non-regular marker found AT the check. What no path-based check can close is the
   instant immediately AFTER a check passes and BEFORE this function returns — a marker
   swapped for a symlink in that exact window yields at most a benign "ensured" report
   from this call. This is not a live overwrite risk: every LATER touch of the marker
   (`markAppHomeProfileImported`'s write, `readAppHomeProfileStatus`'s read) independently
   re-validates through `openForRead`'s no-follow descriptor path — including, as of
   security review round 4, the identity cross-check (`expectedIdentity`) on platforms
   without `O_NOFOLLOW` — and the write commits via `rename()`, which never follows a
   symlink at its destination — so a swap in this narrow window is structurally absorbed
   downstream, not exploitable into an overwrite or a read-through. Accepted as the
   honest description of what a path-based check can and cannot promise, not deferred
   work.
4. **Stage/backup PARENT-path symlink adoption, and crash-journal/startup-recovery for a
   mid-commit crash (security review round 4, accepted — not built).** (a) The import
   transaction's stage/backup LEAF directories are now created exclusively (`fs.mkdtemp`,
   round 4 item 1) so an attacker cannot predict — or pre-plant something at — the final
   path. What that does NOT close: an ANCESTOR path component of `profileDir` itself
   being swapped for a symlink between the earlier containment check and the `mkdtemp`
   call would still be followed — path-based directory creation cannot refuse-don't-follow
   an intermediate component without holding open directory descriptors at every level of
   the path, a materially larger architectural change than this slice's scope. (b) A
   Station process crash between the two renames of a single commit (the entry's own
   backup-away half succeeded, the stage-in half never ran) leaves no automated recovery —
   only a preserved, uniquely-named, logged backup dir inside the profile (round 4 item 3)
   and re-import (overwrite-in-place snapshot semantics, the pre-existing contract) as the
   documented recovery path; there is no startup scan or crash journal that auto-repairs
   it. Accepted for both: (a) requires an attacker who ALREADY has write access to the
   user's own `~/.station` — at that point they already control every Station config
   domain (agent specs, app config, connections) wholesale, not just this one profile,
   unlike archive#897's repo-working-tree write surface. (b) a recovery journal for an
   interactive, plainly-reported, user-triggered, freely-re-runnable operation is
   deliberate non-machinery under this repo's over-engineering guardrails — the preserved,
   named backup plus a re-import already gives a human operator everything needed to
   recover by hand, and building automated crash-journal replay for a narrow crash window
   is scope this repo's engineering-judgment discipline argues against building ahead of
   evidence of need.

## 2. Connections are user-level, owned by their environment

- Connections already persist in the Station home (`~/.station` app config): **add once,
  available to every project**. This is the intended model, not an accident.
- Cross-machine is explicitly *not* solved by syncing secrets. The unit of connection
  ownership is the **environment** (this computer, each SSH environment): every environment
  reports its own detected/configured connections. A Bedrock profile configured on the laptop
  does not pretend to exist on a remote host.

## 3. Provider add flow: presets over primitives

The registered connection *types* stay few and primitive (`bedrock`, `ollama`,
`openai-compat`, `anthropic`, `google` — `src-server/providers/connection-factories.ts`).
Onboarding breadth comes from a **preset layer**: named entries that resolve to a primitive
type with prefilled config.

- **Add provider** includes OpenAI, OpenRouter, Groq, Fireworks AI, Meta,
  xAI, Mistral, DeepSeek, Together AI, Cerebras, Vercel AI Gateway and Z.AI
  presets over `openai-compat`. Searching for CLIProxyAPI, LiteLLM or LM Studio
  finds **Hub or proxy**, where the operator supplies the address. The page is at
  `/customize/providers/new` (`provider-catalogue.ts` ways → key step → check →
  verified step), not a pane beside the list: pick a service's way in, add its
  key, address or region, and the key is checked before anything is saved
  (`POST /api/connections/check`, the operator's alone). The catalogue's presets keep
  the same prefilled base URL and name. A proxy or custom endpoint asks for its name
  and address first, takes a key that may be left out, and keeps "What the server
  speaks" (detect when checked, OpenAI format or Anthropic format, saved as
  `apiFormat`) behind Advanced; detecting asks the server's three format routes one
  empty request each.
- Target shape: a descriptor-driven catalog — `{ id, name, resolvesTo, prefill, fields,
  detection?, docsUrl }` — contributable by plugins the same way the ACP connection registry
  is, so new routers/providers are data, not adapters.
- Genuinely new shapes (not presets): GCP Vertex — its OpenAI-compatible endpoint
  authenticates with short-lived OAuth tokens, not a static key, so it needs its own
  factory + form fields when prioritized. (Azure left this bucket when its v1 API made
  deployment/api-version handling unnecessary; the Gemini API with a key is already the
  `google` primitive.)

### 3.1 Bedrock is the sanctioned special case

The implemented Bedrock provider accepts three explicit auth modes, all inside
the §1 principle:

1. **Default credential chain** — today's behavior; zero input.
2. **Named profile** — dropdown prefilled from profile *names* parsed out of
   `~/.aws/config` (names are not secrets); stores only the profile name.
3. **Bedrock API key** — explicit paste, for the chain-less case.

Mode 2 is per-environment by nature (see §2) and that is fine.

## 4. Recorded unified-hub direction

The following unified Providers/Developer services layout describes the earlier delivery
slice. The current Customize items are described at the top of this
document and in the [Connections guide](../guides/connections.md). Its readiness and
explicit-Add principles remain useful; the category labels and single-dialog claim below
must not be used as current navigation instructions.

The Connections hub answers four plain questions: **which computers can I use**,
**what powers chats and agents**, **which developer services can work use**, and
**where does searchable knowledge live**.

- **Providers is one section.** Model services, native agent apps, configured command-backed
  providers, and detected suggestions share one exact-connection-ID catalog. Duplicate
  projections are removed, but separately configured instances of the same brand remain and
  carry visible names plus ordered accessible identities.
- **Readiness is finite.** Every row resolves to exactly one of **Ready**, **Sign in
  required**, **Found, not connected**, **Setup required**, **Limited**, **Disabled**, or
  **Unreachable**, with at most one primary action.
  Amended by the first-release Engines list (slice 2.8): each state also has a group on that list,
  and none is left without a label. Ready is **What can run now** only when Station verified a sign-in
  (or a provider check for Station's own engine), otherwise **Installed, sign-in not checked**; Sign in
  required, Setup required, Limited, Unreachable and a saved engine that never connected are **Needs
  attention**; Turned off (Disabled) and **Not allowed** by policy are **Off**; Found, not connected is **Found on
  this computer**. Off is a fifth group because a turned-off engine is a resting state, not a failure.
  An engine whose last check failed reads **Check failed** and is under **Needs attention**. One that
  answered, but not as asked, reads **Unclear answer**: it stays in its group, because it can be used.
- **Implementation kinds stay behind the interface.** The default overview does not ask the
  user to choose between model connections, runtimes, engines, or ACP transports. Compatibility
  routes still lead to the correct existing detail screen.
- **Add owns configuration.** Supported catalog entries, detected suggestions, and custom
  setup remain explicit choices. Detection is useful context, never a configuration action.
- **One Add flow reports the result.** Selecting a catalog item or entering a custom command
  remains in the same dialog or sheet while Station checks it. The result is one of
  **Checking**, **Ready**, **Setup required**, **Unavailable**, or **Off**, with one clear next
  action. A failed or incomplete check must not be represented as Ready. Raw command, argument,
  working-directory, and diagnostic details are available only under **Advanced**.
- **Developer services is one home.** Git, GitHub, GitLab, and MCP tool
  servers live together. Missing command-line tools and sign-in state are
  described inside the affected service, with one **Install**, **Copy sign-in
  command**, **Check again**, **Connect**, or **Manage** action. There is no
  separate CLI-management concept.
- **Unavailable tools route to their connection.** An agent tool backed by a
  disconnected MCP server cannot also claim to be available. Its primary
  action opens that exact tool-server connection for repair instead of adding
  a broken tool to the agent first.
- **Computers use one vocabulary.** Device pairing and remote execution remain
  distinct flows underneath one **Add computer** entry point. The overview
  calls the latter **Remote work**; protocol language such as SSH stays in the
  setup detail where it helps.
- **Knowledge stays** as the remaining capability tier.

### 4.1 First connection and engine choices on Home

On a desktop with the [local setup preview](../user/getting-started.md),
a new user can set up this computer, connect to another Station or skip
setup. After the user defers a restart, **Connect a Station** opens the
remote connection form. It also opens that form while a device request
awaits approval. Pairing the device and granting the current Station
permission to send tasks remain separate choices.

Once connected, a user chooses an engine on Home. Under the message field
Station lists what it found on the computer it runs on and the next step
for each engine. Choose **Sign in** for an installed engine that is signed
out or **Add** for one that is detected but unconnected. Other rows show
the engine’s status. The links below offer **Add a project** and **Connect
something else**. Once a default for new chats is saved, **Change default**
opens the same chooser as **New chats start on …** in Customize. A saved default
changes only there; while none is saved, the only engine ready or the person's answer to
**Who should do this?** is saved as the first one. A default that no listed row carries (Station's own
assistant, or an Agent on a connection Station did not find) is
named under the links instead of by the tag, and says when it cannot start. The
line waits for the list: while it loads or could not be read, Station does not
know whether the default can start, so it says nothing. When nothing is
installed and nothing else can run chats, three engine cards stand above the
composer instead, and the links are **Already installed one? Check again** and
**See every engine Station supports**; the install opens in a dialog on Home
(see [the first-run design](first-release-first-run.md), `first-run-05`).
Customize › Engines is where setup lives afterwards.
See [the first-run design](first-release-first-run.md).

**The principle kept: a detected engine is a suggestion, and nothing is written
until the person explicitly adds it.** The detection rule in section 1 still
holds: observing the computer never writes. The retired wizard broke the
principle in its own way. It pre-ticked every detected engine ("Connect and set
up 8") and wrote one Agent per engine as a batch, so a person who only meant to
continue left with eight Agents they never chose, and "Set up" meant a
housekeeping step nobody could reason about. It also dead-ended: the batch
stayed on its first step after a partial failure, and "Continue without them"
closed it. Home writes nothing on render. **Add** is the one explicit act: it
connects the detected engine and creates its Agent through the same find-or-create
route as the New Chat picker's per-row Enable, so a second device or a second
choice adds no duplicate. For Claude Code or Codex found on the computer with
no connection yet, **Add** opens the engine page's own Add flow, which turns the
engine on and goes on to its sign-in; Home writes nothing there either.

**Signing in keeps the message.** **Sign in** on a Claude Code or Codex row opens a
sheet that starts the engine's own login for its default account (the
account-login routes with no profile reference), shows the wait, and closes by itself
once the engine says it is signed in; the engine's own command is the by-hand way,
and Station checks again on its own. With installed engines and none signed in,
**Start** reads **Sign in and start**: it opens that sheet, keeps the message in the
field, and sends it on that engine once it can run. The hint under the field says
Station will record that engine as the default for new chats, only when none is
stored. The held message is bound, when the button is pressed, to the Station the page
was connected to (its address and credential, not "current"), the connection, the
Agent and the default account. The binding also names the
default account and the credential namespace it was read in. Home checks it once
the engine is signed in (reading the account again, not trusting the moment the
sheet finished), the dock checks the Station and Agent on admission, the last
owner before the chat starts reads the account again (signed in, no saved account
active, same namespace; a read that cannot say is a refusal) as an early, friendly
check, and the runtime enforces it: the first send carries the account and
namespace that were signed in to, and the runtime refuses it when its own selection
is another (it checks again where the engine's environment is built, and a replay of
the held message from the outbox states the same account again, and the refusal is one
plain sentence for its reason that says once that nothing was sent; a connection switched to
a proxy key or an explicit credential since the sheet was shown is refused, because it no
longer runs on the account that was signed in); otherwise the
message stays in the field with the reason. The sheet keeps the Station it opened
on and closes if the page moves to another. The default is recorded only once the
chat's first send has been admitted by Station (the dock reports that, not the moment
it opens the chat), and only for the engine signed in to; a start Station then
refuses leaves no default behind; a refusal, a start that went nowhere, a wait that
ran out or leaving Home with the start still undecided records nothing, and the
ordinary first-signed-in rule leaves that engine (on that Station) alone only until
a chat is next started on it, after which it applies again.
**Use** on an engine whose sign-in Station cannot check starts with it
without a sign-in.

**Who makes the engine usable after a sign-in.** The server, whichever screen
started the sign-in and whether it is still open: it registers the engine and
its Agent through the configuration queue, forgets a signed-out answer from before,
and announces the change. An added engine that refused its first contact for its
sign-in is contacted again. Until its Agent can start, Home says **Getting … ready…**
in place of the chips and looks again by itself.

**A refused first contact is a step, not a failure.** The probe names it with the code
`engine-sign-in-required`, so **Add** opens the sign-in instead of saying the engine
couldn't be added.

**A row never claims more than Station verified.** **Signed in** appears only
when the engine's own sign-in check says so (its met `<command>-auth`
prerequisite). An engine that is ready but has no sign-in check Station can run
reads **Sign-in not checked**, with the reason, and is never shown as signed in.
The share of the week's allowance left is shown only for Claude Code and Codex,
and only when the provider reports a week-long window.

**Why the old gate is gone.** The guided run activated from `sawSetupLauncher`,
then from `AppConfig.firstRun.status`, and rendered as a dialog and then a
tour that followed the person between pages: it stayed on step 1 after
"Set up 8", and the tour redirected Home to Notifications until it was skipped.
A readiness probe is not a fact about a home, and a first-run surface that opens
itself over the page cannot be made to stay out of the way. Home reads what is
true now and offers it; it opens nothing.

**What the record still is.** `AppConfig.firstRun.status` is still written
`pending` when a home is created and still moves only through
`POST /config/first-run`. Nothing reads or writes it any more: Home does
not, and a Starter Work launch no longer waits for it
([starter work](../guides/starter-work.md)).

## 5. Capability passthrough to External agents

Direction: Station is the capability-provisioning plane for whatever agent app the user
prefers — not only a competing runtime. The mechanisms:

- **MCP tools per session — SHIPPED (spike proven GO 2026-07-26, productized same
  week):** driving `opencode acp` over stdio, `session/new` with a Station-provisioned
  stdio `mcpServers` entry (`@modelcontextprotocol/server-filesystem`) mounts cleanly:
  the agent enumerates all 14 tools namespaced `station-filesystem_*`, and a nonce-file
  round-trip (`read_text_file` on an unguessable fresh file → verbatim echo) proved live
  tool execution through the passthrough, with wire-level `tool_call` →
  `tool_call_update(completed)` events captured. Notes from productization: OpenCode's
  `mcpCapabilities` advertises only `{http, sse}` yet stdio mounts anyway — this repo
  probes behavior, not just capabilities; `session/request_permission` fires for
  passthrough tool calls and routes through Station's approval registry (the existing
  adapter path handles this); content fidelity remains a property of the underlying
  model, not the transport (an earlier probe saw the model paraphrase a file it had
  read — the nonce test is the discriminating method). Station-side wiring lives in
  `src-server/providers/adapters/acp-mcp-passthrough.ts` (`resolveAcpPassthroughMcpServers`,
  called from `acp-adapter.ts`'s `newSession` path with the connection's opted-in,
  resolved tool servers — see the security/id-safety notes in that module's header).
  Authored ACP servers are now supplied on both `session/new` and `session/load`.
  The built-in `station-control` has a separate HTTP header-token path, admitted only
  after the adapter observes live HTTP MCP capability; it forwards no configured env.
  Claude/Codex delivery follows the current engine capability matrix and adapters,
  rather than this original spike's “not yet wired” observation.
- **Skills materialization — SHIPPED (2026-07-26, security-redesigned same
  week after review):** Station skills are standard `SKILL.md` directories — the cross-CLI
  format Claude Code consumes natively. Passthrough = materialize the connection's opted-in
  skills (`AgentConnectionSettings.config.provideSkills` on the claude connection, off
  by default — same "never silent" rule as MCP passthrough) into
  `<sessionCwd>/.claude/skills/<id>/` before session start, so Claude Code's native skill
  loader picks them up with no Station involvement at chat time. Because this mechanism writes
  into the user's working tree (MCP passthrough never does), the hygiene bar is stricter and
  mechanically enforced, not just documented — and, after an initial review round found the
  delete path exploitable via a crafted manifest and race conditions, rebuilt around a
  resolved-root containment anchor rather than trusting path strings:
  - **Per-session manifests, no cross-session interference.** Each session owns
    `.claude/skills/.station-materialized.<threadId>.json` — a session only ever reads/writes/
    cleans its OWN manifest. Two sessions in the same `cwd` selecting the same skill resolve
    via an atomic, non-recursive, exclusive `mkdir` claim: the loser sees `EEXIST` and skips
    with a logged `target-exists-not-ours`, never touching the winner's directory.
  - **Manifest containment.** A manifest is fully validated (every skill id with
    `isSafeToolServerId`, every recorded relative file path rejecting absolute paths, `..`
    segments, and backslashes, the embedded session id matching the filename) before any of it
    is trusted; a manifest failing validation — corrupted or crafted — is quarantined (renamed
    `<manifest>.invalid-<ts>-<rand>`, logged) and never acted on, never silently unlinked.
  - **Resolved-root path containment.** `.claude/skills`'s `realpath` is the one trusted anchor
    for the whole call; every manifest-derived path is resolved by walking component-by-component
    from that anchor, refusing (not following) a symlink anywhere in the chain — including one
    nested inside a skill's own subtree.
  - **Identity-checked delete.** A file is opened once; its content and identity (`dev`/`ino`) are
    read from that same descriptor, and only unlinked after a final fresh `lstat` on the path
    confirms the identical, non-symlink identity. A mismatch retains the file. The final
    check, descriptor close and path-based unlink are separate operations: this narrows
    the race but does not exclude a hostile concurrent swap after the final check.
  - **Exclusive claims and writes, tracked-only pruning.** A skill directory is claimed with a
    non-recursive exclusive `mkdir` (a lost race is never cleaned up by the loser); every file
    is written with the equivalent of `O_EXCL`; source entries are re-`lstat`ed at copy time
    (never trusted from a cached directory listing) and a symlink anywhere aborts that skill's
    copy; empty-directory pruning at cleanup only ever considers directories this module itself
    recorded creating, deepest first, and only when actually empty — a user-created empty
    directory living alongside materialized files is never touched.
  - **Crash-safety.** `sweepStaleManifests`, run best-effort at the next session's start, only
    ever touches an OTHER session's manifest that is both not currently live and past a grace
    threshold (default 5 minutes) — closing the race where two sessions start in the same `cwd`
    at nearly the same time.
  Implementation: `src-server/providers/adapters/claude-skills-materialization.ts` (pure-ish,
  injectable fs, no Station-substrate dependencies), wired from `claude-adapter.ts`'s session
  start/adopt/stop paths;
  materialization failure degrades to "no materialized skills" and never blocks session start. For
  CLIs without native skill support, degrading to their native command format (slash-command
  shims) remains a follow-up, not implemented here.
  - **Global-config refusal guard (archive#896, shipped):** the same module refuses (before any
    `mkdir`) a materialization target that resolves into the user's global Claude Code
    config — see §1.1 for the full guard contract and the app-home profile channel it
    complements.
- **App-home profiles (archive#896, shipped):** a second, opt-in delivery channel — see §1.1 for
  the full contract (profile-dir layout, per-session env layering, explicit import-from-
  global rules). Off by default (`AgentConnectionSettings.config.useAppHome` on
  claude), same never-silent posture as `provideSkills`.
- **Hygiene rule:** never silent, for either mechanism — same trust argument as §1 — but the
  *shape* of that rule differs per mechanism. MCP passthrough (shipped) is a wire-based,
  per-**connection** opt-in (`ACPConnectionConfig.provideToolServers`, off by default): nothing
  touches the user's working tree, the mechanism is naming a set of Station tool servers to
  mount into the agent's own `session/new` call. Skills materialization (also shipped, above) is the
  one that writes into the working tree (`.claude/skills/`, slash-command shims) and has its own
  explicit toggle plus cleanup/gitignore story — don't conflate the two. **Status (archive#895 wave A,
  shipped):** these per-connection opt-ins now act as **engine defaults** only — a per-agent
  authored field (including an authored empty array) takes precedence and fully replaces the
  connection default for that capability; see agent-engine-unification.md §6.2 for the resolution
  contract and `src-server/services/orchestration/session-agent-resolution.ts` for the
  implementation.
- **Secret boundary (authored MCP passthrough):** a tool server whose `ToolDef` declares any
  `env` entries or `secretEnvRefs` is excluded — `session/new`'s `mcpServers` payload is
  visible to the external agent app driving the session, not confined to the spawned MCP
  process, so an env-bearing tool server (API tokens, etc.) would leak across that trust
  boundary. Excluded entirely (not redacted key-by-key) and surfaced as a disabled, reasoned
  option in the tool-server picker — never silently omitted.
- With the [plugin tool gateway](../guides/plugins.md) setting on, Station can
  keep an installed plugin's stdio server local and expose approved tools
  over HTTP MCP. ACP must advertise HTTP support. The engine receives a
  temporary server credential. The plugin's environment stays with Station.
- **Contract impact:** this deliberately revises "skills and integrations are Station-agent
  capabilities only" — `docs/design/entity-hierarchy.md` and `docs/glossary.md` were both
  updated in the same change that shipped MCP passthrough.

What stays native-only: Station sitting inside the loop — per-tool permissioning, policy
gates, live receipts (partially reachable for Claude Code via hooks; out of scope here).

## 6. Historical slice map

| Slice | Status |
| --- | --- |
| Command-backed engine detection (suggestion data only) | Shipped upstream |
| Hub: configured command-backed providers first; catalog behind Add | Shipped in #44 |
| One Add → Checking → honest readiness result; Advanced command details | Shipping in #44 |
| Add provider page with named presets and custom endpoints | Shipped |
| Unified Providers overview, finite readiness, exact-ID deduplication | Shipped in archive#1349 |
| Detection cards (Ollama, Bedrock chain, local provider CLIs) | Shipped in archive#1349 |
| Bedrock auth modes (profile picker, API key) | Shipped in archive#1350 |
| Preset catalog as plugin-contributable descriptors | Target |
| MCP passthrough spike (one ACP CLI) | Done — GO (2026-07-26, nonce-proven live tool execution) |
| MCP passthrough productization (explicit per-connection opt-in `provideToolServers`, stdio-only, ACP session/new) | Shipped (2026-07-26, nonce-proven live tool execution via opencode + `filesystem_read_text_file`) |
| Skills materialization for External agents (claude, `provideSkills`) | Shipped (2026-07-26) |
| archive#896 wave 1: config-surface audit doc, global-config refusal guard (receipt-only), claude app-home profile + per-session env layering, explicit import-from-global | Shipped |
| archive#896 wave 2: Codex `CODEX_HOME` wiring, import/auth/registry and bounded profile GC | Implemented; see §1.1 |
| opencode/ACP XDG overrides and refused-materialization auto-fallback into app-home | Deferred; see §1.1 |
| First-run gate: durable `AppConfig.firstRun`, Home dialog + re-offer card, shared dialog/Button/Checkbox (§4.1) | Shipped (UX audit RT-02, SHELL-12) |
| Add engine as one journey in the Engines detail pane: one searchable page in the rows Add provider uses (not-connected; Found on this computer, one click from Add; Install one, six rows with Show N more and the public registry folded in; custom), new catalogue choices confirmed, saved not-connected choices retried directly, Checking and the result in place, deep links to an entry; Not installed offers install and Check again only; Ready offers Start a chat | Built (engine add-flow lane, 2026-10-21; rebuilt on the Customize frame, 2026-12) |
| Not connected yet engines listed on the Engines page with their repairs; Retry check only for a failed engine, Check connection for a Ready one | Built (engine add-flow lane, 2026-10-21) |
| Engine sign-in from the engine page, a saved not-connected engine and the Setup required result | Built (engine sign-in lane); real vendor-account sign-in remains unverified |
| Azure OpenAI / Vertex shapes | Target, unprioritized |

### Later program boundaries

The following table records the original program split. It is not live issue status
or a claim that the unified Providers overview remains the current interface:

| Work | Owner |
| --- | --- |
| Unified Providers home and readiness language | archive#1349 — shipped |
| Provider detail and guided credential setup | archive#1350 — shipped |
| Default-chat Model picker | archive#1351 — shipped |
| Connection and tool prerequisite guidance | archive#1352 |
| Keyboard shortcut editor | archive#1353 |
| Settings integration and final interface polish | archive#1354 |
