# @kontourai/station-shared

Compatibility re-exports and runtime helpers. Canonical API/domain ownership
lives in `@kontourai/station-contracts`. The shared root also exports selected
validation, guidance, portability and redaction helpers; it is not a type-only
or universally browser-safe barrel. Prefer each helper's explicit subpath.

New code should import stable cross-package types from the owning `@kontourai/station-contracts/*` module directly. The type sections below describe compatibility re-exports that remain available from `shared` while older call sites converge.

If you need a server-only provider interface such as `IBrandingProvider`, `IAuthProvider`, or `ILLMProvider`, do not add it to `shared`. Those belong in the focused `src-server/providers/*` modules instead.

For runtime helpers, use explicit subpaths:

- `@kontourai/station-shared/conversation-message` — `abortReasonForDisplay` explains an unfinished response in live and replayed chats. Use the original event reason for diagnostics.
- `@kontourai/station-shared/agent-message-frame` — agent-message framing and its read-side inverse; every message line is quoted under a fixed header. The server-recorded `clientOrigin.sender`, rather than framed text, identifies the sender. This grants no Session read, invocation or person authority.
- `@kontourai/station-shared/conversation-message` — message and part shapes, streamed item matching and tool result files. Live streams can use these helpers without loading the transcript projector.
- `@kontourai/station-shared/runtime-event-projection` — turns runtime events into messages and exposes `currentTurnObservationLoss` for the latest unresolved receipt. The existing part helper exports remain available here.
- `@kontourai/station-shared/parsers`
- `@kontourai/station-shared/delegation-files` — coded file-delivery refusals and batch name/size/data checks for CLI preflight and server materialization; validation supplies no staging or execution authority
- `@kontourai/station-shared/build`
- `@kontourai/station-shared/agent-plugin-review` — Node-only `inspectPluginReview(directory, binding?)` reads an [Agent Plugin review](agent-plugins.md#no-code-reviews), checks its Skill files and returns the package identity, choices and changes without reading a Station. `portableReviewSkill(text)` rebuilds selected Markdown with just name, description, license and compatibility in frontmatter. Review the remaining free text before sharing.
- `@kontourai/station-shared/http-upload` — Node HTTP receive deadlines shared by the API and serialized CLI listener; takes the media route policy as an argument and preserves socket keep-alive timeouts; `configureHttpKeepAlive` holds an idle connection for 65 seconds instead of Node's 5, so a polling client reuses it rather than opening a new one, and a reverse proxy with a 60-second idle limit closes its upstream connection before Node does; also owns the typed `UploadBodyLimitError` used by streamed body budgets and routes
- `@kontourai/station-shared/ui-document-policy` — the content-hashed build-asset pattern and the document Content-Security-Policy; the serialized CLI UI listener applies both (with its per-request script nonce), and the web build injects them into the service worker so offline caching and the offline shell follow the same rules
- `@kontourai/station-shared/page-reload` — decides about every reload for a missing file that nobody pressed: only when the page itself can be fetched and the caller doesn't hold it back (the app does once somebody has used the page); three in a run, then one when ten minutes are over or the network or the person is back. Self-contained: the app imports it, and the CLI sends it to the page for the watch over the entry script.
- `@kontourai/station-shared/visual-viewport` — browser-safe visual viewport geometry (height, page offset and the inset above the keyboard or Android system bars, intersected with the Android shell's reported visible height) as one subscription per window; the app and package dialogs read the same store
- `@kontourai/station-shared/dialog-surface` and `dialog-surface.css` — the SDK and Connect dialog lifecycle and viewport styling. The package panels declare their own accessible names. The React-free lifecycle supplies backdrop dismissal, background isolation and focus handling.
- `@kontourai/station-shared/strict-indexeddb` — one transaction against a single-store IndexedDB database that refuses a `readwrite` the browser would not commit with strict durability, closes on a version change and rejects with the caller's own errors; the browser relay authority and TURN credential custody and Connect's broker routing grants use it
- `@kontourai/station-shared/git`
- `@kontourai/station-shared/mcp` — also `setRemoteTransportFetchPolicy`, through which the server pins catalog-supplied remote servers to checked addresses
- `@kontourai/station-shared/git-no-global-config` — `NO_GLOBAL_GIT_CONFIG_ENV`, the environment (`GIT_CONFIG_GLOBAL` set to the empty string, `GIT_CONFIG_NOSYSTEM=1`) that makes a git step skip the global and system configuration files, as every offline repository-acquisition step and the workspace-package runner's non-content-policy steps use it. The sources a step still reads are the repository's own configuration (`.git/config`, and its worktree and include files) and the command line (`-c`, `GIT_CONFIG_COUNT` pairs the caller set). The empty string, not the null device (which Git for Windows cannot open as config) and not a file (a mutable input). It exports `omitEnv`, `overlayEnv`, `readEnv` and `foldEnvName`, which compare environment names the way the host does (case-insensitively on Windows), so an override replaces every spelling of the name and the child sees exactly one; a single layer that spells a name twice keeps the last spelling, and `readEnv` reports that one
- `@kontourai/station-shared/active-local-station` — Node-only `<home>/runtime/active-local.json`, the loopback API base and owner pid of the Station serving a home: owner-only atomic publish that replaces any existing record, owner-exact removal, and the reader `station environment offer` and `station core` use. `station start` publishes for its child; a desktop sidecar publishes for itself when its shell sets `STATION_PUBLISH_ACTIVE_LOCAL=1`
- `@kontourai/station-shared/owner-only-file` — Node-only reads and writes of files private to the current user under a Station home: refuses a link, a second name, another owner, group or other access and a path that changed while opening, checks again on the opened descriptor, and can take a file for exactly one reader
- `@kontourai/station-shared/host-enrollment` — the byte formats host enrollment's two proofs share between the host and its clients, and the paths of the request directory and the published pinned-listener port ([design](../design/local-host-trust.md#host-enrollment-the-one-mint))
- `@kontourai/station-shared/pinned-host-client` — Node-only client of the pinned local listener: resolves a home's identity certificate and port, sends a request only over TLS that chains to that key, and performs host enrollment
- `@kontourai/station-shared/tailscale` — Node-only Tailscale access shared by the server and CLI: the reviewed executable list (the macOS app bundle, then `tailscale` on PATH), a bounded non-throwing runner, and the MagicDNS and Serve-status readers, including `parseServeOwnedOrigins`, the rule for which Serve addresses serve only this Station
- `@kontourai/station-shared/remote-address-guard` — Node-only private and loopback address rules and `createAddressPinnedFetch`, which resolves each hostname once per connection, refuses any private answer unless allowed, and connects only to the checked addresses
- `@kontourai/station-shared/mcp-tool-selection` — browser-safe original/qualified/runtime MCP identities and selection matching
- `@kontourai/station-shared/model-names` — browser-safe comparison of two names for a model, so a short name and its full name count as the same, and whether a list of models offers a name
- `@kontourai/station-shared/thread-usage-tree` — the conversation usage tree fold and the per-engine rules for how a subagent's usage relates to its parent's
- `@kontourai/station-shared/usage-pricing-snapshot` — prices a usage observation from a captured snapshot for the receipt and reply projections. It preserves currency and price provenance without a catalog read.
- `@kontourai/station-shared/display-text` — re-exports `@kontourai/station-contracts/display-text` unchanged for existing callers: the browser-safe display form for untrusted text on a one-line surface (bidi controls removed, control characters as spaces, the line split approval surfaces share, and code-point truncation)
- `@kontourai/station-shared/display-reveal` — for raw views: `revealHiddenCharacters` and friends show hidden characters as visible `«U+XXXX»` tokens (a separate subpath so the one-line display form can ship in an entry bundle without it)
- `@kontourai/station-shared/release-version-order` — browser-safe Station release order (`compareStationReleaseVersions`), plus `clientVersionInHostOrder`, which writes a client build's version in the host stream's shape so a client can compare itself with the server it reaches
- `@kontourai/station-shared/authored-input` — browser-safe `isAuthoredInputContent(prompt, attachmentCount)`, the one rule for whether a turn start carries authored input (non-whitespace prompt or an attachment); the event store applies it inside its one input readability rule, which the Session inventory listing runs as a SQLite function and the exact input read applies, and the SDK applies it to that read's response
- `@kontourai/station-shared/triage-context` — Node-only triage context rules shared by `station triage` and the in-app troubleshoot route: the owner-only run directory under a given root's `cache/triage` (`$STATION_ROOT` by default; the server passes its home), bounded doctor/build/log summaries, both context validators, seed admission that refuses over-limit input, and `redactTroubleshootReportText` for issue text
- `@kontourai/station-shared/troubleshoot-playbook` — the bundled troubleshooting playbook constant, byte-identical to `troubleshoot-playbook.md` beside it
- `@kontourai/station-shared/managed-policy` — Node-only reading of the machine's [managed policy](../guides/managed-policy.md): the fixed per-OS file path, the source interface, the macOS configuration-profile source (`/usr/bin/plutil`) and the Windows registry source (advapi32 through `koffi`) with its owner and access-list checks, the no-link, regular-file and (for system sources) root-ownership checks, the 1 MiB bound, the duplicate-key refusal, the bounded fatal message, the `sha256:` fingerprint, the `STATION_MANAGED_POLICY_TEST_FILE` override (refused while a system policy is installed) and `ManagedPolicyInvalidError`, whose message starts with `STATION_MANAGED_POLICY_INVALID`. The document parser and summary live in `@kontourai/station-contracts/managed-policy`
- `@kontourai/station-shared/managed-policy-templates` — the Group Policy template (`station.admx`, `en-US/station.adml`) generated from the managed policy's control table, and the macOS `.mobileconfig` for a policy document; `station policy templates` writes them
- `@kontourai/station-shared/usage-semantics` — provider usage scope, the declared-usage-provider and context-occupancy-only checks, context validation and cache-inclusive token helpers; `usage-fold` retains the same exports alongside event accounting; `usage-lineage-fold` folds a conversation's Sessions per engine (`foldLineageUsageEvents`, `EngineUsageAggregate`)

The [export map](../../packages/shared/package.json) selects source files, mostly
`.ts` with a few `.mjs` Node leaves, and declares Node 24.x. See the
[package README](../../packages/shared/README.md) for distribution and build
requirements. The type excerpts below are not exhaustive replacements for their
owning declarations; import the canonical type rather than copying an interface.

The browser-safe `@kontourai/station-shared/html-reply-document` subpath builds
the restrictive page document and page-only proxy bootstrap used by the
[HTML reply sandbox](../decisions/html-replies.md). It also validates bounded page references for event-window projection. It
carries no MCP tool or session bridge and does not publish or store pages.

## Inspect a manifest-only review

The [regular-file reader](../../packages/shared/src/regular-file.ts) exposes
`readBoundedRegularBytesSync(path, maxBytes)` from
`@kontourai/station-shared/regular-file`. It returns a Buffer or null.
After checking that a package contains only its manifest, the review
inspector uses the exact bytes it parsed for `manifestOnlyPluginDigest(bytes)`
from `@kontourai/station-shared/plugin-tree-digest`. The digest identifies
the reviewed content. Inclusion in a distribution gives no permission to
install it, invoke an Agent or read work.

## Sample workspace

`@kontourai/station-shared/sample-workspace` exports
[`createSampleWorkspaceSeed(now?)`](../../packages/shared/src/sample-workspace/index.ts).
Pass a fixed date for repeatable captures or omit it to use the viewer’s clock.
The seed joins fictional Projects, Tasks and Sessions by ID and includes
transcripts, gate and review receipts, pending approvals, plan progress and
activity. Keep `isSample` and `sampleLabel` when adapting records for display.
The unpaired tour and the Gallery’s sample automation use the seed’s `firstRun`
selection. Learn atlas and static demo adapters can import the same subpath.

## Recorded MCP app results

`@kontourai/station-shared/mcp-app-result` exports
`isSuccessfulMcpResult`. This browser-safe predicate accepts a content-array
result whose `isError` is absent or false. It is only a cheap candidate filter:
the UI separately requires membership in a connected or shipped in-process tool-definition catalog,
and history retention requires a Station-owned completion stamp. Result metadata
cannot authorize either behavior or a resource read.
See [transcript previews](../design/mcp-ui-host.md#transcript-previews).

## Product telemetry

`@kontourai/station-shared/product-telemetry` is a Node-only leaf. It renders and
exports `PRODUCT_TELEMETRY_DATA_INVENTORY_REVISION` for the canonical data
inventory and `FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION` for that inventory plus
the Full disclosure wording revision and the sentence shown for each event. `USAGE_TELEMETRY_INVENTORY_REVISION`
is the deprecated acknowledgement compatibility export; use the explicit
acknowledgement name. Wording changes leave batch
and probe compatibility unchanged. It provides
`parseProductTelemetryBatch` for strict v1 receiver validation. It rejects
unsupported versions, stale inventory revisions, unexpected fields, invalid
timestamps, unclassified properties and invalid build provenance. It accepts
1–20 observations per batch; HTTP byte limits, source authentication, durable
commit, deduplication and namespace isolation belong to the receiver.
The contract shape and event constants live in
`@kontourai/station-contracts/product-telemetry`. Validation alone proves no
collection, consent, durable storage or deployed service.
`parseStationDailyPing` validates the declared Lite fields with the receiver's
public registry/release catalogs, or with `semver` version admission using the
same `mapRuntimeVersionToTelemetryVersion` validator as the sender. The broker's
source configuration chooses the policy; publication still uses a fixed catalog.
`custom` versions and `unknown` channel,
distribution and layouts values are explicit sentinels; unknown object keys
remain errors. The Lite inventory revision changes with these domain changes.
`parseTelemetryFeedback` accepts exactly publisher, fixed action and fixed reason
fields from the shared feedback contract, rejecting unknown fields and enums
and the local-only `skip` dismissal.
It adds no IDs, content or sender time. Receiver source binding, daily dedupe,
retention and operator-only counts belong to the
[Lite receiver](../../packages/telemetry-broker/README.md#lite-observations).


`mapRuntimeChannelToTelemetryChannel` preserves labels admitted by the telemetry
contract and returns undefined for unmapped labels, including retired runtime
`beta`. The historical `preview` wire dimension remains readable; current RCs
report Stable identity. Full omits an unmapped field; Lite supplies
`unknown` at its sender. `parseStationDailyPing` uses the receiver's configured
release list by default; the sender selects `semver` to admit valid versions
or `custom` without claiming catalog membership.
`mapRuntimeVersionToTelemetryVersion` preserves SemVer within the 64-character
bound and maps other running versions to `custom` before daily validation.
Source/fork versions can reuse a release version.

`parseProductTelemetryCommitReceipt` additionally requires the exact requested
event-ID set, valid timestamp and matching inserted/duplicate counts before a
sender can remove that batch. `parseProductTelemetryProbeRequest` and
`parseProductTelemetryProbeReceipt` validate the separate content-free
source/schema check. A compatible probe does not acknowledge disclosure,
create an installation identity or establish an accepted observation. These
parsers remain Node-only; the browser status SDK uses its own response boundary.

## Native relay link codec

`@kontourai/station-shared/native-relay-link` owns `nativeRelayLinkScheme`,
`encodeNativeRelayLink` and `parseNativeRelayLink`.
The [canonical implementation](../../packages/shared/src/native-relay-link.ts)
validates the closed native link envelope, channel scheme and bounded fragment
payload. Public route intent and installation-bound invitation parsing grant
no Station trust, Device, account or Project authority. Receiving invitation
secrets remains the native host's responsibility.

The SDK and server use this published Shared leaf; Connect's existing
`/native-relay-link` entry re-exports it for compatibility. There is one parser,
with the existing wire format and rejection rules. Use a package release that
contains the new subpath and a toolchain that handles its TypeScript source;
source availability is not publication or native delivery proof. See the
[link contract and custody boundary](connect.md#native-relay-link-publication).

## Skill experience validation

`@kontourai/station-shared/skill-experience-author` owns
`readValidatedSkillExperiences` and `validateAuthoredSkillExperiences`.
The reader returns typed definitions after closed-schema and bounded,
contained bundled Skill validation; the validation wrapper discards that result.
The author build and installed inventory use the same reader. It does not
activate a package, grant resources, or authorize execution. Installed identity
and current admission remain with the server's package journal/loader. See the
[experience contract](skill-experiences.md) for the exact bounds and refusal path.

## Skill experience authoring

`@kontourai/station-shared/skill-experience-workflow` exports local
`inspectSkillLibrary`, `skillExperiencePackageDigest` and
`readSkillExperienceReview`, `reviewSkillExperiencePackage`, plus the inspection/review types. These Node
filesystem helpers emit bounded source review leads and validate author
assertions against actual package/source/transcript bytes. They do not run a
model, grant tools, install a plugin or establish runtime/release qualification.
Use the [author learning path](../guides/authoring-skill-experiences.md) for
proposal, preview, evaluation and revision review.

## Input request helpers

`@kontourai/station-shared/input-request` is the one reader and validator for
`station.input-request/v1` (#3390), the contract every "something asks the
person a structured question" source maps into. Types come from
`@kontourai/station-contracts/input-request`.

- `readInputRequestForm` reads a stored form request strictly: an unknown key
  anywhere, a bound exceeded, a duplicate field or option, or any `decision`
  body is a refusal (null), never dropped. Every object is read by its own
  keys: one whose prototype is not `Object.prototype` or `null` (an
  `Object.create(...)` value, or a JSON `"__proto__"` key turned into a
  prototype) is refused, so no inherited property is ever read as data. A
  field may be named `constructor`, `toString` or any other ordinary name;
  `__proto__` is refused, because the request route's schema drops that key
  and an answer to it could never arrive. The MCP and harness adapters read
  each engine or server payload through the same own-key snapshots
  (`ownRecord`, `ownArray`) before mapping it. Raw MCP messages with a
  `__proto__` schema property are refused at the connection transport before
  SDK normalization, for legacy push requests and modern input-required results.
- `inputRequestFromRequestEvent` reads a `request.opened` event's
  `payload.inputRequest`, or a pre-#3390 stored `payload.questionnaire` or
  `payload.mcpElicitation`, adapted to a validated form.
- `validateInputRequestContent` validates accepted content against the form
  that was opened and throws the first problem, worded for the person. It
  returns a detached, null-prototype snapshot of exactly what it checked
  (each value read once), never the caller's object;
  `inputRequestContentProblems` returns every problem by field. Nothing is
  coerced or truncated. The browser renderer and the server's answer path run
  the same function; the server runs it whatever the client did.
- `approvalDecisionBody` derives an approval's `decision` body (allow once,
  an optional session allow, deny) from what a session answer would grant;
  `decisionOptionResponse` maps an option to the respond decision.
- `inputRequestFormRecord` supplies the same text for live and replayed form
  records. An agent's questions contribute their prompts in order, without
  answers. Plan reviews and tool server forms keep their message summary.
- `inputRequestOutcome` maps a `request.resolved` status to the transcript
  record's outcome.

A form carries MCP elicitation's field vocabulary (string with length/format
bounds, number, integer, boolean, choice, multi-choice, each with an
optional `default`) plus four Station extensions: a field `header` (a short
label of at most 64 characters, never blank when present), an option
`description`, `allowCustom` on choice fields, and `secret`. A custom answer stands in an
option's place as `{ "custom": "…" }`, so a field without `allowCustom` —
every MCP field — keeps plain MCP content. A `decision` is never read from a
payload, and a form can carry no effect: answering a decision is a grant and
keeps the approval's own authority path, while a form answer is data returned
to its source.

| Source | Maps to | Adapter | Can express |
| --- | --- | --- | --- |
| Claude `AskUserQuestion` | `form` | `src-server/providers/adapters/harness-questions.ts` | ≤4 choice/multi-choice fields with their `header`, custom answer always |
| Codex `item/tool/requestUserInput` | `form` | `src-server/providers/adapters/harness-questions.ts` | choice, or free text with no options; `header`; `isOther` custom; `isSecret` |
| Cursor `cursor/ask_question` (ACP) | `form` | `src-server/providers/adapters/harness-questions.ts` | choice/multi-choice fields; options named by id; no header, custom answer or secret |
| Grok `_x.ai/ask_user_question` (ACP) | `form` | `src-server/providers/adapters/harness-questions.ts` | choice/multi-choice fields, at least one option each, distinct question texts; no header, custom answer or secret |
| MCP `elicitation/create` (form mode) | `form` | `@kontourai/station-shared/mcp-elicitation` | the MCP restricted schema; no header, custom answer or secret |
| Tool approvals (every engine) | `decision` | `approvalDecisionBody`, derived at read time | deny, plus one-call and session choices where the adapter and request support them |

ACP permission requests are approvals and use the `decision` row. No other
source is implemented.

`@kontourai/station-shared/mcp-elicitation` holds only the MCP edge:
`inputRequestFromMcpElicitation` maps a form-mode request into a form,
refusing URL mode and anything outside the schema or over a bound.

`@kontourai/station-shared/harness-questions` is deprecated since 0.9.0 and
remains exported in 0.10.0 for compatibility. Use the `input-request` helpers
for new callers. `readHarnessQuestionnaire`,
`validateHarnessQuestionAnswers`, `harnessAnswerTexts` and
`harnessQuestionnaireFromInputRequest` keep the pre-#3390 shape working by
translating to and from a form; answers are validated only by
`validateInputRequestContent`.

## Request settlement

`@kontourai/station-shared/request-settlement` owns
[`requestIdsSettledByTurnAbort`](../../packages/shared/src/request-settlement.ts):
given one session's events in order, the ids of the requests their turn's
abort settled without a `request.resolved`. A recovery abort
(`turn.aborted` with `recoveryTerminal`) settles every unresolved request
opened since that turn started and before a different turn started; any
abort, or a
`turn.completed` with `finishReason: 'cancelled'`, settles only the requests
whose `request.opened` names that turn. It reads five fields and accepts
untyped event records. The server's session summary, attention feed and
request inspection apply it, as do the CLI's `approvals` and `operate`; a
client that folds `request.opened` / `request.resolved` itself should too.
The [Session API](session-api.md#respondtorequest) states the behavior.

---

## plugin types

### `PluginManifest`

Describes Station's normalized/legacy plugin shape. An Agent Plugins 1.0 file
stores Station-specific declarations under its owned extension namespace; the
raw portable document is not this interface. The host's format-aware manifest
owner validates and normalizes it; `readPluginManifest` below is only a legacy
JSON reader. See [plugin contracts](../../packages/contracts/src/plugin.ts).

```ts
interface PluginManifest {
  requiredSlots?: Partial<Record<'home' | 'chat', string>>; // inert preferences
  name: string;
  version: string;
  sdkVersion?: string;
  displayName?: string;
  description?: string;
  entrypoint?: string;
  serverModule?: string;
  workspacePanes?: WorkspacePaneDescriptor[];
  workspacePaneHost?: WorkspacePaneHostContributionV1;
  capabilities?: string[];
  permissions?: string[];
  agents?: Array<{ slug: string; source: string }>;
  layout?: { slug: string; source: string };
  layouts?: Array<{ slug: string; source: string }>;
  providers?: PluginProviderEntry[];
  tools?: { required?: string[] };
  dependencies?: PluginDependency[];
  knowledge?: { namespaces: KnowledgeNamespaceConfig[] };
  skills?: string[];
}

interface PluginProviderEntry {
  type: string;
  module: string;
  layout?: string;
}

interface PluginDependency {
  id: string;
  source?: string;
  version?: string; // exact opaque version, or '*'
}
```

### `PluginOverrides` / `PluginOverrideConfig`

Per-plugin runtime overrides (e.g. disabling specific agents).

```ts
interface PluginOverrideConfig {
  disabled?: string[];
}

type PluginOverrides = Record<string, PluginOverrideConfig>;
```

### `PluginPreview` / `PluginComponent` / `ConflictInfo`

Used by the plugin install preview API to report what a plugin would add and any conflicts.

```ts
interface PluginPreview {
  valid: boolean;
  error?: string;
  manifest?: PluginManifest;
  hasBundle?: boolean;
  components: PluginComponent[];
  conflicts: ConflictInfo[];
}

interface PluginComponent {
  type: 'agent' | 'command' | 'layout' | 'pane' | 'provider' | 'tool';
  id: string;
  name?: string; // declared display name, e.g. a Pane's `name`
  detail?: string;
  conflict?: ConflictInfo;
  skippable?: boolean; // false when the package cannot install without it
}

interface ConflictInfo {
  type: 'agent' | 'layout' | 'pane' | 'provider' | 'tool';
  id: string;
  existingSource?: string;
}
```

`hasBundle` reports whether the staged root plugin already contains
`dist/bundle.js`. Installation may build client code from `manifest.entrypoint`
even when this field is false; it does not establish runtime readiness.

## agent types

### `AgentSpec`

Full agent configuration loaded from an agent JSON file.

```ts
interface AgentSpec {
  name: string;
  prompt: string;
  description?: string;
  icon?: string;
  model?: string;
  region?: string;
  project?: string;
  execution?: AgentExecutionConfig;
  delegation?: AgentDelegationPolicy;
  maxSteps?: number | null;
  guardrails?: AgentGuardrails;
  tools?: AgentTools;
  commands?: Record<string, SlashCommand>;
  ui?: AgentUIConfig;
}

interface AgentGuardrails {
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stopSequences?: string[];
}

interface AgentTools {
  mcpServers: string[];
  available?: string[];
  autoApprove?: string[];
  askBeforeUse?: string[];
  unattendedAutoApprove?: string[];
  browser?: boolean;
}

interface SlashCommand {
  name: string;
  description?: string;
  prompt: string;
  params?: SlashCommandParam[];
}

interface SlashCommandParam {
  name: string;
  description?: string;
  required?: boolean;
  default?: string;
}

interface AgentUIConfig {
  component?: string;
  workflowShortcuts?: string[];
}

interface AgentQuickPrompt {
  id: string;
  label: string;
  prompt: string;
  agent?: string;
}
```

### `AgentMetadata`

Lightweight agent summary returned by list endpoints.

```ts
interface AgentMetadata {
  slug: AgentId;
  name: string;
  model?: string;
  updatedAt: string;
  description?: string;
  plugin?: string;
  project?: string;
  execution?: AgentExecutionConfig;
  ui?: AgentUIConfig;
  workflowWarnings?: string[];
}
```

---

## tool types

### `ToolDef`

Tool/integration configuration, ordinarily read from `integration.json` by the
helper below. The excerpt describes transport configuration, not permission to
launch a process or access a network endpoint.

```ts
interface ToolDef {
  id: string;
  kind: 'mcp' | 'builtin';
  displayName?: string;
  description?: string;
  transport?: 'stdio' | 'sse' | 'streamable-http';
  command?: string;
  args?: string[];
  endpoint?: string;
  env?: Record<string, string>;
  builtinPolicy?: {
    name:
      | 'station_bash'
      | 'station_file_editor'
      | 'station_http_request'
      | 'station_notebook';
    allowedPaths?: string[];
    timeout?: number;
  };
  permissions?: ToolPermissions;
  timeouts?: { startupMs?: number; requestMs?: number };
  healthCheck?: {
    kind?: 'jsonrpc' | 'http' | 'command';
    path?: string;
    intervalMs?: number;
  };
  exposedTools?: string[];
  /** #3279: each person connects their own account (see the API reference). */
  credentialOwnership?: { owner: 'principal'; allowInstanceFallback?: boolean };
}

interface ToolPermissions {
  filesystem?: boolean;
  network?: boolean;
  allowedPaths?: string[];
}
```

### `ToolMetadata`

Lightweight tool summary for list endpoints.

```ts
interface ToolMetadata {
  id: string;
  kind: 'mcp' | 'builtin';
  displayName?: string;
  description?: string;
  transport?: string;
  source?: string;
}
```

---

## Layout Types

### `LayoutConfig`

Stored layout definition with Project, principal, or instance ownership.

```ts
interface LayoutConfig {
  workspaceBinding?: 'repository';
  id: string;
  projectSlug?: string;
  owner?: LayoutOwner;
  type: string;
  name: string;
  slug: string;
  icon?: string;
  description?: string;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}
```

### `LayoutDefinition`

File-based layout definition (not project-scoped). Used by plugins.

```ts
interface LayoutDefinition {
  workspaceBinding?: 'repository';
  primary?: 'chat';
  presentation?: 'stack' | 'tabs';
  drillIns?: readonly string[];
  name: string;
  slug: string;
  icon?: string;
  description?: string;
  plugin?: string;
  requiredProviders?: string[];
  availableAgents?: AgentId[];
  defaultAgent?: AgentId;
  tabs: LayoutTab[];
  actions?: LayoutAction[];
  globalSkills?: LayoutSkill[];
}
```

`workspaceBinding` selects Project-derived repository resolution. It grants no
file access and does not supply a Project subject to personal layouts. See
[layout management](api.md#layout-management) for write admission and legacy
Coding behavior.

`primary`, `presentation` and `drillIns` are the layout contract fields
(#2995): a Chat centre, the stack host, and the panes the stack pushes. They
are parsed and refused by `parseLayoutPresentationDeclaration` in
`@kontourai/station-contracts/layout`. A stored `LayoutConfig` never carries
them; a layout read states them (see [layout management](api.md#layout-management)).

### `LayoutTab`

```ts
interface LayoutTab {
  id: string;
  label: string;
  component: string | LayoutComponentRef;
  icon?: string;
  description?: string;
  actions?: LayoutAction[];
  skills?: LayoutAction[];
}
```

### `LayoutAction`

```ts
interface LayoutAction {
  type: 'prompt' | 'inline-prompt' | 'external' | 'internal';
  label: string;
  icon?: string;
  agent?: AgentId;
  data: string;
}
```

### `LayoutSkill`

```ts
interface LayoutSkill {
  id: string;
  label: string;
  prompt: string;
  agent?: AgentId;
}
```

### `LayoutMetadata`

```ts
interface LayoutMetadata {
  id: string;
  slug: string;
  projectSlug?: string;
  owner?: LayoutOwner;
  type: string;
  name: string;
  icon?: string;
  description?: string;
  plugin?: string;
  tabCount?: number;
}
```

### `LayoutDefinitionMetadata`

```ts
interface LayoutDefinitionMetadata {
  slug: string;
  name: string;
  icon?: string;
  description?: string;
  plugin?: string;
  tabCount: number;
}
```

---

## knowledge types

### `KnowledgeNamespaceConfig`

```ts
type KnowledgeNamespaceBehavior = 'rag' | 'inject';

interface KnowledgeNamespaceConfig {
  id: string;
  label: string;
  behavior: KnowledgeNamespaceBehavior;
  description?: string;
  builtIn?: boolean;
  storageDir?: string;
  writeFiles?: boolean;
  syncOnScan?: boolean;
  enhance?: {
    agent: string;
    auto?: boolean;
  };
}
```

### `KnowledgeDocumentMeta`

```ts
interface KnowledgeDocumentMeta {
  id: string;
  filename: string;
  namespace: string;
  path: string;
  source: 'upload' | 'directory-scan' | 'sync';
  chunkCount: number;
  contentHash?: string;
  textLost?: true;
  sourceHash?: string;
  createdAt: string;
  updatedAt?: string;
  metadata?: Record<string, any>;
  eventId?: string;
  eventSubject?: string;
  enhancedFrom?: string;
  enhancedTo?: string;
  status?: 'raw' | 'enhanced';
}
```

---

## project types

### `ProjectConfig`

```ts
interface ProjectConfig {
  id: string;
  name: string;
  slug: string;
  icon?: string;
  iconDisabled?: boolean;
  derivedIcon?: string; // read-only display fallback
  repositoryDisplay?: string; // full canonical remote of primary resource
  description?: string;
  workingDirectory?: string;
  copyEngineChats?: boolean; // only false keeps other tools' chats out
  defaultProviderId?: string;
  defaultModel?: string;
  defaultAgent?: AgentId;
  defaultEmbeddingProviderId?: string;
  defaultEmbeddingModel?: string;
  similarityThreshold?: number;
  topK?: number;
  agents?: AgentId[];
  knowledgeNamespaces?: KnowledgeNamespaceConfig[];
  createdAt: string;
  updatedAt: string;
}
```

`defaultAgent` supplies the new-chat choice when there is no remembered Agent
for that Station access and project. The remembered choice takes precedence;
No project has its own remembered choice. Create/update requests accept `null`
to clear `defaultAgent`; stored and read configuration omit the cleared field.

`icon` is either a short glyph (an emoji or symbol of at most 16 UTF-16 code
units, with at least one visible character; no `/`, `\`, `:`, control
character, bidirectional control or unpaired surrogate; and no leading `~`) or
a base64 PNG, JPEG, WebP or ICO `data:` URL whose bytes match its type and
number at most 128 KiB. [`projectIconProblem`](../../packages/contracts/src/project.ts)
is that rule; `POST /api/projects` and `PUT /api/projects/:slug` refuse any
other value with 400, so a path or remote URL is never stored, and
`ProjectService` applies it to a new icon from any other caller. `''` or `null`
in an update request clears the icon, and the stored record then omits it and
sets `iconDisabled: true`. Choosing an explicit icon enables display again. An update
that does not name `icon` leaves the stored one alone, including an older value
the rule now refuses; the UI does not draw such a value.

`agents` is optional by design: `undefined` means the project can use all
known agents, while an explicit empty array means the project exposes no agents.
Stale agent references are surfaced as integrity diagnostics instead of being
silently deleted from project configuration.

### `ProjectMetadata`

```ts
interface ProjectMetadata {
  id: string;
  slug: string;
  name: string;
  icon?: string;
  iconDisabled?: boolean;
  derivedIcon?: string; // read-only display fallback
  repositoryDisplay?: string; // full canonical remote of primary resource
  repositorySource?: ProjectRepositorySource;
  description?: string;
  hasWorkingDirectory: boolean;
  workingDirectory?: string;
  copyEngineChats?: boolean; // see ProjectConfig
  layoutCount: number;
  hasKnowledge: boolean;
  defaultApprovalMode?: ProjectChatApprovalPosture;
  defaultApprovalModeSelection?: ProjectChatDefaultSelection;
  defaultProviderId?: string;
  defaultAgent?: AgentId; // saved Agent new chats here start on
  position?: number;
  lifecycle?: ProjectLifecycle; // paused or archived; absent is active
}
```

The operator's Project list includes saved approval fields and the saved
default Agent when set; an engine page's **Default for** reads that Agent to
name the Projects that start on the engine. Read
`GET /api/projects/:slug/chat-defaults` for the mode resolved for the caller,
including their last-used mode when the Project uses that setting.

Operator Project lists and details may return `derivedIcon` from repository
artwork under 12 KiB without saving it. Explicit `icon` and `iconDisabled` take
precedence. `repositoryDisplay` carries the manifest primary Git remote, with
`repositorySource` as a fallback only when no manifest exists. These display
fields do not match Projects across Stations.

### `ProjectRunLocations`

```ts
type ProjectRunLocations = Record<string, ProjectRunsAt>;

type ProjectRunsAt =
  | { kind: 'folder'; path: string }
  | { kind: 'execution-root'; path: string }
  | { kind: 'none' }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'unchecked'; reason: string };
```

`GET /api/projects/run-locations` returns `ProjectRunLocations`: each
Project's `ProjectRunsAt` by slug. It is a separate read from `GET
/api/projects` and `/api/boot`'s `projects` section, which never carry it, so
the Project list never waits on a project folder. The start composer reads it
only while it is open and names the stored folder until it answers. It is for
the operator only: a shared member gets an empty map.

`ProjectRunsAt` is the directory the project resolves to on this Station, from
the records the session start reads: the manifest, its binding, the working
directory and the manifest's `executionRoot`. The identity is not verified: the
start's git identity check is skipped, so a checkout of a different repository
still reads as its directory here, and the start refuses it. It is not where
every chat runs either: a chat in a worktree-isolated project runs in its own
worktree. `none` means the project has no directory, so the agent decides: the
home folder, an ACP connection's folder, or a private folder Station makes.
`unavailable` means a start would be refused (a missing folder or binding, an
execution root outside its checkout), and `reason` says why. `unchecked` means
Station did not find out this time: the folder did not answer within the read's
per-project time limit, or other folders were still being checked. It is not a
refusal. The start composer shows the stored folder as not checked yet and lets
the start resolve it.

The read checks folders asynchronously and answers within that limit even when
a drive does not respond, but a check on a drive that does not respond still
holds one of the server's file-system threads (four by default,
`UV_THREADPOOL_SIZE`) until the drive answers. So Station never has more than
three folder checks out at once, which with the default pool always leaves a
thread for the rest of the server. A check of a folder that is already being
checked joins it, and further checks wait their turn within their project's
limit. A project whose folder never got a turn reads `unchecked` with a reason
that says so. While three folders on drives that do not respond are still being
checked, no other folder gets a turn, so every project with a folder reads
`unchecked` until one of those drives answers.

---

## provider types

### `ProviderConnectionConfig`

```ts
interface ProviderConnectionConfig {
  id: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
  capabilities: ('llm' | 'embedding' | 'vectordb')[];
}
```

### `LayoutTemplate`

```ts
interface LayoutTemplate {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  type: string;
  config: Record<string, unknown>;
  createdAt: string;
}
```

---

## notification types

Re-exported from `@kontourai/station-contracts/notification` for compatibility.
`delivered` is the notification service's record state, not a receipt that a
browser or phone displayed it. For example, an immediate record receives
`deliveredAt` when it is stored, before downstream surface delivery.
The service preserves scheduled delivery and expiry beyond Node's
approximately 24.9-day timer range by waking in bounded intervals and
rechecking the persisted deadline. Replacing a record's schedule retires
the earlier wakeup.

```ts
type NotificationStatus =
  | 'pending'
  | 'delivered'
  | 'dismissed'
  | 'expired'
  | 'actioned';
type NotificationPriority = 'low' | 'normal' | 'high' | 'urgent';

interface NotificationAction {
  id: string;
  label: string;
  variant?: 'primary' | 'secondary' | 'danger';
}

interface Notification {
  id: string;
  source: string;
  category: string;
  title: string;
  body?: string;
  priority: NotificationPriority;
  status: NotificationStatus;
  scheduledAt?: string | null;
  deliveredAt?: string | null;
  ttl?: number;
  actions?: NotificationAction[];
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}
```

The current unified envelope lives at `metadata.envelope`; it adds source,
audience, urgency, target and read/dismiss markers without replacing these
legacy top-level fields. Read it with `readNotificationEnvelope` from
`@kontourai/station-shared/notification-envelope`. Missing, unknown-version or
malformed envelopes return `undefined`. Valid v1 reads ignore unknown keys;
an unknown source or audience kind forces silent presentation, and an unknown
target kind drops that target. A `path` target must be a same-origin Station
path (`isRelativeStationPath`) whose normalized form also stays on Station:
dot segments that collapse to `//host` (`/..//host`, `/%2e%2e//host`) make the
envelope malformed, as do a fragment and an `openedNotification` parameter
(opening a link that names a record marks it read; only the server's OS-alert
links may).

Trusted in-process producers use `parseNotificationEnvelopeForWrite`: exact
keys, known kinds, and no producer-authored read/dismiss markers. A `principal`
audience needs a well-formed human principal ID and Project ID; an agent source
that names a Project must agree with it. Older principal envelopes without a
Project ID remain readable but cannot be written. Passing the parser is shape
validation, not caller authorization: the notification service rechecks
membership before writing the private feed. It also derives session metadata
from the envelope. See the
[parser](../../packages/shared/src/notification-envelope.ts),
[service](../../src-server/services/notifications/notification-service.ts), and
[UI reader](../../src-ui/src/components/notifications/NotificationEnvelopeControls.tsx).

---

## scheduler types

Re-exported from `@kontourai/station-contracts/scheduler` for compatibility.

```ts
interface SchedulerJob {
  name: string;
  provider: string;
  prompt: string;
  cron?: string;
  schedule?: SchedulerSchedule;
  agent?: string;
  target?: SchedulerAutomationTarget; // runs in a conversation, any engine
  projectId?: string;                  // alternative to a conversation target
  projectHold?: 'unavailable' | 'paused-or-archived' | 'preview-off'; // read-only
  createdBy?: { userId: string };      // read-only
  consecutiveFailures?: number;        // read-only, derived from runs
  lastSuccessAt?: string;              // read-only
  recentOutcomes?: { outcomes: SchedulerRunOutcome[]; more: boolean }; // read-only, last 12 runs
  pausedItself?: { failures: number; at: string; reason?: string; reasonsDiffered?: boolean }; // read-only, set by repeated failures
  enabled: boolean;
  retryCount?: number;
  retryDelaySecs?: number;
  lastRun?: string;
  nextRun?: string;
}

interface SchedulerLogEntry {
  id: string;
  job: string;
  runTarget?: SchedulerAutomationTarget | null; // claim target; absent on older runs
  startedAt: string;
  completedAt?: string;
  success: boolean;
  durationSecs?: number;
  output?: string;
  error?: string;
  state?: 'running' | 'completed' | 'failed' | 'indeterminate';
  skipped?: 'late' | 'chat-waiting' | 'chat-busy'; // recorded missed, or taken out of its chat's queue; not a failure
  interrupted?: 'waiting' | 'working'; // Station restarted during it; state is 'indeterminate', not a failure
}

interface SchedulerEvent {
  event: 'job.started' | 'job.completed' | 'job.failed' | 'job.retrying'
    | 'job.deferred' | 'job.missed' | 'job.skipped' | 'job.interrupted' | 'monitor.observed' | 'monitor.actionable'
    | 'monitor.blocked' | 'monitor.terminal' | 'monitor.restarted' | 'monitor.resolved';
  job: string;
  provider?: string;
  id?: string;
  reason?: 'scheduler_concurrency_limit';
  disposition?: SchedulerDeferralDisposition;
}

interface SchedulerProviderStats {
  jobs: Array<{
    name: string;
    total: number;
    successes: number;
    failures: number;
    success_rate: number;
  }>;
}

interface SchedulerProviderStatus {
  running: boolean;
  jobCount: number;
  lastTickAt?: string | null;
  healthy?: boolean;
}
```

These excerpts omit monitor and additional execution fields. Import
`SchedulerSchedule`, `SchedulerDeferralDisposition` and the complete records
from [the scheduler contract](../../packages/contracts/src/scheduler.ts).
An event shape or a configured job is not evidence that a provider executed it.

---

## build utilities

Constants and helpers for plugin bundling.

### `SHARED_EXTERNALS`

Module names resolved by plugin bundles through `window.__station_ai_shared`.
The [host bridge](../../src-ui/src/core/pluginSharedRuntime.ts) installs React,
React Query and debug eagerly, and loads the remaining namespaces on demand.
[PluginRegistry](../../src-ui/src/core/PluginRegistry.ts) awaits that work before
injecting a bundle. Page-level callers must first await
`window.__station_ai_shared_ready()`; an immediate SDK namespace read after boot
is not guaranteed.

```ts
const SHARED_EXTERNALS: string[]
// ['react', 'react/jsx-runtime', '@kontourai/station-sdk', '@tanstack/react-query', ...]
```

### `SHARED_EXTERNALS_REGEX`

esbuild filter regex matching all shared externals.

### `RUNTIME_SHIM`

Runtime `require()` shim injected as a banner in plugin bundles. It resolves
known externals through the host map; an unknown module logs a warning and
returns an empty object. That fallback does not provide the missing API.

### `registrationFooter(pluginName: string): string`

Returns JS code that registers plugin exports on `window.__station_ai_plugins`. Injected as a footer in plugin bundles.

---

## app config

### `AppConfig`

Top-level application configuration (`app.json`).

```ts
interface AppConfig {
  region?: string;
  defaultModel: string;
  invokeModel: string;
  structureModel: string;
  runtime?: 'voltagent' | 'strands';
  systemPrompt?: string;
  templateVariables?: TemplateVariable[];
  defaultChatFontSize?: number;
  registryUrl?: string;
  gitRemote?: string;
}

interface TemplateVariable {
  key: string;
  type: 'static' | 'date' | 'time' | 'datetime' | 'custom';
  value?: string;
  format?: string;
}
```

---

## api contracts

`@kontourai/station-shared` re-exports these runtime/session shapes for compatibility, but canonical ownership now lives in `@kontourai/station-contracts/runtime`.

### `ToolCallResponse`

`POST /agents/:slug/tools/:toolName`

```ts
interface ToolCallResponse {
  success: boolean;
  response?: unknown;
  error?: string;
  metadata?: { toolDuration?: number };
}
```

### `AgentInvokeResponse`

`POST /agents/:slug/invoke`

```ts
interface AgentInvokeResponse {
  success: boolean;
  response?: string;
  error?: string;
  toolCalls?: Array<{ name: string; arguments: unknown; result?: unknown }>;
}
```

---

## session / memory types

These are legacy compatibility shapes from the
[runtime contract](../../packages/contracts/src/runtime.ts). `SessionMetadata`
and `MemoryEvent` do not describe the canonical orchestration event stream or
its durable Session identity. The required numeric fields in `ConversationStats`
also differ from the current `ConversationStatsResponse`: that API allows
unreported measurements to be absent. Use its parser and measurement provenance
instead of filling missing engine observations with zero. See
[conversation measurements](contracts.md#conversation-measurements).

```ts
interface WorkflowMetadata {
  id: string;
  label: string;
  filename?: string;
  lastModified?: string;
}

interface SessionMetadata {
  sessionId: string;
  lastTs: string;
  sizeBytes?: number;
}

interface MemoryEvent {
  ts: string;
  sessionId: string;
  actor: 'USER' | 'ASSISTANT' | 'TOOL';
  content: string;
  meta?: Record<string, unknown>;
}

interface ConversationStats {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  turns: number;
  toolCalls: number;
  estimatedCost: number;
}

enum AgentSwitchState {
  IDLE = 'IDLE',
  WAITING = 'WAITING',
  TEARDOWN = 'TEARDOWN',
  BUILD = 'BUILD',
  READY = 'READY',
}
```

---

## provider interfaces

For the complete listing, including optional publisher artwork and steps,
see [the catalog contract](contracts.md) and [listing limits](../guides/plugins.md#kontour-ai).

Provider-facing data shapes. These are not the server provider factory or
registration interfaces; those remain at the owning server boundary.

```ts
interface RegistryItem {
  id: string;
  displayName?: string;
  description?: string;
  version?: string;
  status?: string;
  installed: boolean;
}

interface InstallResult { success: boolean; message: string; }

interface AuthStatus {
  provider: string;
  status: 'valid' | 'expiring' | 'expired' | 'missing' | 'not-configured';
  expiresAt: string | null;
  message: string;
}

interface RenewResult { success: boolean; message: string; }

interface UserIdentity {
  alias: string;
  name?: string;
  title?: string;
  email?: string;
  profileUrl?: string;
}

interface UserDetailVM {
  alias: string;
  name: string;
  title?: string;
  team?: string;
  manager?: { alias: string; name?: string };
  email?: string;
  location?: string;
  avatarUrl?: string;
  profileUrl?: string;
  badges?: string[];
  tenure?: string;
  directReports?: number;
  extra?: Record<string, unknown>;
}

interface Prerequisite {
  id: string;
  name: string;
  description: string;
  status: 'installed' | 'missing' | 'error';
  category: 'required' | 'optional';
  source?: string;
  installGuide?: {
    steps: string[];
    commands?: string[];
    links?: string[];
  };
}
```

`not-configured` is an explicit provider-status value, not a successful request
authentication verdict. These legacy status/display shapes do not establish a
Device grant, deployment account session or Project membership.

---

## utility functions

### `readPluginManifest(dir: string): PluginManifest`

Reads JSON from `plugin.json`. Missing files and invalid JSON throw. This helper
returns a typed cast; it does not validate the schema, normalize Agent Plugins
namespaces, approve code or perform installation admission.

```ts
import { readPluginManifest } from '@kontourai/station-shared/parsers';

const manifest = readPluginManifest('/path/to/my-plugin');
console.log(manifest.name, manifest.version);
```

### `readIntegrationDef(toolsDir: string, id: string): ToolDef`

Reads `<toolsDir>/<id>/integration.json`. Missing files and invalid JSON throw.
Like the other simple readers, this is a typed JSON cast, not schema validation
or a path-containment boundary. Call it only with paths the caller has admitted.

```ts
const tool = readIntegrationDef('/project/.station/integrations', 'my-mcp-server');
```

### `readAgentSpec(path: string): AgentSpec`

Reads and parses an Agent JSON file at the given path; missing or invalid JSON
throws. It does not validate the Agent request schema.

### `readLayoutConfig(path: string): LayoutDefinition`

Reads a file-based layout JSON document. Like the other simple readers, it
parses JSON rather than proving the declared type. It is not a project-owned
`LayoutConfig` record with persisted ownership/timestamps.

### `resolvePluginIntegrations(pluginDir: string, toolsDir: string): Map<string, ToolDef>`

Walks the legacy/root `agents` declaration, collects `mcpServers` references,
and reads a map of `toolId → ToolDef`. Missing Agent files are skipped;
integration read/parse failures are swallowed. Invalid Agent JSON still throws.
An empty result is therefore not proof of a complete valid inventory. It does
not normalize portable manifests. The
[CLI development MCP caller](../../packages/cli/src/dev/mcp.ts) uses this map;
it returns no manager when the map is empty.

```ts
const tools = resolvePluginIntegrations('/path/to/plugin', '/project/.station/integrations');
for (const [id, def] of tools) {
  console.log(id, def.transport);
}
```

### `listIntegrationIds(toolsDir: string): string[]`

Returns the IDs of all integrations in a directory (subdirectories that contain an `integration.json`). Returns `[]` if the directory does not exist.

```ts
const ids = listIntegrationIds('/project/.station/integrations');
// ['my-mcp-server', 'another-tool']
```

### `copyPluginIntegrations(pluginDir: string, projectIntegrationsDir: string): string[]`

Copies checked integration trees from `<pluginDir>/integrations/` into the
destination. For copied directories it rejects nested symlinks, nonempty `env`,
`secretEnv` or `storedEnvNames`, invalid executable tokens and an existing target
not owned by this plugin. These are specific checks, not a complete ToolDef
schema validator or a scan for every possible secret field. Nondirectory entries
at the integration root are skipped.
An existing plugin-owned target is replaced using staged rollback handling;
it is not silently skipped. The returned IDs describe copied files, not live
MCP connections or permission grants. Use the host installation path for live
plugin lifecycle and consent. This function writes the plugin's bytes as they
are, including any `untrustedContentChanges`. Station's host paths (install,
update and rollback) call it only to stage into a private directory, then
publish through `publishPluginIntegrations`, which applies the integration
invariants and receipts under each integration's lock. The same publisher
also checks OAuth client issuer/endpoint rules and refuses bundled secret-binding
references and Station identity sidecars; recovery validates restored definitions
through that boundary too
([design](../design/mcp-subregistry-curation.md#untrusted-content-and-outbound-tools)).

```ts
const copied = copyPluginIntegrations('/path/to/plugin', '/project/.station/integrations');
console.log('installed integrations:', copied);
```

### `gitCommand(env?: NodeJS.ProcessEnv): string`

The git program to start with `env`: `git`. On a Mac whose only git is Apple's
stand-in for the developer tools, it is `MISSING_GIT`, a path that does not
exist, so starting it fails with `ENOENT` as on a computer without git and
macOS opens no "install the command line developer tools" window. The tool
folders are looked at on each call, so tools installed later in Apple's
standard places are used without a restart. The first `git` on the search path
that can be started decides, with links followed (`programAt(path)`): a link to
the stand-in counts as the stand-in, and a relative folder doesn't count.
Everything in Station that starts git names it through this function.
`gitProgram(env)` is that program by its full path, except on Windows.

### `resolveGitInfo(hint?: string)`

Resolves git metadata (root, branch, short hash, remote) from the current working directory or an optional hint path. Falls back through `process.argv` for bundled server environments.

```ts
const { gitRoot, branch, hash, remote } = resolveGitInfo();
// { gitRoot: '~/dev/...', branch: 'main', hash: 'a1b2c3d', remote: 'git@...' }
```

Throws if not inside a git repository.

### `buildPlugin(pluginDir: string, mode?: 'production' | 'dev'): Promise<BuildResult>`

Builds a declared entrypoint with esbuild into `dist/bundle.js`, or
`dist/bundle-dev.js` with inline sourcemaps in dev mode. A missing entrypoint
returns `{ built: false }`; there is no fallback to `build.mjs`, `build.sh` or
arbitrary package scripts. `manifest.build` is refused by this helper.

The [builder](../../packages/shared/src/build.ts) owns containment and dependency
preparation. Managed workspace builds require the managed dependency setup;
standalone plugins use the helper's constrained npm preparation. This can write
dependencies and outputs. Its exact external allowlist includes root SDK and
the SDK agent/client/voice entries, not every SDK subpath. A build does not install,
authorize or activate a plugin. `--dev` in the example build file selects one
build; it is not a watcher.

Portable Agent Plugins can also declare inert visual Skill definitions. The
author builder validates their referenced files and exact bundled Skill identity
before bundling or returning a no-bundle result. See the
[authoring contract](skill-experiences.md) for bounds, refusal diagnostics, and
the separate runtime activation work.

```ts
interface BuildResult {
  built: boolean;
  bundlePath?: string;
  cssPath?: string;
  warnings?: string[];
}
```

```ts
const result = await buildPlugin('/path/to/plugin');
if (result.built) console.log('bundle at', result.bundlePath);
```

---

## mcp helpers

Located in `@kontourai/station-shared/mcp`, not re-exported from the package root.
These low-level Node connection helpers are not Station's installation,
credential-consent or sandbox boundary. Calling them can spawn configured
processes or make network requests; the examples require caller-owned fixtures
or explicitly configured integrations.

The browser-safe `@kontourai/station-shared/mcp-ui-csp` leaf constructs resource
policy separately from these Node transports. It filters URL schemes and emits
directives; that alone is not complete CSP source-expression validation or
browser network-containment proof. `MCP_UI_NETWORK_BOOTSTRAP_TAG` disables direct
peer/ICE constructors before authored code in the shared wrappers. Nested srcdoc
can obtain fresh constructors, so this does not guarantee network isolation.
Frame source declarations are refused. See the [MCP host boundary](../design/mcp-ui-host.md#resource-loading-and-policy).

### types

```ts
interface MCPToolInfo {
  name: string;         // prefixed: "{serverId}_{toolName}"
  originalName: string; // raw name from MCP server
  serverId: string;
  description?: string;
  inputSchema?: any;
}

interface MCPConnection {
  client: Client;       // @modelcontextprotocol/client
  serverId: string;
  tools: MCPToolInfo[];
  negotiation: MCPNegotiation;
  close: () => Promise<void>;
  disconnect: () => Promise<void>;
  isUsable?: () => boolean;
  /** The server's current catalog; undefined while other work is under way. */
  readTools?: (timeoutMs: number) => Promise<MCPToolInfo[] | undefined>;
}

interface MCPManagerOptions {
  onStatus?: (serverId: string, status: 'connected' | 'failed', error?: string) => void;
}
```

The options excerpt omits optional transport, authentication-provider and
negotiation callbacks. Import the canonical type from the MCP subpath when
implementing those hooks.

### `connectMCP(def: ToolDef, opts?: MCPManagerOptions): Promise<MCPConnection>`

Creates and connects an MCP client from a normalized `ToolDef`. Supports
`stdio`, `sse`, and `streamable-http` transports. It asks for automatic protocol
negotiation and then calls `listTools` without a cursor. The pinned MCP client
aggregates pages on that path, with its default 64-page bound. Station maps that
response into a connection-local catalog; it does not refresh that stored
`tools` array when the server later changes its catalog.

The `connected` status callback fires after transport connection and before
tool discovery. Discovery can still fail and produce a later `failed` callback;
await the returned connection before using its catalog. `onNegotiated` receives
the SDK's protocol version/era, server capabilities, extension IDs and optional
discovery result, not a guarantee that every advertised capability works.

```ts
import { connectMCP } from '@kontourai/station-shared/mcp';
```

```ts
import { connectMCP } from '@kontourai/station-shared/mcp';

const conn = await connectMCP({
  id: 'my-server',
  kind: 'mcp',
  transport: 'stdio',
  command: 'node',
  args: ['./server.js'],
});

console.log(conn.tools.map((t) => t.name));
await conn.close();
```

### `callTool(conn: MCPConnection, toolName: string, args?: Record<string, unknown>): Promise<any>`

Calls a tool on an existing connection. Accepts both prefixed (`"server_tool"`) and raw (`"tool"`) names.

```ts
const result = await callTool(conn, 'my-server_list_files', { path: '/tmp' });
```

This helper returns the MCP result as supplied by the client. It does not turn
`isError` content into an exception or apply Station's tool permission policy.
Callers must interpret the result and retain their own authorization boundary.

### `MCPManager`

Manages a pool of MCP connections for multiple tool definitions.

```ts
const manager = new MCPManager({
  onStatus: (id, status, err) => console.log(id, status, err),
});

await manager.connectAll(toolDefs);

// list all tools across all connections
const tools = manager.listTools();

// call a tool by prefixed name
const result = await manager.callTool('my-server_list_files', { path: '/tmp' });

// get a specific connection
const conn = manager.getConnection('my-server');

// shut everything down
await manager.closeAll();
```

**methods**

| method | description |
|---|---|
| `connectAll(defs: ToolDef[]): Promise<void>` | Attempts all `kind: 'mcp'` defs with `Promise.allSettled`. Completion does not prove every connection succeeded; connection status callbacks and the retained pool must be inspected. |
| `listTools(): MCPToolInfo[]` | Returns all tools across all active connections. |
| `callTool(prefixedName: string, args?): Promise<any>` | Routes a call to the owning connection. Throws if tool not found. |
| `getConnection(serverId: string): MCPConnection \| undefined` | Returns the connection for a specific server. |
| `closeAll(): Promise<void>` | Resets local connection custody and clears the pool only after settlement. Throws a custody error when cleanup has not settled. |

**transport selection**

| `transport` value | requirement |
|---|---|
| `stdio` | `command` required |
| `sse` | `endpoint` required |
| `streamable-http` | `endpoint` required |
| `process` (legacy) | treated as `stdio` |
| omitted | inferred as `stdio` if `command` is set |

Stdio children inherit the host process environment plus the definition's
overrides and optional working directory. Station filters [reserved credential
names](env-vars.md#server) from both sources. Bind the tool's own credential
under a name the tool supports. In launch arguments, Station expands only
references identified as secure by the caller, using the definition's
filtered environment values. A missing or empty secure value
stops launch before a child starts. An unexpected argument classification
error also stops launch before the child receives any arguments. So does a
reference to a field the definition lists in `requiredEnvNames` but never
saved, which throws `UnsavedToolServerSecureFieldError`.

`createWorkloadOwnedStdioTransport(parameters, { values, names, required })` applies the
same argument handling for a caller that owns its child's workload. It returns
the transport and the prepared `launch`, which the caller retires with
`ownWorkloadTransport` from `@kontourai/station-shared/child-workload`. The
Strands runtime uses it for its stdio tool servers. Pass the definition's
`requiredEnvNames` as `required`. It throws `UnsavedToolServerSecureFieldError`,
`ToolServerArgumentClassificationError` or `MissingToolServerArgumentValueError`
before it prepares a workload. The transport's parameters keep the placeholder,
and a failed spawn's error carries no argv. See the
[Strands custody caller](../../src-server/runtime/frameworks/strands-mcp-custody.ts).

Streamable HTTP applies literal headers only at the configured origin, lets
SDK headers take precedence, and refuses redirects. The SSE constructor receives the OAuth provider but not
`ToolDef.headers`; do not assume the transports have identical header behavior.
These are low-level transport choices, not installation consent.

Owners that need to retain cleanup through partial connection or OAuth failure
use `prepareMCPConnection` and `MCPLocalConnectionCustody`. Retirement fences
new local operations before waiting for existing ones. A pending or failed
close remains owned; a bounded cleanup return does not mean a child process,
its descendants or a remote effect has stopped. The simple CLI development
host uses `MCPManager`, while Station's runtime supplies its own custody owner.
See the [connection factory](../../packages/shared/src/mcp-connection.ts),
[custody owner](../../packages/shared/src/mcp-local-custody.ts),
[CLI caller](../../packages/cli/src/dev/mcp.ts), and
[Station MCP composition](../../src-server/runtime/mcp/mcp-manager.ts).


## Plugin publisher telemetry

`@kontourai/station-shared/plugin-telemetry` is a Node-only leaf for strict
`parsePublisherTelemetryDeclaration`, `parsePluginDailyPing(payload, declaration, namespacedPublisher)`,
count bucketing, namespaced publisher IDs and inventory fingerprints. The Node-only `public-network` subpath shares the development proxy public-address validator and pinned lookup with plugin telemetry; it validates every resolved DNS answer. It exports
`PLUGIN_TELEMETRY_DATA_REVISION` separately from Station's built-in data revision.
The parser is reusable by a future broker lane; importing it does not enable
broker acceptance. See [Publisher analytics](../guides/plugins.md#publisher-analytics)
and the [owning source](../../packages/shared/src/plugin-telemetry.ts).
