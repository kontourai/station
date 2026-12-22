# Design: Align Station's coding harnesses on Conduit

> **Status: proposal, not accepted.** Nothing here has shipped. Related
> epic: #6634 (Station's own engine moving to the AI SDK; see
> [§1.1](#11-scope-and-the-ai-sdk-engine-work)). The current owners of
> behavior are the harness adapters in
> [`src-server/providers/adapters/`](../../src-server/providers/adapters/),
> the shared [staged pre-tool evaluator](../../src-server/runtime/agents/pre-tool-policy.ts),
> the [engine capability matrix](../../packages/contracts/src/engine-capability-matrix.ts),
> the [tool-policy delivery boundary](../conformance/tool-policy-delivery.md)
> and, for Station's own engines, [Conduit runtime integration](conduit-runtime-integration.md).
>
> **Evidence snapshot:** source inspection of Station `origin/main` at
> `cfded76c8d`, Conduit (`kontourai/conduit`) `origin/main` at `6d3d0fe`
> (the 0.9.0 release commit; npm `latest` was 0.8.0 at inspection time and
> 0.9.0 published later on 2026-12-17, while Station still pins 0.8.0),
> and primary protocol documentation read on 2026-12-17. No tests were run and no
> live engine was exercised for this record. Line numbers refer to that
> Station commit. Harness versions and protocol pages change often (ACP v2,
> Copilot SDK v2 and OpenCode V2 formats all appeared in the last two months),
> so re-check [§12](#12-sources) before acting on a slice.

## 1. Decision requested

Station drives six harness families through separate adapters: Claude Code,
Codex, ACP agents (Kiro, Gemini, Antigravity, Cursor and 17 other built-in engines),
OpenCode, GitHub Copilot and Muse. Together they are about 75,600 lines. Each
adapter translates one Station-owned policy decision into its own wire
answer and declares its own capabilities. Conduit
(`@kontourai/conduit`) is the Kontour library for exactly that boundary:
capability fidelity per lifecycle phase, outcome projection, asset receipts
and conformance evidence. Station uses it today only for its own engines.

This record proposes that Station and Conduit:

1. Describe every external harness as a Conduit adapter and publish one
   host-bound conformance report that covers all of them. This needs no
   behavior change and no Conduit release ([slice 1](#8-slices)).
2. Add **protocol-surface profiles** to Conduit for the channels Station
   actually uses, starting with ACP, because one profile covers every ACP
   agent. Codex app-server and the Copilot SDK follow. Claude Code needs only a
   binding plus corrections to its existing profile ([§6.2](#62-new-conduit-profiles-and-bindings)).
3. Move only the final translation, from a Conduit outcome to each
   protocol's wire answer, into Conduit bindings. Policy, approval posture,
   grants, sandboxing, MCP credential custody, resume and transcripts stay in
   Station ([§6.4](#64-what-conduit-should-not-take-on)).
4. Keep Muse and OpenCode's native transport as Station-local profiles until
   their surfaces are public and stable.

The alternatives are in [§5](#5-options).

### 1.1 Scope and the AI SDK engine work

[#6634](https://github.com/kontourai/station/issues/6634) moves *Station's own
engine* (VoltAgent and Strands) to the AI SDK. Its [consolidation record](ai-sdk-engine-consolidation.md) (updated on
[#6640](https://github.com/kontourai/station/pull/6640), branch
`docs/ai-sdk-own-the-seam`) and [slice 4 engine design](ai-sdk-engine.md) own
the AI SDK host profile, which Conduit shipped in
[conduit#51](https://github.com/kontourai/conduit/pull/51) as
`createAiSdkAdapter` and `@kontourai/conduit/ai-sdk`. This record does not
touch `IAgentFramework`, `conduit-framework-adapter.ts` or that profile. It
covers only external harnesses. The one shared artifact is the conformance
generator, [`scripts/generate-runtime-conformance.mjs`](../../scripts/generate-runtime-conformance.mjs).
Slice 1 here adds external-engine rows beside the framework rows, and the AI
SDK engine adds its own row when its slice 4 lands.

## 2. Findings

**The hypothesis held for Codex, ACP, OpenCode and Copilot. It did not hold
for Claude.**

- **Codex.** Conduit's `codexCapabilities` describes Codex's config-file hooks
  ([index.ts:698-705](https://github.com/kontourai/conduit/blob/6d3d0fe/src/index.ts)).
  Station never installs those hooks. It drives `codex app-server`, whose
  approval requests block the tool call until Station answers
  ([codex-adapter-events.ts:278-376](../../src-server/providers/adapters/codex-adapter-events.ts),
  [codex-adapter-transport.ts:1112-1127](../../src-server/providers/adapters/codex-adapter-transport.ts)).
  One detail is easy to misread: Conduit marks Codex's deprecated
  aggregate `blocking` as `unavailable`, but its per-phase `before-tool`
  decision is `native`, with the limitation "requires a trusted Codex hook
  definition". The profile is also stale as a hook profile: Codex now
  documents 14 hook events, including blocking `UserPromptSubmit` and `Stop`
  and context-adding `SessionStart` and `PostToolUse`, while the profile marks
  those phases `unavailable` or `observational`.
- **ACP.** Conduit has no ACP profile. The `/kiro` entrypoint describes
  Kiro CLI *hooks* (agent-config `hooks`, exit code 2), not the
  `session/request_permission` channel Station uses for Kiro and every other
  ACP agent. One ACP profile would cover 21 built-in engines
  ([builtin-acp-engines.ts](../../src-server/providers/llm/builtin-acp-engines.ts)).
- **OpenCode.** Conduit's `openCodeCapabilities` is a plugin profile, with
  native decision and context injection on every phase (only the `stop` event
  is `approximated`). Station drives `opencode serve` (HTTP and SSE) or
  `opencode acp`. It also *refuses* to start in a project that has plugins or
  custom tools, because their code runs without a permission request
  ([opencode-project-config.ts:396-431](../../src-server/services/acp/opencode-project-config.ts)).
  The surface Conduit describes is the one Station's governance excludes.
- **Copilot.** Station answers only `onPermissionRequest`
  ([copilot-sdk-adapter.ts:1069-1107](../../src-server/providers/adapters/copilot-sdk-adapter.ts)).
  The SDK also has `onPreToolUse` and other hooks, which Station deliberately
  leaves unwired ([copilot-sdk-engine decision](../decisions/copilot-sdk-engine.md)).
  Conduit has no Copilot profile.
- **Claude.** The Agent SDK's `hooks` option registers the *same* hook
  events that Claude Code's settings files do, as in-process callbacks, and
  `canUseTool` adds a client-answered permission channel. Fidelity is
  therefore the same as `claudeCodeCapabilities`, except that the profile
  under-claims: Station already uses `PostToolUse` `additionalContext`
  ([claude-adapter.ts:2283-2331](../../src-server/providers/adapters/claude-adapter.ts)),
  which the profile marks `unavailable`. Claude needs a binding, not a new
  profile.

**Station already has one evaluator and many translators.**
`createStagedPreToolPolicyEvaluator` is "the one Station-owned sequence of
pre-tool blocking and grant stages. Engine adapters only translate its final
decision into their native hook contract"
([pre-tool-policy.ts:544-549](../../src-server/runtime/agents/pre-tool-policy.ts)).
That is Conduit's `evaluate` plus `project` split, implemented without
Conduit. The duplication is in the translators, the pending-request
bookkeeping and the session-grant memory around them, not in policy.

**Station already declares capabilities, in its own vocabulary.**
`EngineCapabilityMatrix` declares per-engine `systemPrompt`,
`instructionsInFirstTurn`, `toolServers`, `skills`, `commands` and
`toolPolicy` cells
([engine-capability-matrix.ts:475-522](../../packages/contracts/src/engine-capability-matrix.ts)),
and a tripwire test checks the `toolPolicy` cells against adapter source
([tool-policy-delivery-tripwire.test.ts](../../src-server/providers/__tests__/tool-policy-delivery-tripwire.test.ts)).
These overlap Conduit's lifecycle, influence and install fidelities without
sharing their vocabulary or their executable evidence.

**The expected code reduction is modest.** Conduit adoption itself replaces
about 200–400 lines of translation code. The Station-internal consolidation it
makes natural (pending requests and session grants) is roughly another
500–1,000 lines. Most harness code is transport, protocol quirks, confinement
and policy, and it stays. The main gain is one vocabulary and one evidence
report across every harness ([§7](#7-where-station-shrinks)).

## 3. How Station drives each harness today

### 3.1 Channels

| Harness | Channel | Package or binary | Evidence |
| --- | --- | --- | --- |
| Claude Code | Claude Agent SDK `query()` in streaming-input mode. Station owns the CLI spawn and taps raw `can_use_tool` frames for reasons the SDK drops | `@anthropic-ai/claude-agent-sdk` `^0.3.345` (lock 0.3.345) | [claude-adapter.ts:2809](../../src-server/providers/adapters/claude-adapter.ts), [claude-code-spawn.ts:144-262](../../src-server/providers/adapters/claude-code-spawn.ts), [claude-permission-frames.ts](../../src-server/providers/adapters/claude-permission-frames.ts) |
| Codex | `codex app-server`, v2 JSON-RPC over stdio | the person's `codex` binary; no enforced floor (confined starts need permission profiles, about 0.162.1) | [codex-adapter-transport.ts:1778](../../src-server/providers/adapters/codex-adapter-transport.ts), [codex-confinement.ts:342](../../src-server/providers/adapters/codex-confinement.ts) |
| ACP agents | ACP v1 over stdio, `/unstable` SDK entry | `@agentclientprotocol/sdk` `^2.9.1`; 21 built-in descriptors | [acp-process.ts:621-704](../../src-server/services/acp/acp-process.ts), [builtin-acp-engines.ts](../../src-server/providers/llm/builtin-acp-engines.ts) |
| OpenCode | Native: `opencode serve --stdio` (HTTP Basic plus a global SSE feed), behind a Feature Preview, 2.x only. Otherwise `opencode acp` | the person's `opencode` binary; native fixtures captured at 2.3.0 | [opencode-adapter.ts:1-16](../../src-server/providers/adapters/opencode-adapter.ts), [opencode-serve-pool.ts:253-266](../../src-server/providers/adapters/opencode-serve-pool.ts) |
| Copilot | Copilot SDK, which spawns `<cli> --headless --stdio` and speaks JSON-RPC, behind a Feature Preview. The ACP built-in `copilot --acp` is separate | `@github/copilot-sdk` `1.0.34` | [copilot-sdk-port.ts:11-17](../../src-server/providers/adapters/copilot-sdk-port.ts) |
| Muse | `muse serve` (MSP: JSON-RPC 2.0 over stdio), falling back to `muse exec --json` | the person's `muse` binary; schemas 1.3.0, 1.4.18 and 1.4.20 | [muse-serve-rpc.ts:7-21](../../src-server/providers/adapters/muse-serve-rpc.ts), [muse-serve-schema.ts:6-40](../../src-server/providers/adapters/muse-serve-schema.ts) |

### 3.2 Lifecycle phases Station observes or influences

"Client-initiated" means Station sends the request, so it decides before
anything happens. That is not an influence the harness provides.

| Phase | Claude | Codex app-server | ACP | OpenCode native | Copilot SDK | Muse |
| --- | --- | --- | --- | --- | --- | --- |
| session-start | `query()` options; reads `system/init`; no `SessionStart` hook ([claude-adapter.ts:5135-5983](../../src-server/providers/adapters/claude-adapter.ts)) | client-initiated `thread/start`, `resume` or `fork`; refuses a start whose reported sandbox is wrong ([codex-adapter.ts:2707-2944](../../src-server/providers/adapters/codex-adapter.ts)) | client-initiated `session/new`, `load` or `resume` with `mcpServers` and `_meta` ([acp-process.ts:789-889](../../src-server/services/acp/acp-process.ts)) | `POST /api/session` with `permissions`; refuses projects with plugins or outranking saved approvals ([opencode-adapter.ts:697-735, 1200-1219](../../src-server/providers/adapters/opencode-adapter.ts)) | `createSession` with `permissionMode:'manual'`, refused unless applied ([copilot-sdk-adapter.ts:572-613](../../src-server/providers/adapters/copilot-sdk-adapter.ts)) | `session/start` with `approvalMode` ([muse-serve-session.ts:793-803](../../src-server/providers/adapters/muse-serve-session.ts)) |
| before-model | `UserPromptSubmit` hook, `additionalContext` only ([claude-adapter.ts:5813-5824](../../src-server/providers/adapters/claude-adapter.ts)) | `turn/start` input and per-turn knobs ([codex-adapter.ts:3763-3789](../../src-server/providers/adapters/codex-adapter.ts)) | `session/prompt` content only ([acp-adapter.ts:3552-3559](../../src-server/providers/adapters/acp-adapter.ts)) | prompt `{text, files}` only | `send({prompt})` | prompt text only |
| before-tool | `PreToolUse` (deny or forced ask; allow only after a person's own yes, where a project's permission hook would answer the prompt), `PermissionRequest` (a second line for the same case) and `canUseTool` ([claude-adapter.ts:1641-1711, 5420-5730](../../src-server/providers/adapters/claude-adapter.ts)) | `item/commandExecution`, `item/fileChange` and `item/permissions` `requestApproval`, `item/tool/requestUserInput`, `mcpServer/elicitation/request`, plus Station's own dynamic tools via `item/tool/call` | `session/request_permission` ([acp-adapter.ts:4977-5313](../../src-server/providers/adapters/acp-adapter.ts)) | SSE `permission.asked` ([opencode-serve-session.ts:1892-2685](../../src-server/providers/adapters/opencode-serve-session.ts)) | `onPermissionRequest` ([copilot-sdk-adapter.ts:1069-1107](../../src-server/providers/adapters/copilot-sdk-adapter.ts)) | `approval/requested` and `approval/request` ([muse-serve-session.ts:1903-1949](../../src-server/providers/adapters/muse-serve-session.ts)) |
| after-tool | `PostToolUse` and `PostToolUseFailure`: observe, plus `additionalContext` notices ([claude-adapter.ts:5758-5810](../../src-server/providers/adapters/claude-adapter.ts)) | `item/completed` and output deltas, observe only ([codex-adapter-notifications.ts:407-447](../../src-server/providers/adapters/codex-adapter-notifications.ts)) | `tool_call_update`, observe only ([acp-adapter-events.ts:316-360](../../src-server/providers/adapters/acp-adapter-events.ts)) | `session.tool.*` events | `tool.execution_*` events | `item/*` notifications |
| stop | `Stop` hook, always `continue:true` ([claude-adapter.ts:5735-5753](../../src-server/providers/adapters/claude-adapter.ts)) | `turn/completed`; client `turn/interrupt` | prompt response `stopReason`; client `session/cancel` ([acp-adapter.ts:6521-6544](../../src-server/providers/adapters/acp-adapter.ts)) | `session.execution.*`; `POST …/interrupt` | `session.idle`; `abort()` | `turn/*` |

No adapter blocks after a tool or at stop. Only Claude injects context
through the harness (through `UserPromptSubmit` and `PostToolUse` hooks).
Every other harness gets context as turn text.

### 3.3 Decision delivery

Station's answer vocabulary is `accept | acceptForSession | decline | cancel`
([input-request.ts:210-219](../../packages/contracts/src/input-request.ts)).
The staged evaluator's is `allow | deny | ask | defer`, where `ask` routes to
a person and `defer` means no opinion
([pre-tool-policy.ts:62-89](../../src-server/runtime/agents/pre-tool-policy.ts)).
Each adapter translates the result to its wire:

| Harness | allow | session grant | deny | cancel | reason reaches the model | translator |
| --- | --- | --- | --- | --- | --- | --- |
| Claude | `{behavior:'allow', updatedInput}` | plus `updatedPermissions`, destination forced to `session` | `{behavior:'deny'}` | deny with `interrupt:true` | yes (`message`) | `mapClaudeDecisionToPermissionResult` ([claude-adapter-events.ts:1991-2022](../../src-server/providers/adapters/claude-adapter-events.ts)) |
| Codex | `accept` | `acceptForSession`, also remembered by Station | `decline` | `cancel` | no | [codex-adapter-events.ts:403-449](../../src-server/providers/adapters/codex-adapter-events.ts), validated in [codex-approval-delivery.ts](../../src-server/providers/adapters/codex-approval-delivery.ts) |
| ACP | `allow_once` preferred | Station-held; still sends `allow_once` | `reject_once` preferred | `cancelled` | Kiro only, via `_meta.kiro.rejectionReason` | `mapAcpDecisionToOutcome` ([acp-adapter-events.ts:807-830](../../src-server/providers/adapters/acp-adapter-events.ts)), [acp-kiro-permissions.ts:159-179](../../src-server/providers/adapters/acp-kiro-permissions.ts) |
| OpenCode native | `once` | Station-held; never `always` | `reject` | turn stopped | yes (`message`) | [opencode-serve-session.ts:2765-2792](../../src-server/providers/adapters/opencode-serve-session.ts) |
| Copilot | `approve-once` | Station-held | `reject` | `user-not-available` | no | `copilotPermissionResult` ([copilot-sdk-approval.ts:378-391](../../src-server/providers/adapters/copilot-sdk-approval.ts)) |
| Muse | `allow_once` per stage | Station-held | `abort` | `abort` | yes (`feedback`) | [muse-serve-session.ts:3322-3390](../../src-server/providers/adapters/muse-serve-session.ts) |

Every channel blocks the engine until Station answers. Only Claude's
`PreToolUse` evaluator (5 s, then deny), its held-rule check (3 s for the
engine to take the rules, then ask; 10 minutes for a project hook to report,
then ask) and Muse (a 30-minute deadline,
because the host never expires an approval) set timers. The others wait
until a person answers, the turn is interrupted or the session stops. Then
they answer `cancel` or its equivalent.

Approval posture (`ask | auto | never`) maps to each engine's knobs in
per-engine tables: [claude-approval-mode.ts](../../src-server/providers/adapters/claude-approval-mode.ts)
(`default`, `acceptEdits`, `bypassPermissions`),
[codex-approval-mode.ts](../../src-server/providers/adapters/codex-approval-mode.ts)
(`approvalPolicy` plus sandbox),
[acp-approval-mode.ts](../../src-server/providers/adapters/acp-approval-mode.ts)
and [acp-session-mode.ts](../../src-server/providers/adapters/acp-session-mode.ts),
[opencode-approval-launch.ts](../../src-server/services/acp/opencode-approval-launch.ts)
(launch rules in `OPENCODE_CONFIG_CONTENT`, verified with
`opencode debug agent` in [opencode-approval-verify.ts](../../src-server/services/acp/opencode-approval-verify.ts)),
[copilot-sdk-approval.ts:51-58](../../src-server/providers/adapters/copilot-sdk-approval.ts)
and `museServeApprovalPlan` ([muse-serve-session.ts:221-246](../../src-server/providers/adapters/muse-serve-session.ts)).
Orchestration owns which mode applies
([approval-posture.ts](../../src-server/services/orchestration/approval-posture.ts))
and which choices a card offers
([approval-choices.ts](../../src-server/services/orchestration/approval-choices.ts)).
No adapter imports either module. The mode arrives as
`modelOptions.approvalMode` on each turn.

### 3.4 Context injection

- **Claude:** `systemPrompt` preset with `append` when the Agent has an
  authored prompt ([claude-adapter.ts:5339-5367](../../src-server/providers/adapters/claude-adapter.ts)).
  The instruction-file choice is a flag-tier `settings.pluginConfigs` value,
  applied only when user and managed settings make no choice
  ([claude-instruction-files.ts](../../src-server/providers/adapters/claude-instruction-files.ts)).
  Station Docs is an in-process MCP server, not prompt text
  ([claude-station-docs.ts](../../src-server/providers/adapters/claude-station-docs.ts)).
- **Everyone else:** the authored prompt and Station instructions are folded
  into the first turn's text by orchestration (`instructionsInFirstTurn`,
  channel `first-turn`; [session-agent-resolution.ts:454-487](../../src-server/services/orchestration/session-agent-resolution.ts)).
  Codex deliberately does not send `developerInstructions`, because nothing
  signals which Codex version is answering
  ([session-agent-resolution.ts:243-263](../../src-server/services/orchestration/session-agent-resolution.ts)).
  ACP v1 now has a stable `systemPrompt` on session setup, gated by the
  agent's `sessionCapabilities.systemPrompt`. The installed SDK already types
  it, and Station does not use it yet.
- **Kiro v3** receives `_meta.kiro.customAgents` (empty prompt, all tools, no
  permissions block, so every call asks Station) and a `station-<slug>` mode
  ([acp-agent-projection.ts](../../src-server/providers/adapters/acp-agent-projection.ts)).

### 3.5 Asset installation

| Asset | Claude | Codex | ACP | OpenCode | Copilot | Muse |
| --- | --- | --- | --- | --- | --- | --- |
| Skills | Written to `<cwd>/.claude/skills/<id>/` with a per-session SHA-256 manifest, exclusive creates, hash-checked cleanup and a crash sweep; without a cwd, a Station-home overlay passed as `additionalDirectories` ([claude-skills-materialization.ts](../../src-server/providers/adapters/claude-skills-materialization.ts), [claude-skills-overlay.ts](../../src-server/providers/adapters/claude-skills-overlay.ts)) | unsupported | unsupported | unsupported | unsupported (the SDK has skill directories) | unsupported |
| MCP servers | `mcpServers` option; Station tools run in-process as `type:'sdk'` ([claude-mcp-passthrough.ts](../../src-server/providers/adapters/claude-mcp-passthrough.ts)) | spawn `-c mcp_servers.*` flags; bearer-bearing servers only in the private thread `config` ([codex-mcp-passthrough.ts](../../src-server/providers/adapters/codex-mcp-passthrough.ts)) | `session/new` `mcpServers`; HTTP servers only when `mcpCapabilities.http` is advertised ([acp-mcp-passthrough.ts](../../src-server/providers/adapters/acp-mcp-passthrough.ts)) | native: `PUT /api/experimental/mcp/{name}` ([opencode-native-mcp.ts](../../src-server/providers/adapters/opencode-native-mcp.ts)); ACP: `session/new` | unsupported | unsupported (read-only status) |
| Instructions | flag-tier setting (above) | the workspace's `AGENTS.md`, left to Codex | none | none | none | none |
| Agents, commands, hooks | none written; hooks are in-memory SDK callbacks | none | Kiro `_meta` custom agents only | none written; launch rules in an environment variable | none | none |

Only Claude's skill materialization writes files. It already produces a
receipt-like record (requested, delivered, undelivered with reasons) in
`session.configured` metadata
([capability-delivery-metadata.ts:32-60](../../src-server/providers/adapters/capability-delivery-metadata.ts)).
Claude, Codex, ACP and OpenCode use the same merge helper for MCP delivery
reports. Station never writes a harness's user configuration. Codex's
`~/.codex/config.toml` and Claude's `~/.claude` are explicitly refused
([codex-adapter-transport.ts:1788-1792](../../src-server/providers/adapters/codex-adapter-transport.ts),
[claude-skills-materialization.ts:498-509](../../src-server/providers/adapters/claude-skills-materialization.ts)).

### 3.6 Managed workspace and confinement

A managed workspace is a private, deterministic directory under the Station
home, created fail-closed for a session that has no cwd
([managed-engine-workspace.ts:145-178](../../src-server/services/infra/managed-engine-workspace.ts)).
It is a location, not a sandbox. [`managed-acp-workspace.ts`](../../src-server/services/acp/managed-acp-workspace.ts)
(21 lines) only names the `acp` kind and writes no assets.

Confinement differs by harness. Claude gets Seatbelt or bubblewrap and a
Station-owned `CLAUDE_CONFIG_DIR` ([claude-seatbelt.ts](../../src-server/providers/adapters/claude-seatbelt.ts)).
Codex gets a permission profile passed with `-c` flags and verified from what
Codex reports ([codex-confinement.ts:279-389](../../src-server/providers/adapters/codex-confinement.ts)).
Muse uses its own sandbox. ACP, OpenCode and Copilot have no process sandbox,
so a confined or non-host full-access start is refused
([acp-approval-mode.ts:30-42](../../src-server/providers/adapters/acp-approval-mode.ts)).

Asset location follows from confinement. Claude skills land in the confined
workspace or a Station-home overlay. Whether the sandbox grants read access to
that overlay was not traced for this record. Codex refuses a non-host start
when any `.codex` folder between the repository root and the cwd differs from
a remote ref
([codex-project-config-provenance.ts](../../src-server/providers/adapters/codex-project-config-provenance.ts)),
because project configuration is an asset someone else installed.

### 3.7 Station's existing capability declarations

`ENGINE_CAPABILITY_MATRICES` already says, per engine, which of `systemPrompt`,
`instructionsInFirstTurn`, `toolServers`, `skills` and `commands` are
delivered and through which channel. It also says whether `toolPolicy` is
`native`, `partial` (naming the permission hook, the pre-tool hook, a coverage
limit and the adapter module) or `unsupported`
([engine-capability-matrix.ts:907-1696](../../packages/contracts/src/engine-capability-matrix.ts)).
One cell carries the declared-or-observed distinction Conduit lacks:
`basis: 'runtime_observation'` with `observation: 'acp-mcp-http'`, because an
ACP capability belongs to the connected binary, not the engine class
([engine-capability-matrix.ts:62-147](../../packages/contracts/src/engine-capability-matrix.ts)).

## 4. Conduit today

### 4.1 What it provides

Conduit 0.9 ([README](https://github.com/kontourai/conduit/blob/6d3d0fe/README.md),
[concepts](https://github.com/kontourai/conduit/blob/6d3d0fe/docs/concepts.md),
[`src/index.ts`](https://github.com/kontourai/conduit/blob/6d3d0fe/src/index.ts)) has these parts:

- **Capabilities.** One fidelity (`native`, `approximated`, `observational`,
  `static-only` or `unavailable`) per lifecycle phase, a separate `decision`
  and `contextInjection` fidelity per phase, and one fidelity per asset kind
  (`skill`, `agent`, `hook`, `prompt`, `command`, `context`).
- **Projection.** `project(event, outcome)` takes `allow`, `deny` or `observe`
  with an optional `reason` and `modelContext`. It downgrades a deny the phase
  cannot enforce to `observe`, and drops context the phase cannot inject.
- **Two adapter shapes.** `createManifestHarnessAdapter` (the caller supplies
  `resolveTarget` and `write`) and `createInProcessHostAdapter` (the caller
  supplies `applyOutcome` and an optional `installAsset`).
- **Receipts.** `install(assets)` returns asset id, kind and SHA-256 digest,
  never content or targets.
- **Evidence.** `createConformanceReport` (schema version 3) produces a report
  scoped `adapter-contract` or `host-bound`, with `installEvidence` `inert` or
  `sandbox`.
- **Profiles.** Config-file profiles for Claude Code, Codex and OpenCode, plus
  `/pi` and `/kiro` hook bindings. In-process profiles for Strands, VoltAgent
  and the AI SDK, plus the `/ai-sdk` loop binding.

### 4.2 Conduit's profiles compared with Station's channels

Each cell is `event / decision / context`. "Conduit" rows are copied from the
committed [host conformance matrix](https://github.com/kontourai/conduit/blob/6d3d0fe/docs/host-conformance.md).
"Station" rows are this record's reading of §3, using Conduit's definitions.

| Host | Session start | Before model | Before tool | After tool | Stop |
| --- | --- | --- | --- | --- | --- |
| Conduit `claude-code` | native / unavailable / native | approximated / unavailable / native | native / native / native | native / unavailable / unavailable | native / native / unavailable |
| Station's Claude Agent SDK use | native / unavailable / native | native / unavailable / native | native / native / unavailable | native / unavailable / native | native / unavailable / unavailable |
| Conduit `codex` (hooks) | unavailable / unavailable / unavailable | unavailable / unavailable / unavailable | native / native / native | unavailable / unavailable / unavailable | observational / unavailable / unavailable |
| Station's Codex app-server use | native / unavailable / approximated | native / unavailable / approximated | approximated / native / unavailable | observational / unavailable / unavailable | observational / unavailable / unavailable |
| Conduit `opencode` (plugins) | native / native / native | native / native / native | native / native / native | native / native / native | approximated / native / native |
| Station's OpenCode native use | native / unavailable / approximated | native / unavailable / approximated | approximated / native / unavailable | observational / unavailable / unavailable | observational / unavailable / unavailable |
| Conduit `kiro` (hooks) | native / unavailable / native | native / unavailable / native | native / native / unavailable | native / unavailable / unavailable | native / native / unavailable |
| Station's ACP use (Kiro and others) | native / unavailable / approximated | native / unavailable / approximated | approximated / native / unavailable | observational / unavailable / unavailable | native / unavailable / unavailable |

Station's rows record what Station uses, not what the channel could do. For
example, Claude's `Stop` hook can block and Station never makes it block.
`approximated` before-tool means the harness raises the event only for the
calls its own rules route to the client. Calls it allows itself never reach
Station. The tool-policy page states this coverage limit per engine.

### 4.3 Gaps in the contract

1. **No protocol-surface profiles.** See §4.2.
2. **Capabilities are static per profile.** An ACP agent's `systemPrompt`,
   `mcpCapabilities.http` and session modes are negotiated at `initialize`.
   A profile needs a constructor that takes the observed handshake, and the
   report needs to say which cells came from observation. That is Station's
   `runtime_observation` basis.
3. **Tool identity is self-reported.** On ACP and OpenCode the engine names
   the tool, and Station's matrix records `toolIdentity: 'self-reported'`.
   Conduit's `LifecycleEvent.context` is untyped, so a profile cannot say how
   trustworthy the tool name is.
4. **Reason delivery is not modeled.** A deny's reason reaches the model on
   Claude, OpenCode and Muse, only through a Kiro extension on ACP, and not on
   Codex or Copilot `reject`. Conduit keeps `reason`, but no fidelity says
   whether the host shows it to the model.
5. **Assets are single strings.** A skill is a directory (`SKILL.md` plus
   resources). Conduit's `PortableAsset.content` is one string. There is no
   removal receipt, although Station's cleanup is hash-checked. MCP servers
   are not an asset kind. This record argues they should stay that way
   ([§6.4](#64-what-conduit-should-not-take-on)).
6. **Wider grants have no outcome.** `allow` means one call. Station keeps
   session grants itself on every harness and only forwards a wider scope to
   Claude (`updatedPermissions`) and Codex (`acceptForSession`). The staged
   evaluator's `ask` and `defer` need no new Conduit decisions. `ask` resolves
   inside Station (a person answers) before the binding is called, and
   `defer` (no opinion) is Conduit's `observe`. On Claude's `PreToolUse`,
   `observe` means "return no hook output", which is what Station does today.

## 5. Options

| Option | Summary | Assessment |
| --- | --- | --- |
| A. Status quo | Keep the capability matrix and the hand-maintained tool-policy page | No shared vocabulary or evidence with other Kontour products. Conduit's Claude, Codex and OpenCode profiles stay unused by its reference host |
| B. Install the config-file profiles | Write Conduit-described hooks and plugins into each harness's configuration | Duplicates channels Station already has. Writes into user or project configuration, which Station refuses. Codex hooks need per-hash trust. OpenCode plugins are what Station's governance forbids |
| C. Station-local profiles only | Describe each harness with `createInProcessHostAdapter` and Station-owned capability constants | No Conduit change, so a safe first slice. Leaves protocol knowledge (ACP option selection, Codex decision shapes) private to Station |
| **D. Protocol-surface profiles in Conduit (proposed)** | Slice C first, then upstream the ACP, Codex app-server and Copilot SDK profiles and pure wire bindings, plus a Claude Agent SDK binding | One ACP profile covers every ACP agent for any Kontour product. Bindings are small and pure, like `/kiro` and `/ai-sdk`. Policy stays in Station |

## 6. Proposed mapping

### 6.1 What fits today

- **Every Station channel fits `createInProcessHostAdapter`.** Protocols are
  programmatic surfaces. `applyOutcome` is where a wire answer is built, and
  `installAsset` stays unset except for Claude skills. Station can describe
  all six harnesses this way today, with Station-owned capability constants
  derived from §4.2 and narrowed exactly as `conduit-framework-adapter.ts`
  narrows its frameworks.
- **The outcome vocabulary fits the staged evaluator.** `allow`, `deny` with a
  reason, and `observe` for `defer` (see §4.3, item 6).
- **Claude skill delivery fits the receipt shape**, not the manifest adapter.
  Its safe-write machinery (exclusive creates, a hash manifest, swap-safe
  cleanup) does more than `write(target, content)`. It can emit a Conduit
  `InstallationReceipt` for each skill (digest of the skill bundle) beside its
  existing delivery report.
- **The existing `/kiro` binding** fits only if Station installs Kiro agent
  hooks. Today it installs none (see §6.3).

### 6.2 New Conduit profiles and bindings

Each profile is a capability constant plus a factory over
`createInProcessHostAdapter`. Each binding is a dependency-free module of pure
functions over structural types, following the `/ai-sdk` pattern, so Conduit
pins no harness package. Fidelities below describe the channel, not
Station's narrower use.

**`@kontourai/conduit/acp`: `acpCapabilities(observed)`, `createAcpAdapter`,
`acpPermissionOutcome`, `acpLifecycleEvent`** (first)

| Phase | Event | Decision | Context | Basis |
| --- | --- | --- | --- | --- |
| session-start | native (client sends `session/new`, `load` or `resume`) | unavailable | native when `sessionCapabilities.systemPrompt` is advertised, else approximated (first-turn text) | observed at `initialize` |
| before-model | native (`session/prompt`) | unavailable | approximated (prompt content) | declared |
| before-tool | approximated (only calls the agent asks about) | native (a pending `session/request_permission`) | unavailable | declared |
| after-tool | observational (`tool_call_update`) | unavailable | unavailable | declared |
| stop | native (`stopReason`) | unavailable | unavailable | declared |

All install kinds are `unavailable` in ACP v1 stable. `skill` becomes
`approximated` through `additionalDirectories` once the
[Agent Skills RFD](https://agentclientprotocol.com/rfds/agent-skills)
leaves the unstable schema. Commands flow from agent to client
(`available_commands_update`), so `command` stays `unavailable`.

`acpPermissionOutcome(outcome, options)` returns the
`RequestPermissionOutcome`:

- `allow` selects `allow_once`, falling back to `allow_always` only when the
  caller permits it;
- `deny` selects `reject_once`, then `reject_always`;
- `observe`, or no option of the right polarity, returns `cancelled`.

That is today's `mapAcpDecisionToOutcome` without Station's grant logic. The
profile targets ACP v1. ACP v2 (in Preview) reshapes permission requests and
removes client `fs` and `terminal`, so it is a separate profile later.
Engine extensions (Kiro's `rejectionReason`, Cursor's plan and question
requests) stay in Station as `applyOutcome` decorations.

**`@kontourai/conduit/codex-app-server`: `codexAppServerCapabilities`,
`createCodexAppServerAdapter`, `codexApprovalResponse`** (second)

| Phase | Event | Decision | Context |
| --- | --- | --- | --- |
| session-start | native (`thread/start`, `resume` or `fork`) | unavailable | native (`developerInstructions` and `baseInstructions`) |
| before-model | native (`turn/start`) | unavailable | approximated (turn input) |
| before-tool | approximated (escalations the `approvalPolicy` and sandbox route to the client; client-hosted `dynamicTools` are exact) | native (the item completes `declined`) | unavailable |
| after-tool | observational (`item/completed`) | unavailable | unavailable |
| stop | observational (`turn/completed`) | unavailable | unavailable |

`codexApprovalResponse(method, outcome)` builds `{decision}` for command and
file-change requests, `{permissions, scope}` for permission requests and
`{action}` for elicitations. Station keeps its stricter reply validation and
acknowledgement watch, because Codex acknowledges replies it cannot parse
([codex-approval-delivery.ts:49-100](../../src-server/providers/adapters/codex-approval-delivery.ts)).
Station's narrowed adapter declares session-start context `approximated` until
it can gate `developerInstructions` on a version signal.

Separately, Conduit's existing `codexCapabilities` hook profile should be
refreshed to Codex's current hook events: `SessionStart` (context, no block),
`UserPromptSubmit` (block and context), `PreToolUse` (block and context),
`PostToolUse` (context; a block replaces the result but cannot undo it) and
`Stop` (block means continue). The hash-trust limitation stays.

**`@kontourai/conduit/claude-agent-sdk`: `claudeHookOutput`,
`claudePermissionResult`** (binding only, third)

Reuse `claudeCodeCapabilities`, corrected so that:

- after-tool context is `native` (`PostToolUse` `additionalContext`);
- before-model decision is `native` (`UserPromptSubmit` `decision:'block'`);
- before-model event is `native` (the SDK raises `UserPromptSubmit` directly).

`claudeHookOutput(phase, outcome)` maps `deny` to `permissionDecision:'deny'`,
`observe` to no output and `modelContext` to `additionalContext`.
`claudePermissionResult(outcome)` maps to `allow` (echoing the input) or
`deny` with `message`. Station keeps the stdout frame tap, the guardian-digest
check, the `updatedPermissions` filtering and the rule that a hook returns
`allow` only for a person's own yes to that exact call: a hook allow skips the
engine's working-directory check
([tool-policy delivery](../conformance/tool-policy-delivery.md)).

**`@kontourai/conduit/copilot-sdk`: `copilotSdkCapabilities`,
`copilotPermissionResult`, `copilotPreToolUseResult`** (fourth)

The SDK raises session start, prompt submission, pre- and post-tool, and agent
stop hooks. `onPreToolUse` returns a decision, modified arguments and
additional context, and `onAgentStop` can block. The channel profile is
therefore near-native. Station's use is narrower (before-tool
`approximated / native / unavailable` through the permission handler only)
until it decides to wire hooks. The profile should target SDK v2, published
as `@microsoft/copilot-sdk` with renamed options (`permissions.onRequest`,
`hooks.handlers`). Station pins v1 (`@github/copilot-sdk` 1.0.34), so the
Station slice starts with that upgrade decision.

**Station-local, not Conduit:**

- `opencode-serve`: OpenCode labels its HTTP API experimental, and Station's
  fixtures are pinned to 2.3.0 while OpenCode is at 2.6.3 with V2 permission
  and plugin formats.
- `muse-serve`: MSP is not a public protocol.

Both get Station-local constants and conformance rows in slice 1.

### 6.3 Engine hooks alongside a protocol channel

Some ACP agents also run their own config-file hooks: Kiro custom agents,
Gemini CLI `BeforeTool` and `AfterTool`, and Codex hooks. These could add what
the protocol lacks, such as stop blocking and after-tool context. Using them
means installing hook definitions and executables into harness
configuration. Codex and Kiro gate that on workspace trust. Kiro V3 also
renamed its hook events (`agentSpawn` became `SessionStart`), which Conduit's
`/kiro` binding (CLI 2.13+) does not cover yet. This record does not propose
installing engine hooks. If it is pursued, Conduit would need a way to compose
two channels' capabilities into one adapter. That is listed as an open
question.

### 6.4 What Conduit should not take on

These stay in Station. They are policy or custody, or they depend on Station
state:

- the staged pre-tool evaluator, the guardian, `autoApprove`, delegated
  `denyApprovals` and untrusted-content rules;
- approval posture, its per-engine knob tables, OpenCode launch rules and
  their verification;
- session-grant memory and grant scope;
- confinement: Seatbelt and bubblewrap, Codex permission profiles and their
  read-back, `CLAUDE_CONFIG_DIR`, egress brokering, `.codex` provenance,
  managed workspaces;
- MCP server delivery and credential custody (the `wire` and `subprocess`
  channels, bearer headers, env stripping);
- resume cursors, transcripts, child work and subagent control;
- engine-specific recovery (Antigravity's hidden upstream errors, Kiro
  `userInput` wording, OpenCode steer custody, Codex reply validation);
- version and fingerprint probes.

Conduit's own context file already says Station owns orchestration,
approvals, memory and UI
([CONTEXT.md](https://github.com/kontourai/conduit/blob/6d3d0fe/CONTEXT.md)).

## 7. Where Station shrinks

| Area | Today | With this proposal | Approximate change | Risk |
| --- | --- | --- | --- | --- |
| Decision to wire translators (Claude, Codex, ACP, Copilot, Muse, OpenCode) | six hand-written mappers | Conduit bindings; Station keeps glue | −150 to −250 lines | **Medium**: these are security answers. Mitigate with golden wire tests per channel, kept in Station, before switching |
| Capability declarations | matrix cells plus tool-policy prose | Station-local Conduit constants, tested against the matrix | +150 to +250 lines at first | **Low**: declarations and tests only |
| Hand-maintained evidence | [tool-policy-delivery.md](../conformance/tool-policy-delivery.md) (1,003 lines) | generated per-engine fidelity table; prose keeps the explanations | −100 to −200 lines of prose over time | **Low**, but the prose holds hard-won reasoning, so only tables move |
| Pending-request bookkeeping (open, resolve, cancel on interrupt and stop) | in all six adapters | one Station helper (not Conduit) | −300 to −600 lines | **Medium**: each harness's cancel semantics differ (Claude `interrupt`, ACP `cancelled` after `session/cancel`, Codex cancel on interrupt) |
| Session-grant memory | in all six adapters | one Station grant store keyed per engine (not Conduit) | −200 to −400 lines | **High**: grant scope differs per engine (Codex network and `grantRoot` never qualify; Kiro explicit asks never qualify), and a merge error widens a grant |
| Asset receipts | Claude delivery report | plus a Conduit receipt | about −20 to +50 lines | **Low** |
| Approval-mode tables, MCP passthrough, confinement | per engine | unchanged | 0 | none |
| Duplicated OpenCode wildcard matcher ([opencode-approval-native.ts:41-49](../../src-server/services/acp/opencode-approval-native.ts), [opencode-approval-verify.ts:54-62](../../src-server/services/acp/opencode-approval-verify.ts)) | two copies | one | about −10 lines | **Low** |

The net is roughly 600 to 1,300 lines out of about 75,600. These estimates
come from reading the code and were not measured by prototype. The two
Station-only consolidations are listed because a common outcome type makes
them natural. They are not required for Conduit adoption, and each should be
judged separately.

## 8. Slices

Each slice lands separately and can stop the plan.

1. **Station: every harness in the conformance report.** Add Station-local
   capability constants and `createInProcessHostAdapter` adapters for
   `station-claude-agent-sdk`, `station-codex-app-server`, `station-acp`,
   `station-opencode-serve`, `station-copilot-sdk` and `station-muse-serve`,
   built from Conduit's factory (so the probe's inert install path works).
   Extend `generate-runtime-conformance.mjs` with their rows. Each row is
   `host-bound` to the locked SDK version or, for binaries Station does not
   ship, to a host version recorded as `person-supplied`. Add a contract test
   that each adapter's before-tool fidelity agrees with the matrix. In
   `ENGINE_CAPABILITY_MATRICES`, `toolPolicy` tracks Station's authored
   pre-tool policy chain rather than interactive approval callbacks, so
   `codex`, `copilot-sdk` and `muse` declare `toolPolicy: 'unsupported'` while
   still having `before-tool` decision `native` on their approval channels.
   The test checks that `toolPolicy` `partial` has `before-tool` decision
   `native` or `approximated`, and that `unsupported` has decision
   `unavailable` or `observational` unless the engine is explicitly listed as
   approval-only. The test must also
   check that `systemPrompt` and `instructionsInFirstTurn` agree with
   session-start context. *Exit:* `npm run conduit:conformance:check` covers
   eight rows, and changing one matrix cell without its constant fails the
   test.
2. **Conduit: `/acp` profile and binding.** Add `acpCapabilities(observed)`,
   `createAcpAdapter`, `acpPermissionOutcome` and `acpLifecycleEvent` for ACP
   v1, with an `adapter-contract` row and tests over the spec's option kinds
   and its cancellation rule. *Exit:* a Conduit release with `/acp`.
3. **Station: adopt `/acp`.** Build the `station-acp` adapter from
   `createAcpAdapter`, narrowed by Station. Pass the observed `initialize`
   facts. Replace the last step of `mapAcpDecisionToOutcome` with
   `acpPermissionOutcome`, keeping Station's grant and Kiro handling around
   it. *Exit:* the tool-policy tripwire and the ACP adapter tests pass
   unchanged, golden tests pin the selected `optionId` for each Station
   decision, and the report's ACP row is derived from Conduit's profile.
4. **Conduit: `/codex-app-server` profile and binding, plus a refreshed
   Codex hook profile.** *Exit:* a release. The hook profile's limitations
   name the hash-trust requirement.
5. **Station: adopt `/codex-app-server`** for decision building, keeping reply
   validation. *Exit:* existing Codex approval and wire tests pass, and the
   Codex row is derived from Conduit's profile.
6. **Conduit, then Station: `/claude-agent-sdk` binding and corrected
   `claudeCodeCapabilities`.** Station uses `claudeHookOutput` in
   `PreToolUse`, `PostToolUse` and `UserPromptSubmit`, and
   `claudePermissionResult` in `canUseTool`, keeping the frame tap and
   guardian logic. *Exit:* the Claude adapter tests and tripwire pass, and the
   matrix row for Claude is derived from Conduit's profile.
7. **Copilot SDK.** Decide the v2 upgrade (package rename) first. Then add
   the Conduit `/copilot-sdk` profile, and have Station adopt it for the
   permission handler. Wiring `onPreToolUse` is a separate Station decision
   behind the existing preview. *Exit:* a Copilot row derived from Conduit.
8. **Claude skill receipts.** Emit Conduit receipts from skill
   materialization into delivery metadata. Propose a bundle asset (several
   files under one id) to Conduit only if a second consumer needs it. *Exit:*
   the Claude row's `install.skill` is backed by `sandbox` install evidence
   from a probe that materializes into a temporary root.

Slices 2–7 can run in pairs (Conduit, then Station) independently of each
other after slice 1.

## 9. Proposed issues

Only the first Station and Conduit slices are filed: Station slice 1 (Station
items 1 and 2 below) is #6665, and Conduit slice 2 (the `/acp` profile, Conduit
item 1) is [kontourai/conduit#54](https://github.com/kontourai/conduit/issues/54). The
rest wait until this record is accepted.

**kontourai/conduit**

1. Add an ACP v1 protocol-surface profile and permission binding (`/acp`),
   with capabilities derived from observed `initialize` facts.
2. Let a report entry mark capability cells as observed rather than declared
   (`basis: declared | runtime_observation`), compatible with schema version 3
   readers.
3. Add a Codex app-server profile and approval binding
   (`/codex-app-server`).
4. Refresh `codexCapabilities` to Codex's current hook events.
5. Correct `claudeCodeCapabilities` (after-tool context, before-model
   decision) and add a `/claude-agent-sdk` binding.
6. Support Kiro CLI V3 hook names in `/kiro`.
7. Add a Copilot SDK v2 profile and permission and pre-tool bindings
   (`/copilot-sdk`).
8. Decide whether deny-reason delivery to the model is a declared fidelity.
9. Decide whether to support bundle assets and removal receipts (only with a
   second consumer).

**kontourai/station**

1. Describe every external harness as a Conduit adapter and add their
   host-bound rows to the runtime conformance report (slice 1).
2. Test `ENGINE_CAPABILITY_MATRICES` against the Conduit constants (part of
   slice 1).
3. Adopt Conduit `/acp` in the ACP permission path (slice 3).
4. Adopt Conduit `/codex-app-server` for Codex approval answers (slice 5).
5. Adopt the Claude Agent SDK binding (slice 6).
6. Decide the Copilot SDK v2 upgrade, then adopt `/copilot-sdk` (slice 7).
7. Emit Conduit receipts for Claude skill materialization (slice 8).
8. Use ACP `systemPrompt` where the agent advertises it, instead of
   first-turn text. This is a behavior change and needs a Feature Preview.
9. Consolidate pending-request bookkeeping across adapters (Station-only).
10. Consolidate session-grant memory across adapters (Station-only; high
    risk).
11. Investigate the incidental findings in [§11](#11-incidental-findings).

## 10. Open questions

- Should Conduit protocol profiles declare the channel's fidelity, with
  Station narrowing it as here, or should a consumer's use be the only
  evidence? This record proposes channel fidelity plus `host-bound` narrowed
  rows.
- For client-initiated phases (session start and before model on every
  protocol), is the client's ability to withhold the request a `decision`
  fidelity? This record says no and declares `unavailable`, so that
  `decision` always means an influence the host provides.
- Should Conduit model a wider grant scope (allow for the session, allow
  always)? This record says no: grants are policy. Bindings accept an
  explicit opt-in only where the wire requires a scoped answer (Codex
  permission requests).
- Should Station install engine-side hooks (Kiro, Gemini, Codex) to gain
  stop blocking and after-tool context, given trust prompts and writes into
  harness configuration? If so, Conduit needs a way to compose two channels.
- Should Station run its own OpenCode plugin from a Station-owned
  configuration directory, so that Conduit's OpenCode plugin profile
  applies, while still refusing project plugins?
- Is ACP v2 worth a second profile before any engine Station supports
  ships it?

## 11. Incidental findings

These came from reading the code for this record. None were tested, and they
are not part of the proposal.

- **Copilot may send ambient context twice.** The contract says
  `ambientContext` is "already composed into `input`"
  ([provider.ts:1749-1756](../../packages/contracts/src/provider.ts)), and
  orchestration composes it
  ([orchestration-service.ts:1793-1806](../../src-server/services/orchestration/orchestration-service.ts)).
  The Copilot adapter then prepends it again
  ([copilot-sdk-adapter.ts:757-759](../../src-server/providers/adapters/copilot-sdk-adapter.ts)).
- **ACP client file methods bypass the staged evaluator.** `fs/read_text_file`
  and `fs/write_text_file` check only that a path is absolute and normalized
  ([acp-bridge-client.ts:176-230](../../src-server/services/acp/acp-bridge-client.ts)).
  They are a client-side before-tool point that Station does not route through
  the staged evaluator. ACP engines run without a process sandbox, so this
  adds no access the engine lacks, but the path is not policy-checked.
- **Approval control uses the executable name, behavior uses the handshake.**
  `acpApprovalControl` keys on the command name
  ([engine-capability-matrix.ts:850-904](../../packages/contracts/src/engine-capability-matrix.ts)),
  while runtime behavior keys on `agentInfo` and `_meta`.
- **The Copilot matrix comment cites SDK 1.0.32**, while Station pins 1.0.34
  ([engine-capability-matrix.ts:1383-1390](../../packages/contracts/src/engine-capability-matrix.ts)).
- **Copilot per-tool session grants are unreachable from the card.**
  `ENGINE_APPROVAL_DECISIONS` gives Copilot `session:false`
  ([provider.ts](../../packages/contracts/src/provider.ts)). OpenCode's were
  restored to `session:'tool'`: both of its transports honour the per-action
  and session-wide grants.

## 12. Sources

Station (at `cfded76c8d`): the files linked above, chiefly
[engine-capability-matrix.ts](../../packages/contracts/src/engine-capability-matrix.ts),
[pre-tool-policy.ts](../../src-server/runtime/agents/pre-tool-policy.ts),
[tool-policy-delivery.md](../conformance/tool-policy-delivery.md),
[conduit-framework-adapter.ts](../../src-server/runtime/frameworks/conduit-framework-adapter.ts),
[station-runtime-conformance.md](../conformance/station-runtime-conformance.md),
the [ACP guide](../guides/acp.md) and the
[OpenCode native transport decision](../decisions/opencode-native-transport.md).

Conduit (at `6d3d0fe`, read only):
[README](https://github.com/kontourai/conduit/blob/6d3d0fe/README.md),
[CONTEXT.md](https://github.com/kontourai/conduit/blob/6d3d0fe/CONTEXT.md),
[concepts](https://github.com/kontourai/conduit/blob/6d3d0fe/docs/concepts.md),
[framework bindings](https://github.com/kontourai/conduit/blob/6d3d0fe/docs/framework-bindings.md),
[host conformance matrix](https://github.com/kontourai/conduit/blob/6d3d0fe/docs/host-conformance.md),
[`src/index.ts`](https://github.com/kontourai/conduit/blob/6d3d0fe/src/index.ts),
[`src/kiro.ts`](https://github.com/kontourai/conduit/blob/6d3d0fe/src/kiro.ts),
[`src/ai-sdk.ts`](https://github.com/kontourai/conduit/blob/6d3d0fe/src/ai-sdk.ts).

Protocols (read 2026-12-17):

- ACP:
  - [tool calls and permission requests](https://agentclientprotocol.com/protocol/tool-calls)
  - [prompt turn and cancellation](https://agentclientprotocol.com/protocol/prompt-turn)
  - [session setup](https://agentclientprotocol.com/protocol/session-setup)
  - [client system prompt stabilized](https://agentclientprotocol.com/announcements/client-system-prompt-stabilized)
  - [session config options](https://agentclientprotocol.com/protocol/session-config-options)
  - [extensibility](https://agentclientprotocol.com/protocol/extensibility)
  - [Agent Skills RFD](https://agentclientprotocol.com/rfds/agent-skills)
  - [v2 preview](https://agentclientprotocol.com/announcements/acp-v2-preview)
  - [v1 schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/schema/v1/schema.json)
- Codex:
  - [app-server](https://learn.chatgpt.com/docs/app-server)
  - [app-server protocol source](https://github.com/openai/codex/tree/main/codex-rs/app-server-protocol/src/protocol)
  - [hooks](https://learn.chatgpt.com/docs/hooks)
  - [skills](https://learn.chatgpt.com/docs/build-skills)
- Claude Agent SDK:
  - [TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript)
  - [hooks](https://code.claude.com/docs/en/agent-sdk/hooks)
  - [permissions](https://code.claude.com/docs/en/agent-sdk/permissions)
  - [skills](https://code.claude.com/docs/en/agent-sdk/skills)
- GitHub Copilot SDK:
  - [v2 breaking changes](https://github.com/github/copilot-sdk/blob/main/docs/v2-breaking-changes.md)
  - [Node.js README](https://github.com/github/copilot-sdk/blob/main/nodejs/README.md)
  - [hooks overview](https://github.com/github/copilot-sdk/blob/main/docs/hooks/hooks-overview.md)
- OpenCode:
  - [permissions](https://opencode.ai/docs/permissions/)
  - [OpenAPI document](https://opencode.ai/docs/openapi.json)
  - [plugin migration to V2](https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/build/plugins/migrate-v1.mdx)
- Kiro and Gemini:
  - [Kiro custom agent configuration](https://kiro.dev/docs/custom-agents/configuration-reference/)
  - [Kiro V3 hooks migration](https://kiro.dev/docs/cli/v3/hooks-migration/)
  - [Kiro ACP](https://kiro.dev/docs/cli/acp/)
  - [Gemini CLI hooks](https://github.com/google-gemini/gemini-cli/blob/main/docs/hooks/index.md)
  - [Antigravity ACP](https://antigravity.google/docs/cli/acp/)
