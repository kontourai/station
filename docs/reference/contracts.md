# @kontourai/station-contracts

Canonical cross-package contract ownership for Station.

Use `@kontourai/station-contracts/github-tool` for the detected GitHub CLI,
download details and setup failures. `@kontourai/station-contracts/track-changes`
describes the first Git snapshot of a Project folder, including the files
that stay out and the reasons Station can refuse to start tracking.

[`RunStatus`](../../packages/contracts/src/runs.ts) adds the nonterminal
`request_unavailable` value for orchestration runs. Clients with exhaustive
status handling should show that the request cannot currently be answered
and read the [answerability observation](session-api.md#run-status-and-open-requests).
This status grants no retry or approval authority.

`ModelOptionCapabilities` in [`tool.ts`](../../packages/contracts/src/tool.ts)
carries optional `serviceTiers` (exact ids, names and descriptions) and a
catalog `defaultServiceTier`. Consumers show only reported choices. Codex's
`serviceTier` option takes precedence over the legacy `fastMode` flag; other
providers retain their existing controls.
An absent Codex tier leaves the session's speed unchanged on continuation;
`serviceTier: null` explicitly clears it. Legacy `fastMode: false` supplies no
override. Catalog defaults describe the model, not local CLI configuration.

`isDetectedEngineApp` in [agent-identity.ts](../../packages/contracts/src/agent-identity.ts)
identifies detected coding apps before and after Station writes an agent
file. An authored agent can share an app’s name or serve as the default
for an engine. Neither makes it a coding app. Station’s own agent is
always separate.

A `ModelOption` can carry `catalogRoute` when the engine reports separate
provider and model IDs. Compact labels use the route's display name or model ID
and can show the provider as secondary detail. Selection uses the exact
`ModelOption.id`. The catalog route describes an available choice. Turn and
usage records carry their own serving evidence.

An installed `Skill` listing in [catalog.ts](../../packages/contracts/src/catalog.ts)
can carry `installedPluginName`, `version` and `pluginAuthor`. The author
is optional manifest text. Only the acquisition record establishes source
trust. Older hosts can omit attribution.

Use `@kontourai/station-contracts/*` when you need stable API/domain shapes shared across `src-server`, `packages/sdk`, `packages/cli`, plugins, or tests. New code should import these modules directly instead of reaching through `@kontourai/station-shared`.

[Plugin update settings](../../packages/contracts/src/plugin.ts) expose
`PluginUpdatePolicy`, `PluginRelease` and `PluginUpdateView` for the personal
Station preview. `POST /api/plugins/:name/releases` accepts `read`, `save`,
`forget`, `check`, `apply` or `rollback` as its `action`. All writes require
the settings revision. Apply also requires the displayed digest. Only the
operator can configure [publisher updates](../guides/plugins.md#follow-publisher-releases).
An unsupported or disabled host responds with 404.

The [personal transfer contract](../../packages/contracts/src/cloud-move.ts)
allows `roomActivated: true` only on an explicit, confirmed target activation.
A metadata commit alone leaves that field absent. Both execution flags stay
false. The [peer chat contract](../../packages/contracts/src/peer-chat.ts)
uses `conversationStationCheckpoint` for reviewed patch context. A receipt
must echo the requested digest. A lookup after uncertain delivery cannot
create a new conversation. If the receiver confirms there is no saved import,
`conversation_checkpoint_missing` ends the retry. Review the current patch
again or continue without it. See [paired chat handoff](../design/chat-composer.md#continuing-a-chat-on-a-paired-station).

`@kontourai/station-contracts/delegation-group` defines the
[CLI Session group view](../../packages/contracts/src/delegation-group.ts)
for the personal Session groups preview. It describes reserved member starts,
observed Session state and Flow lineage. The dispatch allowance bounds
reservations. The optional `contextSync` receipt identifies an operation, its
content hash, and each member's observed disposition. The sync operation returns
this receipt, and group reads include it when explicitly requested. The view
carries neither dispatch authority nor a portable Flow envelope.

`@kontourai/station-contracts/ensemble` parses bounded
[`station.ensemble/v1` member presets](../../packages/contracts/src/ensemble.ts)
and renders deterministic rosters and member-specific briefs. It preserves authored
prompt text and model declarations. Server preparation owns engine and model
availability checks. Presets, including the Stationmaster designation, confer
no authentication or execution authority.

`LayoutPanelsRecord` holds device-local side/lower-panel state by layout host
scope and conversation. `LAYOUT_PANELS_LAYOUT_BOUND` and
`LAYOUT_PANELS_SESSION_BOUND` bound retention. The v3 device envelope retires the
pre-release Coding-only panel preference; it does not preserve those old sizes.

`@kontourai/station-contracts/isolated-repair` owns request/wall budget and bounded
repair-run projection shapes. A projection is observational; it cannot grant
execution or publication. `automation` adds the `isolated-repair` rule action and
source `publish-branch` capability; an isolated repair requires an episode policy.
`qualification-repair-policy` is a dependency-free `.mjs` protected-path validator
shared by pre-install CI intake and the trusted Station publisher. Its `.d.mts`
entry supplies types without duplicating the implementation. See
[isolated repairs](../guides/agent-efficiency.md#run-an-isolated-github-repair).

`AUTOMATION_EVENT_FIELDS` includes `run.head_repository_id` (a canonical
decimal string for a positive safe integer when available) and
`run.cross_repository` (the string `"true"` or `"false"`) for completed
GitHub workflow runs. Old stored intents can omit
both fields. New observations carry `run.head_branch` only when the head and
base repository identities agree. Matchers of every event type ignore ASCII
case for the base `repository` field and compare every other field exactly. A
source's `AutomationDeliveryPage` poll record can carry a newer cursor after
`partial` coverage. Its optional `streams` list gives each stream's last look
(`AUTOMATION_POLL_STREAMS`: `workflow_run`, then the stream of each entry of
`GITHUB_NEW_ITEM_EVENTS`) with its outcome and, when that is not `ok`, a typed
reason from `AUTOMATION_POLL_STREAM_REASONS`. A stream also carries
`nextDueAt`, the earliest time Station looks at it again (including the
15-minute spacing of a stream without a credential; absent once the stream has
stopped), and, on an incomplete new item stream, `behind`, how many numbers
were still to be classified. The reason `clock_behind` means an item was dated
more than 10 minutes after Station's clock and was refused with the refusal
reason `clock_behind`. On a new item stream, `rate_limited` means GitHub said
the request allowance was used up, and the stream carries `retryAt` when the
answer named a reset time, at most one hour ahead; `forbidden` is any other
403, usually a credential that cannot read issues or pull requests, and
`not_found` a 404. `unauthorized` means GitHub refused the credential, while
`credential_unresolved` (with `lastOutcome: "unauthorized"`) means Station
could not resolve the source's credential and sent nothing. The record's own `lastOutcome` is
the most severe of its streams' outcomes, so a client showing health reads
the streams instead: `armedAutomationPollStreams(source, rules,
newItemsEnabled)` lists the streams a source looks at now, from its rules,
grants and the preview, never from a record. `isOutsideGitHubAuthor` and
`admitsOutsideGitHubAuthors(type, where)` tell whether an author association,
or a new item rule's conditions, reach outside `GITHUB_TRUSTED_AUTHOR_ASSOCIATIONS`
(`OWNER`, `MEMBER`, `COLLABORATOR`), and `sourceGrantsRuleAction` whether a
source authorizes a rule's action now.

`AUTOMATION_EVENT_TYPES` includes `github.workflow_run.completed`,
`github.check_suite.completed`, `github.issue.opened`, and
`github.pull_request.{opened,synchronize,closed,reopened,ready_for_review}`.
`GITHUB_AUTOMATION_EVENT_ALLOWLIST` covers the matching signed GitHub webhook
deliveries normalized through `@kontourai/telltale` 0.1.4;
`GITHUB_WEBHOOK_ONLY_EVENT_TYPES` require a `github-webhook` source, while
`SANITIZED_TELEMETRY_EVENT_TYPES` (`github.workflow_run.completed`,
`github.check_suite.completed`) mark closed-schema telemetry where actor free
text is stripped so human-owned or human-promoted threads may lift
`automation_chat_held` while untrusted external-author triggers stay held.
`AUTOMATION_ACTION_KINDS` includes `post-to-thread` (posting alerts and
optional `closeOn` recovery notices into an existing persistent thread).
`GITHUB_NEW_ITEM_EVENTS` describes `github.issue.opened` and
`github.pull_request.opened`: their stream, required association field, link
path and optional fields; `githubNewItemRequiredFields` gives the rest. The two
types require an `author_association` condition, accept a `github-poll` or
`github-webhook` source, and use one episode per delivery. An explicit episode
policy is refused. If an association other than `OWNER`, `MEMBER` or
`COLLABORATOR` is allowed, the action requires `approvalMode: "ask"` or an
omitted approval mode.

`@kontourai/station-contracts/pull-request-watch` also publishes reactive
event-driven watch shapes (`ReactiveWatchRecord`,
`ReactivePullRequestWatchFilter`, `ReactiveWorkflowRunWatchFilter`,
`REACTIVE_WATCH_KINDS`, `REACTIVE_PR_WATCH_UNTIL`). The GitHub automation
actions preview controls registration and delivery. A checks watch uses a
fresh provider observation for the matching head. Pending checks, an empty
required set or a truncated read cannot prove success. Station retains a wake
until the conversation inbox accepts its delivery key. An inbox at capacity
keeps the wake pending across restarts.

Both new events carry `repository` and the resource-prefixed fields `id`,
`number`, `html_url`, `author_association` and `created_at`. Pull requests
also carry `draft`, `head_sha` and `cross_repository`, plus `base_ref` and
`head_repository_id` when available. IDs and numbers are canonical decimal
strings. Raw titles, bodies, labels and author logins are excluded.

A `failed` delivery's `reason` may now be an `AutomationStartFailure`, for
any event type; before, a failed delivery had no reason. In this version only
`untrusted-marks-unavailable` reaches one: a start that could not mark its
conversation as untrusted, for a new item rule that admits outside authors. A
workflow-run delivery's failed start still has no reason. A surface should
still read any `AutomationStartFailure` there.

For stepped `dispatch-task` actions, optional `responsibility` binds a team
label and portable Project ID to owner and reviewer principal IDs and
membership revisions. `AutomationRuleList.teamRuns` maps verified rule IDs
to current names and limits. `AutomationTaskMandate.teamRun` preserves the
dispatch snapshot. Revocation causes include `team-access-changed` and
`team-policy-unavailable`. The assigned reviewer is the recorded step answer
principal. See [Steps](../design/automations.md#steps).

`@kontourai/station-contracts/product-telemetry` owns the pure
`isTelemetryPublisherId` validator used by config, CLI and receiver boundaries.
It accepts the built-ins plus bounded legacy and registry-namespaced publisher
IDs; see the [publisher ID grammar](usage-telemetry.md#plugin-publishers).

`@kontourai/station-contracts/setup-bundle` validates the closed v1
`station.setup-bundle` JSON envelope and its [operator API](api.md#portable-setup-bundles).
The portable fields reuse the Project, Layout, Agent, Skill Markdown and
scheduler contracts. The server checks resource names and credential shapes and
resolves named references against the destination Station.

The [Attention request instance contract](../../packages/contracts/src/attention-request-instance.ts)
identifies one opening of a request. Stations that publish it include the
opaque `requestInstanceId` on request rows in `GET /api/attention`. It stays
the same when a paired Station adds its exact Session and event identifiers,
and a new opening receives a different ID. The recorder keeps the last exact
event through sparse observations so it can recognize a different opening.
Older Stations can omit the instance field. Clients use the instance ID to
associate a same-tab decision receipt with a row. The scoped Attention
projection determines which request rows are present. A completed read that
covers the request kind and omits its instance retires the receipt.

## Ownership rules

- This package owns stable cross-package types and constants. Existing domain
  modules also expose pure boundary parsers, reducers and projection/page helpers;
  those are executable code, not evidence that a request is authorized.
- Keep module boundaries domain-oriented: `agent`, `auth`, `catalog`, `config`, `knowledge`, `layout`, `notification`, `orchestration`, `plugin`, `project`, `provider`, `runtime`, `runtime-events`, `scheduler`, `tool`.
- Keep service implementations, filesystem/network operations, build helpers and
  Node-only utilities outside this contract boundary. This inventory describes
  the current pure helpers; it is not a proposal to move general runtime services here.
- The `@kontourai/station-shared` root retains compatibility re-exports and
  selected helpers. Prefer explicit helper subpaths such as
  `@kontourai/station-shared/parsers`, `/build` and `/git`.
- Server-only provider interfaces do not belong here. Keep those in `src-server/providers/provider-interfaces.ts` or `src-server/providers/llm/model-provider-types.ts`.

`ToolCompletedEvent.mcpAppResourceUri` is an optional Station-owned completion
stamp from an already-open or shipped in-process MCP tool-definition catalog. EventStore replaces
incoming claims, and uses it only to retain bounded App envelopes in history
windows. It grants no resource or execution authority. Older readers ignore the
field; see [transcript previews](../design/mcp-ui-host.md#transcript-previews).

### Turn admission policy

`chat-part-somebody-elses` refuses a write or approval by the Station owner
when someone else owns part of the chat. Retrying cannot change that result.
A turn that runs without the requested full access can carry `fullAccessRefused`
into the transcript.

`TurnStartedEvent.resourceAdmissionIntent` records an explicit Station engine-start policy
separately from `dispatchOrigin` source attribution. Station replaces an
adapter-supplied policy when correlating the accepted send. Recovery reads the
recorded policy and the source turn/submission identifiers; these fields do not
become client input or grant execution authority. Older turns without the field
retain origin-based fallback, while an unrecognized present policy fails closed
to background admission.

### Chat identity across clients

The durable conversation ID is the inventory row’s `id`, the API and SDK
`conversationId`, and the paired MCP server’s `chatId`. A Session describes
one execution of that chat. The current Session can change after a handoff.
A fork or delegation creates a separate chat with its own ID. Keep the
observed Session and turn together when steering or interrupting work.

A runtime inventory request can return `ConversationListItem.archived` and
`delegated` for the selected Session. An omitted field means unknown.
Archival refers to retention storage. Delegation describes how work started
and grants no authority to control it.

### Delegated execution ownership

`AgentDelegationContext.parentSessionId` identifies the initiating execution
Session in the host-resolved caller context. `parentConversationId` keeps its
naming role. Lifecycle ownership uses the start's server-derived provenance and
exact Session identity; historical or conversation-only evidence stays claimed.
The start metadata marker `backgroundBoundary: true` excludes an independent
subtree from its parent's cascade. See [Session lifecycle](../architecture/module-map.md#sessionlifecyclemodule).

`SessionCancellationRequestedEvent` records a durable Stop or cancel intention,
with the requested turn when one is known. Adapter terminal and settlement
events carry the execution outcome. `OrchestrationSessionSummary.ownedWork`
reports `runningChildCount`, `pendingStopCount` and `ownLifecycleState` while
aggregate owned work keeps the parent busy. `pendingStops` groups pending
custody (`local`, `peer`, `unknown`), reason and count without exposing child IDs.
`state` is `running`, `stopping`, `waiting-on-peer` or `unknown`; status views
use it when cleanup is pending. The shared status ladder renders **Stopping**,
**Waiting on another Station process**, or **Unknown**, including a closed
parent whose child cleanup remains pending. Unknown cleanup stays visible after
an ancestor's own Stop completes. In Chats, unknown cleanup appears under
**Open** (or **Settled** when marked done) when no turn, child work or cleanup
with a known owner is in flight. The counts cover verified,
non-background descendants and pending stop obligations.

`releaseUnknownOwnedWork` is an orchestration command with `threadId` and
`confirmation: 'child-process-may-still-be-running'`. It requires an at-rest
Station-owned parent and checked unknown child custody. Station Control callers
must satisfy the same recorded-owner, Project and host-confinement scope as
`stopSession`; bound operators retain their existing reach. The writer rechecks the
observed boundary snapshot, removes that parent's unknown obligations, and
deletes the parent while retaining child history and cancellation fences against
replay. It neither stops
unknown processes nor records them as stopped. The UI asks for confirmation
before sending it; older hosts reject the new wire type. Unresolved prepared,
invoking or indeterminate boundaries always prevent ordinary stop settlement.

New delegated-result request IDs are `dr-` followed by the first 40 hexadecimal
characters of SHA-256 over JSON `[childSessionId, childTerminalEventId]`.
Existing stored IDs and semantic transition keys are retained for replay.

### Station Fleet placement

[`@kontourai/station-contracts/contribution`](../../packages/contracts/src/contribution.ts)
owns `FleetPlacementRequest`, `FleetPlacementResult` and
`RunnerCapacitySnapshot`. The receiver counts simultaneous portable turns.
`active` includes `unresolved`. A null ceiling means no configured limit and a
null available count means unknown headroom. Draining always leaves zero
available slots. `revision` belongs to policy edits, `observedAt` to the
capacity reading, and `verifiedAt` to a stored binding if there is one.
A fresh resolution can confirm a compatibility checkout with no stored
binding observation. Each check records an outcome for every requested
destination in input order. A recommendation is advisory.

[`PeerStationReadiness`](../../packages/contracts/src/environment-security.ts)
can include the matched public handshake’s software version and support for
portable execution and attempt claims. These describe protocol support.
They grant no permission and provide no evidence of an offer or free slot.

[FlowFleetRequest, FlowFleetAssignment and FlowFleetAction](../../packages/contracts/src/work-item-provider.ts)
link a canonical Flow GitHub issue to a Project incarnation, portable resource,
worker and versioned destination. A sender request UUID identifies one intent.
The receiver's task and turn IDs arrive with acceptance. Flow's existing
assignment provider owns the claim. The Station record tracks queue, dispatch
and settlement and never substitutes for that claim.

### Delegation file refusals

`@kontourai/station-contracts/attachment-staging` owns
`DelegationFileRefusalCode`, the closed `delegation_files_*` vocabulary.
`@kontourai/station-shared/delegation-files` supplies the runtime refusal class
and batch name/size/data validation used by CLI preflight and the server
materializer. Existing staging owner/tenant identity, grants and `stage_*` codes
remain unchanged. The [CLI](cli.md#delegate) and [SDK](sdk.md#delegatetaskapibase-input-options-with-files)
references describe cleanup and uncertain delivery outcomes.

### Station session tools record

`STATION_SESSION_TOOLS_METADATA_KEY` (`stationSessionTools`,
`@kontourai/station-contracts/provider`) is reserved start metadata:
`{ version: 1, tools: 'orchestration' | 'none' }`
(`StationSessionToolsRecord`, read with `parseStationSessionToolsRecord`). The
server writes it at a person's own chat start and strips any caller-supplied
value; a session without it has no default tools. `stationTools: 'none'`
(`STATION_TOOLS_START_PARAMETER_METADATA_KEY`) is the restrict-only start
parameter that records `none`. `STATION_DEFAULT_ORCHESTRATION_TOOLS`
(`@kontourai/station-contracts/agent`) is the tool list. On an Agent the set
is the reserved Station tools server (`STATION_ORCHESTRATION_SERVER_ID`,
`station-orchestration`): `AgentTools.stationDefaults` says whether the Agent
has it (absent is Station's default, attached; `false` is removed; `true` is
added back) and `station-orchestration_<tool>` entries in `tools.available`
select its tools. `AgentStationToolsConfig` is that effective state
(`EnrichedAgentProjection.stationTools` on a detail read), and
`AgentStationToolsView` is the server's answer for a new chat on the Agent:
whether the tools apply, the one reason they do not, each tool with its line
and when it asks first, how they reach the engine, and the guidance text with
its size. `AgentStationToolsDraft` carries an editor's unsaved choices to that
read. `stationOrchestrationAttachment`
(`@kontourai/station-shared/mcp-tool-selection`) derives the effective state
from an Agent's tools. A resolved
`ResolvedAgentToolServer` with `stationDefault: true` always carries
`allowedTools`: an adapter that cannot hold the engine to that list delivers
nothing. In `engine-capability-matrix`, a `builtinStationControlDelivery` with
`scope: 'default-tools'` (Muse, the Copilot SDK) marks an engine that is
delivered that set and no other tool server, and
`deliversAuthoredToolServers(matrix)` answers whether an engine delivers the
tool servers an Agent names. The [decision](../decisions/html-replies.md#default-orchestration-tools-amendment-2026-12-18-6067)
owns the rules.

### Station orchestration instructions receipt

`ResolvedAgentDefinition.stationInstructions` (`@kontourai/station-contracts/provider`)
carries Station-owned orchestration guidance, composed for one Session from the
Station Control tools it is actually offered. It is separate from the
Agent-authored `systemPrompt`, and is set only for the Claude system-prompt
append, after an authored prompt. `SessionCapabilityDeliveryMetadata.stationInstructions`
(`StationInstructionsReceipt`) records version 1, section ids, the channel,
and the channel text's UTF-8 byte count and digest (the first 16 hex digits of
its SHA-256 hash). `appendText` holds the Claude append. `firstTurnText` holds the first message's Station
instructions block, including its wrapper. `channel: 'none'` includes a
reason when the Agent turned guidance off. Records written before OpenCode
received guidance can carry `opencode-assurance-unavailable`. Older records can omit the byte count and append text or carry a digest of
the first-turn text before wrapping.

The Claude adapter confirms its append at configuration. For first-message
delivery, Station records the instructions on the accepted turn and uses
the configured tool-server delivery report to qualify the result. A missing
confirmation leaves delivery unknown. The provenance fold publishes the
record as `contextInjection.stationInstructions`. The record describes
engine delivery. It makes no claim about whether the model followed the
guidance. See [orchestration instructions](../guides/self-configuring-agent.md#orchestration-instructions).

## Modules

`@kontourai/station-contracts/session-goal` owns provider-neutral Goal,
capability, command and result shapes and their boundary parsers. Implementations
identify `engine` or `station` ownership and advertise actual operations. Saving
stores a paused objective; activation is a separate capability. A Goal's
`tokenBudget`, `tokensUsed` and `timeUsedSeconds` are optional: absent means
the implementation reports no such figure (Muse), never zero, while a `null`
budget still means none. A capability whose implementation has no budget
declares `tokenBudget: 'unsupported'`. Native Goal
completion is an implementation observation, never Task completion or a Flow
gate verdict. Unsupported, unavailable, refused and indeterminate remain
distinct; a possible mutation must not be replayed automatically. See the
[delivery plan](../plans/integration-completion-program.md) for activation and
restart requirements still in progress.

`@kontourai/station-contracts/telemetry-delivery` owns
`TelemetryCompanionPrerequisites`, the request-local local-container capability
result used by the operator companion prerequisite API. Its `available` branch
describes the observed Docker/Compose versions and container architecture; it is
not an artifact qualification, installation or ingestion-readiness receipt.
The unavailable branch names the missing capability without returning host paths
or raw subprocess output. See the [companion profile](../../deployment/telemetry/README.md#station-host-prerequisite-api).

The same module defines `TelemetryCompanionArchivePreparation` and
`TelemetryCompanionPreparationState`. Receipts bind a UUIDv4 operation to the
release source, signed archive digest, byte counts and recorded phase. Optional
`payloadPrepared:true` means the fixed companion files were prepared and checked;
older authenticated receipts may omit it. Optional `qualifiedArchitectures`
contains unique `amd64`/`arm64` profile declarations from authenticated prepared
files. It is absent on unsuccessful preparation and grants no execution permit.
A pending phase or observed lock does
not prove a live process. The latest-operation pointer supports read-only recovery
after reopening the pane or losing a mutation response. Every receipt retains
`installationAuthority:false`; neither preparation nor the parent-envelope
evidence enables sending, installs a service or grants personal source access.

`TelemetryCompanionInstallation` records the conditional stopped-service install
operation, its preparation ID, source/version, architecture and phase. Its host
and storage choices are closed literals. `configuresSending:false` describes the
operation's effect; it is not a claim that every existing destination is disabled.
An installed receipt is not current container liveness or storage readiness.

`TelemetryCompanionAction` records a unique start/stop intent and its pending,
completed or unconfirmed outcome; completion is historical, not current liveness.
`TelemetryCompanionManagedState` keeps the installation/action records separate
from observed runtime and authenticated storage state. Unavailable custody or
runtime evidence does not imply an empty or healthy installation.

`@kontourai/station-contracts/product-telemetry` also owns
`TelemetryChoiceCapabilities` (what the calling credential may do with the
usage-sharing choice, reported on the disclosure read),
`ProductTelemetryTrends`, `isProductTelemetryTrendWindow` and
`isProductTelemetryTrends`. The bounded receiver aggregate contains received
product groups, source build provenance, a UTC window, retention and explicitly
unknown delivery coverage. It excludes person/source identity and arbitrary
observation properties. Its pure decoder rejects extra fields, invalid counts,
unknown events and inconsistent build provenance. This is separate from personal
canonical usage receipts and does not prove complete activity or delivery.

The same product module declares `ProductTelemetryIncidents`, its strict
`isProductTelemetryIncidents` decoder, and the pure `createProductTelemetryIncidentDraft`
formatter. Groups retain immutable builds, distinct reported installation counts,
observed denominators and separate failed/aborted/unresolved/unknown populations.
The draft includes retained-observation and producer-clock limitations; formatting
never publishes an issue. `ProductTelemetryIncidentLink` and its receipt describe
Core-owned GitHub references, logical expiry and active/deleted outcomes. They
carry neither source authority nor proof that an external issue exists.

The authored `@kontourai/station-contracts/usage-export` module defines the
individual/personal-account request and retained-observation page, including
UTC window, stream epoch, fixed high watermark and unknown history coverage.
A usage page alone supplies neither an analytics authorization credential nor
proof of a durable sync/restore fence. See [monitoring](../guides/monitoring.md#canonical-usage-export-source)
for current implementation and unexecuted acceptance limits.

The usage-export module also declares `AnalyticsSourceEnrollmentIntent`: an
immutable proposed source/destination, requested scope, expiry and retention
choice with a prepared/cancelled phase. Optional
`operationalConsent:"terminal-outcomes/v1"` is a separate immutable consent
reservation. Absence means usage-only. Its exact presence is bound by the
recipient candidate intent digest, source approval and encrypted credential;
receiving custody rejects a mismatch. The proposal itself activates nothing.
Under an approved grant with that consent, `UsageExportPage.operationalConsent`
admits `UsageTerminalFact` observations: outcome class, engine family,
Station-observed time and opaque event/thread/turn IDs. Without the literal a
`terminal` field is refused as unknown. `PrivateUsageCommit.binding`, its query
and its page must agree exactly. `PrivateOperationalOutcomeQuery` and
`PrivateOperationalOutcomeSummary` are the strict companion query/response pair
(engine or day groups, observed-turn denominator, retained-only coverage). Saved
`AnalyticsViewDefinition` values with `kind:"outcomes"` select completed,
aborted or failed counts and engine/day grouping; the capability-gated SDK
reader and Personal Insights consume them. Full consent-to-PostgreSQL/UI
execution remains unverified by this source review. `destinationVerified:false`
and `exportAuthority:false` are required literals. The source's private person,
tenant and owner-set binding is not a caller-supplied DTO. This proposal neither
issues a credential nor authorizes export; see the [proposal
API](api.md#prepare-a-personal-source-enrollment-proposal).

The same module owns `AnalyticsRecipientCandidateClaims`,
`AnalyticsRecipientCandidate` and `AnalyticsRecipientCandidateView`, with the
`ANALYTICS_RECIPIENT_CANDIDATE_PROTOCOL` domain. These carry signed public
receiving keys, source-intent binding and proposed transport metadata. A view's
`sourceVerified:false`, `exportAuthority:false` and `key-possession-only`
verification are deliberate: the candidate is neither remote person
authentication nor source authorization. Private keys and private tenant/owner
records remain server-owned. A view may report `restore-required`; this refuses
copied or legacy unbound key custody without exposing stored credential,
confirmation or sync metadata. Its shape does not renew source access. See the [candidate API](api.md#prepare-a-receiving-analytics-key-candidate).

`AnalyticsSourceApproval` records requester-bound source consent for the reviewed
source scope and receiving key, with immutable provenance and approved/revoked
phase. `sourceApproved:true` is historical, while `exportAuthority:false` and
`recipientAssurance:"source-user-approved-key"` prevent treating it as an active
credential or remote-person authentication. Identity/tenant fields used for
source authorization remain private and server-derived.

`AnalyticsSourceCredentialDelivery` carries only encrypted transport metadata and
ciphertext. `AnalyticsStoredSourceCredential` reports receiving custody without
plaintext, source verification or export authority. Its optional `deliveryProof`
binds the receiving proof key to the decrypted credential hash and exact grant
generation; it is static delivery evidence, not a fresh request signature.
Neither shape is an
authorization input by itself. The server checks approved policy and live
source/receiving owners before delivery/materialization; actual source data
admission remains a separate owner.

`AnalyticsRecipientCandidateView.sourceConfirmation` records a person's explicit
HTTPS-origin choice for the current credential revision; it does not change the
custody DTO's `sourceVerified:false` or grant general identity. Rotation clears
that choice. The pure `parseUsageExportPage` decoder in the same subpath is shared
by the SDK and receiving reader. It checks strict receipt/page shapes, selected
source/scope/window, committed order, snapshot and unknown coverage while
preserving immutable money/provenance fields. `UsageExportQuery` and
`UsageExportSnapshot` are also exported there and retain SDK type re-exports.
`USAGE_EXPORT_SOURCE_REVISION_HEADER` names the separate HTTP snapshot revision.
It binds destructive source changes at the receiving release check; it is not a
person/grant credential, a pricing revision or a restored-home generation fence.
Canonical page bodies remain unchanged; opaque cursors now include source
invalidation state and require restarting after this upgrade.
`UsageInvalidationRequest` and `UsageInvalidationPage` describe the separate
retained journal replay, with a journal position/epoch, fixed high water,
retention floor and scoped thread invalidations. Positions carry no authority;
a pruned checkpoint is a gap requiring reconciliation, not an empty page.
`AnalyticsSourceSyncStatus` includes `invalidations-pending` and an optional
`invalidationCheckpoint` for page-bounded Core replay; these remain historical
progress metadata, never live source/query authority.
Withdrawal applies to earlier source snapshots, while `scope-entered` requests
refresh/backfill. These types do not define a new person registry or change
legacy interactive rollup accounting.
`PrivateUsageSummary` adds resumable `aggregating`/`ready` progress and grouped
`UsageRollupRow` results. Query mode, group and actual provider/model/account
filters remain separate from source authority. `parseUsageSummaryRows` validates
bounded persisted/returned rows. The shared `UsageReceiptRowAccumulator` consumes
already reconciled receipts and restores its own snapshots; both indexed totals
and the existing interactive fold use that arithmetic owner. Its existence does
not remove the interactive fold's 500-receipt/coverage policy.
`PrivateUsageReceiptQuery` carries Core's captured receiver/checkpoint/source
fences for bounded receipt-index derivation. `PrivateUsageReceiptPage` distinguishes
row-free indexing progress from ready receipt pages, with an index UUID, retention
expiry and explicit retained-only coverage. The strict query/page decoders reject
unknown fields and source/window mismatches. These storage contracts do not
resolve a person or authorize source access; Core performs those checks.
`PrivateUsageCommit`, `PrivateUsageCheckpoint` and `PrivateUsageCommitReceipt`
describe strict canonical page storage under an opaque private storage key.
`parsePrivateUsageCommit` shares the canonical page decoder, pins the declared
source/scope/query and refuses unknown/content fields. Receiver epoch and expected
checkpoint are storage concurrency fences, not verified person/source authority
or copied-backup restore protection. A receipt is historical commit evidence.
Core's page-sync caller supplies verified person/source authorization; canonical
current receipt/query semantics remain separate. `restartSnapshot` explicitly
begins a new fact cycle under checkpoint CAS without erasing retained history.
`AnalyticsSourceSyncStatus` is content-free historical delivery metadata, not
current source authority. `PrivateUsageInvalidationCommit`,
`PrivateUsageInvalidationCheckpoint` and `PrivateUsageInvalidationReceipt`
describe atomic withdrawal/replay under private storage ownership.
`parseUsageInvalidationPage` and `parsePrivateUsageInvalidations` validate strict
retained-only pages, scope/epoch, order and progress without resolving a person
or creating a source grant. `canonicalUsageExportJson` is the shared stable JSON
representation for immutable payload comparison, not an identity/signature grant.






The `@kontourai/station-contracts/html-reply` subpath defines prepared page
bytes, publication references, optional retained choices, byte and height limits, and theme variable names for
[visual replies](../user/html-replies.md). It grants no publication or
conversation access. Filesystem preparation stays in the server.

The `@kontourai/station-contracts/terminal-transport` subpath exports the
terminal binary frame codec (with the version 2 resize frame and its size
codec), limits, the socket's `restart` request
(`TerminalRestartRequest`, with `TERMINAL_SUBDIRECTORY_MAX_LENGTH`) and the
observe/operate scope predicate. It also exposes the fixed GitHub and GitLab
repository sign-in launch profiles and their displayed commands. The
frame limit bounds unacknowledged output records independently of byte credit,
including records sanitized to an empty payload. The
[API reference](api.md#terminal-socket-operator-transport) owns the
wire controls and the current personal-operator admission limit. The predicate
is not Project membership or a credential verifier.

The `@kontourai/station-contracts/runtime-event-content` subpath defines the
reference a stored runtime event keeps in place of a large value
(`RuntimeEventContentRef`: digest, kind, byte size and a preview whose JSON
encoding is at most 512 bytes), the `exceeds-ceiling`/`missing` marker, the
literal wrapper for engine data that used a reserved key, and the
`spilledContent` summary. Its pure helpers collect, resolve (single-level,
with a caller-supplied lookup), unescape and display references, and give the
text a viewed-content digest covers: the stored request plus the references
of the tool calls it gates (`requestBoundCallIds`, `viewedContentPreimage`).
A plan entry's `content` is spillable text. A preview is never the whole
value; see [event content spill](../design/event-content-spill.md).

| Module | Owns |
| `@kontourai/station-contracts/walkthrough` | Versioned recording manifest, strict hand-written parser, limits, typed import outcomes and bounded list pages |
|---|---|
| `@kontourai/station-contracts/chat-host-images` | The `chat-host-images` ID (the retired preview's, still listed in the catalog as a `graduated` entry carrying the `chatHostImages` setting), the closed refusal vocabulary, a turn's path-to-attachment map, and pure helpers: `hostImagePathFromDestination` (the one path key both the server scan and the client lookup use), `unescapeHostImageDestination` and `windowsPathAsWritten` (which keep a Windows path's backslashes where Markdown reads escapes), `chatHostImageMapFromEvent` and `chatHostImageRefusalText`. The `content.host-images` runtime event carries it; Station emits that event, engines cannot (`ProviderRuntimeEvent` excludes it). It grants no file or attachment access. See [images saved on the host](../user/html-replies.md#images-saved-on-the-host). |
| `@kontourai/station-contracts/station-control-external-client` | Explicit initial tool selection, bounded lease request and secret-bearing client configuration response; a pure response parser grants no authority. Local operator setup, Session/Project validation and revocation remain server-owned. See [external client setup](session-api.md#external-clients-using-station-tools). |
| `@kontourai/station-contracts/engine-accounts` | Secret-free engine account, quota, optional identity/credit/model/spending/breakdown metadata and bounded capture-audit projections, plus provider-owned login and, for the default account, whether the engine's own command signs it in and (optional `allowed.signIn`, and `signInAllowed` on each account) whether this caller may sign in, and an opaque credential `namespace` for the default account; runtime validation stays in SDK consumers |
| `@kontourai/station-contracts/engine-sign-in` | Sign-in for engines run as commands: status with its source (`station-vault` when Station's engine host-auth vault answers), offered methods (id, name, kind, terms note, and for a shared CLI logout, `operation: 'sign-out'` and `accountName`), key names (never values), the running attempt and what the caller may do, and `hostAuth` for an engine Station signs in or installs itself (vault status, the identities offered to this caller, with `social` only when the caller's browser is on the Station's computer and `socialSignIn: 'needs-browser-on-host'` otherwise, managed-policy state, the install state as `ManagedInstallStateView`, with no host paths) |
| `@kontourai/station-contracts/engine-credential-provider` | Reviewed engine-credential binding shapes (credential kind, wire method, delegation arguments), the scope an issue draws on, the issue (access token and expiry, never a refresh token) and its refusal reasons, host sign-in status, login phases and the request (`{ identity: 'social' }` takes no provider: the vendor's page picks it), a failed login's `failure` (`refused`, `expired`, `unavailable`), the hourly cap and refresh margin, and pure helpers (`engineCredentialBucketKey`, `argvDelegatesTo`). The reviewed bindings themselves are the server's; see [the decision](../decisions/engine-credential-provider.md) |
| `@kontourai/station-contracts/remote-task-engine` | Remote task engine shapes ([the decision](../decisions/remote-task-engines.md)): vendor ids and labels, the per-binding capability flags, normalized task status, tasks, messages, outputs and usage in the vendor's unit, the polling bounds with `remoteTaskPollingProblems` and `nextRemoteTaskPollDelay`, the per-vendor acknowledgement statement and `remoteTaskAcknowledgementCovers`, the refusal codes and the client view of a connection (never a credential) |
| `@kontourai/station-contracts/engine-secret-storage` | Reviewed engine secret-store binding shape (methods, announced flag, key pattern, persisted kinds, value cap) and its pure request reader (`readEngineSecretRequest`), which refuses without echoing a value |
| `@kontourai/station-contracts/engine-commands` | How an engine slash command runs (`prompt-text`, a declared or identity-matched `engine-request`, or an `adapter-action`), its outcome, and `engineCommandRequestParams`. The server's shared half is [`engine-command-dispatch.ts`](../../src-server/providers/adapters/engine-command-dispatch.ts): the ACP and OpenCode adapters run every route kind through its `dispatchEngineCommand`, and Muse uses its reader and outcome line |
| `@kontourai/station-contracts/engine-features` | What an engine gets from Station, for a screen: six features, each `arrives`, `another-way` or `missing`, with one sentence and an optional action where it does not arrive. Derived from the engine capability matrix; only `arrives` counts |
| `@kontourai/station-contracts/managed-engine-install` | Pinned managed engine installs: the pin (manifest digest as the trust root), manifest, install state and failure reasons, the `{script}` argv token a descriptor's `managedRuntime` uses, the `station-managed:<installId>` command a managed entry carries (`managedRuntimeCommand`, `managedRuntimeInstallIdOf`), install progress (`receivedBytes`, `totalBytes`), and `validateManagedInstallPin` |
| `@kontourai/station-contracts/acp` | ACP connection config, ACP connection status values, and engine catalogue entries with their install/launch/sign-in/managed-runtime descriptor and its validator (`validateACPEngineDescriptor`), and the public agent registry's listing facts and source status, and the known full-access session mode ids (`KNOWN_FULL_ACCESS_ACP_MODE_IDS`, `isKnownFullAccessAcpModeId`) the server and the approval pickers share |
| `@kontourai/station-contracts/engine-capability-matrix` | Per-engine capability and delivery declarations. The Station row documents VoltAgent-only step limiting. For ACP the matrix says who decides which actions ask (`acpApprovalControl`: `station` for an engine whose approval rules Station sets at launch, today OpenCode, `engine` otherwise). The `opencode` row states what both of that engine's transports deliver; `resolveEngineCapabilityMatrix` picks it for a connection projected with `engineId: 'opencode'`. The model-selection cell's `overridePerTurn` declaration gates model changes in existing conversations without a provider-name branch. `isOpenCodeAcpConnection` says which saved ACP connections run OpenCode |
| `@kontourai/station-contracts/tool-rule-support` | Per-adapter coverage for named tools, wildcards, qualified MCP paths, and rules for reserved built-in servers. Permissions shows this coverage. The server owns approval decisions and uses the same reserved-server IDs. |
| `@kontourai/station-contracts/agent` | Agent specs, metadata, tools, slash commands, the versioned Agent audience and the member Agent view |
| `@kontourai/station-contracts/agent-plugin` | Agent Plugins 1.0 schema identities, name grammar, and Station extension declarations |
| `@kontourai/station-contracts/skill-experience` | Inert v1 Skill definitions and explicit stage/rich-pane declarations, host-observed inventory identity, canonical start inputs and retained Session invocation views; see [experience contract](skill-experiences.md) |
| `@kontourai/station-contracts/attention` | Attention projections and exact approval/permission request references and inspection states |
| `@kontourai/station-contracts/environment-security` | Public handshake and compatibility declarations, scoped Device/Station pairing, receiver-owned additive grant kind, secret-free `PeerEnrollmentInput`/`PeerEnrollment` metadata including the optional `awaiting-owner` review step, and the shared `StationReadinessStatus` vocabulary (`online`/`recovering`/`unconfirmed`/`unreachable`) with `PeerStationReadiness` and its pure handshake classifier; explicit `access:devices` administration scope and `device-access` / `operator-passkey` revocation provenance. Device lists may include `viewerCanRevoke` for an incoming delegation grant. They may mark an unrevoked device `suspended` by a managed policy (#4519), separately from its revocation. Companion management uses the separate operator-promoted `telemetry:manage` permission, absent from presets/defaults; it does not enable sending or personal source access. A missing legacy kind denotes Device access; these declarations grant no Project membership or execution consent. See [peer enrollment](sdk.md#station-peer-enrollment). |
| `@kontourai/station-contracts/station-routes` | The addresses a Station reports it can be reached on (`GET /api/system/routes`): LAN, Tailscale and Tailscale HTTPS origins with the Station's `environmentId`, and a parser that drops invalid entries. A client learns them as routes to the same saved Station and still checks each against the handshake before use; see [Station routes](../design/station-routes.md). It also carries the host's reachability diagnosis (`StationReachability`, `GET /api/pairing/reachability`) and tailnet publication (`StationTailnetPublication`) with their parsers, and the typed-address check (`StationEndpointCheck`, `POST /api/pairing/endpoint-check`, `parseStationEndpointCheck`), with `isLoopbackOrUnspecifiedHost` and `isLoopbackOrUnspecifiedUrl`, the one rule the host route and Connect a device both use to refuse an address that points a device at itself. |
| `@kontourai/station-contracts/station-groups` | Station groups for people (#3557): the Admin/Member vocabulary and default, the governed permissions and each group's ceiling, the pure `capScopeToGroup`, and the `StationPerson`/`StationGroupAssignment` shapes `GET /api/pairing/people` returns. Groups only cap a person-tied Device's governed permissions; they grant nothing, never include `access:manage`, and are not Project roles |
| `@kontourai/station-contracts/auth` | Auth status, renew results, user identity/detail models |
| `@kontourai/station-contracts/secret-binding` | Metadata-only AuthRef bindings, instance/person ownership, distinct exact MCP environment, MCP OAuth client-secret, ACP header and instance telemetry destination grants; raw material is server-only |
| `@kontourai/station-contracts/telemetry-delivery` | Current-process product acknowledgement/queue/failure and OTLP callback/probe status; host prerequisites, build-only artifact evidence and archive-byte preparation receipts. Preparation receipts never grant installation authority; collector acceptance does not prove downstream storage |
| `@kontourai/station-contracts/telemetry-sending` | The one rule for when no usage report or reason may be sent at all: Do Not Track, or a managed policy that turns telemetry off. A file of its own, so a client can ask it without loading the report's catalog |
| `@kontourai/station-contracts/authority-observation` | Closed credential-bound authority observation: current home identity, resolved principal echo (kind+id only), and verified grant tier; authorization-neutral, grants nothing |
| `@kontourai/station-contracts/automation` | Automation sources (GitHub poll and webhook), the source-safe projection without the webhook secret, source grants, string matchers (repository matches ignore ASCII case; numbers arrive as canonical decimal strings; an empty `where` is refused), rules (a `dispatch-task` action's optional ordered `steps`, #5869: `AutomationStep` and `AutomationStepChoice`, the `waiting` intent state with `AutomationStepWait` (its opaque `id` names the question in every answer) and `AutomationStepAnswer`, the write-once `firstTurnId`, `slotReleasedAt` on a stepped run with an unknown outcome that no longer holds an execution slot, `stepEngine` (`AutomationStepEngine`: the engine a stepped run started on, which every later step must resolve to again), `AutomationTaskStepsProjection` on a Task read with the open question's `waitId` and every recorded answer, `AutomationStepAnswerResult`, `automationStepQuestionKey`, the `step-wait-limit` suppression reason and start failure, and the caps `maxWaitingRunsPerRule` and `maxWaitingRuns`), episodes, the closed delivery outcomes (`stopped`, with the intent state of that name, is a turn a person stopped) and the subset that takes part in semantic dedupe, `AUTOMATION_EXECUTION_LIMITS`, the GitHub event allow-list and the `AUTOMATION_OPERATOR_SURFACE` parity table, whose mutations have no MCP verb, the agent proposal shapes (#4830: `AutomationProposal`, the narrower `AutomationSourceProposalInput` and `AutomationRuleProposalInput`, Station's `AutomationProposalDescription`, `AutomationProposalConfirmation`, `AUTOMATION_PROPOSAL_LIMITS`, the refusal codes, the display-time `untrustedContentNow` and confirm-time `untrustedContentAtConfirm` marks, and the two untrusted-content copies `AUTOMATION_PROPOSAL_UNTRUSTED_COPY` and `AUTOMATION_PROPOSAL_UNTRUSTED_SINCE_COPY`), the held-chat read `AutomationChatHold` with `AUTOMATION_CHAT_HELD_CODE`, `AUTOMATION_CHAT_HELD_MESSAGE` (a copy or handoff refused) and `AUTOMATION_CHAT_HELD_READ_MESSAGE` (another chat's Agent refused a read or a send), `AUTOMATION_CHAT_HELD_SEND_MESSAGE` (a held chat's own Agent refused a send into another chat), `AUTOMATION_CHAT_HELD_START_MESSAGE` (a held chat's own Agent refused a scheduled job or review that starts work outside its chat), `AUTOMATION_CHAT_HELD_CHANGE_MESSAGE` (a held chat's own Agent refused a delete of another chat or an assessment or narrative of its turn), `AUTOMATION_CHAT_HELD_REASON` (the one sentence clients show for a held chat), the proposal description's `outsideAuthors` line, and `AutomationDeliveryPage`, whose bounded `deliveries` and source `polls` retain partial coverage, timestamps and failure outcomes. It also holds the operator request shapes (`AutomationPollSourceInput`, `AutomationDispatchRuleInput`, rule/source lists with their configuration fingerprint, `AutomationEpisodeRecord`, `AutomationEpisodeRetry`) and the read-only `AutomationTaskProjection`/`AutomationTaskMandate` a Task read carries (#4511). There is no `notify` action and no `received` outcome (#4513) |
| `@kontourai/station-contracts/application-session` | Device-bound account continuations, explicit capabilities, public proof keys and challenge/credential projections; no Device or Project grant |
| `@kontourai/station-contracts/native-device-proof` | Native Device request-proof version, header, approved binding, exact one-use claims and the host-proposed binding candidate (provisional canonical UUIDv4 ID, approved Device ID, full surface and Device public JWK; no secret); `NativeDeviceProofBindingReadbackV1` projects operator-only historical binding data and separate current Device-binding status; `NativeDeviceProofSelfReceiptV1` reuses that public tuple for the owning current Device bearer through a distinct protected read; `NativeDeviceProofSelfReceiptErrorV1` versions its closed lookup/refusal codes so an unrelated HTTP error cannot establish binding absence; protocol data grants no Device, account or Project authority and supplies no runtime admission |
| `@kontourai/station-contracts/relay-enrollment` | Fresh relay-only account enrollment, finalize-delivery and signed-activation bindings; a pending identity receives no active Device authority before the exact delivered bundle is acknowledged |
| `@kontourai/station-contracts/native-relay-enrollment` | Native challenge/candidate, fixed HPKE recipient, ciphertext delivery, signed activation/status, retained fixed request and owned transition/resume DTOs. Declarations grant no authority; server/native/UI owners compose them separately, and no Device bearer crosses renderer IPC |
| `@kontourai/station-contracts/native-relay-link` | Closed v1 public route intent or unchanged native v2 invitation envelope, untrusted origin hints, fixed native channels and secret-free host delivery metadata/opaque handles; no trust, person, Device, Project or compute authority |
| `@kontourai/station-contracts/deployment-authentication` | Public operator-installed authentication provider configuration, factory, descriptor, operations and verified account-session results; see [deployment authentication](../guides/deployment-authentication.md) |
| `@kontourai/station-contracts/catalog` | Registry items, install results, skills, guidance assets. `RegistryItem.mcpServer` (`RegistryMcpServerListing`) describes an MCP subregistry entry: name, version, schema, usable remote, `authMode`, derived `qualification` (`qualified`, `setup-required`, `blocked`, `unqualified`), launch stage, `contentTrust`, `trustReadOnlyHints` and the `unavailable` reasons that refuse Add; `RegistryMcpSourceStatus` is one source's freshness and refusals ([design](../design/mcp-subregistry-curation.md)). `RegistryItem.showcase` carries optional [publisher artwork and walkthrough steps](../guides/plugins.md#kontour-ai) for Discover. `RegistryItem.app` (`RegistryAppFacts`) says what a plugin catalog entry is: `none`, or an app's screens, panes, where it opens, what it works with, what it brings and needs, and whether a view is a sandboxed MCP tool UI. `deriveRegistryAppFacts` derives it from a parsed manifest and its layout documents, and `parseRegistryAppFacts` reads a stored value; both refuse a list over its bound rather than truncating it. An installed plugin's `GET /api/plugins` row carries the same value as `app` (#5462). `promptActions` counts a package action's prompt and a pane action's text; a plugin layout's tab action runs only as the package action it names, so it adds none |
| `@kontourai/station-contracts/chat-station-tools` | What Station tools one chat Session has (#6067): the resolver's start receipt (`ChatStationToolsReceipt`, `parseChatStationToolsReceipt`), the Session summary fact (`ChatStationTools`, folded with the start's tool-server receipt by `chatStationTools`), the reasons (`ChatStationToolsReason`) and their one-line wording shared with the Agent's Station tools row (`stationToolsReasonMessage`), and the route sentence (`chatStationToolsDelivery`). Tool names, route and reason only |
| `@kontourai/station-contracts/child-work` | Provider-neutral child work (engine subagents and Station delegates): items, deltas, the session read model, and the one pure reducer over them. An item's optional `workKind` says what it is (`agent`, `command` for a background shell command, `monitor` for one a Monitor launched); `childWorkKindOf` reads it, treating older Claude history whose `kindLabel` is the raw `local_bash` task type as a command and anything else as an agent, and only an agent has a model, instructions or transcript. An item's optional `model` is the child's own model with its `source` (never the parent's), and `transcript` names the engine records its read-only transcript is served from: a Claude subagent by session and agent id (`claude-subagent`), a Codex child by its thread id under the session's `CODEX_HOME` (`codex-thread`, its rollout file), never by a path. An `unresolved` child may carry `endedBy: 'engine-exit'`: the engine process it ran in died under it (a crash, a signal, memory exhaustion). A stop someone requested is not one: its children read "No result". Unlike a bare `unresolved` that is an observed end, so no later settle corrects it, and `childWorkDisplayStatus` reads it as `interrupted`. It is a field rather than a status so a client built before it, which drops unknown members, keeps showing "No result" instead of an unknown status; the wire statuses stay the six released clients know. Its optional bounded `latestTool` is the latest reported child tool name, independent of `progress`; it carries no tool arguments or inferred execution state. Missing reports retain the last observed name through reducer updates and settlement, and a new resumed child has a separate identity. `usageProvisional` marks a terminal child whose usage still holds figures from while it ran; settles that report usage replace its running fields, and a field a settle reported stays sticky, even while `usageRunningFields` names other fields still running. `childWorkSettleFromItem` restates a stored settled item as a settle that keeps both, for seeding a registry from history or a session view |
| `@kontourai/station-contracts/thread-usage-tree` | A conversation's usage tree: own figures, each child's usage relation to its parent (`added`, `included-in-parent`, `not-reported`) for tokens and cost, and a roll-up total that names what it leaves out. For an authorized paired delegate, `ThreadUsageNode.stationName` carries the optional display name recorded at dispatch. Its usage remains on the paired Station. |
| `@kontourai/station-contracts/cloud-move` | Cloud preparation target/inventory, enrolled target observations, unavailable-transfer projection, and workspace package capture/inspection/verification receipts |
| `@kontourai/station-contracts/registry-trust` | Candidate registry policies, bounded applied identity/epoch shapes, and untrusted signed-package claim shapes |
| `@kontourai/station-contracts/managed-policy` | The machine administrator's v1 managed policy document and its boundary parser (unknown keys and unknown limits are refused, with a problem per key, and long key names are truncated in problem paths; `settings` entries are checked against the settings registry by `managedSettingsProblems`, which refuses the settings listed in `MANAGED_POLICY_UNMANAGEABLE_SETTINGS`, and against the settings file schema by `managedSettingsSchemaError`; a managed `settings.defaultApprovalMode` broader than `limits.maxApprovalMode` is refused; `withoutLockedProjectFields` hides the project fields a lock outranks, per `MANAGED_SETTING_PROJECT_FIELDS`), the approval-mode ceiling (`limits.maxApprovalMode`, #4518) with its comparison, clamp, mode names, denial sentence (also without its help clause, for a surface that links the support URL) and `managed-policy-approval-ceiling` refusal code, the #4521 capability switches (`limits.telemetry`, `limits.webhookAutomations`, `limits.registries`: off-only values, the registry URL normalizer and allow-list predicate, and the `managed-policy-capability-disabled` refusal code), the #4520 engine slice (`limits.engines`, in `/managed-policy-engines`), the client-kinds limit (`limits.clients`, #4519) with `managedPolicyAllowsRemoteClients`, its denial sentence and `managed-policy-remote-clients` refusal code, update control (`limits.updates`, #4522: its parser, the feed-free summary, the release download base and mirror mapping, the update refusal sentence and `managed-policy-updates-refused` code), the `duplicateJsonMemberPath` scanner that finds a repeated member name, the canonical form its `sha256:` fingerprint covers, the value-free client summary (every enforced limit is one entry in `MANAGED_POLICY_LIMIT_SLICES`, which the parsed document and the summary rebuild from), the `GET /api/settings/managed-policy` status, the denial and "Managed by" text helpers, and the `STATION_MANAGED_POLICY_INVALID` startup marker. Reading sources and hashing live in `@kontourai/station-shared/managed-policy`; see the [managed policy guide](../guides/managed-policy.md) |
| `@kontourai/station-contracts/managed-policy-engines` | The #4520 engine slice of the managed policy, `limits.engines`: the engine ids a policy may name, the allow list, `acpRegistryAgents: false`, `engineHostAuth` (`'allowed' | 'off'`), and pinned launch fields per engine (`binaryPath`, which must be absolute, `launchArgs`, `environment`, `locked`). It also holds their boundary problems, the value-free client engine summary and its parser, the `managedEngineAllowed` and `managedEnginePin` predicates, and the `managed-policy-engine-refused` refusal code. It imports no other managed-policy module, so clients can decode the engine summary without the settings registries; the refusal code lives in the internal `managed-policy-codes` module and is re-exported here; see the [managed policy guide](../guides/managed-policy.md#engines) |
| `@kontourai/station-contracts/managed-policy-controls` | Lightweight approval-ceiling comparisons, clamps, denial text, remote-client predicates and refusal codes for mounted controls. Imports summary types only; it does not load the status decoder or settings registries. The status and full policy modules re-export these helpers for existing consumers. |
| `@kontourai/station-contracts/managed-policy-status` | The browser-facing half of the managed policy contract: the value-free client summary and the `GET /api/settings/managed-policy` status with its boundary parser, one reader per enforced limit (`MANAGED_POLICY_SUMMARY_LIMIT_READERS`: `limits.maxApprovalMode`, the capability switches, `limits.clients` and `limits.updates` with `mirror`) that the status decode uses, the limit and summary types, the value-free `summary.engines` (#4520) the status decode parses beside `limits`, the client predicates, the denial and "Managed by" text helpers, the approval-mode ceiling helpers (#4518), and the approval-ceiling, capability, remote-clients and update refusal codes. The SDK loads this decoder when a successful status response needs validation; mounted controls use `/managed-policy-controls` to keep it out of the initial chunk. It carries no settings registry; `@kontourai/station-contracts/managed-policy` re-exports all of it |
| `@kontourai/station-contracts/desktop-update` | The desktop app's native-owned update state (phases, the error beside the phase it returned to, download policy, its automatic-download time and a per-run sequence) and its state event name; the native shell computes it, the window and tray read it |
| `@kontourai/station-contracts/config` | App config and template variables, the shared `parseTemplateDateTimeFormat` parser for JSON Intl options, the values the loader seeds into `config/app.json` (`APP_CONFIG_SEED`), and `appConfigSemanticError`, the settings file rules beyond its JSON schema that server startup and `station policy check` both apply |
| `@kontourai/station-contracts/connection-proof` | Transport-only Station/enrollment/client/SDP bindings and independently approved signing-key trust; never account or Project grants |
| `@kontourai/station-contracts/connection-quota` | Provider-reported quota snapshots, explicit unavailable outcomes, and pure rolling-observation merging; absent provider data stays absent |
| `@kontourai/station-contracts/self-hosted-broker` | Versioned browser Origin scope, native proof-key surface and distinct v2 native offer metadata and closed invitation-authenticated older-scope observations; routing authority is separate from signing trust, account identity and Project permission |
| `@kontourai/station-contracts/relay-ice` | Closed relay-only short-lived end-user ICE receipt, exact native scope/optional surface, issue/expiry times and a 600-second ceiling; no issuer secret or application/Device/account grant |
| `@kontourai/station-contracts/workspace-isolation` | Shared/worktree policy and owned worktree Session metadata, including the original base ref and optional resolved `baseCommit`, and the optional `owner` that marks a Task-owned worktree (`{ kind: 'task', taskId }`, [#4507](../design/task-dispatcher.md#workspace-isolation)); see [source identity](../design/isolated-agent-runs.md#current-project-worktree-source-identity). A recorded starting commit is not a current-workspace or execution-isolation guarantee. It also names a worktree Session's one output settlement (`WorktreeOutputSettlement`, its outcome, actor, evidence, request and refusal codes), the worktree a conversation holds as a read returns it (`SessionWorktreeFacts`) and what a discard would lose (`WorktreeDiscardInspection`), the Project worktree list (`ProjectWorktreesRead`), what only a worktree has (`WorktreeUnsavedWork`) with the reason it stayed (`WorktreeCleanupPreservation`), and the branches a removed one left (`WorktreeBranchLeft`); see [worktree output settlement](../design/isolated-agent-runs.md#worktree-output-settlement). `WORKTREE_DISCARD_REFUSAL_DETAIL` is the marker for a refusal sentence meant for the discard dialog. The route validates the request. |
| `@kontourai/station-contracts/execution-confinement` | Confinement levels, observed postures, workspace access, policy basis, the content-free session confinement record and the server-only confinement plan (#2494), and the content-free confinement preflight a Station reports before any start with its boundary parser `parseConfinementPreflight` (#4774); the restricted-network plan, the record's `network: 'restricted'`, the preflight's `restrictedNetwork` fact and the `confinedNetwork` setting's parser `parseConfinedNetworkSetting` (#4769); see [confinement providers](../design/approval-posture-server-ordered.md#410-confinement-providers-2494). The record's posture is what the started engine reported applying, never the configuration Station sent, and describes the session start. Its refusal codes reach callers from a server-side `SessionStartRefusedError` raised before the engine is announced, so a refused start is settled (`rejected`), not fenced as indeterminate |
| `@kontourai/station-contracts/execution-preparation` | Version requirement, typed refusal codes, path-free receipt, and verified Git revision evidence for an accepted prepared attempt. See [remote execution preparation](../design/remote-execution-preparation.md). |
| `@kontourai/station-contracts/execution-target` | Environment, Agent and workspace intent, including profile-preserving receiver-owned engine overrides and exact portable Project/resource execution; see [receiver execution offers](../design/portable-project-identity.md#receiver-execution-offers). A validated continuation without an owned-worktree binding reports its server-read bound workspace; owned worktrees retain the existing repository-root receipt form; the optional `confinement` is the started session's recorded confinement, attached after the start |
| `@kontourai/station-contracts/harness-questions` | Deprecated since 0.9.0; retained in 0.10.0 for stored events and legacy `answers` callers. Use the `input-request` shapes for new callers |
| `@kontourai/station-contracts/input-request` | `station.input-request/v1`: the envelope, `form`, `decision` and `url` bodies (a `url` body is a link for the person to open and carries no data back), accept/decline/cancel response, and the transcript record of a harness question, a tool server's elicitation, a link request or an approval; reading and validation live in shared. `SessionGrantScope` (`server` \| `rule` \| `all`) scopes a session decision option |
| `@kontourai/station-contracts/mcp-prompts` | An agent's MCP server prompts offered as slash commands (named string arguments), the listing with unreadable servers, and a prompt run's inserted text |
| `@kontourai/station-contracts/knowledge` | Knowledge namespaces, tree/search/document metadata |
| `@kontourai/station-contracts/surface-deep-link` | Shell deep links (`surfaceDeepLink`, the `activityDeepLink` compatibility name, `SessionMessageAnchor`) |
| `@kontourai/station-contracts/conversation-reference` | The conversation reference link a person's message carries: `conversationReferenceUrl` builds `/?surface=chat&session=<id>`, and `parseConversationReferenceIds` and `conversationReferenceLinkTargets` read that form and the legacy `/activity?session=<id>` form for the `read_conversation` reference rule. A link is attribution of what a person sent, not an access grant by itself |
| `@kontourai/station-contracts/live-surface` | Host-neutral live surface (#90): frame header (including `h264` access units and their `keyframe` flag), input events, control lease, optional registered viewer `sourceId` on human batches and source open/close lease actions, stream params, their strict wire parsers, the length-prefixed binary record envelope, and an H.264 SPS reader (`parseLiveSurfaceH264Sequence`) |
| `@kontourai/station-contracts/workspace-browser-pane` | Browser pane v2 (#90): per-device pane state with a selected server-owned session and optional ordered list of up to twelve session IDs, its v1→v2 migration, and the `/api/browser/*` wire views the pane reads, including bounded network metadata and picked-element provenance |
| `@kontourai/station-contracts/knowledge-store` | Registered roots, read-only Markdown folder identity and `KNOWLEDGE_SNAPSHOTS`, the CLI and Settings catalog for local text copies |
| `@kontourai/station-contracts/knowledge-memory` | Optional `MemoryQueueItem.canDraftSkill` for a repeated, approved routine. Private chat modes (`ChatMemorySettings`), owner drafts (`MemoryDraftRequest`), review, recall, the session brief and the per-run measurement record (`station.memory-measurement/1`). Plain shapes only: the Knowledge Kit and Survey own what the words mean |
| `@kontourai/station-contracts/learning-review` | Owner-neutral learning lifecycle projections and explicit access gaps |
| `@kontourai/station-contracts/layout` | `layoutOwner` derives ownership and `layoutSubject` derives the optional Project subject. Project ownership implies its Project; a principal can own a standalone view or reusable template. The personal list marks layouts that cannot move to a Project with `personalOnly: true`. See the [withdrawn dashboard contract](sdk.md#personal-layouts). Personal records never inherit Coding's implicit primary Chat claim. Layout definitions, tabs, skills, templates, and repository workspace binding (`workspaceBinding: 'repository'`); legacy Coding records retain their repository binding. The layout contract fields `primary`, `presentation` and `drillIns` (#2995): `parseLayoutPresentationDeclaration` refuses unknown values and unresolvable drill-ins with `InvalidLayoutDeclarationError`; `layoutPresentationDeclaration`, `layoutClaimsPrimaryChat`, `layoutPresentsAsStack` and `findPrimaryChatLayout` (built-in Coding first, then the lowest `id`) read a layout read's stated declaration (a withheld read declares nothing; a stored built-in Coding record that states nothing reads as `BUILTIN_CODING_LAYOUT`'s declaration until slice j). `LAYOUT_PRIMARY_CHAT_PERMISSION` names the plugin permission a contributed `primary: 'chat'` needs. A catalog contribution's optional, server-issued `lifecycleGeneration` is identity only, never a permission; a reinstall or an enablement change replaces it and it never repeats. `null` is history the server cannot vouch for, under which a host admits nothing |
| `@kontourai/station-contracts/board` | Session and Task Board references, tab and widget records, and the versioned `McpAppPreviewReference` pointing to a completion in its original Session. The reference admits bounded Session and event IDs. Station adds the widget provenance at pin time and rechecks source access on read. |
| `@kontourai/station-contracts/custom-appearance` | A person's custom appearance (palette over `APPEARANCE_ROLE_PROPERTIES`, accent and CSS), its typed visual settings and bounded raster backgrounds, document, proposal and render report, saved library and strict portable theme packs; exact proposal references retained for inline chat; `parseCustomAppearance`, `createCustomAppearanceThemePack`, `parseCustomAppearanceThemePack`, the CSS text check (`customCssTextViolations`, `fetchingValueKind`), contrast rules rated with a caller-supplied ratio (`rateAppearancePalette`), the stable hook selectors (`APPEARANCE_HOOKS`) and the agent guide. See the [decision](../decisions/custom-appearance.md) |
| `@kontourai/station-contracts/local-accounts` | Operator-only account projections, sign-in/session actions, one-time recovery results and the Project sharing setting |
| `@kontourai/station-contracts/notification` | Notification payloads and actions |
| `@kontourai/station-contracts/display-text` | The one display form of untrusted text (#3417): `displayText` removes bidi controls, every other format character except ZWJ and ZWNJ, invisible fillers and joiners at a word's edge, turns controls into spaces so words never merge, keeps ZWJ and ZWNJ between the characters they join, and collapses whitespace onto one line; the line split, joined and bounded forms approval surfaces share; and code-point truncation. Pure. `sanitizeUntrustedDisplayText` in `./orchestration` bounds `displayText`, and `@kontourai/station-shared/display-text` re-exports this module unchanged. |
| `@kontourai/station-contracts/orchestration` | Connected-agent/orchestration request and response shapes. A session event window may carry `latestTool: { turnId, name }` independently of its transcript caps, bounded to a 256-byte UTF-8 name and 4096-byte turn ID at the snapshot watermark. `null` means no usable current-turn tool; only an absent field permits older-server event fallback. A new turn clears the fact; steering the same turn preserves it. No arguments or inferred tool-running state are included. `turnStartDetached: true` marks a capped newest page whose oldest event is its oldest turn's `turn.started`, re-added across events the page left out; its `nextCursor` reads that gap first. Absent means the page is contiguous, or the host predates the field. Conversation windows may include `memoryContinuation: { eligible, turnId? }`, the server's current person-continuation decision; an absent field does not authorize a stored-event Continue action. Submission still checks the sender's permission and current state. `CONVERSATION_HANDOFF_REFUSAL_CODES` names the codes of a handoff refused against the conversation's state (idempotency conflict, a handoff awaiting its target, a changed staged Session, a pending context change). `CONVERSATION_FORK_REFUSAL_CODES` names the closed codes a refused conversation fork answers with (invalid request, source not found, target unavailable, caller unresolved, history unavailable, history too large, turn incomplete, source Agent mismatch, idempotency conflict); each is mapped in `PROVIDER_FAILURE_KINDS`. |
| `@kontourai/station-contracts/required-slots` | Required Home and shared Inbox/Chat default identities, non-empty assignment parser, default mutation refusal and pure override/default/safe-mode resolution; declarations grant no execution or role authority. See [required slots](../guides/plugins.md#required-home-and-inboxchat-slots) |
| `@kontourai/station-contracts/plugin` | Plugin manifests, previews, overrides, conflicts, install outcomes and current permission status. `readPluginLifecycleResponse(status, body)` reads an install, registry install, update, removal or recovery response as `applied`, `saved` or `refused`. `pluginLifecycleUnapplied(body)` names the designed `202` (`success: false` with `configurationActivation.status: 'pending'`, or `lifecycle.status: 'pending'`) as `activation` or `projection`: saved, not applied. An `activation` carries the receipt's `recovery`: `required` (a plugin activation that nothing resumes; the plugin is not active until a person recovers it), `none` (the runtime finishes on its own, as for a removal or a legacy git update) or `unknown` (a server before the field; defer to the plugin's `installationReadiness`), plus `deadlineMs` when the pass was stopped at its deadline. Readers branch on `recovery`, never the reason text. `PluginInstallationReadiness` is `ready`, `pending` (not active) or `unavailable`; an installed-plugin row carries `activationInFlight: true` while this server still holds the plugin's activation, so no recovery is offered. `PluginInstallAttribution` (`scope`, `installedBy`, `installedAt`) says who installed a plugin and for which scope; `STATION_PLUGIN_INSTALL_SCOPE` is the only scope produced until user and project plugins exist |
| `@kontourai/station-contracts/plugin-foreground-work` | Bounded foreground-work declarations, start intents, effect depth, run states, and safe public outcomes. Published ahead of a server implementation: Station does not admit or list plugin foreground runs yet |
| `@kontourai/station-contracts/project` | Project config and metadata; `NewProjectFolder`, where Station would make a new Project's folder, and `RepositoryAcquisitionRequest` with the place of a clone; `findProjectSlugConflict` and `describeProjectSlugConflict`, the taken-name refusal both halves share (the sentence names the project, never its slug, and the free slug rides in the 409's `data`); and `projectIconProblem`: the one rule for a stored project icon (a short glyph, or a PNG/JPEG/WebP/ICO data URL of at most 128 KiB whose bytes match its type) that the create and update routes, the icon pickers and the renderer share |
| `@kontourai/station-contracts/project-checkout-freshness` | How far a Project's checkout is behind its upstream, from local git refs: the `GET /api/projects/:slug/checkout-freshness` view (`stale`, `not-stale` or `unknown` with a reason), the fixed warning thresholds and `projectCheckoutStaleReasons` |
| `@kontourai/station-contracts/open-factory-run` | The `/api/open-factory-runs` preview, grant, launch, response, resume, cancel and Project policy requests and parsers, local Agent and model selection, run and stage receipts, typed refusals and host identifiers for rehearsal and local Ollama execution |
| `@kontourai/station-contracts/project-open-factory` | What a Project's Open Factory declaration asks for: the `GET /api/projects/:slug/open-factory` view (`absent` with a reason, or `inspected` with status, source commit, digest, diagnostics and a bounded inventory), the `open-factory-inspection` preview ID and the text, stage and diagnostic bounds |
| `@kontourai/station-contracts/project-deletion` | Delete for a Project: the `GET /api/projects/:slug/deletion-preview` counts (`ProjectDeletionPreview`), the lines the question shows (`describeProjectDeletion`), why Delete is refused (`projectDeletionRefusal`) and its answer (`ProjectDeleted`) |
| `@kontourai/station-contracts/project-lifecycle` | Pause and Archive for a Project: the `ProjectConfig.lifecycle` state, the `POST /api/projects/:slug/lifecycle` request and result (turns interrupted, still running after `PROJECT_LIFECYCLE_STOP_WAIT_MS`), `projectLifecycleHoldsWork` and the held-turn refusal |
| `@kontourai/station-contracts/project-session-context` | What a new Session in a Project starts from (#5062, #5065): the brief and memory note shapes and limits, their parsers, `composeProjectSessionContext` (the one composer of the brief and memory index, labelled as background) and the per-turn `ProjectSessionContextComposed` receipt. |
| `@kontourai/station-contracts/project-chat-defaults` | How a Project's new chat picks its model and approval mode (`fixed` or `last-used`), the `GET /api/projects/:slug/chat-defaults` view, and `resolveProjectChatApprovalDefault`, the one resolution the session start and that view share. `ProjectChatDefaultsView.lastAgent` is the Agent the caller last used there. `ProjectChatDefaultsView.worktreeBase` is present for the Project owner in worktree mode and reports whether HEAD resolves to a commit (`commit` or `no-commits`), or `unchecked` if there is no repository or the read is refused, fails, stays busy, or reaches its deadline. |
| `@kontourai/station-contracts/project-setup` | What keeps Station from finishing a Project's setup (`ProjectSetupObstacle`), with a sentence for each (`PROJECT_SETUP_OBSTACLES`). Comes with `project_setup_unfinished` from `project-identity`. |
| `@kontourai/station-contracts/project-worktree-sizes` | Size results by kept chat conversation ID and the completeness flag for the [worktree sizes route](api.md#kept-project-worktrees). |
| `@kontourai/station-contracts/project-membership` | Exact Station/local/portable Project scope, member roles/actions including Commenter (view and discuss), invitations, administration projections, sharing enablement and refusal details |
| `@kontourai/station-contracts/provider` | Provider kinds and provider-facing contract enums/types, including `PROVIDER_OPENCODE` and `isAcpFamilyEngine` (`ACP_FAMILY_ENGINE_IDS`: `acp` and `opencode`, the engines that run saved ACP connection records). Read it where a behaviour belongs to the ACP connection a session runs on, never to tell the engines apart. See [the OpenCode native transport decision](../decisions/opencode-native-transport.md) |
| `@kontourai/station-contracts/runtime` | Session metadata, workflow metadata, runtime responses. `ConversationStatsResponse.engineMcp` is the folded engine MCP status (`foldEngineMcpStatus`, also the live chat's reducer); the stats parser drops a server entry that does not parse and keeps the first 64 of the rest, and refuses an `engineMcp` of the wrong shape. `ConversationStatsResponse.engines` (`ConversationEngineUsage`) is each engine's own usage, one row per engine on every engine-events view (one row for a single-engine conversation); `reportsEngineTokens` says whether a row reported any token figure, cache figures included; the parser refuses a malformed entry, an engine listed twice and a list longer than `CONVERSATION_STATS_ENGINES_MAX` |
| `@kontourai/station-contracts/runtime-events` | Runtime event stream payloads including [live prompt suggestions](session-api.md#reading-session-activity). `normalizePromptSuggestion` accepts a single line starting with a letter, up to 160 UTF-16 code units, and rejects control characters, formatting controls and bracket markup. `engine-mcp.status` bounds (`ENGINE_MCP_STATUS_MAX_SERVERS` 64, `ENGINE_MCP_SERVER_NAME_MAX_CHARS` 128, `ENGINE_MCP_ERROR_MAX_CHARS` 512) |
| `@kontourai/station-contracts/session-inventory` | Closed Session inventory rows, gaps, and current-answer Basis projection |
| `@kontourai/station-contracts/session-work-item` | Closed immutable Session-to-work-item association observations |
| `@kontourai/station-contracts/scheduler` | Scheduler jobs, stats, capabilities, notifications |
| `@kontourai/station-contracts/system-status` | Device presentation, the answering server's runtime identity, update-provenance issue codes, service and server update state, engine workload memory budgets, and database storage reports |
| `@kontourai/station-contracts/troubleshoot` | In-app troubleshooting (#4470): the prepare route request and response, the seed's fields and limits (route, error summary, conversation and turn ids, which the host refuses rather than truncates), the `troubleshoot-report.yml` field ids, and a prefilled issue-link builder that returns over-limit fields separately instead of truncating |
| `@kontourai/station-contracts/task-room-work` | Versioned Task agent request intent, explicit engine/model/options digest identity, authorized request records, list and submission outcomes. Requester IDs are Task-scoped display pseudonyms; execution references do not grant Session access or prove completion |
| `@kontourai/station-contracts/task-lane` | `deriveTaskLane` derives activity, a status word, and a next action from a Task, its run summary, and its kept pull requests' provider facts. The published `placement` field and `partitionTaskLanes` retain the activity lanes and shelves. `activity` carries the same placement, `waitingOnYou` reports the waiting flag, and `board` and `partitionTaskBoard` group by stored Task status. All projections are pure. Also defines `GET /api/tasks/pull-request-facts`; a fact's optional `feedback` becomes a card's `feedbackNote` without moving a card. |
| `@kontourai/station-contracts/task-overview` | Project Overview groups (#5064): `deriveTaskOverviewPlacement` files a Task's `deriveTaskLane` derivation under Waiting on you, Ready for review, Working, Landing, Idle or Resolved, with the "not queued" note for a ready pull request nobody armed and auto-resolve of an Idle Task after its Project's `overviewAutoResolveDays` (default 7, restarted by `TaskRecord.overviewReopenedAt`); `partitionTaskOverview` orders the groups. Waiting on you reads only the run and the Task, never pull requests. Pure; the caller passes `now`; never stored |
| `@kontourai/station-contracts/task-memory` | Task memory (#4003): the Task summary revision and keyed record shapes, limits, default importance, the stateless write check (`checkTaskRecordWrite`, `taskSummaryRefusal`), refusal wording, the person's views, `taskAwaitsAnswer` for the Tasks list's `openQuestionCount`, `openQuestionCountUnavailable` for a failed read, `openAutomationWaitIds` for the caller's matching automation questions with Task Inbox actions enabled, the mark on a question a stepped automation run wrote (`TaskRecordAutomationMark` as `TaskMemoryRecord.automation`, read-only and never accepted as input; an ordinary write to a marked question is refused as `automation-question`, and a question's key decides nothing), and the Learning shapes (`TaskLearningView`, candidates, promotion and dismissal input, limits) for a done Task's promotion candidates. Echo an offered `TaskLearningStore.registrationId` as `TaskLearningPromotion.expectedRegistrationId` to pin the destination. Every bound is a refusal |
| `@kontourai/station-contracts/task-review` | Task review thread, event, evidence, capture and independent code-review checkout projections; person and caller-bound station-control DTOs; strict boundary parsing, append-transition checks, derived views/counts, quote relocation and freshness. Code-review request identity retains Project and Task incarnations. [Contract source](../../packages/contracts/src/task-review.ts) and [pure contract tests](../../packages/contracts/src/__tests__/task-review.test.ts). Runtime integration and evidence belong to the Task review API and SDK references |
| `@kontourai/station-contracts/task-benchmark` | Open Factory 0.2.0 benchmark cases from a done Task (#6583): the pinned specification revision, limits, slug and shorthand starting-reference rules, starting point (`pinned` from the Task worktree record or `unpinned` with a reason), draft, export, privacy finding, inspection and refusal shapes. Pure; YAML, privacy checks and git reads are the server's. [Contract source](../../packages/contracts/src/task-benchmark.ts) and [contract tests](../../packages/contracts/src/__tests__/task-benchmark.test.ts). Routes are in the [API reference](api.md#task-benchmark-cases) |
| `@kontourai/station-contracts/task-benchmark-replay` | Replaying a done Task's pinned benchmark case on local models (#6583): the `open-factory-benchmark-runs` preview id, limits, arm mapping (`configuration` or label, `engine`, `model`, `approvalMode` `ask` or `auto`), engine options, the plan (digest, case digests, isolation, cost and warnings), run and arm records with failures, observed figures that stay absent when not reported, the person's verdict apart from any score, refusal codes and `taskBenchmarkReplayRunWarnings`. Pure. [Contract source](../../packages/contracts/src/task-benchmark-replay.ts) and [contract tests](../../packages/contracts/src/__tests__/task-benchmark-replay.test.ts). Routes are in the [API reference](api.md#task-benchmark-runs) |
| `@kontourai/station-contracts/chat-app` | Canonical adapter ids, chips sharing status action shapes, principal links and explicit Discord import provenance, Project/conversation channel bindings, approval-correlated delivery attempts, per-app kill switches, hashed two-step link-code records and confirmation requests; [source](../../packages/contracts/src/chat-app.ts), [boundary tests](../../packages/contracts/src/__tests__/chat-app.test.ts) |
| `@kontourai/station-contracts/integration-status` | Per-connection actions for GitHub, Discord, Slack, webhooks, Linear and Jira. Each action requires a `computedBy` probe ID, `works`, `unverified`, `not-configured`, `waiting-on-provider`, `unsupported` or `failed` state, and a diagnostic/upstream reason; [source](../../packages/contracts/src/integration-status.ts), [boundary tests](../../packages/contracts/src/__tests__/integration-status.test.ts) |
| `@kontourai/station-contracts/task-write-back` | Bounded Task-bound outbound attempts, targets, initiators, outcomes and retry chains; [source](../../packages/contracts/src/task-write-back.ts), [store tests](../../src-server/services/orchestration/__tests__/task-write-back-store.test.ts) |
| `@kontourai/station-contracts/task-approval` | Task approval decisions, first-winner outcomes and refusal codes; bounded, closed `parseTaskApprovalDecision` and `parseTaskApprovalOutcome`. [Contract source](../../packages/contracts/src/task-approval.ts) and [parser tests](../../packages/contracts/src/__tests__/task-approval.test.ts). Store arbitration, admission and engine settlement are separate runtime work |
| `@kontourai/station-contracts/work-claims` | A Session's work claim as Station's routes answer it (#3413): information, not a lock. The view shape, its parser and the subject labels the Session-row chip uses |
| `@kontourai/station-contracts/milestone-feed` | The milestone feed (#5868): the `Milestone` row (`kind`, `sessionId`, `at`; no conversation, turn id, request id or text), its four kinds, the page shape (`milestones`, `cursor`, `more`), the page and follower limits, the id rule (`milestoneId`) and the parsers that drop any field the contract does not name |
| `@kontourai/station-contracts/tool` | Tool definitions, permissions, connection configs, remote OAuth client selection (`oauthClient`) and an optional personal JSON resource (`appResourceUri`) for [connected app data](sdk.md#connected-app-data). `ToolDef.contentTrust`, `untrustedContentPermissions` (`ask`/`allow`/`deny`, absent means ask; a person's entry wins over a server's read-only hint), `trustReadOnlyHints` and config-writer-owned `untrustedContentChanges` carry the untrusted-content permission ([design](../design/mcp-subregistry-curation.md#untrusted-content-and-outbound-tools)). `ToolMetadata.trustReview` (`IntegrationTrustReview`) lists legacy settings waiting for a person, and `engineCoverage` (`IntegrationEngineCoverage`) says per external engine whether Station gates its calls. `NativeWebReadCoverage` says per engine whether its own web reads mark the conversation |
| `@kontourai/station-contracts/agent-stewardship` | Agent maintainers, offers, suspension and saved teams: the record, the caller's view, commands and the sentence a refused turn shows; [SDK client](sdk.md#project-tool-library) |
| `@kontourai/station-contracts/tool-library` | Safe source metadata, Project policy, requests, access summaries and Project agent drafts; [SDK client](sdk.md#project-tool-library) |
| `@kontourai/station-contracts/conversation-pull-request-links` | Linked pull request observations, identity and title matching shared by Chats and Station search, and status descriptions for each observed link |
| `@kontourai/station-contracts/unified-search` | Owner-qualified typed search results, provider pages, source states, open intents, and fresh owner-resolved open targets |
| `@kontourai/station-contracts/workspace-terminal-pane` | Canonical terminal session Pane descriptor (`pane:builtin:workspace-terminal`), `terminal-pane:` plus 32 lowercase hexadecimal occurrence identity bound to one Project, instance constructor and pure canonical-instance check. The session it shows is the occurrence's stored record; nothing here grants terminal access. |
| `@kontourai/station-contracts/workspace-pane` | Pane descriptors and instances. Plugin components can declare an optional [private companion port](../guides/plugins.md#open-a-private-companion-on-iphone) for a separately authenticated app. |
| `@kontourai/station-contracts/workspace-pane-host-contract` | The transport-independent Pane-host capability interface: navigation, notices, confirmation, device facts, the optional Skill experience and the optional, occurrence-bound related-pane capability (`PaneRelatedPanesHost`, see [Related panes](sdk.md#related-panes)) |
| `@kontourai/station-contracts/workspace-pane-host-contribution` | Package-level Pane-host actions and explicit owner-relative/default Agent selection |

## Personal Work map

[WorkSnapshot, WorkEdit and workSignal](../../packages/contracts/src/work-follow-up.ts)
describe an owner-only projection and private reminder edits. Grouping changes
presentation. A Task keeps its identity and creation time, and a PR keeps its
provider, host, repository and reference. Several Tasks can refer to the same
PR. A missing source leaves the saved reminder visible with its source removed
from the response. Closing a reminder records another revision.

Activity combines available timestamps with reminder history. It is a partial
view of local evidence. An observed merge, a completed Task and acceptance of a
particular revision are independent. The projection grants no access, publishes
no transcript, and cannot assign, execute or accept work.

[WorkReviewSelection](../../packages/contracts/src/work-review.ts) is an
optional offer separate from work facts. It contains the package name,
author, version, question, package digest and order. The
[profile](../../packages/contracts/src/distribution.ts) pins the source
(`bundled` or `local`), name and digest. A changed offer cannot invalidate
a work cursor or authorize analysis.

### Project work facts

`ProjectWorkFacts` in the same subpath describes one Project and audience.
The revision covers the disclosed inventory, claims and coordinator slots
before paging. `observedAt` stamps the read. Each row identifies its Task
incarnation, status, title and evidence route. A room row also identifies
the publication. Only private rows can include Task update and outcome
times, recorded repair or checks blockers, PR evidence and the last
supervision observation. A checks blocker names a PR only when the stored
watch label matches one disclosed PR with an explicit or Task-declared
link. Ambiguous, potentially clipped and branch-only matches leave the
identity unknown. The recorded blocker and the PR's current status are
independent. An absent detail is unknown. A claim records a
Session's statement and may name a Task ID without its creation time. It
grants no lock. A null claim list or slot count means unavailable.

`taskDependencies` is `unknown`. A parent describes hierarchy. A disclosed
PR wait relates a chat to a PR. Neither establishes which other Tasks a
change would unblock. A view looking for the missing source holding up the
most research conclusions must report insufficient evidence if it has only
these rows. A reader can separately offer oldest Task first using
`taskCreatedAt`, which cannot establish time spent blocked.

### Compare two review orders

[`compareWorkReview`](../../packages/contracts/src/work-review.ts) in
`@kontourai/station-contracts/work-review` takes one authorized page and
the review package digest and effective order. It returns the selected
and alternative orders for that page. Each includes ranked and deferred
blocked Tasks. A null proposal means no candidate qualified for that rule.
Preserve the coverage, audience, policy and revision alongside the result.
Recheck access on open. Never reuse the snapshot in a different audience.

`oldest-first` uses the time of a recorded blocker within the Task lifetime.
`downstream-impact` counts distinct readable chats waiting on the open change
named by a recorded checks blocker. It requires a unique direct match and an
observed snapshot. The same change can appear on multiple Tasks. Never sum
their counts. Missing evidence stays unknown. A zero count means no observed
waits for that change. Room publications currently omit both kinds of evidence.

### Private review drafts

[WorkReviewDraft](../../packages/contracts/src/work-review.ts) describes
choices for the Work map editor. Only `oldest-first` and `downstream-impact`
are orders that `compareWorkReview` can use. Keep `customer-impact` and
`undecided` unresolved. A filter or weekday is a request. A role names a
suggested Skill, without binding it to an Agent. Presentation is local.
The draft carries no package identity, live work, transcript or authority.

Use [the private draft endpoint](api.md#personal-work-map) with
`SaveWorkReviewDraft` and the revision from `WorkReviewDraftState`.
A draft stays separate from the plugin manifest and local review binding.

### Private review views

The Work map preview composes Project pickers, an order, a filter, evidence
and a Task action. The principal’s Layout stores references and settings in
`config.workReview`. One Project also sets the Layout subject. Two Projects
have separate observations and rankings, with no single Layout subject.
The host checks each Project on every open and rechecks the Task on navigation.
Keep observations, Task titles and proposed answers out of the saved definition.

A custom visualization belongs in an installed pane package. Its host must
check the app capability, installation, Layout admission and pane availability.
Opening the app separately passes it no review data or additional authority.
Task-specific destinations belong to #7169. Track installed pane identity
and narrow layouts in #2995, app management in #5438, shell placement in
#2993, operational layouts in #6047 and SDK host binding in #2780.
Authored visual experiences (#3128 and #3136) are optional.

### Orbit draft migration

The [standing-agents contract](../../packages/contracts/src/standing-agents.ts)
removed `STANDING_AGENT_STARTERS`, `StandingAgentStarter` and
`standingAgentStarterDraft`. Use `standingAgentDraft(intent, agentSlug)` with
reviewed text and a local Agent. It creates an editable proposal in memory.
A saved copy remains independent of its source. No existing chat, routine,
Agent, notes or host binding needs conversion.

## Integration status and Task write-back

The chat-app subpath retains `CHAT_APP_IDS` as a compatibility alias for
`BUILTIN_CHAT_APP_IDS` (Discord and Slack). `parseChatAppId` accepts a canonical
id such as `matrix` or `acme.ops:matrix`. Each segment contains 1–64 lowercase
ASCII letters, digits, periods, or hyphens, starts and ends with an
alphanumeric character, and excludes consecutive periods and consecutive
hyphens. The plain id `station` is reserved. Custom external ids use the
bounded text rules below. The kernel's
[adapter registry](../../src-server/services/chat-apps/chat-channel-adapter-registry.ts)
determines registration independently of parsing and persisted records.
Task-approval decisions keep their existing Station, Discord, and Slack
channel vocabulary.

A [chat delivery receipt](../../packages/contracts/src/chat-app.ts) can carry
a positive safe integer `taskRevision` for a namespaced adapter's outbound
`notify` with a Project, Task, principal, external viewer and exact thread.
Only these receipts can report `unconfirmed` without a provider message ID.
The [reviewed reply](../guides/integrating-station.md#interpret-the-delivery-log)
can remain `pending` after interruption. Either state blocks replay in the
same Station database. Older closed parsers must update before reading these
records. Existing records and built-in adapter formats are unchanged.

Integration status has an operator-only runtime read and an SDK query. A parsed
probe ID alone does not prove that a live probe ran or that its action is authorized;
`unverified` means the probe did not establish action-level availability;
`not-configured` records missing or disabled configuration. Both are additive
states: clients with a closed older parser must update to consume them.
Existing Discord v1 configuration remains unchanged, including optional grants
and its permissive handling of extra keys. The
[compatibility tests](../../packages/contracts/src/__tests__/discord-compatibility.test.ts)
use the real private store's writer and reader before calling the pure
`importLegacyDiscordConfiguration` projection. The
[Discord gateway](../guides/discord-gateway.md) calls the messaging core to
retain legacy authority in the orchestration database.

`IntegrationConnectionStatus.authentication` is an opt-in GitHub-only
`GitHubCliAuthentication` observation, not a grant. Its state is `signed-in`,
`failed` or `unknown`, with a nonnegative safe-integer `observedAt` in Unix
milliseconds. Only a signed-in observation can retain optional `account` and
`scopes`. Accounts follow the bounded GitHub login shape (39 characters, plus an
optional bot suffix); up to 32 distinct scopes each contain at most 64 lower-case
letters/digits/hyphens/underscores separated by colons. Known token prefixes are refused. Extra fields, duplicate scopes,
credential-shaped scope strings and failed observations retaining account facts
are refused. The server omits this field from legacy requests; the explicit
metadata read is operator-only and preview-gated.

All new `parseChat*` and `parseIntegration*` functions return `null` for invalid
input and extra keys, including nested records. They refuse max+1 without
truncating. Text uses well-formed Unicode and UTF-16 code units: IDs and probe
IDs max 256 and reasons max 1000. Leading/trailing whitespace, DEL, C0/C1
controls, bidi controls and zero-width format characters are refused. Discord
external IDs are 17–20 ASCII digits. Slack users use U/W, teams T, and channels
C/G/D followed by uppercase base-36 characters; thread and message timestamps
use `digits.digits`. Timestamps use canonical UTC ISO strings with milliseconds.

`ChatAppCapabilityChip` is an `IntegrationActionStatus` restricted to chat
actions. Both use `{action, computedBy, state, reason}`. The closed integration
action set is `notify`, `start`, `continue`, `approve`, `read`, `write`, `link-pr`,
`update-status`, `close-issue`; each connection can report each action once,
with at most 100 distinct connections. This vocabulary describes status, not
an authorization grant. Delivery entries may retain an `approval` reference
`{sessionId, requestId}`. An `unlinked-sender` refusal cannot name a principal.

`parseTrackerWritePreview` checks the closed `TrackerWritePreview` response.
It carries the destination, actor, action, content (up to 12,000 characters),
an opaque revision and an optional blocked reason. A blocked review can
record a skipped attempt. It cannot authorize an outbound update.

The [work-item provider contract](../../packages/contracts/src/work-item-provider.ts)
defines `TrackerCommand` and `TrackerReply` for Jira Cloud and Linear. Only
connect carries a secret. A verified import adds `workItemNativeId` to the
Task alongside `workItemProvenance` and the scoped `workItemRef`. A supplied
reference alone cannot authorize writes.

`parseTaskWriteBackLog` accepts at most 256 ordered entries for one Task
incarnation. Each retry names the original attempt, keeps its target and may
follow only a failed latest attempt. Pending entries have no settlement or
failure reason; failed entries require both, and succeeded entries require a
settlement without a failure reason. Malformed chains and unknown fields are
refused. The contract describes retained attempts, not evidence that all
provider writes use the log; see the [API](api.md#integration-capability-status-and-task-write-back).

New identity links require a real `linkedAt`, and revocation cannot predate it.
Imported Discord links instead carry `importedAt` and legacy provenance, so an
earlier revocation remains representable. Presence of `revokedAt` revokes the
link immediately, even when the timestamp is in the future, preserving v1
semantics. Import canonicalizes a parseable legacy revocation date to ISO; a
value that is unparseable or outside the canonical timestamp range imports as
revoked at `importedAt`. The
projection keeps `stationIdentity` in its legacy userId namespace and omits `principalId`; the runtime must resolve
it against verified principals before access. It must retain first-match order
for duplicate legacy identity mappings. Imported binding IDs are exactly
`legacy-discord:<guildId>:<channelId>`, independent of the selected conversation.
They carry `{source:'legacy-import'}` in place of invented operator/time metadata.

The projection retains `enabled === true`; absent/false remains disabled.
It retains all four per-person legacy grants (`turn:start`, `turn:stop`,
`transcript:read`, `project-files:read`) and the `projectFileProjects` slug list,
with absent lists becoming empty lists. The runtime must continue to check
these exact grants as ceilings alongside current membership; none implies
`approve`. File reads require both the grant and an explicitly listed project
slug. Guild/channel allow-lists are retained separately from routing bindings:
an explicitly listed channel in a matching guild is required, and absent or
empty lists deny all. A binding must never bypass that check. Unrepresentable
legacy records refuse the entire projection rather than silently skipping them.
The runtime owns one-time persistence, revocation, and token transfer to secrets.

Delivery entries admit a `busy` refusal. An outbound acknowledgement may name
its inbound refusal with `refusalId`, independently of `retryOf` (which names a
prior attempt). Outbound reply chunks may carry `replyChunk` with a bounded
`replyId`, zero-based `chunkIndex`, and `chunkCount` from 1 through 10; the
index must be smaller than the count. Only the last chunk of a ten-chunk reply
may set `overflow: true`. Refusal links and chunk metadata cannot occur on
inbound entries or together on one entry. These references describe receipts;
the parser cannot establish that a referenced record exists.

Raw confirmation codes use 10–128 symbols from
`23456789ABCDEFGHJKLMNPQRSTUVWXYZ` (32 unambiguous symbols). The runtime must use
uniform cryptographic randomness with at least 50 bits of entropy; format
validation alone cannot establish randomness. The private `ChatLinkCode` stores
a non-secret bounded `challengeId`, a lowercase SHA-256 `codeHash` of only the
secret code, app, external user, issue/expiry times and
`failedAttempts` in 0–5. At 5 failures the record is locked. Issue precedes
principal resolution, so an unconsumed record has no principal. A consumed
record requires both `principalId` and `consumedAt` in the issue/expiry window,
with fewer than 5 failures. Lifetime is at most ten minutes. Parsing retained
expired, locked or consumed records does not grant redemption.

The confirm request carries app, `challengeId` and raw code. Its principal comes
from the authenticated caller. The runtime must look up the challenge by
`challengeId`, compare the code digest in constant time, recheck expiry,
attempt budget and single use, atomically increment that challenge’s failed
attempts on mismatch and lock it at the bound. An unknown `challengeId` changes
nothing. On success it must atomically bind the caller principal with consumption. It must never accept a
client-supplied principal. Channel binding writes and kill switches require
operator authorization. A binding or identity link grants no Project membership.
Slack token custody and workspace admission belong to its runtime lanes.

The `task-review` subpath defines the [Task review API](api.md#task-review-threads)
and its SDK types; runtime delivery and verification are documented in the API reference.
`summarizeThreadView` and `previewTaskReviewEvent` produce bounded list previews
without splitting surrogate pairs. Available Plan items may include
`revisionOrdinals`, mapping the current and returned threads' anchored plan
revisions to persistent save sequence numbers for display. One committed,
revision-changing settle batch advances once, regardless of its operation count.
The index survives restart and operation pruning; unknown revisions are omitted.
This metadata does not replace revision identity.
The shared refusal union includes `workspace-unobservable` when a clean
workspace pin cannot observe the Task workspace or its submodules.
All `parseTaskReview*Request` and `parseTaskThread*Request` helpers, plus
`parseTaskReviewArtifactRef`, `parseTaskReviewEvent`,
`parseTaskReviewEvidenceInput`, `parseTaskReviewAnchor`, `parseTaskReviewQuote`
and `parseTaskCapture`, return `null` on malformed input or unknown keys.
Bounds refuse max+1 without truncating: bodies 4000, reasons 500, quotes 2000,
serialized anchors/evidence 4096, URLs 2048 and labels 120 UTF-16 code units.
Artifact/operation/reference IDs and delivery keys are bounded at 512, revisions at 256 and author
IDs at 256. Bounded text must be well-formed Unicode and refuses C1 controls. Evidence ref lists are
capped at 200 each, subject to the tighter serialized evidence bound. Capture
metadata caps bytes at 16 MiB and each optional image dimension at 32768 pixels
(`TASK_REVIEW_LIMITS.captureDimension`); metadata parsing grants no capture
authority, URL sanitization, commit verification or image-byte verification.

`checkTaskReviewCapacity` checks projected totals: 500 threads per Task, 200
events per thread, 200 captures per Task and 512 MiB of captures per home. The
store must compute these totals and check them inside its write transaction.
The send-request parser also refuses empty, duplicate or over-500 selections;
the event parser checks its expected ordinal (1–200). Region anchors require
positive area inside the image. `checkAnchorForArtifact` permits only region
and whole anchors on captures, and refuses regions on every other artifact.
The create-thread parser applies that compatibility check. Retained `quote` is
required for block anchors, optional for whole anchors, and refused for
text-quote and region anchors. Text-quote anchors already carry `exact`.

`canAppendTaskReviewEvent(events, event)` accepts the complete ordered history
and returns `{allowed: true}` or `{allowed: false, code}`. Codes are
`invalid-event`, `event-limit` and `invalid-transition`. The prior state-only
form (`state | null`) remains accepted for non-delivery transitions; it refuses
agent replies and send failures because a state cannot prove a delivery key.
Stores must use the history form for append admission. That form requires
`event.ordinal === events.length + 1`, every event's `threadId` equal to the
opening event's, and a distinct `operationId` for every event in that thread.
Malformed stored history or a mismatched/reused candidate identity returns
`invalid-event`. Retry owners return the prior durable operation result rather
than append a duplicate. State-only calls cannot check these history invariants
or key reuse.

The full base-state machine is below. Each cell is the next state; a dash
means refusal. Empty history admits only the opening comment. All populated
states refuse another comment. Person authors own comments, replies, sends
and reopens; session authors own agent replies. Resolve accepts either author
kind. A send failure must carry the same person principal as the active send;
the server's delivery subsystem owns this write, rather than a public abandon
operation. Shape parsing alone does not grant that authority or prove the
sender matches; append admission checks the stored send author.

| Event | Empty | Open | Sent | Agent replied | Resolved |
| --- | --- | --- | --- | --- | --- |
| `comment` | Open | — | — | — | — |
| `reply` | — | Open | Sent | Open | Open |
| `sent` | — | Sent | — | Sent | — |
| `sent`, new key and pending follow-up | — | Sent | Sent | Sent | — |
| `agent-reply`, matching latest send key | — | Agent replied | Agent replied | Agent replied | Resolved |
| `send-failed`, matching active send key and sender | — | Open | Open | Agent replied | Resolved |
| `send-failed`, other author | — | — | — | — | — |
| `resolved` | — | Resolved | Resolved | Resolved | — |
| `reopened` | — | — | — | — | Open |

`agent-reply` and `send-failed` require a `deliveryKey` equal to the latest
accepted active `sent` event's key, regardless of the current state. They are refused
without an active send or with a stale key. Every send must use a key absent
from all earlier sends in that thread, even after failure or reopening. Separate
threads in a batch may share a key. Multiple agent replies for the same delivery are allowed. A failure after
an agent reply records the failure without erasing the answer. Duplicate failures
on the same active key are admitted. An agent reply or failure on the active key
is still admitted after Resolved and records the event without reopening the
thread.
A matching reply after a failure can establish Agent replied again. Reopening,
whether by `reopened` or a person reply on Resolved, clears the active key and
sender; late replies/failures for that delivery are stale. The used-key history
remains intact.

A person reply while Sent keeps the delivery in flight. Views expose
`pendingFollowUp: true` when a person adds text after the latest send; an agent
reply, failure or resolution does not mean that new text was sent. The next
accepted send clears the flag. A reply before the first send has no follow-up
flag. Person replies on resolved threads reopen them. While a follow-up is
pending and the base state is Sent, the UI should continue polling and allow
the follow-up to be sent immediately. Its fresh key supersedes the prior key,
so subsequent replies/failures on the prior delivery are refused. Reopening
preserves an existing follow-up flag; only a new send clears it. Send history is
tracked separately from the active key: both `sent → resolved → person reply`
and `sent → resolved → reopened → person reply` set `pendingFollowUp: true`,
even though reopening retires the key.

The store also enforces ordinal continuity, Task incarnation, idempotency and
authorization. A comment is ordinal 1 only. `deriveThreadState` consumes full
events in ordinal order. It, `deriveThreadView` and `deriveOutdated` throw
`TypeError` for invalid shapes, ordinals, mixed thread IDs, duplicate operation
IDs or transitions in stored history;
they never project a valid subset. Read owners must surface corruption rather
than substitute an empty/Open history. Invalid events must also be refused
at the write boundary. Outdated is a read-time overlay,
not an event or an input to append admission.

Use `normalizeTaskReviewText` before computing selections, offsets, retained
quotes or one-based inclusive block lines. CRLF and lone CR become LF; offsets
are half-open UTF-16 positions in that normalized text. Anchor strings already
use LF. Lone surrogates are refused. Well-formed exact strings matched within a
well-formed document cannot split surrogate pairs. Saved offsets belong to the original revision and may now fall
inside a different character without invalidating a relocated match. At
creation, the server must compare the normalized original selection to
`exact`; shape parsing alone cannot validate offsets against original text.
`relocateTextQuote` normalizes its input document, and reports `exact`, `moved`, `ambiguous`,
`missing` or `unknown`. The raw document is bounded at 1,048,576 code units;
oversized or malformed input returns `unknown` before searching. Matches
include overlaps. Both prefix and suffix select between duplicate quotes;
multiple matching contexts are ambiguous even if an occurrence retains the old
offset. A unique short quote can still relocate into unrelated text: its
`confidence` is `low` when neither nonempty context matches (including absent
context), otherwise `high`. Low confidence still counts as relocated for
freshness. All quote and confidence matching uses the internal matcher. Patterns
of at most 64 UTF-16 units use native `indexOf`, retaining overlaps and stopping
after two matches. Even a naive native implementation costs at most O(64 × N)
per search (at most two calls), a linear bound with a fixed small constant.
Longer patterns use KMP, costing O(N + pattern length) comparisons and
O(pattern length) auxiliary space. For exact length E and combined context
length C, the complete matching bound is O(64 × N + E + C), with O(E + C)
auxiliary space. Validation and normalization add O(raw document length + E + C);
confidence checks add O(C). Block fallback adds O(N) line comparison and uses
the same matcher. The raw cap is 1,048,576 units, E <= 2000, and the serialized
anchor cap bounds C. These are per-thread bounds; 500 threads can still scan
one document 500 times.

The matcher tests count actual KMP code-unit reads and charge native searches
the conservative pattern-length × remaining-document bound. They intercept
`indexOf` (permitted only for <=64-unit patterns), `startsWith`, `endsWith`,
`includes`, `lastIndexOf`, `search` and `match` on the document; a proxied
internal matcher input also traps bracket reads. Adversarial 1 MiB context,
exact and block cases include `a^1000 + b + a^999`. A generous two-second
per-call wall-time ceiling is a separate backstop; step counts own the bound.

Store/read owners should normalize and validate once per artifact revision.
`prepareTaskReviewDocument(rawText)` returns null for malformed or oversized
raw input, or a frozen handle with normalized `text`, frozen `lineStarts` offsets
and `relocateTextQuote(anchor)`. Cache it by exact artifact identity and revision.
Plan/summary `TaskReviewCurrentArtifact.preparedDocument` may carry that handle
or null; omitting it lets `deriveOutdated` prepare the text on demand. Supplied
handles avoid repeated validation, normalization and block-line scans across
threads. The caller must prepare the current revision's actual text. The
contracts module holds no cache; the server owns bounded revision caches.
`relocateTextQuote(text, anchor)` remains the one-shot interface.

A revision change alone does not mean Outdated. Text-quote anchors are Outdated
only when missing or ambiguous in the changed revision. Block anchors first
compare the exact current `startLine..endLine` text with their retained quote;
this preserves a block at its original lines despite duplicate text elsewhere.
If that check fails, exact quote relocation applies. A changed block without a
valid retained quote is `unknown`. Whole anchors on changed mutable revisions
are always `unknown`, even if a retained quote occurs elsewhere. Unavailable
or mismatched mutable artifacts and oversized relocation documents are
`unknown`. Output Outdated requires both a different revision and newer-output
provenance for the same source path; the same revision is never Outdated.
Answers and captures are immutable; resolved threads are never Outdated.

`deriveThreadView(thread, current, delivery?)` derives base state, the Outdated
overlay, the owner-read current revision, the active `deliveryKey` (absent after reopening)
and `pendingFollowUp`. Delivery input is per thread or delivery key:
`{deliveryKey, status: 'confirmed' | 'unconfirmed'}`. While Sent, a matching key
supplies `deliveryStatus`; omitted or mismatched keys default to `unconfirmed`.
`TaskReviewCurrentArtifact` no longer carries delivery status: two threads on
the same artifact can have different deliveries. Events alone cannot prove
delivery. Other base states omit delivery status. `matchesTaskReviewFilter`
puts unresolved, non-Outdated threads in Open, including Sent, Agent replied
and unknown freshness. Outdated contains only confirmed Outdated threads;
Resolved contains only resolved threads. `countThreads` returns these mutually
exclusive counts over the supplied views; count the complete view list before
filtering a response.

Task review mutation DTOs require a stable `operationId` for retries.
`TaskReviewSendRequest` owns `mode: 'send' | 'send-and-resolve'`; its closed
parser defaults an omitted mode to `send`, rejects other modes, and admits
1–500 distinct bounded thread IDs. Routes and the SDK consume this same DTO.
Send refusals also include `message-too-large`, `sender-not-task-owner` and
`no-live-agent` when the Task has no live lead Session.
`TaskThreadReplyRequest` requires the delivered `deliveryKey` alongside `body`
and nested `evidence`, matching agent-reply events. The send lane must include
that key in the delivered context; agents must echo it rather than infer it
from a newer send. Evidence `commit` must be a full 40-hex or 64-hex object ID
(either hex case is accepted and normalized to lowercase), never a ref, revision
expression, abbreviated hash or all-zero object ID. Compare the parsed canonical
IDs. Stored events pass through the same parser; older abbreviated hashes now
make hydration/projection fail rather than silently remain accepted. The server must still use `git cat-file` in the Task workspace
to verify that the ID resolves to a commit; syntax alone establishes no existence
or type. Evidence inputs carry claims only: the server owns `commitVerified`
and `gateVerified`. `commitVerified` means the exact object exists and is a
commit, without proving branch reachability or the repair. Passed gate chips
require every supplied gate reference to occur in the Task's own protected
gate-evaluation links and resolve to that exact current passing evaluation;
otherwise gate refs
render as claimed. Receipt refs remain claims. Verification flags count toward
the stored evidence JSON limit and are refused in evidence inputs.

`TaskReviewArtifactRef` is discriminated by kind: answer references have
`sessionId` and `turnId`, without a packed `id`; summary revisions are positive
safe integers, consistent with Task memory, and their ID is `summary`. Other
kinds retain string revisions. Capture revisions and `TaskCapture.commit` both
require a full lowercase, nonzero 40-hex commit SHA; the image digest remains separate. `TaskReviewRevision` and view `currentRevision`
are therefore `string | number`; `TaskReviewCurrentArtifact` likewise uses a
number for summaries. Capture requests use `sourceKind: 'browser' | 'device'`
and `sourceSessionId`, matching `TaskCapture`. Capture-content requests carry
only `captureId`; the path supplies the Task. These pure contracts grant no
Task or Session authority and do not establish server, SDK, UI or capture
behavior. The existing `isWellFormedUnicode` export from `task-graph` is
intentional: Task review reuses its pure predicate. Its root-barrel exposure
is retained for compatibility; no export is removed or renamed.

The caller-bound `TaskThreadListResponse` adds `unavailableThreadCount` for
corrupt threads omitted from its healthy full-history list. It is independent
of the requested state filter and does not change the healthy state counts.

`TaskReviewView.authors` optionally carries `TaskReviewAuthorIdentity` display
labels, including a recorded agent starter's name. They are presentation facts,
not authority. Unavailable summaries may carry a separately validated `artifact`
reference so consumers can place the refusal on the right item.

`TaskReviewView.lead` (`TaskReviewLead`) and a Sent thread's `leadTurn`
(`TaskReviewLeadTurn`) are optional facts about the lead Agent. An older Station
omits them, as does a Task with no live lead or a reader who may not open the
lead's chat. A consumer must not read their absence as "can't reply".

The review list's `TaskReviewView.threads` now contains
`TaskReviewThreadSummary`: available entries omit `events` and include
`eventCount`, `openingEvent`, optional `lastDeliveryEvent` and `lastEvent`.
Summary event bodies use `TASK_REVIEW_OPENING_PREVIEW_CHARS` (500 UTF-16 units),
removing any trailing partial surrogate; detail retains full bodies.
`lastDeliveryEvent` is the latest sent, send-failed or agent-reply, independent
of a later person event. Unavailable entries carry status/state, thread ID,
ordinal and event count, plus a validated artifact reference when available. Thread-detail and mutation responses retain
`TaskReviewThreadView` with full history. Unavailable entries stay visible
through list filters and are excluded from counts. This changes the draft list
response; consumers must fetch expanded-card detail through the SDK.


`ProviderSendTurnInput` and `CanonicalRuntimeEventBase` may carry an optional
`invocationId`. Station assigns it to requested work, and producers retain it
only through an actual originating request or stream association. It is
attribution data, not authorization, a client turn key or replay permission.
Raw weak-origin observations remain untagged; consumers must not infer an
invocation from a reused native turn ID or the current thread mapping.

`ProviderContinuityCapabilities.resumeIdentity` is an additive adapter opt-in
to `require-match`. Foreground native-cursor continuations set
`ProviderSessionStartInput.requireNativeResumeIdentity` only for that declaration.
An older adapter that omits it retains its existing resume behavior.
Claude compares its SDK `init.session_id`; Codex compares the `thread/resume`
response identity. A match emits server-owned `nativeResumeIdentity: matched`
metadata. A queued prompt, requested cursor, or process start does not establish
a match. An exact-resume identity mismatch stops that activation; it does not
silently claim a fresh thread has continued the original one.
`ProviderContinuityCapabilities.recoveryBinding: 'required'` is an adapter
opt-in for an adapter that refuses a resume without its recorded binding (the
Copilot SDK engine). For it alone, restart recovery
(`startRecoveredOrchestrationSession`) and a credential retry that keeps its
credential profile pass the key the session's start recorded on
`session.started` as `ProviderSessionStartInput.nativeResumeBindingKey`. A
retry that moves to another profile passes none, since the profile is part of
the binding. Adapters without the opt-in (Claude, Codex) keep their own resume
rules, because their recorded key can change legitimately: another engine
home, a deliberate profile switch, or a key an older build computed.
`ProviderSessionStartInput.expectedCredential` is server-only: the credential
selection a foreground first send was shown (`ExecutionTarget.expectedCredential`),
carried to the adapter so it is judged against the settings the spawn environment is
built from. It can only refuse a start (`execution_credential_changed`, a definitive
pre-launch refusal) and never selects a credential; the orchestration service removes
any value a command body supplies and records it in no event or receipt.
`nativeReturn: 'same-binding'` additionally permits an explicit Agent handoff
back to an earlier native thread in this Conversation. Station requires the
same Agent, Environment, connection, working directory and opaque configuration
binding, a completed accepted turn, and confirmed engine retirement. Durable
ownership fences prevent the earlier execution Session from writing or deleting
the transferred native thread. Missing bindings use the existing bounded replay
path; a known identity mismatch refuses the activation.

The resumed thread receives a bounded context seed from the execution Sessions
between departure and return. The handoff's `nativeReturn.sourceSessionId`
records the requested return; `nativeResumeIdentity: matched` records the
provider-observed identity separately. Neither proves that every historical
message fit in context, that a turn completed, or that cross-machine migration
worked. Private resume-enforcement inputs are excluded from public start inputs.

`ConversationDiscoveryQuery` optionally filters by Agent, source and Inbox
state. `ConversationDiscoveryPage` identifies the calling chat when known,
the sources checked, coverage and continuation. A visible title does not
authorize a read or settlement. See the [SDK inventory](sdk.md#setup).

`ConversationReadPage` retains compact message Session attribution and optional
model attribution, with `provider-reported` or `selected` provenance. A row may
also carry `sender`, the agent-message provenance Station recorded; it does not
grant read authority, and absence means that attribution was not reported. Its
versioned `provenance` reports ordered execution Sessions, provider handoffs and
optional explicit fork ancestry. Missing provenance on an older server, or
`status: 'unavailable'`, means unknown. A parent reference grants no read access.
See the [provider contract](../../packages/contracts/src/provider.ts),
[foreground caller](../../src-server/services/execution-target/execution-target-execution.ts),
[Claude mapper](../../src-server/providers/adapters/claude-adapter-events.ts), and
[Codex adapter](../../src-server/providers/adapters/codex-adapter.ts).

Session inventory preserves Surface's `not-chosen` reviewed-source state and
`reviewed-source-review-not-chosen` gap when a review selected another candidate.
The row remains `contributed-to`; that state does not establish support for the answer.

A current-answer inventory is bound to the scope's exact Session and turn, not
to an available answer. It parses whatever the Surface answer state is. Consumers
render that state from the carried `basis`, so a partial Basis outage keeps the
other resolved groups. An available answer must still equal the bound answer
exactly. A non-available answer admits no `surface-answer-contribution` row.
In that scope `contributed-to` is the only support edge. A row without it is
turn lineage: only `observed-during` or `produced-by`, carrying the scope's
`turnId` (`output.turnId` for outputs). Decision and delegation rows carry an
optional `turnId` for this. The Session resource summary has no turn, so it never
appears in a current-answer inventory. See the
[parser](../../packages/contracts/src/session-inventory.ts).

Client protocol 3 admits these lineage rows in the server inventory. Older or
undeclared HTTP clients retain contribution-only groups and typed gaps; the
server never strips rows after computing a continuation digest.

Client protocol 4 admits a `thread-tool-result` row with `terminalStatus:
'unresolved'`: a command that started but never reported an outcome (#4178).
It claims neither success nor failure; the inventory lists and counts it under
Execution, and the reader shows it as "No result recorded". Clients of protocol
3 or lower validate the terminal status exactly, so for them the host omits such
rows as before (never folding them into `cancelled`). An `unresolved`
completion is listed only while the conversation transcript still shows it:
a later result of the same call can replace that row (station#1569), and the
shared transcript fold decides using events at or below the read's frozen
high-water mark. When a listing meets an unresolved row, a cold read folds
compact event data in pages. A later live read resumes a cached fold from its
verified event identity and loads only the new suffix. Continuations reuse
frozen results when cached. Deleting and recreating a thread under the same ID
forces a fresh fold. A page cursor records the owner events a page read, so
paging past an omitted row resumes at the right event. Inventory
continuations bind the client dialect as well as scope and authority. Output
pages filter the durable declaration index by the exact turn before paging,
and their signed cursors cannot be reused for another turn or Whole Session.
Decisions come from exact-turn request events. Delegations require an explicit
child Session handle and parent turn/tool identity; provider-only child IDs
stay an owner gap. These reads select descriptors, not tool bodies or metadata.


`AgentTools.mcpMode` selects additive (`add`) or replacement (`replace`) MCP
configuration; omission preserves the prior engine-specific behavior.
`AgentTools.mcpLoading` optionally selects Claude's native on-demand or eager
loading. The session resolver carries these as `toolServerMode` and
`toolServerLoading`. A resolved server's `allowedTools` contains exact original
MCP names (empty means none); `disabledTools` excludes names independently, and
`toolNames` is catalog metadata for known-tool exclusions. `wildcardReviewed` is
runtime evidence that the saved source review matches the current installation.
Claude uses it only for an MCP source Station delivered to that session. See the
[Agent Tools guide](../guides/agent-configuration.md#mcp-tool-configuration) for delivery limits.

`OrchestrationSessionSummary.openRequestIds` is present when the server reads
its durable request state. An empty array means no requests remain open;
absence means that server did not report this projection. A request settled
by its turn's abort is not listed, and does not set `pendingReview`, whether
or not a `request.resolved` was recorded for it; the
[Session API](session-api.md#respondtorequest) says which aborts settle which
requests.

`blockingOpenRequestIds` lists the requests that suspend progress. The additive
`openRequestKinds` map distinguishes `input` (questions, forms and links to open) from `approval`
(tool permissions and plan approval) for unresolved IDs, including after reload.
This display hint never changes request types, lifecycle folding, or exact request
routing. Unknown request kinds retain conservative approval display.

`OrchestrationSessionSummary.turnObservationLost` identifies an accepted
turn whose terminal could not be stored. Its `boundaryId`, `providerTurnId`
and, for a sent turn, `invocationId` match the durable
`session.state-changed` event. An engine-opened turn has no invocation.
The field describes only the current turn and clears on a matching terminal
or a new turn. The historical event remains. `RunStatus` includes the
nonterminal `outcome_unknown` for this case. No retry is implied.

For a blocked Session with this receipt, `sessionAttentionDisposition`
returns `awaiting` via `blocked` even when the engine connection has closed.
The Session needs inspection whether or not the caller can answer. The
receipt grants no permission to respond or resend. Ordinary closed Sessions
still outrank stale review flags.

`OrchestrationSessionSummary.currentSessionId` names the current durable
execution child for the row's conversation, including when no turn is open.
It is omitted when the current child is outside the caller's readable scope.
`heldQueue: { model }` on that child says the conversation's queued messages
wait for a person to choose a model, because the engine no longer offers
`model`. `sessionAttentionDisposition` then returns `awaiting` via
`needs_input` once no turn is running, unless the Session failed. A held
`ConversationInboxEntry` names the same model in `heldModel`. An entry that waits
for a provider connection nobody answers at names it in `heldConnection`; that is
not a question to anybody, so `heldQueue` stays absent.
`lastRuntimeErrorMessage` carries the current terminal error when the event
fold can prove one; `lastTurnAbortReason` carries a non-recovery abort's
reason. A Codex retry of the current turn keeps it open and leaves the failure
message empty. A later successful terminal clears both fields. `lastRuntimeErrorUsageLimit`
is `true` when that terminal error carried an engine adapter's
`UsageLimitFailureDetails` (a Claude Code or Codex usage limit); clients hold
queued follow-ups on it until a turn starts or the user sends one.
`lastTurnCutOff` (`'max-tokens'`) is set while the latest turn completed with
`finishReason: 'max-tokens'` and no turn is open after it: the reply is
incomplete, and `sessionLadderWord` answers "Cut off" instead of "Done".
Engines that report no finish reason are never marked. Claude Code (a
`max_tokens` or `model_context_window_exceeded` stop), OpenCode and Copilot (a
`length` finish), ACP agents, the Station agent (an AI SDK `length` finish,
including the OpenAI-compatible providers), Ollama and Bedrock report an
output-limit stop. Codex and Muse Code never do: their `turn/completed`
carries only `completed`, `interrupted` or `failed` (Codex) and `completed`,
`failed` or `cancelled` (Muse Code), and a context overflow arrives as a
failed turn, so their cut-off replies still read "Done".

The summary also names the turns its outcome and its liveness describe, and
where the host ordered them. `lastTurnTerminalTurnId` and
`lastTurnTerminalInvocationId` are the turn and invocation of the latest turn's
own terminal fact, the one fact `lastTurnCutOff` and the delegate child's
`endedAt` come from; a process-level error that names no turn is not it, though
a turn with no terminal fact of its own can still end on one, and then no
terminal identity is named. `activeTurnId` and `activeInvocationId` name the
running turn by the lifecycle's anchor, present only while a turn is open.
`lastTurnTerminalSequence` and `activeTurnSequence` are the event store's global
sequence of the terminal event and of the running turn's start event. They are
present only where the host built the summary from persisted rows. When a
process-level error ends a turn, `lastTurnTerminalSequence` is that error's own
sequence: the error is not assigned to a turn, so no terminal identity is named,
but a client still orders it against a card by sequence rather than by time.

What each one establishes differs. Turn and invocation ids say whether two facts
name the same turn: they cannot say which is later. The global sequence says
which is later (it is monotonic across every Session, and a host clock that
steps backward cannot invert it), but only within one stream epoch: a replacement
event store restarts the numbering, and a supported home restore copies an older
event store back, so it lowers the numbering without changing the store's stored
identity. The event stream therefore names its epoch on a snapshot and on a
caught-up marker as that identity combined with the home's recovery id: an
ordinary restart keeps the epoch, and a restore changes it. A client compares sequences only within the
epoch it recorded them in, and treats one from another epoch as absent. It
therefore orders by sequence when
both the fact and what it already holds carry one: a lower sequence changes
nothing, and a higher one applies by identity (a different turn replaces, the
same turn corrects). With identity but no sequence it takes a different turn to
be later, which an older summary can contradict. With neither, it falls back to
time. All fields are optional and absent on older hosts, and a current host can
omit them too, so a client needs the fallbacks.
`summaryTerminalIdentity`, `summaryActiveIdentity`, `sameTurnIdentity` and
`isOlderHostSequence` in `@kontourai/station-contracts/orchestration` read them.

`ConnectionRecoveryProjection.outcomeReason` says why a usage-limit stop did
not resume on its own: `auto-resume-off`, `superseded`, `request-pending`,
`session-ended`, or `user-canceled` (the user chose Cancel auto-resume). Its
`autoResumeChoice` (`resume` or `hold`) is the person's choice for that one
stop, which decides `autoResume` in place of the setting. The chat banner
reads it through the Session API's
[usage-limit routes](session-api.md#usage-limit-recovery-sessionsthreadidusage-limit).
`UsageLimitContinueOnOptions` lists the `UsageLimitContinueOnProfile`s
(`ref`, optional display `label`) a waiting stop may continue on; it says
nothing about whether those accounts are limited.

`@kontourai/station-contracts/agent-schedule` owns what an agent schedules
for itself and what it only proposes: `AgentWakeUp`, `AgentJobProposal`,
`ConversationAgentSchedule`, their bounds (`AGENT_WAKE_UP_MAX_HORIZON_MS`,
`AGENT_WAKE_UP_MIN_DELAY_MS`, `AGENT_WAKE_UP_MAX_PENDING_PER_CONVERSATION`,
`AGENT_WAKE_UP_NOTE_MAX_CHARS`, `AGENT_JOB_PROPOSAL_MAX_OPEN_PER_CONVERSATION`,
and the hourly create limits `AGENT_WAKE_UP_MAX_CREATED_PER_WINDOW` and
`AGENT_JOB_PROPOSAL_MAX_CREATED_PER_WINDOW` over
`AGENT_SCHEDULE_RATE_WINDOW_MS`), `jobMatchesProposal`, the comparison the
scheduler's approval uses, and `isStationCheckBackTurn`, which tells a
transcript that a turn is a check-back Station sent (its internal origin and
a send key `parseWakeUpClientTurnId` accepts). A wake-up waiting for a
person's approval is in state `needs_approval`. A proposal's job carries the
proposing chat as its `target` or specifies a `projectId` for a Project Task.
The proposed `displayName` participates in exact approval. The authorized
`ConversationAgentSchedule.jobs` receipts contain the actual stored slug and
may carry the job's stable `jobId`. `ConversationAgentSchedule.automations`
(`ConversationAutomation`) lists the automations whose runs land in the
conversation. `ConversationAgentSchedule.automationProposals` lists the
agent's open Automation proposals (`AutomationProposal`, from the
`automation` subpath). The scheduler contract owns automation targets:
`SchedulerAutomationTarget`, `SchedulerAutomationCreator`,
`SchedulerLogEntry.runTarget` (the claimed target, or `null` for an
untargeted run; absent for older records),
`AUTOMATION_RUN_POLICY` (fatigue threshold, lateness cutoff, turn deadline),
`automationRunClientTurnId`, and `SCHEDULER_EXECUTION_LIMITS.maxConcurrentConversationHandoffs`
(the separate pool a targeted run holds only until its turn is queued).
`SchedulerJob.wontRun` identifies an automation attributed to another person
(`another-person`) or one whose creator Station cannot establish (`no-creator`).
`ownerSince` records when and how it became the Station owner's. The scheduler
refuses to run a held job with `automation_wont_run`. Separately,
`AutomationRuleList.chatRefusals` gives each affected rule's reason for
leaving its target chat alone.

The scheduler contract uses `SchedulerJob.name` for the internal slug. The
optional `displayName` (at most `SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS`,
checked by `isSchedulerJobDisplayName`) is what people read and rename.
`schedulerJobSlug` and `schedulerJobSlugCandidates` derive the slugs a
display name suggests, up to `SCHEDULER_JOB_SLUG_ATTEMPTS`, and
`SCHEDULER_JOB_NAME_TAKEN` is the refusal code for a taken slug.
`AddJobOpts.enabled` defaults to true. Creating with `enabled: false` requires
the provider's `create-paused` capability. `SchedulerCreateResponse` is the
create answer, with the stored slug as
`name`; `replayed: true` says the create repeated an `AddJobOpts.requestKey`
and was answered with its first job. A provider that answers a repeated create
or manual run with the first one lists the `request-key-replay`
`SchedulerCapability`, and may state in `SchedulerProviderInfo.requestKeyReplayMs`
how long a manual run's key is answered (a create's key lives with its job); a
client sends a run key again only while the key is younger than that, less an
hour, and never when no window is stated. Exact proposal approval recovery is
advertised separately as `proposal-approval-replay`. The list read's run summaries are `SchedulerJob.recentOutcomes` (the
last `SCHEDULER_RECENT_OUTCOMES_LIMIT` finished runs, each a
`SchedulerRunOutcome`; `interrupted` is a run a Station restart cut off, see
`SchedulerLogEntry.interrupted` and the sentences for it in
`RESTART_INTERRUPTION_SENTENCES`, from the `session-attention` subpath) and `SchedulerJob.pausedItself` (`failures`, `at`, the shared failure `reason` and `reasonsDiffered`,
which turning the job back on clears from the read); both are absent when
unknown to the reader, and one run they may not read is `unknown`.

`SchedulerJob.projectHold` is a read-only reason a built-in Project schedule
cannot run. It is independent of the stored `enabled` choice and is absent
when there is no hold or the server does not report one.

`ExternalMonitorState.needsResolution` (from
`@kontourai/station-contracts/external-monitor`) is a read-only flag, set while
the Task named by `triggerId` has an unconfirmed outcome. Resolve that trigger
before restarting. It is separate from `usageKnown`, and absent when nothing
waits or the server does not report it.

`@kontourai/station-contracts/coordinator` owns a person's coordinator Session
(#3628): `CoordinatorDesignation`, the route bodies
(`CoordinatorDesignationRead`, `CoordinatorDesignateRequest`), the refusal
codes (`CoordinatorRefusalCode`), `CoordinatorAttentionKind` (`needs-you`,
`failed`, `finished`), the wake bounds (`COORDINATOR_WAKE_COALESCE_MS`,
`COORDINATOR_WAKE_MAX_PER_HOUR` over `COORDINATOR_WAKE_WINDOW_MS`,
`COORDINATOR_WAKE_MAX_ITEMS_PER_TURN`, `COORDINATOR_WAKE_MAX_PENDING_ITEMS`,
the retry delays `COORDINATOR_WAKE_RETRY_DELAYS_MS`, the dedupe window
`COORDINATOR_WAKE_DEDUPE_WINDOW_MS` and the queued-wake age limit
`COORDINATOR_WAKE_QUEUED_MAX_AGE_MS`), `CoordinatorDelivery` (wake state,
pending or unavailable tools, and whether the current Session restarted for
tools, returned with a designation), the bounded `CoordinatorPictureItem`
and its status and limits, and
`coordinatorWakeClientTurnId` with its predicate
`isCoordinatorWakeClientTurnId`. The handshake advertises the routes as
`StationCapabilityFlags.coordinatorSession`, withdrawn on a hosted Station.

`CoordinatorForegroundTurnContext.clientObservation` carries a
`CoordinatorClientObservation` of the sending client's UI. It is capped at
16 KiB of serialized UTF-8 JSON and is optional on foreground input and
`TurnStartedEvent`. The reported identifiers are context for the model, and
access follows the request's independently resolved permissions.

`@kontourai/station-contracts/chat-attachment` also owns
`QueuedChatAttachmentDescriptor` (kind, name, MIME type, size), the form a
queued follow-up's files take on `ConversationInboxEntry.attachments`, and
`QUEUED_ATTACHMENT_UNAVAILABLE_CODE` (`attachment_unavailable`), an inbox
entry's refusal when a held file is no longer stored. A host that holds files
with busy follow-ups advertises `StationCapabilityFlags.followUpAttachments`,
withdrawn on a hosted Station.

`@kontourai/station-contracts/station-control-refusal` owns the refusal view
a transcript shows for a station-control tool (`StationControlRefusalView`:
code, sentence, out-of-scope reason), `parseStationControlRefusal`, which
reads it only from a station-control tool's whole result, and
`stationControlToolName`. A history window carries it whole on
`ToolCompletedEvent.stationControlRefusal`, read before the window cut the
output to an excerpt; a sentence over its bound is not carried.

`@kontourai/station-contracts/station-tool-phrases` words Station's own tool
calls (#3418). `stationToolOf` recognises a Station tool by name (or a bare name
plus `server`); `stationToolPhrase` returns its past, progressive or bare phrase
from the call's arguments. Transcript rows, the live progress line and the
Session digest's `label` all read it. A server test fails when a registered
tool has no phrase.

`@kontourai/station-contracts/engine-tool-phrases` words every other tool call
the same way on every engine. `engineToolPhrase` covers engine built-ins that
name no file, command or query (Claude's `TodoWrite`, Codex's `update_plan` and
OpenCode's `todowrite` all read "Updated the plan · 3 of 6 done"; also web
fetch and search, skills, tool loading, questions, subagents and background
commands; OpenCode's code-mode `execute` reads "Ran a script" only when it
carries `code`, so it is never counted as a shell command). It claims only a
bare name with no `server`. `externalToolOf` reads
another MCP server's tool from any engine's spelling (`mcp__server__tool`,
`server/tool`, or a bare name plus `server`), never a Station tool;
`externalServerLabel` names the server ("GitHub", "Linear") and
`externalToolPhrase` turns the tool's leading verb into the phase's form
("Created pull request · Fix labels"). `toolNamePhrase` serves status lines
that carry only a name. Phrases read only the call's own arguments, in their
`displayText` form, and show a URL's host, never its path or query. Transcript
rows, batch summaries (`ENGINE_ACTIVITY_SUMMARY`), the live progress line,
the chat status pill and the Session digest's `label` read it. Claude Code's own
display names for a claude.ai connector's call (`tool_use_meta`) ride
`ToolStartedEvent` as optional `toolTitle` and `toolServerTitle`: bounded,
display-only engine text. The row's server tag prefers `toolServerTitle`, and a
tool whose name has no known verb reads "Used <toolTitle>". Claude Code's
ToolSearch calls take no transcript row or summary place unless they failed or
wait on a person.

`@kontourai/station-contracts/claude-artifact` owns `ClaudeArtifactLink`
(the claude.ai page a Claude Code `Artifact` publish produced, and its
title), `parseClaudeArtifactPublish`, which reads it only from a publish's
structured tool output (`url` and `path` at the top level), and
`claudeArtifactLinkView`, which checks a stored link again before a reader
renders it. `claudeArtifactUrl` admits only an `https://claude.ai` URL with
no credentials or port; a URL over its bound is refused, and a title over
its bound is dropped. The Claude adapter carries the link on
`ToolCompletedEvent.claudeArtifact`.

`ORCHESTRATION_STREAM_ACTIVITY_EVENT` names an idless SSE frame carrying the
current conversation activity after a burst of coalesced runtime events. It
updates liveness without advancing the event replay cursor.

`ChildWorkSessionView` may include bounded `settled` items with a reported
running set. A missing `children` view still means the server made no
child-work report for that row; clients retain their existing state.

Claude's early resumed-child replies require an observed matching `SendMessage`
recipient before they can seed the resumed run. Replay suppression retains the
latest 64 SDK-frame, tool-call and resume-call identities per category; identities
evicted from that bounded history are no longer recognized as replays.

## Engine-neutral failures

`connection-recovery` classifies runtime evidence for the health monitor,
recovery policy and chat. A provider limit or quota can be reported without
an HTTP status. A tool sign-in never marks the engine login expired.
`AgentConnectionView` and `EnrichedAgentProjection` may carry
`routeFailures` for the connection's provider-qualified models. Each entry
contains only `model` and `reason` (`limit` or `authentication`). The list
is advisory and ordered oldest first. Its absence is no evidence of health.
Older readers can ignore it.


`@kontourai/station-contracts/provider-failure` owns the closed
`ProviderFailureKind`, `PROVIDER_FAILURE_RETRYABLE` and diagnostic-code mapping.
Server `runtime.error` constructors explicitly satisfy `ProviderRuntimeErrorEvent`
or its emitter-body type. Both require `kind`, computed `retryable` and `failurePhase`. Stored events and
third-party plugins can predate these additive fields; missing means unknown.
`SendTurnRefusedError` and pre-effect server refusals require an explicit kind, and `SessionStartRefusedError`
requires a mapped code. Their inherited getters compute eligibility from the
same constants; subclasses cannot omit the required constructor input.

`@kontourai/station-contracts/model-provider-ambiguous` owns the
`model_provider_ambiguous` diagnosis and the local relay's closed pre-effect
allowlist. The diagnosis maps to non-retryable `model_unavailable`. A
diagnosis without an acknowledged refusal does not settle turn delivery.

`failurePhase: refused` promises no provider-visible effect. `failed` means
work may already have run and spent resources. `indeterminate` means invocation
may have happened and its outcome is unknown. A new send blocked by custody of a
previous process is instead a refused `conflict`: that new send did not run.
`retryable` describes whether
the same input is eligible for a later caller-requested attempt; it never
instructs clients to replay a failed or indeterminate action automatically.
`retryAfter`, when known, is an ISO timestamp. Account quota failures carry
`quota_exhausted` and a reported reset time when available; eligibility remains
false until that condition changes. Generic failures stay `provider_error`
unless structured engine evidence supports a narrower kind.

`sessionFailureClassification` reads the known `kind` and optional ISO
`retryAfter` with a time zone from a terminal `runtime.error`. It omits
unrecognized kinds and ignores invalid or local retry times. When that event
supplies the failure reason, `OrchestrationSessionSummary.terminalFailure`
and `SessionFailedAttentionItem.failure` carry this
`SessionFailureClassification`. A process exit or another source of
`blockedReason` supplies no classification.

Two startup diagnostics carry fixed, sanitized guidance rather than raw engine
output. `sandbox_unavailable` maps an explicit Codex bubblewrap user-namespace
permission denial to `permission_denied`. `provider_model_unavailable` maps
Claude's explicit HTTP 400 unknown-provider-model response to
`model_unavailable`; it does not infer quota exhaustion. Neither is retryable
without correcting the prerequisite. These diagnostics can arrive before a
session-start receipt, so a failed launch need not produce a normal task handle.

The fixed retryable kinds are `busy` (wait for the competing operation),
`rate_limited` (respect the reported delay), `timeout`, `engine_crashed` and
`unavailable` (session startup failed; a manual attempt may start it again).
All other kinds are non-retryable: `auth`, `quota_exhausted`,
`model_unavailable`, `provider_error`, `cancelled`, `input_unsupported`,
`session_gone`, `permission_denied`, `conflict`, `indeterminate` and `warning`.

The existing `retriable` event field retains its separate meaning. In
particular, Codex can report that it will continue the same turn; changing it
would change terminal-event folding. Warning-only diagnostics use `warning`, with `retryable: false`. Approval
expiry, lingering-child reaping and serve fallback describe observations or
partial/background work; they do not fail or replay the completed turn. Generic engine codes
can carry a more specific kind when structured quota details establish it.
No existing diagnostic code is renamed or removed.

`async_event_queue_consumer_conflict` identifies an internal queue-ownership
invariant violation, not a provider or caller error. Its `conflict` kind is
non-retryable.

| Diagnostic code | Kind | Retryable |
| --- | --- | --- |
| `delegation_files_unsupported` | `input_unsupported` | `false` |
| `delegation_files_duplicate_name` | `input_unsupported` | `false` |
| `delegation_files_count` | `input_unsupported` | `false` |
| `delegation_files_size` | `input_unsupported` | `false` |
| `delegation_files_invalid_name` | `input_unsupported` | `false` |
| `delegation_files_invalid_data` | `input_unsupported` | `false` |
| `delegation_files_ref_invalid` | `input_unsupported` | `false` |
| `delegation_files_unavailable` | `unavailable` | `true` |
| `delegation_files_start_refused` | `provider_error` | `false` |
| `delegation_files_turn_refused` | `provider_error` | `false` |
| `delegation_files_outcome_unknown` | `indeterminate` | `false` |
| `delegation_files_cleanup_failed` | `provider_error` | `false` |
| `attachment_unavailable` | `input_unsupported` | `false` |
| `stage_not_found` | `input_unsupported` | `false` |
| `stage_expired` | `input_unsupported` | `false` |
| `stage_forbidden` | `permission_denied` | `false` |
| `stage_grant_invalid` | `permission_denied` | `false` |
| `stage_cancelled` | `cancelled` | `false` |
| `stage_incomplete` | `input_unsupported` | `false` |
| `stage_invalid_upload` | `input_unsupported` | `false` |
| `stage_capacity` | `busy` | `true` |
| `async_event_queue_consumer_conflict` | `conflict` | `false` |
| `foreground_invocation_unavailable` | `conflict` | `false` |
| `delegation_attempt_capacity` | `busy` | `true` |
| `delegation_attempt_indeterminate` | `indeterminate` | `false` |
| `create_request_capacity` | `busy` | `true` |
| `create_request_conflict` | `conflict` | `false` |
| `create_request_indeterminate` | `indeterminate` | `false` |
| `continuation_place_refused` | `input_unsupported` | `false` |
| `tool_not_allowed` | `permission_denied` | `false` |
| `acp-approval-takeover-failed` | `warning` | `false` |
| `acp_approval_governance_refused` | `permission_denied` | `false` |
| `acp_resume_configuration_changed` | `conflict` | `false` |
| `acp-transport-closed` | `unavailable` | `true` |
| `adoption_continuation_in_progress` | `busy` | `true` |
| `agent_configuration_changed` | `conflict` | `false` |
| `agent_start_cancelled` | `cancelled` | `false` |
| `agents_refreshing` | `busy` | `true` |
| `approval-escalation-requires-restart` | `warning` | `false` |
| `approval-full-access-not-granted` | `permission_denied` | `false` |
| `attachment_disk_low` | `conflict` | `false` |
| `attachment_input_unsupported` | `input_unsupported` | `false` |
| `attachment_limit_reached` | `conflict` | `false` |
| `authentication_rate_limited` | `rate_limited` | `true` |
| `client_protocol_invalid` | `input_unsupported` | `false` |
| `client_protocol_unsupported` | `input_unsupported` | `false` |
| `chat_deleted` | `session_gone` | `false` |
| `client_turn_in_flight` | `busy` | `true` |
| `client_turn_input_conflict` | `conflict` | `false` |
| `inbox_key_conflict` | `conflict` | `false` |
| `client_turn_input_unsupported` | `input_unsupported` | `false` |
| `client_turn_settled` | `conflict` | `false` |
| `confined_full_access_unavailable` | `permission_denied` | `false` |
| `confined_network_denied` | `permission_denied` | `false` |
| `confinement_mechanism_unavailable` | `permission_denied` | `false` |
| `confinement_not_observed` | `permission_denied` | `false` |
| `confinement_workspace_incompatible` | `permission_denied` | `false` |
| `continuation_engine_not_ready` | `unavailable` | `true` |
| `continuation_source_active` | `busy` | `true` |
| `continuation_workspace_corrupt_worktree_binding` | `input_unsupported` | `false` |
| `continuation_workspace_different_project` | `input_unsupported` | `false` |
| `continuation_workspace_direct_mismatch` | `input_unsupported` | `false` |
| `continuation_workspace_project_context_missing` | `input_unsupported` | `false` |
| `continuation_workspace_unbound` | `input_unsupported` | `false` |
| `continuation_workspace_worktree_gone` | `input_unsupported` | `false` |
| `continuation_workspace_worktree_moved` | `input_unsupported` | `false` |
| `conversation_checkpoint_missing` | `conflict` | `false` |
| `conversation_continuation_unstarted` | `conflict` | `false` |
| `conversation_fork_caller_unresolved` | `auth` | `false` |
| `conversation_fork_history_too_large` | `input_unsupported` | `false` |
| `conversation_fork_history_unavailable` | `unavailable` | `true` |
| `conversation_fork_idempotency_conflict` | `conflict` | `false` |
| `conversation_fork_invalid_request` | `input_unsupported` | `false` |
| `conversation_fork_source_agent_mismatch` | `conflict` | `false` |
| `conversation_fork_source_not_found` | `session_gone` | `false` |
| `conversation_fork_target_unavailable` | `input_unsupported` | `false` |
| `conversation_fork_turn_incomplete` | `input_unsupported` | `false` |
| `conversation_handoff_awaiting_target` | `conflict` | `false` |
| `conversation_handoff_context_change_pending` | `conflict` | `false` |
| `conversation_handoff_idempotency_conflict` | `conflict` | `false` |
| `conversation_handoff_predecessor_busy` | `busy` | `true` |
| `conversation_handoff_session_changed` | `conflict` | `false` |
| `conversation_import_deleted` | `session_gone` | `false` |
| `conversation_predecessor_engine_live` | `busy` | `true` |
| `conversation_start_unconfirmed` | `conflict` | `false` |
| `conversation-context-unavailable` | `conflict` | `false` |
| `copying_is_on` | `conflict` | `false` |
| `engine-credential-profile-unsupported` | `input_unsupported` | `false` |
| `engine-decision-not-sent` | `warning` | `false` |
| `engine-decision-unacknowledged` | `warning` | `false` |
| `engine-memory-exhausted` | `engine_crashed` | `true` |
| `engine_no_answer` | `unavailable` | `true` |
| `engine_not_ready` | `unavailable` | `true` |
| `engine_proxy_unavailable` | `provider_error` | `false` |
| `engine_owner_only` | `permission_denied` | `false` |
| `access_ended` | `permission_denied` | `false` |
| `owner_answers_first` | `permission_denied` | `false` |
| `chat-owner-unreadable` | `permission_denied` | `false` |
| `engine-session-binding-dead` | `session_gone` | `false` |
| `engine-sign-in-required` | `auth` | `false` |
| `engine-turn-failed` | `provider_error` | `false` |
| `execution_credential_changed` | `conflict` | `false` |
| `execution_engine_changed` | `conflict` | `false` |
| `feature_preview_disabled` | `unavailable` | `true` |
| `foreground_message_indeterminate` | `indeterminate` | `false` |
| `invalid_client_observation` | `input_unsupported` | `false` |
| `managed-policy-capability-disabled` | `permission_denied` | `false` |
| `managed-policy-remote-clients` | `permission_denied` | `false` |
| `managed-policy-updates-refused` | `permission_denied` | `false` |
| `managed-policy-engine-refused` | `permission_denied` | `false` |
| `mcp_sign_in_required` | `auth` | `false` |
| `model_not_advertised` | `model_unavailable` | `false` |
| `model-override-unsupported` | `input_unsupported` | `false` |
| `model_provider_ambiguous` | `model_unavailable` | `false` |
| `muse_turn_slot_releasing` | `busy` | `true` |
| `muse-approval-decide-failed` | `warning` | `false` |
| `muse-approval-expired` | `warning` | `false` |
| `muse-approval-mode-not-applied` | `warning` | `false` |
| `muse-exit-without-terminal` | `engine_crashed` | `true` |
| `muse-held-turn-unfinished` | `warning` | `false` |
| `muse-lingering-child-reaped` | `warning` | `false` |
| `muse-model-retry-scheduled` | `warning` | `false` |
| `muse-model-route-unserved` | `warning` | `false` |
| `muse-sandbox-unavailable` | `warning` | `false` |
| `muse-serve-host-exited` | `engine_crashed` | `true` |
| `muse-serve-schema-unverified-compatible` | `warning` | `false` |
| `muse-serve-stop-unconfirmed` | `warning` | `false` |
| `muse-serve-unavailable` | `warning` | `false` |
| `muse-spawn-failed` | `unavailable` | `true` |
| `muse-terminal-not-completed` | `provider_error` | `false` |
| `muse-turn-idle-timeout` | `timeout` | `true` |
| `muse-turn-timeout` | `timeout` | `true` |
| `opencode_serve_denied_path` | `permission_denied` | `false` |
| `paired_station_required` | `permission_denied` | `false` |
| `peer_conversation_handoff_access_refused` | `permission_denied` | `false` |
| `peer_conversation_handoff_pairing_required` | `permission_denied` | `false` |
| `peer_conversation_handoff_refused` | `conflict` | `false` |
| `person-authored-turn-required` | `permission_denied` | `false` |
| `principal_unresolved` | `auth` | `false` |
| `project_held` | `conflict` | `false` |
| `project_identity_not_prepared` | `input_unsupported` | `false` |
| `project_memory_full` | `conflict` | `false` |
| `project_room_disk_low` | `conflict` | `false` |
| `project_room_files_unavailable` | `unavailable` | `true` |
| `project_room_forbidden` | `permission_denied` | `false` |
| `project_room_project_not_found` | `input_unsupported` | `false` |
| `project_setup_unfinished` | `conflict` | `false` |
| `managed-policy-approval-ceiling` | `permission_denied` | `false` |
| `managed_setting_locked` | `permission_denied` | `false` |
| `provider_session_start_failed` | `unavailable` | `true` |
| `provider_session_starting` | `busy` | `true` |
| `provider_turn_in_progress` | `busy` | `true` |
| `provider-plan-quota-exhausted` | `quota_exhausted` | `false` |
| `resource_engine_start_capacity` | `busy` | `true` |
| `resource_engine_start_cancelled` | `cancelled` | `false` |
| `session_configuration_replaced` | `busy` | `true` |
| `session_ended` | `session_gone` | `false` |
| `session_recovery_failed` | `unavailable` | `true` |
| `session_start_in_flight` | `busy` | `true` |
| `worktree_unavailable` | `permission_denied` | `false` |
| `parallel_writer_refused` | `permission_denied` | `false` |
| `SESSION_START_INDETERMINATE` | `indeterminate` | `false` |
| `session-reattach-conflict` | `conflict` | `false` |
| `transcript-line-skipped` | `warning` | `false` |
| `turn_start_busy` | `busy` | `true` |
| `turn_start_held` | `busy` | `true` |
| `turn_start_held_until_restart` | `conflict` | `false` |
| `workload-command-oom-killed` | `warning` | `false` |
| `workload-memory-pressure` | `warning` | `false` |
| `workload-memory-pressure-cleared` | `warning` | `false` |
| `sandbox_unavailable` | `permission_denied` | `false` |
| `provider_model_unavailable` | `model_unavailable` | `false` |
| `recipient_source_private_address` | `permission_denied` | `false` |
| `step_engine_unsupported` | `input_unsupported` | `false` |

The [source inventory guard](../../scripts/__tests__/provider-failure-inventory.test.ts)
recursively discovers string `*_CODE` declarations and string-literal `code` class
fields in contracts and server code,
including private constants and newly added files. Known out-of-scope constants
are explicitly allowed by file, name and value: directory/command grants and
Station Control containment are caller authority, Flow unreachable-gate claims
are evidence governance, the ACP `acp.session-rewound`,
`acp.session-rewound-late`, `acp.agent-projection-unapplied` and
`acp.session-started-fresh` runtime warnings mark a session that kept
running, `parallel_writer_workspace` records a workspace decision on an
affected Session, and person/native-title control codes do not represent
turn execution or session startup. The knowledge index's
`no_embedding_provider` code refuses a request when no embedding provider is
configured, so it is a request refusal, not a turn or start failure. So is
`settings_file_changed`, which refuses a settings save when the file was edited
meanwhile. Class-field exclusions separately name application
configuration, storage, policy, and non-provider lifecycle failures. The guard refuses
a new unclassified constant or class-field code. Object-literal API/validation codes
are outside this inventory; strict `runtime.error` construction is checked separately.
It also compares the table above with the mapping: every code has one row, with its
kind and retryable value.
Existing server import paths forward the relocated contract constants.

The inventory also reads the delegation-file refusal union in `attachment-staging.ts`
and the staging service's constructor code union independently of the mapping.
Their codes surface through delegation HTTP refusals. Invalid, missing, expired,
incomplete or already consumed file references require valid prepared inputs;
`stage_capacity` is staging-store contention, while forbidden references or grants
are permission failures. Workspace file-write unavailability can permit a manual
retry after the host recovers. The delegation start/turn refusal wrappers no longer
carry the underlying engine reason, so they conservatively use `provider_error`.
Cleanup failures also require inspection before another attempt. Unknown delegation
outcomes remain `indeterminate`; none of these kinds authorizes automatic replay.


The same guard requires every literal server `runtime.error` constructor to
satisfy a strict writer type. Its two named reader exceptions reconstruct old
observations (`monitoredRuntimeEventFrom`) or pass a small input to a terminal
predicate (`isDelegationTerminalEvent`); neither publishes a new event. The
recovery coordinator's error matches are parameter types for observed events,
not emitters. A compiler-backed test proves that the real writer type rejects
missing metadata while the legacy reader accepts it.

The [pinned wire test](../../packages/contracts/src/__tests__/provider-failure.test.ts)
states every code's expected kind and retryable value as independent literals;
changing an existing mapping to another valid kind fails. The
[projection route tests](../../src-server/routes/orchestration/__tests__/provider-failure-projection.routes.test.ts)
reach handoff, continuation and receipted-command failures, including invocation
uncertainty. The [delivery test](../../src-server/routes/orchestration/__tests__/turn-delivery.routes.test.ts)
reaches ordinary foreground refusal and same-key resend. These use fakes, not
live model calls.

Station's model-provider SSE writer recognizes `insufficient_quota` only in a
bounded structured body from a qualified upstream HTTP 429. It forwards a fixed
kind, never that body or its text. The Station-agent relay distinguishes
`quota_exhausted` from ordinary `rate_limited` and preserves the same safe text
in live events and saved failure markers. The
[relay tests](../../src-server/providers/__tests__/station-agent-adapter.test.ts)
exercise both cases through the production SSE writer.

Queue retention reads computed eligibility for its existing five provider
refusal codes, with an explicit fallback when older or hand-built errors have no
kind. The code membership bounds this migration to the behavior proved equivalent;
a coarse kind does not expand queue policy. A `muse-spawn-failed` response keeps
its old drop policy even if it carries an `unavailable` kind. The
[queue tests](../../src-ui/src/hooks/orchestration/__tests__/queueDrain.test.ts)
pin both behaviors. Code-specific automatic redrain, composer transitions,
corrective copy, workspace/adoption authority and reset/opt-in recovery policy
remain separate decisions. Broader retention for newly classified codes is deferred.

## Product telemetry observations

`@kontourai/station-contracts/product-telemetry` declares the content-free Full event
inventory and version1 batch, observation and build shapes.
`DETAILED_EVENT_WORDS` holds the sentence a person reads for each event before
choosing Detailed; an event without one is not sent.
`TelemetryPublisherStatus` includes the effective tier and reason alongside the
optional saved `userChoice`; a DNT override does not replace that saved choice. Stable event IDs,
producer occurrence/admission time, inventory revision and allowlisted build
provenance support reliability comparisons; they do not identify people or
replace canonical personal usage receipts. Runtime validation and disclosure
fingerprinting belong to the [shared helper](shared.md#product-telemetry).
Legacy payloads have no v1 guarantees and the strict parser rejects them.
The same module owns per-publisher tiers, the identifier-free `station_daily`
field catalog, fixed feedback reasons and bounded outbox records. Lite bodies
use the daily catalog; Full uses the version1 observation envelope.
The installation preview uses a separate `station-installation/v1` contract.
`validInstallationReport` checks the closed shape and seven eligible UTC days.
`installationManagement` on the Kontour publisher advertises availability,
active sharing or a paused enrollment. Older hosts omit it.
See [Usage telemetry](usage-telemetry.md) for consent, retry and privacy limits.

## Allowance observations and recovery ordering

Codex's nullable `primary` and `secondary` groups represent unavailable windows,
not malformed data or zero usage. Nullable duration, reset and credit-balance
metadata remains unknown; an explicitly unavailable reset cannot supply a
qualified expiry deadline. Non-null malformed groups still refuse projection.

`connection-quota` retains raw provider reset values and adds optional
`resetDeadlineAt` only when an adapter can normalize a declared wire unit.
`subscriptionEnd` carries its own observation time and explicit renewal state;
missing lifecycle data is not inferred from a provider plan string. Sparse
updates preserve prior lifecycle observations without refreshing their timestamp.
An `unavailable` result with reason `not-reported` means the provider answered
the read and reported no observation (Muse's `usage/read` before its host has
seen one); it is not an error and never a window at 0%.

`connection-recovery` owns optional `allowancePreference` (window ID and minimum
remaining percentage). It ranks existing eligible recovery accounts, grants no
new enrollment or execution authority, and preserves ordinary ordering when
expiry facts are unknown. See [account recovery ordering](../guides/connections.md#prefer-allowance-that-expires-sooner-during-account-recovery).

## Import examples

The [package export map](../../packages/contracts/package.json) is the available
subpath inventory. It selects TypeScript source. A contract declaration or parser
does not establish implementation, deployment, access, or a completed live journey.

```ts
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { UsageInsights, InsightsScanCoverage } from '@kontourai/station-contracts/insights';
import type { LearningReviewProjectionOutcome } from '@kontourai/station-contracts/learning-review';
import type { PluginManifest } from '@kontourai/station-contracts/plugin';
import type { SessionMetadata } from '@kontourai/station-contracts/runtime';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import type { UnifiedSearchResult } from '@kontourai/station-contracts/unified-search';
```

`insights` owns the monitoring rollup and optional retained-scan coverage.
Complete scan integrity does not establish lifetime retention or producer
delivery. Older servers omit coverage; new consumers treat that omission as
unknown integrity. Failure classifications carry no file paths or foreign-user
counts. The [Insights route](../../src-server/routes/operations/insights.ts)
produces coverage; the SDK and existing dashboard consume it.

`learning-review` is a read-only projection contract. Its available form links
owner-issued source, candidate, evaluation, decision, activation, effect, and
retirement records. Its unavailable forms contain no protected owner identity.
An approved or rejected `LearningReviewDecision` can carry an optional
`rationale` on the selected operator review. Absence leaves the reason unknown.
Station does not turn feedback, an accepted request, or transport success into
a promotion verdict. An empty effect-observation set means not observed, never
successful.

## Account preferences

`@kontourai/station-contracts/account-preferences` declares portable preference
keys, the partial account document and field-patch/reset semantics. The scope is
one verified person within one Station and trusted tenant boundary. Account
preferences contain no credentials, Device grants or Project/Station policy.
Interactive approval defaults are per engine; their presence does not authorize
execution. Device-only keys are refused by the personal preferences route.

## Native relay and account composition

The [native relay link contract](../../packages/contracts/src/native-relay-link.ts)
distinguishes public first contact from an invitation already bound to the
installation's proof key. Its receiving `NativeRelayLinkDelivery` omits the
invitation secret and exposes only routing metadata and a pending handle.
The [publication codec](../../packages/shared/src/native-relay-link.ts), published
as `@kontourai/station-shared/native-relay-link`, and
[native intake](../../src-desktop/src/native_relay_link_intake.rs) own parsing
and lifetime checks; declarations neither create a proof key nor approve a
surface. Origin hints are not Station identity. The existing operator surface
approval and independent signing-key comparison remain mandatory before the
separate native grant and account/Device/Project flows.

The [native enrollment contract](../../packages/contracts/src/native-relay-enrollment.ts)
separates installation routing proof, recipient/Device/account keys, operator
approval and signed activation. A prepared fixed request names its peer and
retained request handle; an active host result names an owned transition and
configured profile revision. Resume metadata is only a hint until the host
checks the exact owned transition. The [mounted owners](../design/native-relay-enrollment.md)
implement that validation; importing a declaration does not enable ingress.

The [application-session contract](../../packages/contracts/src/application-session.ts)
has a distinct native target without browser Origin and a fixed native revoke
leaf. Its revocation result confirms remote provider revocation only after the
real owner validates it. [ProjectInvitationAcceptance](../../packages/contracts/src/project-membership.ts)
returns exact Project scope and `grantsDeviceAccess: false`; membership is not
inferred from transport success. The provider's optional
[pending enrollment registration hook](../../packages/contracts/src/deployment-authentication.ts)
is server-private, invitation-gated and returns a still-pending real person.
Unsupported providers fail closed; it neither invents a principal nor changes
browser cookie flows.

The server provider may implement `isVerifiedSessionCurrent(session)`, a synchronous
live witness for a previously verified session. It must re-read session existence, exact
subject and timestamps, expiry and account policy, and reject pending enrollment. It
does not authenticate a caller-supplied session ID and is not part of the public
descriptor. The local-account provider implements it; adapters without it fail closed at
synchronous authority seams. `captureCurrentSession` pins the verified identity and
transport. An admitted application/native proof additionally needs the application-session
owner's current exact stored grant, Device and alias or trusted native target. Provider
currentness uses the original provider session, before projected continuation expiry
clipping. Revocation of either grant or provider session refuses the witness; absent
provider currentness or trusted native facts also refuse. These server-private witnesses
do not consume another request proof or grant Project membership.

The [relay-management contract](../../packages/contracts/src/relay-management.ts)
exports `RelayInvitationLifetime`, `RelaySetupApproval`, `RelayPendingDevice`
and `RelayManagementView`. The view contains public route/signing-confirmation
facts, channel-specific setup links, exact approved surfaces and pending
account-bound Device candidates; it contains no connector issuer credential.
Active setup links and surfaces use Stable/Nightly (plus development surfaces).
The optional `retiredRecords` counts are SDK-derived read metadata for excluded
legacy Beta records, never actionable Device or approval authority.
`RelayManagementWireView` retains the old public Beta route-intent link only for
old SDK readers; it carries no enrollment grant.
`approvedBy` preserves actual human actor attribution. `relay:manage`, declared
in [environment security](../../packages/contracts/src/environment-security.ts),
is an explicitly operator-promoted Device scope excluded from presets/defaults.
It admits closed management leaves and does not replace Project roles or grant
Agent, terminal, or Task publication authority. Native account-managed POSTs
use their dedicated host operation, not the generic read signer. For relay
management, account-bound Devices reach only exact leaves through current native proof
and account binding/session, with separate `relay:manage` for management.
Credential-only account-bound Devices remain gated; capabilities return neutral
false without management authority. Contract availability is not a released
native journey receipt.

## Scheduler deferral events

The authenticated `/scheduler/events` stream exposes `job.deferred` as a
public scheduler wire event. Consumers should branch on these fields:

| Field | Meaning |
|---|---|
| `event` | Always `job.deferred`. |
| `job` | Scheduler job name. |
| `provider` | Scheduler provider ID. |
| `id` | Attempt observation ID when available. |
| `reason` | `scheduler_concurrency_limit`. |
| `disposition` | `waiting` while a durable retry remains live, or `released` when a first automatic occurrence is terminal without invocation. |

Older events may omit `disposition`; consumers must treat an omitted or unknown
value as terminal rather than keeping a job running indefinitely. `admitted`,
`stopped`, and `indeterminate` are metric lifecycle dispositions, not
`job.deferred` wire values. See [Monitoring](../guides/monitoring.md) for the
complete metric vocabulary and parked-depth formula.

**Compatibility with older scheduler events.** Station previously emitted `job.deferred` — and
`job.refused` for a manual run — with `reason: 'resource_posture'` plus
`posture` and `busy_percent`, when host CPU load gated scheduled work. Host
load no longer gates any work, so those events are gone: a consumer branching
on `reason === 'resource_posture'`, or subscribing to `job.refused`, will stop
receiving them. `scheduler_concurrency_limit` is the only deferral reason the
built-in scheduler now emits.

## Delegation turn supervision (#2269)

A delegated task's current turn can carry two distinct bounds. Both are PER
TURN — a follow-up turn gets its own budget; nothing here promises an
aggregate limit across a whole task or conversation. Station does not end a
live turn on a schedule it chose itself: each bound exists only when a
server-owned caller declares it, and no production caller does today
([runtime composition](../../src-server/runtime/bootstrap/station-runtime.ts)
builds the Muse adapter with neither `turnIdleTimeoutMs`
nor `turnTimeoutMs`), so production Muse turns carry no Station-imposed
bound. A turn that goes silent is surfaced instead: the stall watchdog's
`progressSilence` (below) shows "<engine> has been quiet for 4m" and the stall notice with a
Stop button, and the user decides. The watchdog's window is not armed while a
tool call is open (`tool.started` without its `tool.completed`); the last
call's completion re-arms it, so a long silent tool run is shown as the running
tool, not as silence. On the exec fallback, Stop signals the
child's process group and settles the turn `turn.aborted`; the serve transport
uses its interrupt protocol, described below. The following idle/total timer
details describe the [exec adapter](../../src-server/providers/adapters/muse-adapter.ts).

| Bound | Owner | Semantics | Muse default |
|---|---|---|---|
| Idle (declared) | A server-owned caller that declares `turnIdleTimeoutMs` (none in production today) | A full window with no verified protocol activity — non-empty streamed text, a newly started tool, a tool's task finishing or being cancelled, or a newly identified tool result — ends the turn (`muse-turn-idle-timeout`). It is not armed while a tool is in flight (a `tool.started` whose Muse task has not yet reached `completed`, `failed`, or `cancelled`), nor while background work the turn launched is pending (#2300, below); the task finishing, or the tool's result, re-arms it. A call whose task finished stays open for its result; if none arrives by turn end it is closed with Muse's reported phase (`success` or `error`, with a sentence saying no result was sent), and only a call still running is closed as `unresolved`. In-flight tracking is per call id, so two tasks sharing one `call_id` share it: the first finishing re-arms idle even if the second still runs (disclosed, not handled). Malformed lines, unknown frames, heartbeats, stderr noise, and duplicate completion receipts never reschedule it. Duplicate detection itself is bounded (oldest-first past a per-turn cap): a replay past that retention reads as new activity. | None (was 30 min until #2269) |
| Total (declared budget) | A server-owned caller that declares `turnTimeoutMs` (none in production today) | Wall-clock ceiling from turn start, armed only when declared; activity never moves it. Expiry is `muse-turn-timeout` (unchanged string), attributed to that declared budget. | None |

A declared bound outside (0, 24 h] applies no bound and is logged once — a
substitute bound nobody declared would be the failure this policy removes.
No request, child, or user metadata can choose or extend either bound. Muse
1.3 reports tool starts (#2308), so a long tool call is known work rather
than silence; a deadline's error message never carries Muse's routine
stderr, and the UI names the deadline instead of suggesting a retry.

Background work (#2300). Muse's `workflow` tool returns
`{"status":"launched","taskId":…}` at once and runs the workflow in the
background; `muse exec` then reaches `run_terminal` but keeps running until
the task settles, and delivers the result in an automatic follow-up run
(`command_accepted` from `muse-runtime-background-terminal`) before it exits.
A completed `run_terminal` while the turn is still owed such a report — a
task pending, or settled but not yet reported by a follow-up run — therefore
holds the turn open: the task is a tool row
(`toolCallId: muse-task:<taskId>`, named `<tool>_background`, settled by the
task's final `task_lifecycle` phase), the follow-up run's text and tools are
published on the same turn, and `turn.completed` fires once, at the last
run's terminal, with the composed text. No second `turn.started` is minted.
That Muse also follows up a task which settles before the run that launched
it ends is unverified (the one live capture settles it afterwards). So only
when every task the turn is held for settled before it was first held, no
follow-up run was accepted, and Muse then exits cleanly (code 0, no signal)
does the turn close as it did before #2300 (`stop`, no warning); every other
exit while held gets the warning below.

Neither the idle bound nor any other Station-chosen bound applies while a
task is pending or the turn is held, whatever the turn's declared
`idleLimitMs` says: a held turn runs until Muse finishes it or someone
presses Stop (which signals the process group and closes pending rows
`cancelled`). A held turn with no user to press Stop — a delegated or
Station-initiated turn — therefore runs until Muse finishes it. A total
budget a server-owned caller declares still applies; none does in
production. A held turn that ends any other way (a follow-up terminal that
did not complete, the child exiting first, a declared budget) closes
pending rows `unresolved`, publishes a `runtime.warning`
(`muse-held-turn-unfinished`, carrying Muse's terminal and reason, or the
exit code or signal) and closes the turn with `turn.completed`
(`finishReason` from the terminal, or `other`), never `runtime.error`. That
warning is persisted in the event log and shown in the session diagnostics
log and as a toast; the transcript does not render it.

A turn that launched nothing still settles at its first `run_terminal`, and
a child that lingers after it is still reaped one window after the settle:
the declared idle window, or 30 minutes when none is declared. That reap
bounds a process that outlived its turn, not a live turn. If the
turn ended with background rows closed `unresolved` and the child is later
reaped, the reap is announced as a `runtime.warning`
(`muse-lingering-child-reaped`) rather than done silently. A send that
arrives while the previous turn has ended but its process is still exiting
waits up to 5 seconds for it; past that it is refused with the retryable
code `muse_turn_slot_releasing`, which the client's queue keeps for retry.
If Station already tried to stop that process and could not confirm it
stopped, the send is refused definitively instead (no code): the slot frees
only when that process exits on its own or the lingering-child reap, one
window later, confirms stopping it, after which the message can be sent
again. With no declared idle bound that window is measured from the settle,
so a Stop Station could not confirm is retried 30 minutes after the Stop,
not 30 minutes after the turn's last activity. A send that races a turn that is still running is refused
definitively too (#2415): the adapter refuses it before any effect, so the
dispatch is `rejected` rather than recorded as a possibly-started turn.

A turn the engine opens on its own (#2324), for example Claude answering after
background work finishes, is published as a turn whose `turn.started` and
terminal carry `metadata.trigger: 'provider'`; `isProviderTriggeredTurn` in
`runtime-events` is the one derivation consumers read. It has no prompt, moves
the session lifecycle like any turn (reasons `provider_turn_started` /
`provider_turn_completed`). Its completion joins the thread's completion
episode: the episode's one alert reads "Your agent replied" when every turn in
it was the engine's own, and "Your agent finished" when it follows a user turn
whose finish was still held
([finished alerts](../design/notification-delivery.md#finished-alerts-one-per-completion-episode)).
The delivery router decides its interruptions by focus. A send while it runs is refused with the retryable code
`provider_turn_in_progress`, and the client queues the message until it ends,
unless the send asked Station to hold it (`whenBusy: 'queue'`, below).
A send to an ACP session that is still starting (for a restored session,
reattaching to the engine's stored session) waits for the start, up to 15
seconds, through the optional adapter method `whenSessionReady`. Orchestration
awaits it before taking the thread's turn-start claim, so Stop and End are not
held behind a slow start. The send's cancellation signal ends the wait; that
signal comes only from an explicit Stop or cancel or a server deadline, never
from the client's connection, so a client may close once Station has the
message. If the session is stopped before it is ready, the send is refused
definitively and the client offers the text back. If the start fails, the
send is refused with `provider_session_start_failed`, and the client keeps the
message queued with the reason and Retry without re-sending it on its own. If
it is still starting after the wait, the send is refused with the retryable
code `provider_session_starting`, and the client queues the message and
re-sends it. A retry of the same submitted input whose idempotency key an earlier attempt still holds
waits for that attempt's turn (up to five minutes). If none arrives, or the
attempt released the key without sending, the retry is refused with the
retryable code `client_turn_in_flight`. Its earlier turn may still deliver.
A foreground sender receiving this Station-marked 409 preserves the key and
uses delivery inspection before another send. A retry whose earlier attempt may already have reached the
engine and will never resolve is refused with the non-retryable
`foreground_message_indeterminate` instead, and nothing is sent again. That
happens at once when the attempt's owner died after it began invoking. When
the attempt's engine call failed after it began, it happens only in the
Station process that made the attempt: at once for a new retry, and at the
next poll of the wait for a retry already waiting. Another Station process
sharing the store cannot see that the attempt gave up, so there the retry is
treated as for a held key. When the client's
automatic re-sends run out, the message stays queued with a reason and Retry.
A send with a new key to a Session whose earlier turn start blocks it is
refused, and nothing is sent (codes in `@kontourai/station-contracts/orchestration`;
the failure-kind table above gives each one's kind: `busy` and retryable, except
`turn_start_held_until_restart`, which is `conflict`). `turn_start_held`: an
earlier start by this Station process may have reached the engine; the next
send settles it once the Session's engine is observed to have ended.
`turn_start_held_until_restart`: the same, on an engine that does not report
its process ending, so it stays held until that turn reports its end; to
send now, restart Station. `turn_start_busy`: another start on the Session (another
request or Station process, or the engine's own start) has not finished.
`conversation_predecessor_engine_live` (`CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE`):
a continuation was refused because the conversation's current Session failed
while its engine process still runs, and a successor would resume the same
native conversation beside it; it clears once that process has stopped.
A follow-up sent with `whenBusy: 'queue'` is held by Station instead, in the
conversation's durable inbox (#3568): `POST /chat` answers `202` with a
`ConversationInboxQueuedReceipt`, its `ConversationInboxEntry` says where the
message stands, and the delivery lookup answers `queued` while it waits. See
the [Session API](session-api.md#let-station-hold-a-follow-up).
A Claude send's own `turn.started` is published when the engine starts
running it, so a send queued behind such a turn starts after it ends. That
ordering relies on the CLI's per-message lifecycle frames (`msg_lifecycle_v1`,
reported by claude 2.1.281). A CLI without them runs a send as soon as nothing
else is running. If the engine's own reply began before that send reached it,
the reply can then be attributed to the send: this residual is known and not
closed.

While such a send waits behind the engine's own turn, a Stop from the UI or
the API stops the open turn — the engine's — and the engine then runs the
queued send; a plain interrupt leaves queued sends queued. A queued send is
itself withdrawn (it gets `turn.aborted` and never a start) only when a Stop
names its own id, which happens when Station cleans up a send whose caller
aborted after it was accepted, or interrupts a recovered turn. A queued send
still waiting when the engine ends is recorded with its message and then
aborted (`engine-ended-before-start`).

An ACP send whose attachments the engine cannot take (images when its
`initialize` handshake did not advertise `promptCapabilities.image`, or any
non-image file) is refused before any engine effect with
`ATTACHMENT_INPUT_UNSUPPORTED_CODE` (`attachment_input_unsupported`, from
`provider`). Unlike the retryable codes above it is not retryable: the same send is
refused again. An ACP session whose requested model the engine's own fresh
`session/new` options did not offer (`ACP model value unsupported`, or no model
option at all) is refused by the adapter with `SessionStartRefusedError`,
carrying `MODEL_NOT_ADVERTISED_CODE` (`model_not_advertised`, from `provider`).
An engine that answers `session/new` (or `session/load`) with ACP's
`auth_required` error (code `-32000` with a message beginning "Authentication
required", as the ACP SDK builds it) is refused the same way, carrying
`ENGINE_SIGN_IN_REQUIRED_CODE` (`engine-sign-in-required`, kind `auth`, from
`provider`); the same error on a prompt is that turn's `runtime.error` with the
same code, and chat renders both as a prompt to sign in to the engine. Claude
Code (`authentication_failed`, but not a 403) and Codex (`unauthorized`) end a
turn with it when they can no longer use a login, whatever their status says.
Until a message is answered or the person signs in, the engine's connection
carries `config.signInRefused`, and its account and Agents carry
`signInExpired`. The Agent stays available: `connectionMayTryAgain` (from
`tool`) is true when that refusal is all there is against a connection, and
nothing that sends a message may stop at it.
A start that asks for a credential profile other than `default` on a
connection whose engine sign-in Station owns is refused before launch with
`ENGINE_CREDENTIAL_PROFILE_UNSUPPORTED_CODE`
(`engine-credential-profile-unsupported`, kind `input_unsupported`, from
`provider`): sign-in, status, the probe and sessions all use the default
profile.
A Codex turn whose engine process was killed for exhausting its workload
memory budget ends with a `runtime.error` carrying
`ENGINE_MEMORY_EXHAUSTED_CODE` (`engine-memory-exhausted`, from `provider`)
and `details.workload` (`result`, `memoryPeakBytes`, `memoryMaxBytes`,
`oomKills`, `unreportedOomKills` when observed); the evidence is the scope's
kernel `oom_kill` count (`childWorkloadMemoryExhausted` in
`@kontourai/station-shared/child-workload`), not a signal alone. Only the Codex
adapter publishes it today. The conversation is continued automatically
(capped) with a Station recovery note; past the cap chat offers Continue rather
than Send again, to a caller the conversation's open read lets send. That
answer (`callerAccess.continue`) is computed for
`POST /api/orchestration/chat/:conversationId/continue`; Continue posts
`POST /api/orchestration/conversations/:id/memory-continuation`, and the chat
pane relies on both being in the same `orchestration:operate` tier.
`isEngineMemoryExhaustedFailure` (`provider`) also recognises
a failure stored before that code existed (`codex-turn-orphaned` with the old
"Codex was killed because memory was exhausted." sentence), so chat shows it
in current copy and a person's Continue applies to it. That continuation's turn carries a send key starting
`MEMORY_CONTINUATION_CLIENT_TURN_PREFIX` and an internal origin;
`isStationMemoryContinuationTurn` (`provider`) recognises it and
`memoryContinuationKeyKind` tells Station's automatic key from a person's
Continue (`-p` suffix); the prefix is reserved for Station's own origin. A kill of a
process inside a still-running Codex scope is a `runtime.warning` with
`WORKLOAD_COMMAND_OOM_KILLED_CODE` (`workload-command-oom-killed`).
That type is how an adapter tells the start boundary that its start is settled:
the boundary is released and the receipt is `rejected`, where every other
adapter failure at start stays an indeterminate start that fences the thread. An
adapter throws it only once the engine has answered with a refusal and what it
spawned is torn down (an unconfirmed teardown is an `AggregateError`, an
uncertain start whose end is not announced), and it owes the service the cause and
the end of the session it had announced: a `runtime.error` carrying the code,
then a `session.exited` (`start-refused`, no exit code), because
`session.started` went out before `session/new` answered and the service binds
the thread to the adapter on it. For a fresh start the session's lifecycle then
reads `failed` with the engine's own words, also after a reload, and its binding
is ended, so a resend in the same conversation, whatever it names (another
model, the same one, or no override), continues in a successor session through
the continuation seam. The exit is consumed in order on the adapter's event
queue like any other, so a resend that lands before it has been projected sees
the session still open and fails at the send; the next send resolves a
successor. A Stop that lands during `session/new` ends the session's events as
`stopped` rather than as the refusal (the caller still receives the typed
refusal). A
raw start on the refused session id itself is refused (a different model is a
`session-reattach-conflict`). A model the engine was asked to apply and
answered differently (`ACP model application unverified`) stays an uncertain
start. The nested start claim of a task dispatch and delegation keep their own
conservative uncertainty handling. A refusal raised from a lazy engine start
inside a send (a restored session with no resume cursor but a model) is a
`failed` receipt without the code, and ends with the row `closed`. An ACP steer delivered by the cancel + re-prompt fallback, for
an engine without a native steer method, cancels the running prompt and any
tool it was running. Its steer `turn.started` carries
`steerInterruptedRun: true` so a client can say why that step shows as
cancelled.

Muse through `muse serve` (#2452). The Station runtime drives each Muse
session through one `muse serve` (MSP) host, and everything above about
`muse exec` describes its fallback: a session whose host cannot be used (no
`serve` subcommand, a failed handshake, a protocol schema Station has not
verified, or a host that applied a different approval mode than requested)
runs on exec and publishes a `muse-serve-unavailable` warning, because on
that path no approval can reach Station. On serve, a Station turn ends at
Muse's own terminal (a `cancelled` terminal nobody in Station asked for is
`finishReason: 'cancelled'`, never `stop`); the follow-up turn Muse starts
after background work is adopted as a provider turn as above; tool approvals,
a workflow subagent's included, are `request.opened` events (attributed to
the child by `payload.childWork`). A decision Station records publishes
`request.resolved` (`acknowledgement: 'engine'`), and Muse's own
`approval/resolved` then publishes `request.delivery` `acknowledged` with
Muse's outcome as `engineStatus`; a request Muse closes before Station
decides resolves from `approval/resolved`. Station's serve adapter owns an unanswered-approval
deadline, defaulting to 30 minutes (`muse-approval-expired`), after which it
declines the request and publishes `expired`. That local publication does not
prove Muse accepted the decline: if the engine does not settle it, the adapter
first requests a child stop or turn interrupt, then can end the host after
another bounded wait. These actions produce warnings. See the
[approval owner](../../src-server/providers/adapters/muse-serve-session.ts).
Workflow subagents are `child-work.updated` deltas, and an exec
session reports its child work `not-reported`. What a serve session supports
beyond this, and what it deliberately leaves out, is in
[Muse Code on `muse serve`](#muse-code-on-muse-serve).

The shared stall watchdog (`TurnStallWatchdog` / `TurnProgressTracker`)
defaults to three minutes. An Agent's positive, finite
`execution.turnStallWindowMs` overrides that window; absent or invalid values
use the default. It stays observe-only: its `progressSilence` marker says
no progress was *observed* — quiet providers (for example a Muse build
older than 1.3, which emits no `tool.started`) may be working quietly, and
the marker must never be rendered as proof of a stall. It keys on the
events the parent turn publishes (streamed text, reasoning, tool start,
progress and completion, or a session-state transition). A tool in flight does
not suspend it. `request.opened`, including input requests, suspends observation;
`request.resolved` restarts it. So a Muse turn whose subagent is waiting on
something writes only to that subagent's own session log, not to the
parent's stdout, and reads as silent after the window, which is the
signal the user acts on now that no idle timer ends it.

A Session summary's `turnProgress` can carry `threadId` and `turnId` for
the execution observed by the watchdog. Older observations can omit either
identifier. An observation without a turn ID cannot identify a turn for
delegated supervision.

The source route is the [window resolver](../../packages/contracts/src/turn-stall-window.ts),
[watchdog](../../src-server/services/orchestration/turn-stall-watchdog.ts), and
[progress projection](../../src-server/services/orchestration/turn-progress-tracker.ts).

When an adapter event consumer stops unexpectedly, the shared consumer
attempts to publish `runtime.warning` with code `adapter-event-stream-interrupted`
for the affected Sessions and resumes consumption. The warning alone changes
no turn's lifecycle and authorizes no replacement send. A separate committed
`turnObservationLost` receipt identifies the specific accepted turn whose
terminal write failed. Only that turn stops reporting progress. A later
matching engine terminal can still establish the outcome.

Before reporting interruption, Station retries event-store contention
(`SQLITE_BUSY`) with the same `eventId` within a five-second budget before
consuming another event. When the
failure was the delta coalescer's flush of text buffered before that event,
the text is kept, with no window timer, and the retry delivers it first. Once
no retry is in flight its window timer is re-armed, so text left after
exhausted retries is flushed by that timer; a timer flush that still fails is
dropped with a warning, as before. An event that already committed is never
replayed, and no flushed text contains the delta being offered, so a retried
delta is never stored twice. Exhausted contention retries keep the stream
warning path. They do not produce a per-turn receipt.

A failed append changes no shown or durable state that the event justifies.
The session row and a provider-started turn's boundary row are written inside
the event's own append transaction. The read model, the turn-progress and
child-work projections of the published event, client-origin retirement, a
pending cooperative stop and the live bus frame change only after the append
commits. Two admission steps run once per event, before the append, by design:
the stall watchdog observes raw text deltas as the engine produces them, and a
turn start consumes the client origin its send reserved. A retry recomputes
the event's lifecycle stamp from the state at that attempt.
Muse tool results use the shared bounded output projection before persistence;
an `outputReceipt` records truncation and whether full output is available.
EventStore's 64 KiB ingress ceiling remains a last-resort rejection boundary.

Surfaces (`orchestration.ts`: `TurnSupervisionFacts`; delegation
`snapshotFor` → `DelegatedTaskSnapshot`
`supervision`/`reason`/`transitionReason`; `station delegate status`):

- Supervision facts are forwarded from the owning adapter's own
  `turn.started` declaration (matched to the live watchdog observation by
  `turnId` identity, and dropped when the declaration's provider disagrees
  with the session's own projected provider). A stale prior turn's facts
  and a malformed declaration are dropped. The status event window is
  bounded, so a very long turn's start event can age out — that reads as
  honest unknown, never a repaired policy. Adapters that declare no
  supervision omit it. Each bound is forwarded only when declared: a
  declaration with no total budget has no `deadlineAt`, `remainingMs`, or
  `totalLimitMs`, and one with no idle bound has no `idleLimitMs`. Muse's
  production declaration carries neither, and `station delegate status`
  prints "Turn budget: none declared for this turn" and "Idle limit: none
  declared for this turn". A declaration carrying only half of a total
  budget, or a present but malformed bound, is dropped. Nothing derives a
  deadline from RPC timeouts or metadata.
- `reason` is allowlisted and re-synthesized, never forwarded as-is. The
  lifecycle fold classifies a budget-killed turn as `runtime_error` first
  (its message is always non-empty), so the terminal `runtime.error`
  event's code is read to keep idle (`muse-turn-idle-timeout`) distinct from
  absolute (`muse-turn-timeout`) expiry; only those known budget codes keep
  a detail, and it is host-authored fixed text. Unknown provider errors
  stay a redacted generic code with no detail; raw event messages,
  attribution details, and provider logs are never forwarded.
- `transitionReason` crosses only when it names the
  `SessionTransitionReason` vocabulary; anything else is dropped.

The [delegation projection](../../src-server/tools/station-control-delegation.ts)
and [CLI formatter](../../packages/cli/src/commands/delegate.ts) own these
bounded status fields. Protocol version numbers and captures cited above are
historical observations, not a claim that a current installation runs those
engine versions. Adapter fixture tests and real-provider journeys provide
different evidence.

## Muse Code on `muse serve`

The [Muse adapter](../../src-server/providers/adapters/muse-adapter.ts) and its
[serve session](../../src-server/providers/adapters/muse-serve-session.ts)
drive a `muse serve` (MSP) host by the stable-schema fingerprint its
`initialize` reports. The [schema policy](../../src-server/providers/adapters/muse-serve-schema.ts)
decides which hosts are used:

- **Verified fingerprint.** Muse Code 1.3.0, 1.4.18 and 1.4.20 are accepted
  as they are.
- **Unknown fingerprint, `schema.version` 1.** The Muse launcher updates
  itself, so a new release reaches a machine within hours. Station runs
  `muse --version`, `muse schema generate-json-schema` (offline) into a
  private temporary folder, and `muse --version` again. These run under the
  host's own profile environment with `MUSE_NO_AUTO_UPDATE=1` and
  `MUSE_LOGIN=0`, bounded at 15 seconds. The export counts only when both
  version runs name the version the host reported in `serverInfo.version`,
  and print the same full line (which also names the build), otherwise the
  launcher may have swapped binaries in between. The export
  must still declare every method, notification and server request Station
  uses, and for each schema definition Station builds or reads: the
  properties it sends, the required properties it relies on, the optional
  ones it reads, and the enum members it maps. The required-surface manifest
  sits beside the session code. If the export passes, the session runs on
  serve and publishes one `muse-serve-schema-unverified-compatible` warning
  naming the fingerprint and version. The check is structural: a member that
  kept its name but changed its meaning is not caught.
- **Anything else** runs the session on `muse exec` with a
  `muse-serve-unavailable` warning whose reason names the gap. That covers
  another schema version, a missing member (the first six are named), a
  failed or mismatched export, and a Station configured without the export
  runner. Model-catalog and allowance reads judge their host the same way.

A definitive verdict is cached per fingerprint for the adapter's lifetime. A
failed export is not cached, so the next host checks again. The evidence is
adapter tests replaying scrubbed live 1.4.18 and 1.4.20 captures
(`src-server/providers/__tests__/fixtures/muse-serve-1.4.*.jsonl`) and the
evidence comments on the Muse entry of the
[capability matrix](../../packages/contracts/src/engine-capability-matrix.ts).
Mappings marked schema-only below were built from the 1.4.18 schema; no probed
account emitted them.

On a serve session:

- **Approvals and questions.** Muse 1.4 sends `approval/request` and
  `userInput/request` as server requests. Station answers each with an empty
  presentation receipt and opens one request per prompt; it still refuses any
  other server request. A question becomes an input request with single or
  multiple choice and selection bounds; free text is offered only on a
  single-choice question. Station answers with `userInput/answer` (by option
  label) or declines with `userInput/cancel`. The end of the turn, loss of the
  host, or a session stop closes open questions; a re-hosted session reopens
  the ones Muse still lists, under new request ids. `approval/reviewing`, when
  Muse's automated reviewer holds a call, is `tool.progress` on that call,
  never a request. It is not reported for a workflow subagent's call or a call
  Station has not seen start. An escalation still arrives as an approval
  request (schema-built, no live capture).
- **Mid-turn steering** (#1952). `steerTurn` sends `turn/steer` with the
  running turn as `expectedTurnId` and publishes a steer `turn.started`. Muse's
  `commandRejected` reads as no active turn. The matrix declares native
  steering. The composer starts in Queue unless the person selects Steer for
  this Session or saves it as their default. A session on the exec fallback
  answers `canSteerTurn` false, so its Session summary reports
  `steerPlacement` `none` (the composer uses Queue), and orchestration
  refuses its steer as `unsupported-engine` before the adapter is called. A
  steer Muse accepts after it already ended the turn, or whose reply does not
  name the steered turn, publishes no steer `turn.started` and is
  indeterminate, not a no-effect refusal. A turn Muse opens on its own
  meanwhile does not affect a steer it confirmed.
- **Reasoning effort.** `modelOptions.effort` maps by identity to Muse's
  tiers (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`,
  `ultra`): `turn/start.reasoningEffort` on serve, `--reasoning-effort` on
  exec. A turn that names none sends the session's starting tier. A word with
  no tier is refused `input_unsupported` before anything reaches Muse,
  including at `preflightStart`. `turn.started` reports the tier sent as
  `museReasoningEffort`, except under the `echo` override, which drops it.
  A steer carries no tier.
- **Cost and context.** `session/tokenUsage.cumulative.cost` becomes
  `token-usage.updated.reportedCost` (`unit: 'USD'`, `scope: 'session'`) only
  when Muse marks it `partial: false`. A partial cost is a lower bound that
  `reportedCost` cannot mark, so it is not published. `session/contextUsage`
  becomes `contextTokens`, plus `contextWindowTokens` when Muse's basis has a
  window. Live 1.4.20 on a priced provider sent both: a `partial: false`
  cost and a context window (`muse-serve-1.4.20-cost-context`). Live 1.4.18
  on the probed provider sent no cost.
- **Plan, model changes and retries** (schema-only).
  `session/todoListChanged` is a full-replace `plan.updated`; cancelled and
  unknown-status items are left out, because `PlanEntryStatus` has no
  `cancelled`. `session/modelChanged` from `policy` is a session-scope
  `model.rerouted`; a `user` or `default` change is a `session.configured`
  carrying the model. `session/modelRouteUnserved` is a
  `muse-model-route-unserved` warning, and each `turn/retryScheduled` or
  `turn/modelRetryScheduled` is one `muse-model-retry-scheduled` warning.
- **Sandbox.** When `initialize.sandboxAvailability` is `unavailable`, Auto
  (which runs Muse in `allowAll`, contained only by its sandbox) is refused
  with `SessionStartRefusedError` code `sandbox_unavailable`. The refusal
  comes at start (before `session/start`, with no exec fallback, which would
  run the same posture without a sandbox), at `preflightStart` once a host has
  reported it, and per turn. Other postures run with a
  `muse-sandbox-unavailable` warning carrying Muse's reason, and report
  `museSandbox: 'unavailable'`. Once a host has reported it, the exec
  fallback (always `--approval-mode never`, relying on that sandbox) is
  refused for every posture except Station's `never`: a start whose serve
  host fails is refused `sandbox_unavailable` (including the start whose host
  reported it and then failed `session/start`, and one whose host reported it
  but was refused for an unverified schema fingerprint or non-durable
  sessions), and an exec turn under another posture is refused
  `permission_denied`. Only a later verified host's explicit `available`
  clears it; one that omits the field, or an unverified host, changes
  nothing.
- **Model catalog and allowance** (#2266). `listModelCatalog` and
  `readQuotaSnapshot` start a short-lived host (`initialize`, `initialized`,
  then `model/list` or `usage/read`) that starts no session, and terminate it
  before the read settles. Both run under the connection's credential
  profile, as a session would: the allowance under the profile the
  connection names (a profile that cannot be prepared fails the read, and a
  snapshot reports `accountScope: 'profile'`), the catalog under the active
  profile. A successful catalog is reused for one minute for the same
  profile.
  Live 1.4.18 answered `model/list` with an empty catalog, and an empty
  `usage/read` is the `ConnectionQuotaResult` reason `not-reported`, never a
  window at 0%. Selection does not follow the catalog: `AgentConnectionView`
  carries the adapter's declared `modelLaunch`, and delegate-target discovery
  reads `modelSelection` from it, falling back to the catalog only for a view
  without one. Muse itself refuses an id outside its catalog.
- **Child work.** A 1.4.18 `subagent` item supplies a workflow child's result.
  A native `subagent` item (no workflow) is mapped from the same fields; no
  live native spawn was captured. A tool call Muse keeps running after its
  turn completed is child work with `workKind: command`; Stop sends
  `task/stop` for it and `subagent/stop` for a subagent. `steerChildWork`
  sends `subagent/sendMessage`. A workflow's turn ends at launch, so the serve
  adapter declares `childSteerOutlivesParentTurn`: with no running parent
  turn, orchestration admits a child steer only for a child the child-work
  projection holds running under that steer token, after the same dormant and
  confinement checks.
- **`/compact`.** `getCommands` lists `/compact` as an `adapter-action` route
  ([shared dispatch](../../src-server/providers/adapters/engine-command-dispatch.ts)),
  sent as `session/compact`. Muse's `run_active` refuses the send as `busy`;
  `compaction_unavailable` and `missing_run` refuse it as `input_unsupported`.
  An exec-fallback session refuses `/compact` rather than sending it as prompt
  text.
- **Resume after a Station restart.** The resume cursor is the durable Muse
  session id (`continuity.resume: 'same-session'`). A start with that cursor
  re-attaches it on a fresh host with `session/resume`, never `session/start`
  and never the exec fallback. Muse answering `sessionNotFound`, or with
  another session, publishes `engine-session-binding-dead`, which recovery does
  not retry; any other failure refuses the start and keeps the cursor. On
  cold resume and host restart, Station checks any reported workspace root
  against the recorded directory before sending another turn. Exec sessions
  do not resume.
- **Goals.** Read, `goal/pause` and `goal/clear` (`tokenBudget:
  'unsupported'`). A read reports the goal Muse last stated
  (`session/goalChanged`): none on a fresh session, unknown after a resume
  until Muse restates it. Pause and clear are applied once Muse's own
  `goalChanged` shows the result; otherwise the outcome is indeterminate. The
  goal carries no token or time figures.
- **MCP servers.** `muse mcp list --json` runs once per session, in the
  session's folder and credential-profile environment, and publishes a
  complete `engine-mcp.status` with `scope: 'engine-config'`. Only names and
  enabled state are read. An enabled server is `configured` (the engine's
  configuration enables it; Muse reports no connection state), a disabled one
  `disabled`. No reconnect is declared.
- **Sign-in.** Muse uses credential profiles; see
  [Sign an engine profile in from a device](../guides/connections.md#sign-an-engine-profile-in-from-a-device).
  Readiness and sign-in probes and the device login run with
  `MUSE_NO_AUTO_UPDATE=1` and `MUSE_LOGIN=0` (`MUSE_UNATTENDED_LAUNCHER_ENV` in
  [muse-auth.ts](../../src-server/providers/auth/muse-auth.ts)), so the `muse`
  launcher neither downloads nor prompts during a probe. Sessions do not set
  them. A run under a credential profile or app home (sessions, hosts,
  discovery reads, the session-start MCP server listing, readiness, sign-in
  checks and the device login) drops an
  ambient `META_API_KEY`, which Muse honours under any config home: the key
  signs in only the default account.

A session on the exec fallback has no steering, questions, resume,
`/compact` or goals (a goal read answers unsupported), and reports its child
work `not-reported`; exec always runs as Auto (see
[managed policy](../guides/managed-policy.md)). The catalog and allowance
reads belong to the adapter, not a session, and need only a usable `muse
serve`.

These Muse capabilities are deliberately not offered:

| Capability | Why not |
| --- | --- |
| Native fork (`session/fork`) | The conversation fork route is replay-only and no native fork activation path exists; offering one needs an owner decision on disclosure copy and fallback. |
| Rewind | Muse offers it only on its experimental surface. |
| Goal set and resume | `goal/set` and `goal/resume` start a goal turn on an idle session, outside Station's turn admission; needs a product decision. |
| Adopting Muse sessions Station did not start | No attached-session source lists them (`externalSessionContinuation: unsupported`). |
| Subagent resume, interrupt, read result, close | No Station caller or adapter seam uses them. |
| `task/background`, `stopAll` | No Station surface; Stop targets one task or subagent. |
| Listing Muse's skills | `skill/list` is per session, while command listing is per provider; a probe host would have to start, and leave stored, a Muse session. |
| API-key sign-in | No engine route offers an API-key mechanism for profiles; `META_API_KEY` in the environment applies only to the default account. |
| Station-issued credentials (engine credential provider) | Stable MSP 1.4.20 has no request through which `muse serve` asks its client for a token; Muse signs in for itself with `muse login`. |
| Per-profile account allowance | The allowance shape has not been seen (the observed account reported none), so account usage reads unknown. |
| Managed install | The binary channel is publicly downloadable with a sha256 manifest, but managed install is keyed on built-in ACP descriptors. |
| MCP reconnect | Not in stable MSP. |
| `session/sideChat`, `userShell`, recap, computer use, feedback, plugins, hooks list, `view/*`, video media and upload | No Station surface. |
| Engine-side queue | Station's conversation inbox owns queueing. |

## Provider plan quota (#2265)

A provider coding-plan quota exhaustion is a provider limit, not a Station
budget and not a transport outage. When an ACP engine's `session/prompt`
rejects with the evidenced quota shape (observed: OpenCode reporting ZAI
plan exhaustion as a JSON-RPC request failure), the owning adapter
classifies it at the terminal rejection seam
(`src-server/providers/adapters/acp-adapter.ts`, via the engine-neutral
`src-server/providers/provider-plan-quota.ts` helper, which is currently
wired only to that observed shape) and publishes `runtime.error` with:

- `code: 'provider-plan-quota-exhausted'` — the allowlisted code the
  delegation `reason` and events projections branch on;
- fixed safe `message` (`The provider plan quota was exhausted; the engine
  refused the turn.`) — the engine's raw text and any co-reported
  notification text never cross;
- bounded `details`: the plan window (`quotaWindow`, e.g. `'5 hour'`),
  the provider-reported reset text (`resetReported`, civil timestamp with
  NO timezone), `resetPrecision: 'unqualified'`, and a qualified
  `retryAfterMs` only when one was genuinely supplied alongside the
  failure (none is supplied on the observed wire, so it stays absent).

The terminal publication names the failed `turnId`, so the reason seam can
scope the quota to the current turn: a successful continuation or a newer
unrelated failure ends the quota story instead of reviving it. The
lifecycle fold still classifies the session as `runtime_error`
(failed, resumable); the quota code keeps plan limits distinct from
Station's per-turn idle/total supervision budgets and from generic
transport errors, which stay a redacted generic with no detail.

Bounds: the window must be a positive whole-hour count (`0 hour` stays
generic); the reset day must exist in its month (February 31 and February
29 on a non-leap year stay generic — display-only calendar plausibility,
never a timezone or epoch); the protocol code must be a finite number.

Session notice: the lifecycle fold's terminal attribution composes the
same fixed guidance from the re-validated facts (window, reset text
labelled timezone-less, wait/check then continue explicitly), so the
existing session failure notice (SessionsView, Home) renders it with no
UI changes and no raw provider text. A quota-coded terminal with forged
details falls back to the generic fixed copy.

Surfaces (`snapshotFor` → `DelegatedTaskSnapshot.reason`;
`projectDelegatedTaskEvent`; `station delegate status`/`events`/`wait`):

- `reason` carries the quota code, host-synthesized fixed guidance
  (wait for the reset or check the provider plan, then continue
  explicitly — Station never retries, switches models/providers, or
  spends on a fallback), and the re-validated bounded facts. Forged or
  malformed details read as the bare code.
- Delegated events project the same fixed copy plus validated facts;
  unknown quota-shaped claims stay `The delegated runtime reported an
  error.`
- `station delegate status` (and `wait`'s summary, which reuses it)
  prints the reason plus `Provider limit window` and
  `Provider-reported reset … (no timezone given; wait before continuing)`
  lines. The reset text is repeated verbatim for display — never parsed
  as UTC/machine-local, never a countdown, never an invented instant.

Follow the [classifier](../../src-server/providers/provider-plan-quota.ts),
[ACP rejection caller](../../src-server/providers/adapters/acp-adapter.ts),
[lifecycle attribution](../../src-server/services/orchestration/session-lifecycle-service.ts),
and [delegation projection](../../src-server/tools/station-control-delegation.ts)
for the implemented boundary. This classifier recognizes the named wire form;
it does not discover every provider's quota policy.

## Compatibility

`conversation-pull-request-links` defines exact provider, host, repository, and
native-ref identities for Conversation links. Explicit links, branch-derived
associations, and Task-kept declarations retain distinct `source` values.
A current observation can include a timed `LinkedPullRequestSnapshot` with
draft, checks, review decision, mergeability, created, updated, closed and merged
times, diff counts and landing state. Checks can be passing, failing,
pending or awaiting approval. Queue entries can include a position and
removals have a forge event ID, a timestamp and an optional reason. A
removal matches the failing filter for up to 15 minutes unless checks pass.
A forge can explicitly report that review requirements are satisfied even
when it omits a review decision. GitLab has no merge queue status here.
A missing fact is unknown. Unsupported and unavailable observations carry a
reason. The optional `createdAt` on a snapshot or `PullRequest` records
the forge opening time independently of when Station linked it.
`PullRequest.headSha` and `baseSha` carry exact revisions when the
provider supplies them. `pullRequestWording` names a link's number by
provider: a GitLab merge request reads `!42`, any other pull request `#42`.
`pullRequestListWording` names a list by the providers it holds: "Merge
requests" for GitLab only, "Pull and merge requests" for both, and "Pull
requests" otherwise, including an empty list.

With the Pull request agent feedback preview enabled, conversation
inventory pages carry optional linked observations and local workspace
observations. Workspace diff counts name their observed base and time.
Task pull request facts can also carry readable linked observations from
the Task's chats. Both projections reuse observations and keep missing
facts visible when they aggregate links.

`pull-request-feedback` defines pull request agent feedback: a person's
switches, the forge observation (checks with their required flag, review
threads with resolved and outdated state, latest reviews), the status and
delivery history a chat reads, and pure helpers (the canonical lowercase
identity key, the settings parser, the failing-conclusion set).
`pullRequestFeedbackActive(settings, headReview)` is true for a sending
switch, or for `reviewEachHead` (Station's review of each new head) while
the `pull-request-head-review` preview is on. The newest review reads as
`PullRequestHeadReview` (`headReview` on both views, with `current`), why
the observed head has none yet as `PullRequestHeadReviewWaiting`
(`headReviewWaiting`), and its required findings go as a `review-findings`
delivery. Merge queue removals use a `merge-queue-removal` delivery keyed by
the forge event ID. `IPullRequestProvider.getFeedbackObservation` is
optional; a provider without it reads as `unsupported`. A `paused` status
carries `cap` (`head` or `day`, for a round limit) and `at` when it paused.
The attention subpath's `PullRequestFeedbackAttentionItem`
(`pull-request-feedback`) is that pause, or a stopped agent with feedback
waiting, as a Needs-you item: its `source` names the owning chat and pull
request, and `viewerMayChange` says whether the reader could send again or
turn it off. `client-origin`'s `pull-request-feedback` sender labels the
delivered message as Station's. `ProjectPullRequestFeedbackDefaults` is a
Project's defaults as a reader sees them (`canChange`, and `stillOn`: open pull
requests they turned on that still send, in chats the reader may read).
A `SessionFailedAttentionItem` with `signInNeeded` stands for an engine that refuses
its sign-in (`engine`, and `engineName` for one the person connected): it counts as
needing the person who runs the Station, once per engine and for no Project. The optional
`IPullRequestProvider.findOpenPullRequestsByHead` lists open pull requests by
exact head branch name (`PullRequestByHead`, with where each head lives),
answering `PullRequestsByHeadResult`. See
[Pull request agent feedback](../decisions/pull-request-agent-feedback.md).

For a Task with close-on-merge enabled, the optional
`IPullRequestProvider.observeMergeByIdentity` checks a kept pull request by
host, repository and ref. A `merged` result includes the observed identity
and native ID. Only a matching merge counts. An `open`, `closed-without-merge`
or `unavailable` result keeps the Task open. If the method is absent or returns
`unsupported`, Station can use the provider's exact detail read.

`pull-request-watch` defines status subscriptions through
`PullRequestWaitOptions` and `PullRequestWaitResult`. A baseline from
`pullRequestWaitStatus` describes the observed head. `ready` requires an
open, non-draft, mergeable head, complete passing checks, an approval
or a clean provider gate and no unresolved current threads. This is a
handoff signal. It grants no merge authority. See
[Session coordination](../guides/self-configuring-agent.md).

`pull-request-watch` defines Task-owned pull requests (#5066): the Project
setting (`ProjectPullRequestWatchSettings`, parsed by
`parseProjectPullRequestWatchSettings`), a Task's own choice
(`TaskPullRequestWatchMode`), `resolveTaskPullRequestWatch` (the Task's choice
wins, a done or canceled Task watches nothing), `pullRequestReadyForPerson` over
a feedback observation, the refused-action kinds and the Task's watch view.
`ProjectConfig.pullRequestWatch`, `TaskRecord.pullRequestWatch` and
`TaskRecord.pullRequestWatchHold` are optional and absent means off; a Task
store carrying either Task field is refused by Station builds that predate
them. `PullRequestFeedbackStatus` gains the `fix-budget` pause reason and
`TaskLaneRung` the `fixAttemptsUsed` rung. See
[Task-owned pull requests](../decisions/task-owned-pull-requests.md).

`TaskRecord.repairStop` (`IsolatedRepairStop`) says why Station blocked an
isolated repair's Task and whether a model request may have been sent. It is
optional, any status change clears it, and `isolatedRepairStopWords` puts it into
words. A Task store carrying it is refused by Station builds that predate it.
`TaskLaneRung` gains `repairStopped`; a delivery's reason gains
`repair-not-started`, `repair-result-unknown` and `docker_repairs_on_windows`. A
Feature Preview may carry `unavailable`: why it cannot be turned on on this
Station's computer.

`project-room-coordinator` defines the `#general` coordinator (#5063): the
Project's limits (`ProjectRoomCoordinatorSettings`, parsed by
`parseProjectRoomCoordinatorSettings`, defaulted by
`effectiveProjectRoomCoordinatorSettings`; `ProjectConfig.roomCoordinator` is
optional), `askedForPullRequest` over the person's own message,
`parseCoordinatorReply` (the reply's visible text and its `station_routing`
block: an answer, up to six proposed Tasks, or a message for an existing Task;
a missing or malformed block is an answer), the row states
(`COORDINATOR_TASK_STATES`, with `coordinatorTaskHoldsSlot` and
`coordinatorTaskIsOpen`), the card view, the status sweep result and
`coordinatorTaskPath`. `StationCapabilityFlags.projectRoomCoordinator` names
the routes. A view with `answerProposals: true` also accepts
`ProjectRoomAnswerProposalInput`. It pairs a published request and answer
with a reviewed title and first message. Older views omit the flag.

`TaskRecord.closeOnMerge` is optional and absent means off. It is a person's
opt-in to move a Task to `done` when every pull request kept on it is merged;
a Task store that carries it is refused by Station builds that predate it.

`FocusReport.viewingSessionIds` (`@kontourai/station-contracts/presence`) is
optional, and absent means the client does not say what it shows, so focus
stays device-wide. A list (at most `FOCUS_VIEWING_SESSION_IDS_MAX`, each
matching `FOCUS_VIEWING_SESSION_ID_PATTERN`; `[]` for no chat on screen) scopes
a focused surface's quieting of `done`/`info` records to those sessions. A host
built before the field refuses a report carrying it with 400. The client then
drops the field for that document
([notification delivery](../design/notification-delivery.md#finished-alerts-one-per-completion-episode)).

`@kontourai/station-shared` still re-exports many of these types so older code can compile during convergence. That is a compatibility layer, not the canonical ownership model. New code should import the owning `@kontourai/station-contracts/*` module directly.

Server-only provider interfaces now live directly in `src-server/providers/provider-interfaces.ts`, `src-server/providers/provider-contracts.ts`, and `src-server/providers/llm/model-provider-types.ts`. The old `src-server/providers/types.ts` barrel was removed during convergence.

### Child result text provenance

A child result may carry `source: 'tool-return' | 'provider-summary' |
'child-message' | 'provider-error'`. This qualifies its summary text only; a
transcript handle or reported message does not establish a returned report.
Absent provenance remains unknown, and provenance without summary text is
discarded. Older consumers can ignore the optional field while retaining the
released statuses and summary text.

A structured completed tool return takes precedence over an earlier provider
summary. Existing result handles are preserved, and later summaries do not
overwrite returned text. A returned result remains reported output, not
verification of its correctness.

### Task end time and resume

`TaskRecord.endedAt` is when a Task moved into `done` or `canceled`, written in
the same store write as that move and never by an edit; it is absent on a live
Task and on one that ended before the field existed. `TaskRecord.resumes` holds
the incarnation's resume records (`TaskResumeRecord`), oldest first, at most
`TASK_RESUME_MAX_PER_INCARNATION` (20). `@kontourai/station-contracts/task-resume`
owns `TaskResumeRecord`, `TaskResumeRequest`, `TaskResumeResult`, the
`task_resume_*` refusal codes, `validateTaskResumeRequest`,
`taskResumeDeadline` and `taskResumeRefusal(task, now)`, the one reading of the
Task-intrinsic rules (supported work item, `done` not `canceled`, a known end
within `TASK_RESUME_WINDOW_MS`, under the record bound) that both the server and
the UI use. `TASK_STATUS_TRANSITIONS` still gives `done` and `canceled` no
transitions; only `TaskGraphService.resumeTask` leaves `done`.

### Project issue import

The optional `githubIssues` page on `WorkItemsListResponse` carries
`WorkItemObservation` entries. Under the GitHub issue import preview,
`githubIssueImport: true` requests an exact check against the Project’s
repository for a direct start or an accepted proposal. The
`work-item-provider` helper `proposalGitHubIssueRef(goal)` recognizes a single
line beginning with `Source: ` followed by a canonical GitHub issue URL.
The optional `SessionRelations.shapingIssueRef` identifies the issue from
the opening line of the first person-authored prompt in a shaping Session.
It takes precedence over a source named in the proposal. The server still
checks the accepted goal against the original assistant turn.
A verified repository import uses the same `project-board` provenance and
one-open-Task rule as an issue from the ready queue. An external reference
carries no tracker read authority.

### Task deliverable and work-chat relationships

`task-graph` exports `TaskIdentity` (`taskId`, `taskCreatedAt`),
`TaskParentMutationInput`, `TaskChildCreateInput`, and
`TaskWorkChatMutationInput`. A child stores one optional `TaskRecord.parent`
and a monotonic `relationshipRevision`; children are found by reverse lookup.
These relationships do not roll up status or start execution.

`TaskWorkChatPresentation.hasDispatchedRoomRequest` is an optional,
reader-specific fact on the Task list. For an `in_progress` Task without a
lead Session, `TaskGraph.task` can also carry this flag. Conversation IDs
stay on the list. The `roomRequest` rung of `deriveTaskLane` uses this fact to show
**In progress** with **Open Task**. The board groups the Task by stored
status. The request alone leaves activity idle and does not put the Task
in **Needs you**. An unanswered Task question still takes precedence.

`allWorkChatsReadable` says that `workChatConversationIds` holds every chat of
the Task. Only the Station's own operator receives it, so its absence tells
anyone else nothing.

`describeTaskWorkNow` says who is at work on a Task now, from its own run and
from the chats in `TaskLaneInput.chatWork`: a run that needs an answer comes
first, then working ones, then an agent asked and not started. `nobody` is
returned only for an In progress Task whose chats were all read
(`TaskChatWork.complete`). `deriveTaskLane` returns it as `now` and files the
Task by that run; the Task's own failed run stays in front of another agent's
work. `taskWorkNowWords` has the words. `taskStateLine` is the one line for a
row that shows nothing else: the agent's state ("Scout is working"), or the
status when nobody works ("In progress · nobody working"). `sessionNeedsLabel`
names the next step for a run that waits ("Approve…"). Every place that shows
a Task's state uses them, and so does the agent's row in the Task's chat.

`isTaskSessionIdShape` says whether a Session id has the shape of a Task's
dispatched Session (`task-<taskId>-<n>`). A client uses it to skip a read
that only a Task's chat can answer. It grants nothing; the server decides
every action.

The dedicated `createTaskRelationshipRoutes` factory exposes child creation
and listing, parent attach/reparent/detach, and work-chat link/list/unlink.
Runtime mounting and current authority adapters are integration prerequisites.
Each mutation uses an operation ID, exact incarnation, and expected revision
(except atomic child creation). TaskGraph reloads and validates under its
existing cross-process lock. Receipts retain the exact request fingerprint
and original result. Replaying an old attach after detach returns its receipt
without restoring the relationship; changing its payload conflicts.

The injected authority binds the expected canonical Project incarnation,
normalizes Project IDs/slugs, and checks current mutation/read capabilities.
Ancestor corruption, missing incarnations, cycles and cross-Project references
fail closed. Child listings contain only currently readable children, with no
hidden-child count or unavailable sentinel.

Work chats persist the Task incarnation and canonical `conversationId` with a
revision and linked state. They never replace `TaskRecord.sessionId`, create a
`spawned_session` link, grant access, or publish private followups. Runtime must
use `conversation-open-resolver` to establish current Conversation lineage and
reader capability; a Session ID or inventory row alone is insufficient.
Work-chat listings expose only currently readable canonical IDs and revisions.
`ProjectSharedTaskService` remains the separate default-private publication
owner. For an operator reviewing publication, `ProjectTaskShareExpectation`
adds an optional `review` in `project-shared-task`. Build it with
`projectTaskShareReview` from the displayed title and the Project access view.
It binds the acting principal, active viewer identities and membership
revisions, and pending invitation IDs. It grants no access and does not
pin future membership or Task content. Revocation uses the original
`ProjectSharedTaskPublicationExpectation` and share ID.

See the real-store relationship and mounted-route tests for the local
persistence/transport boundary; these do not qualify production composition.

### Scheduled check-backs

`OrchestrationSessionSummary.nextWakeUpAt` is the earliest armed check-back
in that conversation, as an ISO timestamp. Approval proposals are excluded.
The field is absent when no check-back is pending, and on older hosts. It is a
display fact; it grants no send or execution permission.

Home work rows carry this field too. Its description is part of the canonical
Home-role projection record. A grant that predates the widened field list no
longer covers that projection; the built-in Home remains the fallback until
the grant is approved again.

### Finish time and engines run

`OrchestrationSessionSummary.lifecycleChangedAt` is when the event that
produced the current `lifecycleState` was recorded, so a finished session
reports its real finish time; later bookkeeping moves `updatedAt` and
`lastEventAt` but not this. It is absent when no event in the folded window
changed the state, and consumers fall back to `updatedAt`. A runtime
`ConversationListItem` carries its current execution's `lifecycleChangedAt` and
`executionProviders`: the distinct engines of the conversation's execution
sessions in lineage order, so a handoff between engines lists both. A reserved
handoff whose session never started ran nothing and is not listed. Both fields
are absent from older hosts. See the
[lifecycle fold](../../src-server/services/orchestration/session-lifecycle-service.ts)
and the [inventory projection](../../src-server/services/orchestration/conversation-history-read-service.ts).

### Child work steering

Child-work items may expose `controls.steer.turnId` only for a running child
with a bounded valid turn identity; settlement or a missing snapshot removes the
steer control. Optional `controls.steer.images` advertises image input for that child turn. The distinct `steerChildWork` command carries the parent Session,
child, turn, input and required client input ID. `ChildWorkInstructionPage`
contains Station-owned instructions and their delivery states, separately from
the provider transcript. The optional `childWorkSteering` host flag advertises
the command and page, not a guarantee that a particular provider accepts a child
steer. A child steer normally needs the parent turn to be running. An adapter
that declares `childSteerOutlivesParentTurn` (Muse serve, whose workflow turn
ends at launch) also has a steer admitted with no running parent turn, but
only for a child the child-work projection holds running under that steer
token. See the [Session API](session-api.md#lifecycle-control-commands) for
authority, replay and provider limits.

### Conversation titles

`@kontourai/station-contracts/conversation-title` exports `isLowContentPrompt`,
the one rule every title derivation shares (#4266): a prompt whose words are
all conversational filler ("Continue", "ok, go ahead", "yes please"), that has
no letters or digits, or that is Station's memory-recovery continuation never
names a conversation while a later prompt does, and never replaces a title that
names something. It is not a length rule: "Deploy staging" is a title. The
module's `automationRunPromptName` reads Station's Automation run preamble
(`[Station] This is a run of the automation "<name>"`, or the older
`[Station] The automation "<name>" …`) and returns the automation's name. A
title derived from such a prompt, on the server or the client, is that name,
and the client reads a legacy chat's stored preamble title the same way.
`taskReviewPromptOpening` writes the first line of review comments sent to a
Task's lead, and `stationPromptName` names a chat from either kind of Station
line: the automation's name, or `<Task> · review comments`. See the
[helper](../../packages/contracts/src/conversation-title.ts). A runtime
`ConversationListItem` now carries `titleSource` (`prompt`, `provider`,
`generated`, or `user` for a name a person gave); rows recorded before #4266
carry none. `OrchestrationSessionSummary.titleSource` is `user` when its
`displayTitle` is such a name, and absent otherwise.

`canRename` on both says whether the caller can rename that chat, by the rule
[the rename route](api.md#update-conversation) applies. It is separate from
`mutable`, which also covers deletion. An older Station omits it: do not offer
Rename then. After a rename the
server sends `orchestration:session-projection-updated`, so clients read their
Session list again.

A runtime `ConversationListItem` that an Automation's dedicated target runs in
carries `automation: { name, label }`: the job's slug and display name. A
conversation an automation only targets carries none. Only jobs the caller may
read count; a hosted Station, a row from another environment and a scheduler
that cannot be read leave the field off. See the
[owner projection](../../src-server/services/scheduling/scheduled-conversation-runs.ts).

### Conversation measurements

Per-model rows in `ConversationStatsResponse.modelStats` use optional token,
context, and cost measurements, matching the conversation-level response.
`turns` and `toolCalls` remain required counts. Clients that previously required
every model measurement must handle absence as unreported, distinct from a
measured zero. The server projects the stored null cost marker to an omitted
wire field; supplied null, negative, or non-finite wire measurements remain
invalid under `parseConversationStatsResponse` in the `runtime` subpath.
The [wire parser](../../packages/contracts/src/runtime.ts) checks those numeric
fields; the [server projection](../../src-server/runtime/conversation/conversation-stats-view.ts)
owns the storage-to-wire conversion. Neither proves that an engine measured
every token or that an estimated cost matches a bill.

A context reset may report `contextAwaiting: { provider }` until the newest
readable Session reports usage. This field carries only a provider label.
`engines[].lastContextPercentage` is optional and bounded to 0–100. A malformed
marker or percentage is omitted while the remaining figures are kept.

### Source-only learning inspection

`LearningSourceObservation` on the `learning-review` subpath is a separate,
source-only outcome. An observed record exposes its exact registered store and
record IDs, source fields and provenance, plus a Station observation digest/time.
It supplies no candidate kind, deployment scope, owner projection identity,
promotion verdict, or effect result. Generic record `active` is not learning
activation. All restricted/unavailable/refused outcomes omit source identity.
The full `LearningReviewProjection` lifecycle contract is unchanged.

`OrchestrationQuoteSource` on the orchestration subpath is the versioned,
bounded exact-answer quotation read: Session, turn, message, text and SHA-256
text revision. It conveys no authorization grant or evidence verdict. The
quote-source HTTP route checks current read authority before and after owner
I/O and refuses oversized text instead of returning an incomplete source.

The optional `PullRequestReviewPart` argument to `getReviewSnapshot` selects
`checks`, `conversation` or `files`. A matching `part` on the response
identifies which fields were requested. An absent `part` denotes the full
read. Checks may report required jobs, approval holds, superseded runs,
direct blockers and excerpts. Queue state in `landing` describes the PR
separately from head checks. The optional `getCheckDetails` reads one
verified job for a specific head. `PullRequestCheckDetails` carries failed
steps, a bounded log page when available and any verified static `needs`.
A declared dependency alone does not establish that a job is blocked.

`PullRequestReviewSnapshot` on `pull-request-provider` binds provider-supplied
review content to an observed head/base pair and timestamp. Diff availability
and discussion completeness are explicit; a provider diff is not a claim that
all binary or oversized content was returned. Optional provider methods preserve
compatibility with adapters that do not implement in-app review.
`PullRequestReviewInput.expectedHeadSha` binds approvals to the inspected head.
`PullRequestReviewOutcome` distinguishes confirmed acknowledgements from refused
and indeterminate attempts. A forge review is not a Station gate verdict.
`PullRequestMergeInput.expectedHeadSha` optionally constrains merge admission to
the inspected revision; review-origin merges observe the resulting provider state.
The snapshot's optional `checks` and `reviewComments` are observations too.
`checks` lists the provider's CI for the observed head (GitHub's check runs and
commit statuses, GitLab's head pipeline only when it ran on that head); an
entry the reader cannot classify makes it `partial` rather than guessed, and
so does a GitHub rollup beyond the reader's 1000-context payload cap.
Section and feedback reads page GitHub checks in batches of 100, rejecting
a changed commit or context count while paging. A GitLab merged-results pipeline runs
on a merge commit the merge-request payload never names, so it is reported
`unavailable` with that reason rather than tied to the observed head.
`reviewComments` carries inline comments with their diff side and line, `line`
null once the forge no longer maps the comment onto the diff; `subject` is
`file` for a comment on the file as a whole, whose `line` is null without being
outdated. Either field absent means the server did not observe it, and
`unavailable` carries the reason; neither is an empty list standing in for
"none".

`PullRequestBranchMergeability` on `pull-request-provider` is a conflict
indicator's read: one open pull request's ref, source branch, optional
`sourceOwner` (GitHub's head repository owner), and mergeability,
and nothing a review needs. The GitHub adapter serves at most 100 and refuses
a longer list as unavailable rather than serving part of it. The optional
`IPullRequestProvider.listOpenPullRequestMergeability` answers it for a
repository; the route refuses a provider without it rather than falling back
to the full list. See the [GitHub adapter](../../src-server/services/pull-requests/github-pull-request-provider.ts).

`PullRequestReference` on `pull-request-provider` is one row of a composer
`#` menu: the exact `PullRequestLinkIdentity` plus title, state, an
`http(s)` URL and optional draft and author, and nothing a review needs.
`PullRequestReferences` is the read's answer: the provider, host and
repository with `pullRequests`, or `available: false` with a reason and an
optional cause (`no-remote`, `unsupported-forge` or `no-provider`). The
optional `IPullRequestProvider.listPullRequestReferences` reads that narrow
list (any state, newest first, optionally a title or body search); the
[GitHub adapter](../../src-server/services/pull-requests/github-pull-request-provider.ts)
implements it. Without it the route falls back to `listPullRequests`.

`PullRequestClientContext.pushTargetOwner` optionally reports the local branch's
configured push repository owner. The resolver chooses `branch.<b>.pushRemote`,
then `remote.pushDefault`, then the branch's upstream remote, then `origin`,
and reads `git remote get-url --push` so a `pushurl` is honored. This does not
change the repository resolved for PR reads. Unrecognized push URLs, detached
checkouts, or failed push-target reads omit the owner. `/context` projects only
declared client fields; checkout paths and PR-opening head/base facts stay private.

The session conflict chip matches the local `branch`, never the upstream branch
name. When both owners are known it also requires `pushTargetOwner` and
`sourceOwner` to match case-insensitively. Missing either owner retains branch-only
matching. GitLab does not report `sourceOwner`, so its behavior is unchanged.
See the [resolver](../../src-server/services/pull-requests/pull-request-repository-context-resolver.ts)
and [chip integration tests](../../src-ui/src/__tests__/SessionPullRequestConflictChip.pushurl.test.tsx).

`AttentionInputReplyContext` on the attention subpath projects one exact open
input request's reply binding and declared file/image transport. `needs_input`
items may carry `inputReference`; approval/permission references keep their
separate meaning. `needs_input` and `review_pending` items may also carry the
optional `environmentKind: 'peer'` and `environmentName` fields
(`AttentionSessionEnvironment`). They mark a delegated task that runs on a
paired Station, where a local reply cannot reach it. The fields are additive.
Their absence means the task runs on this Station, or the server predates them.
`peerRequestReference` names the paired Station's open request (`environmentId`,
`taskId`, `requestId`, `requestType`), and `viewerCanRespond` reports this
Station's checks on the delegated `respond` route. Both are additive and
optional; neither feeds the local request routes. The source is
`OrchestrationDelegationContext.peerPendingRequest` on the orchestration
subpath, copied from the paired Station's status read and never derived here.
`OrchestrationDelegationContext.statusUnavailable` marks such a record when the
paired Station didn't answer the last reads, so its state is the last known.
With the `delegatedInputAnswers` capability (`StationCapabilityFlags` on the
environment-security subpath) the reference also carries the paired Station's
`threadId`, `requestEventId` and `callerCanRespond`, and
`OrchestrationPeerPendingRequest` the matching `eventId`, `threadId`, `body`
and `callerCanRespond`. All are optional; their absence means an older Station
or no report, and clients then offer no bound answer. `OrchestrationSendTurnInput.expectedInputRequest` is a
constraint, not a grant, and is removed before the adapter receives input.

The [orchestration routes](../../src-server/routes/orchestration/orchestration.ts)
and [dispatch owner](../../src-server/services/orchestration/orchestration-service.ts)
apply the quotation and input-request checks. Source-only learning inspection
uses the [knowledge route](../../src-server/routes/knowledge/knowledge-source-routes.ts)
and its host-authorized owner, while
[forge review](../../src-server/services/pull-requests/pull-request-review.ts)
and [Conversation links](../../src-server/routes/pull-requests/conversation-pull-request-links.ts)
have separate owners. Their public types describe observations and request
constraints; they do not by themselves authorize a read or external write.

## Mobile device inspection

`@kontourai/station-contracts/mobile-device` owns `MobileDeviceTarget`,
`MobileDeviceSummary`, `MobileDeviceInventory`, `MobileDeviceCapture`, and
`DeviceAgentReveal`. A reveal carries an opaque intent ID and a host-qualified
session view; requesting it does not prove that a pane was displayed or grant
input control.
Host/device IDs are descriptive and carry no credentials, paths, or execution
authority. A capture is one observed frame, not stream health or app/build
identity. The contract also exports the pure `isMobileDeviceHostId` grammar
check; full response and request validation belongs to the helper, route, and
SDK boundaries. `@kontourai/station-contracts/device-tools` also defines the
fixed `DeviceAppAction` and `DeviceAppActionResult` shapes, the 128 MiB upload
ceiling, and the `postcondition-failed` refusal. A foreground result does not
prove an app handled a URL; a staged artifact is not an installation receipt.
The mobile-device entry also defines `DeviceLabAccount` for setup,
`DeviceLabCommand` for reservation and account changes, and `DeviceLabView`
for display. A slot's optional `usage` contains the daily limit and requested
minutes for visible Projects. Older hosts supply only `remainingMinutes`.
The `physical` provider uses the hardware ID in `model` and requires
`confirmPersistent` when granting or reserving. The `expo` provider uses
`model: "auto"` and the EAS project ID in `app`. A connection's optional
`storage` distinguishes OS keyring credentials from private files.
Only account setup takes a secret. Listing a slot does not
grant its use. The server checks current authority on each request.
See [Mobile device inspection](../guides/mobile-device-workspace.md).

## Computer access

`@kontourai/station-contracts/computer-access` owns `ComputerAccessStatus`,
`ComputerHostStatus` and its `ComputerHostBlocker` codes, `ComputerWindow`,
`ComputerAccessRequest`, `ComputerBinding`, `ComputerAgentRefusalCode` and the
`ComputerAgentAction` union (click, scroll, and typing into an element row).
It exports the pure `parseComputerAgentAction`, `isComputerPid`,
`isComputerWindowId` and `compareComputerDriverVersions` helpers and the
Settings path, request and binding lifetimes. A window id is a decimal
string. A listed window or a binding grants nothing by itself: the server
re-derives the caller and re-checks the binding on every call. See
[Computer access](../guides/computer-access.md).

## Native push registration

`@kontourai/station-contracts/native-push` owns the agent-activity push
registration routes (`NATIVE_PUSH_REGISTER_PATH`,
`NATIVE_PUSH_REGISTRATION_PATH`), the Android package allowlist the push
gateway delivers to, and the request/response shapes.
`NativePushRegistrationStatus`, the `GET` answer on
`NATIVE_PUSH_REGISTRATION_PATH`, carries only `registered` and the caller's
own `registrationId`, never a token or key. The registration response's
`registrationId`, `stationId` and `stationKey` are public identity checks for
incoming pushes; none of those three is a credential. The response also includes
`payloadKey`, a secret 32-byte AES-GCM key the phone uses to open sealed content.
Do not log or expose the full registration response. Android package and iOS
bundle allowlists are separate constants.

`NativePushIosRegistrationRequest` requires at least one of `token`
(the Live Activity push-to-start token) and `alertToken` (the APNs device
token for ordinary alerts). Both must belong to the same app and APNs
environment. Each registration replaces the previous token set, so send
both to keep both features. Hosts that require the Live Activity token
return 400 for an alerts-only request.

The [registration route](../../src-server/routes/operations/native-push-routes.ts)
requires the caller's paired-device identity and agent-activity eligibility;
an operator bearer alone is insufficient. Hosted mode disables these routes.
Registration records configuration and invokes the publisher callback; it
does not confirm gateway acceptance or delivery to a phone. See
[Notification delivery](../design/notification-delivery.md#station-contract).

## System status and update provenance

`HostResourceSnapshot` describes point-in-time host memory and the answering
Station process's PID, uptime, RSS and JavaScript heap. The resource-posture API
adds it optionally; its observation timestamp is independent of the cached CPU
sample. The optional `storage` field reports total and available bytes on
the Station home volume for the personal operator in Station Fleet. Absence
means unknown. These readings are display-only and carry no execution authority.

`HostResourceSnapshot.load` is a `MachineLoad`: a `fine`, `elevated` or
`severe` level with the numbers behind it for `cpu`, `memory` and `storage`.
Any resource can be absent. `worstMachineLoadLevel` gives the overall level.
Use `parseMachineLoad` on a reading from another Station. It drops a resource
it cannot read. `PeerMachineLoad` is the sending Station's answer about a
paired one: `shared`, `not-shared`, `unsupported` or `unavailable`. Judge
freshness by when you received a reading, because `sampledAt` is the other
machine's clock.

`StationMachineFacts` (also `system-status`) is the `GET /api/system/machine`
answer: platform, architecture, total memory and logical CPU count. Read another
host's answer through `parseStationMachineFacts`, which keeps only known values.

`KeepAwakeStatus` (also `system-status`) is the `GET /api/system/keep-awake`
answer: whether Station keeps its computer awake now, the running work as counts
(`KeepAwakeWork`), the battery floor, the computer's own battery when it has one
and its platform.

`DataFolderDisclosure` (also `system-status`) is the status answer's
`dataFolder`: who else gets into Station's data folder, and why Station couldn't
close it (`reason`, with `path` and, when known, the other account's `name`).
`others` counts files inside that belong to other accounts. It comes beside the
bigger fact; alone, `reason` is `others`.

`WorkloadBudgetStatus` (also `system-status`) is the `GET /api/system/workload`
read: enforcement state and reason, host memory, effective limits, each memory
budget's source (`environment`, `settings` or `default`), saved settings and
whether a change applies to new scopes or after a restart. Its optional
`slice` reports the systemd unit and aggregate hard memory ceiling. `scopes`
lists running scopes with the per-engine limit each was launched with, the OOM
kills Station observed in it, when it first saw the latest, and
for an engine scope whether its holder is `placed` or `unplaced` (with a
`WorkloadHolderUnplacedReason` code). A scope may also carry
`lastOomKillProcesses` and, while near its memory limit, a
`WorkloadScopePressure`; both list processes as `WorkloadScopeProcess`
(`pid`, kernel command `name`, `rssBytes`).

`@kontourai/station-contracts/system-status` owns `DevicePresentation`
(the request-bound host/paired projection), `SystemRuntimeIdentity`
(the answering server's `instanceId`/`bootId`/`sha` triple with an optional
`shaSource` label), `SystemIdentityResponse` (that triple plus an optional
`devicePresentation`), and `UpdateProvenanceIssue` (`missing` or
`invalid-stamp`). All three identity fields are required for an identity:
a server that cannot prove the whole triple reports unavailable rather than
serving a partial answer. `shaSource` names what computed `sha` — a
checkout-derived value is labeled, never presented as the build's identity.
`UpdateProvenanceIssue` is a typed reason minted by the server's install
provenance resolver; consumers render from the code and never re-parse it out
of prose. `ServiceUpdateProgress` (with its `ServiceUpdatePhase`) is the
service launcher's update state for a prebuilt-archive install, as
`GET /api/system/core-update/service-update` reads it from that install's
runtime files. Since #3851 it also carries:
- the `staged` state;
- an optional request `intent` (`stage`, `apply` or `update`);
- the staging phase (`ServiceStagePhase`) and its byte counts;
- `ServiceUpdateAttempt`, what every state from `updating` on shares: the
  versions, the times of its steps, and `lastStart`, what the last failed start
  of the new version came to, in one sentence;
- `ServiceUpdateRestored`, whether a way back put the earlier data in place.

The module also owns the server's own view of its update:
`ServerUpdateState` and `ServerUpdateRunningTurns`. Its shared
`UpdateDownloadPolicy` defines the choices and default for desktop and server
updates. The desktop and server policy names remain available as aliases.
`GET /api/system/core-update/state` serves that
view, and the `runtime-events` `server-update:changed` event carries it.
Runtime parsing of these shapes lives at the route and SDK
boundaries, not in this package.

The deployment authentication descriptor's optional `externalLogins` lists
operator-configured browser identity choices, their declared POST begin-login
paths and availability. These are presentation/capability facts, not identity
claims, Device grants or Project membership. Secret references and provider
configuration remain private to Station's operator composition.

### Engine account observation history

`EngineAccountUsage.history` optionally exposes 30 days of hourly allowance
observations, including unknown readings as gaps. It stores no raw responses,
identity values or credentials. `UsageReceipt.accountKey` is an optional opaque
engine/profile observation from the applied process environment. Its absence
means account attribution is unknown; consumers must not infer the current
active account. These fields are observations, never billing or routing authority.


### Retained usage statistics

`@kontourai/station-contracts/usage-stats` owns `UsageStats`, `DailyStats`,
`ModelUsageStats`, `UnallocatedUsage`, `TokenReports` and `EngineUsageCoverage`.
These are read-only projection shapes, not storage or authorization APIs.
Current sums reflect retained source facts and can decrease after correction or
deletion. `legacySummary` is separate unverified evidence. `unallocated` keeps
unknown date, model, principal and provider attribution visible; recorded identity
never grants access. `tokenReports` distinguishes a contributing measured zero
from an unmeasured compatibility sum. Optional reported and estimated USD amounts
retain their separate evidence scopes. See the
[Profile measurement scopes](../guides/monitoring.md#profile-usage-and-paired-people)
and [analytics rescan](api.md#rescan-analytics).

Recorded principal buckets are returned only by the authorized instance-operator
route. Ordinary analytics and rescan responses omit `byPrincipal`.

### Usage observation provenance

`@kontourai/station-contracts/usage-rollup` owns `UsageReceipt`, `UsageCoverage`,
and `UsageRollup`. A receipt's optional `sourceSequence` is durable order within
its Station/thread, not a provider-clock timestamp or an authorization grant.
Same-source cumulative replacements use that order and preserve omitted
measured components. Older peers can omit it and retain timestamp ordering.
Sparse or mixed-model/pricing evidence cannot substantiate a combined estimate.
Optional `connectionId` and `modelConnectionId` name the engine and model
connections the session recorded; absence means none was recorded. They are
local to the Station's rollup and are not part of export or peer transfer.
Optional `projectSlug` (#5068) is the Project the Session's start recorded; it is
likewise local, groups `groupBy: 'project'` rows, and `projectUsageTotals` sums a
Project's per-Task rows into its total and its own chats' share.
`aggregateReceipts` is bounded logical transfer material, separate from the
receipt drilldown. See the [analytics API](api.md#read-usage-receipts-and-rollups)
for limits and observation-window semantics.


## Multiplayer Task contracts

The room contract declares `station.project-task-room/v5` with
`ProjectTaskRoomMemberPrincipal {kind: 'member', principalId, deviceId}`.
`ProjectTaskRoomV5Principal` and `ProjectTaskRoomV5Record` carry the new wire
shape. `ProjectTaskRoomPrincipal` and `ProjectTaskRoomRecord` also include the
member and v5 forms used by the personal room runtime. The pure
`parseProjectTaskRoomPrincipal` accepts members only with v5; legacy operator
and agent shapes remain supported. Both version-gated parsers require an
explicit schema version and refuse a missing one rather than assuming v5. This structural check grants no authority.
Member `principalId` and `deviceId`, mention principal IDs and approval IDs
must be nonempty, at most 256 UTF-16 code units, well-formed Unicode, unchanged
by trimming, and free of C0, DEL, C1, Unicode format controls and combining
grapheme joiners. Legacy operator and agent room IDs retain their existing
wire rules. Chat-app IDs use the same opaque-ID rule; the clean Agent/engine slug validator has a different
grammar and cannot validate these principal/device IDs.

Human messages may carry 1 to 32 structured
`mentions: {kind: 'person', principalId}[]`, with IDs bounded to 256 UTF-16
code units. `parseProjectTaskRoomHumanMessage` refuses extra keys and max+1,
retains v4 attachments, rejects duplicate `principalId` values, and rejects
mentions under v2/v3/v4. Presence locations are `conversation`, `review`,
`plan` or a closed `{file}` object. Files must be relative POSIX paths of
1–4096 UTF-16 code units, with well-formed Unicode and no surrounding
whitespace. Leading `/` or `~`, drive letters, URL schemes, backslashes,
empty or `..` segments, and C0, DEL and C1 controls are refused. This lexical
check does not resolve symlinks or authorize file access. Browser projections
carry optional human actor
`standing: 'operator'|'member'`, agent `startedBy: {principalId, label, standing}`,
and participant `location`; legacy projections may omit them.

`projectTaskRoomWriteSchemaVersion` specifies monotone format selection:
members or nonempty mentions advance to v5, and subsequent writes stay v5.
An empty `mentions: []` does not select v5, and every parser refuses it. A
defined `attachments` array, even `[]`, selects at least v4, whose parser
accepts it. The helper
accepts both append bodies and resolved record bodies directly.
The history worker and parent validate persisted v5 records, and a durable
per-room marker fences older writers after activation. The ordinary room
message HTTP route does not yet accept structured mentions. The closed record budget includes both copies of the message
body, the maximal principal and embedded grant receipt, and page continuation.

`TaskReviewListProjection` requires `{view, comment, send}` capabilities;
`TaskReviewView` permits their absence for legacy producers. Runtime projection
and controls are separate work. The action mapping is `view` to read, `discuss`
to comment/reply/resolve/reopen, and `execute` to Send. Request review is a
notification only and adds no review-store event.

`TaskApprovalDecision` carries `requestId`, `sessionId`, an `allow` or `deny`
decision, `decider: {principalId}`, `channel: 'station'|'slack'|'discord'`, and
canonical ISO UTC `decidedAt`. The channel type is `'station' | ChatAppId`;
`station` names the local channel. `parseTaskApprovalDecision` refuses
extra keys, malformed timestamps and invalid IDs, without truncation.
`TaskApprovalOutcome` is `decided` with a decision, `already-decided` with the
winning decision, or `refused` with `invalid-request`, `not-found`, `forbidden`,
`request-not-pending` or `unavailable`. `parseTaskApprovalOutcome` checks the
closed outcome and parses its nested decision or winner. The winning decision
retains principal ID, channel and decision time for “Allowed by”; 2E resolves
the display name. The host supplies attribution and time; parsing establishes
neither authority nor settlement. There is no Allow for
Task choice. Persistence, first-winner arbitration and chat timeout behavior
belong to later runtime lanes (#4139).

### Shared Task guest presence

[`@kontourai/station-contracts/project-shared-task`](../../packages/contracts/src/project-shared-task.ts)
declares `ProjectSharedTaskPresence` with version
`station.shared-task-presence/v1`. Each `people` entry holds a
publication-specific `key` and `label`. The recipient's `selfLabel` is
available when `canPublish` is true. Clients that negotiate typing may also
receive `canType: true` for the caller and `typing: true` for an active peer.
Absent fields convey no permission or activity.

`ProjectSharedTaskPresenceCommand` carries `generation`, a fresh `visitId`
for `show`, and the same visit plus its `leaseId` for `renew`, `typing` and
`hide`. The `typing` variant adds a boolean `typing` and an increasing
`sequence` per visit. An old generation cannot authorize a new publication.
The [HTTP route](api.md#shared-task-presence) checks the exact signed account
and scope separately. Neither presence nor typing enters durable Task room
records. The contract carries no message text or cursor position.

### Shared answer comments

`@kontourai/station-contracts/task-review` defines a narrower contract for
[one published answer](api.md#shared-answer-comments). Every read and write
requires Project execute permission. The server gets the author from the
signed-in account and the answer from the publication. Command parsers
`parseSharedAnswerReviewCreate` and `parseSharedAnswerReviewAppend` return
`null` for malformed input or extra keys.

| Command | Required fields | Optional |
| --- | --- | --- |
| `SharedAnswerReviewCreate` | `operationId`, `anchor`, `body` | — |
| `SharedAnswerReviewAppend` | `operationId`, `kind: 'reply'`, `body` | — |
| `SharedAnswerReviewAppend` | `operationId`, `kind: 'resolved'`, `reason` | — |
| `SharedAnswerReviewAppend` | `operationId`, `kind: 'reopened'` | `reason` |

`SharedAnswerReviewAnchor` accepts `{kind: 'whole'}` or
`{kind: 'text-quote', start, end, exact, prefix, suffix}`. Check the raw
UTF-8 Markdown against its SHA-256 digest before normalizing CRLF and CR
to LF. Count UTF-16 code units from zero, including `start` and excluding
`end`. Limits in those units are 2,000 for `exact`, 4,096 for the serialized
anchor, 4,000 for `body`, 500 for `reason` and 512 for `operationId`.

`SharedAnswerReviewThread` contains `threadId`, `anchor`, `state` (`open` or
`resolved`) and ordered `events`. Each event has `actorId`, `createdAt` and
`kind`. The opening `comment` and each `reply` carry a body. Resolution and
reopening use the reasons above. The projection omits stored operation IDs
and global thread ordinals.

For an explicit refinement, `@kontourai/station-contracts/task-room-work`
allows `SharedAgentRequest.review` with one to eight `SharedReviewSelectionItem`
objects. Omit the field for ordinary requests. A selection requires
`target.kind: 'thread'` and exactly one `context.results` reference in that
conversation.

| Field | Meaning |
| --- | --- |
| `threadId` | UUID of an open review thread on that exact answer |
| `ordinal` | One-based position in its full `events` array, including state changes |
| `body` | Exact text of the `comment` or `reply` at that position |

Each thread and ordinal pair must be unique. `sharedReviewSelectionText`
preserves selection order and limits the formatted text to 8,192 UTF-8 bytes,
including the heading, numbering and JSON escaping. It returns `undefined`
for invalid input. The server verifies the selection against stored events.

A thread read can include `agentReplies`. Each entry gives the published
`reference`, `agentId`, `requesterId` and selected `ordinals` in that thread.
These links add no events and leave the review state unchanged.

## Immutable Task output review

`@kontourai/station-contracts/project-task-room` defines
`ProjectTaskRoomOutputFeedback`: `kind: 'output-feedback'`, an exact
`target: {outputId, digest, taskCreatedAt}`, `review` and nonempty `text`.
The digest is `sha256:` plus 64 lowercase hexadecimal characters and the Task
creation time is canonical ISO UTC. Review values are `comment`,
`changes-requested` and `accepted`; all are human speech, never a Task status
transition or workflow approval. The browser DTO retains this target and the
attributed human actor in ordinary room history.

Room records accept `station.project-task-room/v2` through v5; output feedback
requires v3 or newer and a human principal. The account-bound Task room gate
does not admit the output-feedback route in this slice. Existing records retain
their exact bytes and integrity digests.
See the [API review contract](api.md#review-an-immutable-task-output) for the
per-room old-writer fence and permanent duplicate identity behavior.

`TaskRoomAttachment` adds a Task-scoped UUID `id` to the chat attachment
descriptor (`kind`, `name`, `mimeType`, `size`), without inline bytes or a public
URL. `isTaskRoomAttachments` checks the closed descriptor list and chat limits.
Human-message bodies and Task agent requests may carry optional `attachments`.
The server resolves each ID against its canonical Project and Task incarnation
before publication or agent delivery; browser reads require current room history
authority. Attachment IDs alone confer no authority. Older closed-shape readers
reject attachment-bearing v4 records; existing attachment-free v2/v3 records retain
their bytes and digests. A room advances to v4 on its first attachment-bearing
message and permanently fences v2/v3 writers. The private request journal advances
to `station.task-room-work-store/v4` when a request carries attachments; new readers
retain support for previous versions, while older binaries refuse the upgraded
journal. Reserving a shared request advances it to
`station.task-room-work-store/v5`. Personal records have moved to a file per Task
(`station.task-room-work-task/v1`).
Older readers refuse v5. See the [private reservation](../design/task-room-agent-requests.md#private-shared-reservation)
for the combined journal limits.

### Keyed orchestration send identity

The provider contract exports `CLIENT_TURN_INPUT_CONFLICT_CODE`
(`client_turn_input_conflict`). Existing keyed orchestration sends return this
nonretryable refusal when a known original submission digest differs. This is
an additive code, not a requirement for keys on all routes. The server captures
the digest; clients cannot supply it as provider metadata. Legacy input proof
and mixed-version limits are described in
[TurnDeduplicator](../architecture/module-map.md#turndeduplicator).

## Engine durability declarations

`ProviderDurabilityProfile` in the provider contract declares nine required cells:
steering placement, crash continuation, tool replay, pending approvals, context
carriage, fork, compaction, partial output and usage. Each cell identifies current
fidelity (`native`, `emulated` or `none`) and its user-facing limit. Compaction
also declares its owner (`station`, `engine` or `unknown`) independently of
Station's crash-recovery support. Steering may identify an `engine-defined`
or `station-observed` boundary. Context carriage identifies `station-memory`
or transcript `seed` history ownership; an unreported owner preserves the seed.
Consumers use these declarations rather than provider-name durability rules. These are
delivery declarations, not permission to replay an effect with an unknown outcome.

Built-in adapters expose the profile in their metadata. The engine capability
matrix carries the same profile for clients that describe an engine before a
Session exists. Legacy third-party adapter metadata may omit it; omission is
unreported capability, never inferred support. Built-in adapter conformance
rejects omitted cells.
`readProviderDurabilityProfile(carrier)` is the shared optional-field reader for
adapter metadata, Session projections, execution responses and matrix views.
A missing adapter, metadata object or Session yields no declaration; the helper
never derives support from an engine name. Wire decoders still validate unknown
values before exposing a profile.

The engine description's **Recovery and delivery** disclosure reads these cells.
Current Session summaries and conversation-open execution carry the registered
adapter's `durability` declaration at read time, including a live
`sessionDurability` override when its transport differs. A Session its
adapter says cannot steer (`canSteerTurn` false) reports `steerPlacement`
`none`. The live composer consumes that
observation rather than resolving a provider-name table; absence stays unknown.
Claude, Codex and Muse declare their live steering channels as native (Muse's
is `muse serve`'s; an exec-fallback Session refuses a steer). ACP discloses a
connection-dependent native channel or interrupting fallback. Explicit Steer
on the fallback cancels, waits for the prompt to finish, and re-prompts with
a continuation instruction; Queue remains its default. Live steering does
not imply restart continuation: the inbox persists text and its expected head
before claiming a handoff, but an unacknowledged claim remains unknown and is
never automatically replayed. Station-owned steering is emulated at an observed
post-tool boundary, otherwise the terminal boundary. No current profile promises mid-turn crash continuation,
automatic tool replay or durable approval waits. Context supplied by Station has
no accepted-through acknowledgement, and usage remains engine-reported where
available. The unknown-engine profile does not infer context, output or usage
support.

This profile does not replace existing continuity capabilities or migrate existing
provider-specific execution paths. Durable inbox placement, accepted-through
context delivery and crash-durable model/tool steps have separate implementation
owners. Profile claims must change with their adapter behavior and proof.

### Pull request review guides

`@kontourai/station-contracts/pull-request-review-guide` owns the guide,
stop, excerpt, run, and result shapes. Completed guides name `headSha`,
`generatedAt`, `modelSelection`, and ordered `stops`. Runs are `Running` or
`Failed`. Results carry `currentHeadSha` independently of the guide head and
validated `excerptContents` for rendering. Stale results omit line anchors.
The [user guide](../user/pull-request-guides.md) describes generation and limits.


## Publisher analytics declarations

`@kontourai/station-contracts/plugin-telemetry` owns
`PublisherTelemetryDeclaration`, `PluginDailyPing`, `PluginTelemetryEvent` and the Full `PluginTelemetryBatch` envelope.
The declaration is reusable by future distribution manifests. The
[shared parser](../../packages/shared/src/plugin-telemetry.ts) owns runtime bounds,
canonical inventory fingerprints and the independent plugin data revision.
`parsePluginDailyPing(payload, declaration, namespacedPublisher)` requires exact declared event/property
histograms and rejects identifying/undeclared fields. Broker acceptance is deferred.
See [Publisher analytics](../guides/plugins.md#publisher-analytics).

## Project Room contracts

`@kontourai/station-contracts/project-room` owns Room identity, messages,
checkpoints, note revisions and explicit Agent request records. Its scope is
the existing `ProjectMembershipScope`, without a synthetic Task ID. Browser
views and strict wire parsers live in the `project-room-browser` subpath.
Actor attribution comes from authenticated server authority, not message text.
Message intent IDs are scoped to the Room and author; exact retries retain one
result and changed payloads conflict. Notes use expected-revision comparison.

The limits distinguish a 16 KiB message/request, an 8 KiB note, a 512 KiB history
page and bounded retained records. A valid message count can still require
byte-based continuation. Persisted DTOs are checked against SQLite identity
columns before delivery or Agent context use. Agent capture identity and digest
must match its durable request before private Session reads or cancellation.
An accepted request is not proof of execution or publication. Ambiguous launch is not
replayed automatically. A bounded runtime completion observer or explicit reconciliation
may publish the exact completed answer after current requester, Project, execution-root
and capture checks. Observation credentials are not durable; restart requires fresh
authorized recovery. SSE is an interchangeable notification transport,
not the owner of message order, durability, authority or Task hierarchy.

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

A Project's room holds named channels (`ProjectRoomChannel`): each channel is
one room, and its `channelId` is that room's `roomId`. The existing room is
the default channel, named `PROJECT_ROOM_DEFAULT_CHANNEL_NAME` (`general`).
`PROJECT_ROOM_LIMITS` bounds channels per Project (`channelsPerProject`, 50,
archived included), name length (`channelNameLength`, 80) and topic size
(`channelTopicBytes`, 250). `parseProjectRoomChannelName` accepts lowercase
ASCII letters and digits in hyphen-separated runs and refuses anything else,
including a name one character past the limit; it never trims, lowercases or
truncates. `projectRoomChannelNameProblem` and `projectRoomChannelTopicProblem`
name the reason (`empty`, `too_long`, `format`) so a client can explain it
inline. `parseProjectRoomChannelCreateInput`, `parseProjectRoomChannelUpdateInput`
(`topic: null` clears) and `parseProjectRoomChannelList` are the wire parsers.

Messages can carry files, react and be edited or deleted (#4796, #4797,
#4812). `ProjectRoomAttachment` is the Task room's `TaskRoomAttachment`, with its
count and size limits, and no file named twice (`parseProjectRoomAttachments`);
a message with files may
have empty text. `ProjectRoomMessage` adds three projected fields that are never
stored on the message itself: `editedAt` (the text is the latest edit's),
`deletedAt` (a tombstone: empty text, no files or reactions) and `reactions`
(`ProjectRoomReaction`: an emoji and its actors, in first-reacted order).
`parseProjectRoomMessage` refuses a tombstone that still carries content. The
inputs are `ProjectRoomReactionInput` (`{ emoji, reacted }`, a set state, so a
repeat changes nothing), `ProjectRoomEditInput` and `ProjectRoomDeleteInput`, with
their `parse…` functions. `PROJECT_ROOM_FORBIDDEN_CODE`
(`project_room_forbidden`, a `permission_denied` failure) is the refusal of an
edit or delete by anyone but the message's person author.
`PROJECT_ROOM_FILES_UNAVAILABLE_CODE` (`project_room_files_unavailable`, an
`unavailable` failure a later retry can clear) is the 503 refusal of a new
attachment while the room's file store cannot read every file record.
`PROJECT_ROOM_DISK_LOW_CODE` (`project_room_disk_low`, a `conflict` failure) is
the 409 refusal of a new attachment while the computer Station runs on is almost
full.
`PROJECT_ROOM_LIMITS` bounds reactions
(`reactionEmojiPerMessage` 20, `reactionsPerMessage` 100, `reactionEmojiBytes`
32) and revisions (`revisionsPerMessage` 50). `projectRoomReactionEmojiProblem`
accepts exactly one emoji: a pictograph with optional skin tone or tag
sequence, joined by ZWJ to more, a flag pair or a keycap.

See [Room HTTP operations](api.md#shared-project-room) and the
[SDK](sdk.md#shared-project-room).

## Read marker contracts

`@kontourai/station-contracts/read-markers` defines unread state that the
server keeps (#3075). The server stores one marker per person and
conversation: the highest version that person has been shown. It covers agent
conversations, Project rooms and Task rooms. The
[service](../../src-server/services/read-markers/read-marker-service.ts) enforces
three rules:

- The marker belongs to the request's person
  ([`readMarkerPersonKey`](../../src-server/services/read-markers/read-marker-service.ts)).
  On a personal Station the local operator and every live paired device with
  no person binding (`ownerDevicePredicate`) are one person, so reading on one
  clears unread on the others. A device bound to another person and a remote
  Station have their own read state, or none, and never receive the owner's
  changes. On a hosted Station it is the verified
  person inside the tenant, so one member reading never clears another's; a
  request that carries only the tenant has no read state and is refused. No
  body field names a person.
- Marking read keeps the higher of the stored and requested versions. An older
  or repeated mark changes nothing.
- A version above the conversation's current version is refused
  (`read_marker_future_version`, HTTP 409). This applies to
  `POST /api/conversations/:id/acknowledgement` too.

Versions are content versions: they move only when something a person would
read is appended, never on lifecycle bookkeeping (start, stop, exit, restore,
reindex, settings or metadata). For an agent conversation the event store
maintains the version as a projection
([`orchestration_thread_content`](../../src-server/services/orchestration/event-store.ts)):
the same write that appends readable transcript content (a person's prompt,
assistant text, a tool result, host images, or a turn completing, ending
unfinished or failing) raises the Session's version to that event's
`global_sequence`. A conversation's `readState.version` is the highest across
its Sessions, read as one primary-key lookup per Session, never a history
scan. It is monotonic and opaque: compare it only with versions of the same
conversation. A file-backed conversation has no lifecycle events and uses the
epoch milliseconds of its own `updatedAt`.

Every marker lives in the
[read-marker store](../../src-server/services/read-markers/read-marker-store.ts).
A client marks read the content version it rendered (`readVersion` on
`POST /api/conversations/:id/acknowledgement`, or `version` on
`POST /api/read-markers/mark`), never more than the current one. Nothing is
inferred from timestamps: a false unread is acceptable, a false read is not.
An older client that sends only `updatedAt` records "last viewed" and moves
no marker, so its conversations read unread until it sends `readVersion`. The
inventory's `acknowledgedAt` is a separate "last viewed" record that Home's
Just finished reads; an acknowledgement writes it alongside, and unread never
reads it. A Project room uses its `checkpoint.lastSeq`; each named channel is
its own room, so its `roomId` keys its own marker (#4792). A Task room uses
`checkpoint.throughSeq` within its current epoch, so a re-homed room starts a
new marker.

Read state begins once per home, at the event store's migration cutoff.
Before server-kept unread there was no unread, so on a personal Station the
owner reads every runtime conversation's content up to the cutoff, and every
file-backed conversation's up to the moment read state began, as seen, as
before upgrading. The owner is exactly one key, `personal:owner`, fixed by
Station's own rules: the local operator, a bare personal principal, and a
paired device with no person binding all resolve to it. Every other key,
including a device bound to another person, has no baseline, so its history reads unread. A
hosted Station gives nobody a baseline: all history from before the upgrade
reads unread there. Who had a record before the upgrade is never sampled.
Anything appended after the cutoff reads unread until rendered, for
everyone.

The cutoff is the store's high-water `global_sequence` (a contiguous prefix)
when the event store opens, written once before the migration's first batch.
A resumed or second initializer reuses it, and completion never changes it.
The migration runs while the event store opens: a failure (another writer
holding the lock past the busy timeout, an interrupted batch) fails the
open, and the next open reuses the cutoff and resumes at the last committed
batch.
The event store backfills the projection up to the cutoff in bounded batches,
each committed with its progress cursor under the writer lock, so an
interrupted start resumes where it stopped and a batch finding the migration
already complete does nothing. Content appended during or after the
migration is projected by its own append and never falls inside the cutoff.
Recorded views are not converted, and nothing is inferred from timestamps.

Each field the built-in Home's work rows carry is part of the Home role's
projection ([`workspace-home-role`](../../packages/contracts/src/workspace-home-role.ts)),
so adding `unread`, `readVersion` and `readStateUnavailable` widens it. Under
the role rules a widened projection is a new grant: an existing Home-role
plugin grant needs re-consent, and until then the built-in Home is shown with
an explanation. This is accepted, not worked around.

A marker that moves emits `read-markers:changed` (scoped). The orchestration
event stream forwards it only to that person's own streams, with an empty
payload. Each open client re-reads its inventory and summaries through the
inventory's own refresh: at most once now and once at the end of its window,
never cancelling a read in flight.

The marker store decodes strictly, and never reads a corrupt record as "read".
One person's malformed record refuses only that person's read state (their
rooms and conversations read as unknown). A store whose envelope does not
decode has no read state for anyone. `GET /api/conversations` then still lists
every conversation, with `readState: { version, unavailable: true }`. An
acknowledgement store that does not decode costs only "last viewed".

`parseReadMarkerSummaryRequest` refuses more than
`READ_MARKER_SUMMARY_MAX_TARGETS` (100) targets rather than truncating. A target
the caller cannot read is `{ target, unavailable: true }`, whether or not it
exists. Room items carry `unreadCount` (every record after the marker,
capped at `READ_MARKER_UNREAD_COUNT_CAP`). Agent conversations carry no count:
their version is a time. There is no "mentions me" field yet: structured
mentions (#4799) do not exist, so nothing could compute one.

## Project knowledge registration ownership

`ProjectStartIntent` names initial `workspace | knowledge | connections | blank`
setup guidance. It grants no source or execution authority. The browser's
optional creation-recovery intent is separate from the server Project draft and
is retained across reload; older pointers default to workspace behavior.
`RepositoryProviderPage` and `RepositoryProviderSelection` describe a bounded
observed forge account page, including explicit clone transports. They are
discovery metadata, not acquisition or credential availability receipts.

The `project` subpath also owns `ProjectS3Source`,
`ProjectS3ObjectReference`, `ProjectS3ObjectPage` and `ProjectS3ObjectRead`.
A source has an immutable UUID and durable Project ID plus bucket-owner account,
region, bucket and prefix. Public projections omit the host credential-profile
name and actor. Object pages expose continuation/truncation, while reads retain
ETag, optional returned version, SHA-256, observation time and citation. These
shapes describe bounded live reads; they confer no write, execution or indexing
authority. The implementation remains default-off pending AWS acceptance.

`KnowledgeAdapterDescriptor.validateRegistration`, when supplied, refuses a
root whose metadata is invalid for that adapter before an adapter is returned,
including when an instance is cached. It is an internal validation hook, not a
grant or a public plugin admission policy.

For a read-only Markdown folder, `KnowledgeRootValidation.folderIdentity`
identifies the directory that passed validation. The caller echoes this
value as `expectedFolderIdentity` on registration. The stored
`KnowledgeStoreRoot.folderIdentity` participates in the root identity key.
`KnowledgeStoreAdapter.supportsIndexing: false` excludes the adapter from
the derived vector index and graph sync. `readRecordBatch` can report an
incomplete scan even when it returns matches.

`KnowledgeStoreRoot.projectId` is an optional durable Project binding. Older
registrations omit it; member access never infers it from `scope.projectSlug`.
The pure `isProjectKnowledgeRoot(root, projectId)` helper owns matching for
Project recall and tool delivery. `knowledgeRootIncarnationKey` includes the
binding, while remaining a metadata precondition rather than a generation proof.
The provider's optional `attachRootToProject` capability binds only an exact,
unbound legacy registration after explicit operator selection; older providers
remain source-compatible and report the missing capability.

`KnowledgeDocumentImportInput` names a UUID, exact `expectedRoot` and up to
eight filename/base64 document pairs. `KnowledgeDocumentImportReceipt` reports
per-file SHA-256, byte count, stable canonical record identity, original
availability and publication phase. Limits are exported as
`KNOWLEDGE_DOCUMENT_MAX_BYTES` (256 KiB),
`KNOWLEDGE_DOCUMENT_BATCH_MAX_BYTES` (1 MiB) and
`KNOWLEDGE_DOCUMENT_BATCH_MAX_FILES` (8).

The optional provider `withRootRevision(expectedRoot, operation)` runs bounded
work while the persistence owner holds the exact registration revision. Older
providers may omit it; document import refuses when registration locking is
unavailable. This lease preserves source identity, while the server's scoped
write authority separately checks the current request at physical file effects.
It is not a grant to import or a file-content version.


`@kontourai/station-contracts/analytics-views` owns principal-independent view
shapes and pure validators: `AnalyticsViewDefinition`, `AnalyticsSavedView`,
`parseAnalyticsViewDefinition`, `parseAnalyticsSavedView`, and
`resolveAnalyticsViewWindows(definition,today)`. They describe selected recipient
references, actual attribution filters, canonical usage measure/group, UTC
relative/fixed periods and comparison. They never identify an authenticated
principal or grant source permission. Owner/tenant checks, revisions, private
persistence and current source reads belong to Core.

## Workspace visual files

`WorkspaceVisualFile` and `parseWorkspaceVisualFile` in the
`workspace-file-preview` subpath describe bounded HTML pages or ready raster
previews. HTML requires Station's distinct-origin frame viewer; the contract
carries display data and does not confer workspace-read authority. The server
reuses Project/Session admission and confines reads to that workspace or a
verified Git worktree of the same repository.

A refused read answers `{ success: false, error, reason }` with a
`WorkspaceVisualFileRefusal`: `missing` and `no-workspace` (404),
`outside-project` (403), `unsupported-type` (415), `too-large` (413) and
`unreadable` (422), per `WORKSPACE_VISUAL_FILE_REFUSAL_STATUS`. Name and
extension are checked before any filesystem access, and containment is decided
on resolved paths; a path or link that does not end inside the allowed folders
is `outside-project` whether or not its target exists.
`workspaceVisualFileUnavailableReason(status, body)` believes a reason only
with its paired status, and otherwise reports `unauthorized` (401, or 403
without a reason), `server-error` (5xx) or `unavailable`.

## Walkthrough

[`@kontourai/station-contracts/walkthrough`](../../packages/contracts/src/walkthrough.ts)
is a direct subpath, outside the root barrel. `parseWalkthrough(unknown)`
returns a validated `station.walkthrough/v1` manifest or throws
`WalkthroughValidationError`. The module is dependency-free and environment-free.
Every channel has explicit `present | absent` coverage; absent channels refuse
corresponding events, including element references on marks. It rejects
unordered events, dangling mark frame IDs, duplicate frames/files, unsafe file
names and unknown fields. Optional fields cannot silently disappear on error.

Bounds reject rather than truncate: duration 30 minutes, 4,096 events, 120
frames, 16,384 UTF-16 code units per text field, 262,144 aggregate event-text
units (including tokens), 32,768 tokens, 256 units per token, 2,048 points per
mark, 16,384 pixels per dimension and 8 MiB encoded manifest. Tokens stay within
their segment's ordered time interval. Frame-selection counts account for
intentional importer selection; `kept` equals the frame event count.

The optional `source.commit` accepts a lowercase 40- or 64-character Git object
ID. Optional `source.recording` has a safe plain filename, `video/webm` media
type, positive byte length and lowercase SHA-256 digest. The shared parser bounds
that length by the 512 MiB upload ceiling; the Task Browser recorder applies a
separate 16 MiB encoded limit. Imported manifests may omit both fields.
Device Task clips may also include `source.device`, naming the host, device,
display name, runtime and app observed at recording start; an unknown app is
explicitly null. Older clients receive the earlier manifest shape unless they
request Device identity.

`MEDIA_UPLOAD_POLICIES` and `mediaUploadPolicy(method, path, policies)` share
the exact Walkthrough/transcription POST matches, byte ceilings, receive idle/total
and proxy response windows across server and CLI consumers. Transcription is
32 MiB/60 seconds; Walkthroughs is 512 MiB/two hours with a 60-second idle bound.
These pure definitions grant no authentication, preview or Project authority.

`WalkthroughImportStatus` wraps an existing `ActionOperation` plus an optional
terminal `WalkthroughImportOutcome`: `imported`, `unavailable`, or `failed`.
Action operations add `probe`, `transcribe`, `frames`, `write` phases and closed
Walkthrough domain/reentry references. IDs grant no authority. See the
[import guide](../guides/walkthroughs.md) for storage, API and qualification limits.

## Personal Project layouts (#2996)

`LayoutConfig.subject?: { kind: 'project'; projectSlug: string }` describes what
an independently owned layout looks at. It grants no Project, plugin, file or
execution access. `layoutSubject()` is the derivation authority. Contradictory
Project owner/subject pairs and subjects on instance-owned Boards are refused
by the storage parser. The migration is additive on read: existing Project
records derive their subject, and today's principal-owned Board records without
`subject` retain their stored shape, contents and ownership. No rewrite is needed.

The authenticated `/api/me/layouts` family stores personal Project layouts in
its existing principal-keyed directory. Create accepts `subject`; update may
change it after admission. List, detail, update, clone and Board-authoring
leaves withhold a subject-bearing record when Project access, policy or plugin
visibility no longer admits it. Missing and withheld records use the same 404
body, including across principals. The Project's shared listing remains shared
only; personal layouts are listed through `/api/me/layouts`. Owners can delete
their own hidden records; deletion still resolves the authenticated principal
and cannot address another person’s storage.

- `POST /api/me/layouts/clone-project` accepts `projectSlug`, `layoutSlug`, a new
  `slug`, optional `name`, and optional `asTemplate`. It copies an admitted
  shared layout to the caller, with a new id and the source Project as subject.
- `POST /api/me/layouts/:layoutSlug/clone` copies the caller's admitted layout.
  `asTemplate: true` clears the subject (the API operation behind “Save as my
  layout”). A subject-free Board can also serve as a reusable template.
- `GET /api/me/layouts/:layoutSlug/open?projectSlug=P` returns an admitted view
  bound to P. It writes neither the template nor P. The bound view confers
  only the caller's current Project access.
- Promotion remains `POST .../:layoutSlug/promote`, a move preserving identity.
  It requires the destination's `manage-layouts` action: Project owners and
  admins; contributors and viewers are refused. Missing authorization wiring
  refuses promotion. Malformed, missing, other-person and policy-hidden source
  slugs all return the same 404 before destination authorization.

Project layout creation, update, deletion and catalog apply use the same
`manage-layouts` action. `PUT /api/projects/:slug/layout-policy` takes
`personalLayouts: 'off' | 'project-panes' | 'allowed-plugins'` and optional
`personalLayoutAllowedPlugins: string[]`; changing it requires
`manage-extensions`. The omitted policy defaults to `project-panes`. The default
admits only component references already in the Project's layouts. A personal
layout with a subject and a non-`custom` type must also match a type already in
the Project's layouts, on both writes and reads. For a built-in whole-view
surface (`chat`, `tasks`, `review` or
`session-board`), a matching label is insufficient: a Project record must
actually select that renderer through `resolveProjectLayoutRendererKind`, shared
by the server policy and UI. Plugin/MCP contributions, `config.plugin` bindings
and stack presentations do not expose those built-in renderers. Removing the
shared surface hides personal copies and refuses template opening against that
Project.
`allowed-plugins` additionally admits panes attributed to one currently visible
plugin in that list. Primary and alternative renderers are both checked;
unknown or ambiguous plugin components are refused. Tightening hides records
without deleting them, and loosening can reveal them again.

The implementations are [personal routes](../../src-server/routes/me/personal-layouts.ts),
[policy admission](../../src-server/services/layouts/personal-layout-policy.ts),
[shared routes](../../src-server/routes/projects/projects.ts), and
[runtime authority wiring](../../src-server/runtime/routes/runtime-routes.ts).
The [route tests](../../src-server/routes/me/__tests__/personal-layout-subject.routes.test.ts)
cover stored legacy shapes, write/read policy and principal isolation; the
[credential composition tests](../../src-server/runtime/routes/__tests__/runtime-routes-project-guest-admin.test.ts)
cover the real paired-account ingress and membership gates. These are local
route evidence; Board UX remains #2997, and release/browser/device qualification
is separate. Personal reads do not issue a primary Chat declaration, including
when a caller names the Coding type; clone preserves server-issued catalog
attribution but does not manufacture a declaration from client input.

### Saved terminal outcome views

`AnalyticsViewDefinition.kind` defaults to usage when omitted, preserving existing
definitions. Explicit `kind: "outcomes"` accepts `completed`, `aborted` or `failed`
measures and `engine` or `day` grouping. Outcome sources carry only `recipientId`;
provider/model/account filters are rejected rather than ignored. UTC windows and
comparison retain the existing saved-view owner and revision protocol.
`PrivateOperationalOutcomeSummary.observedTurns` counts distinct retained turns
with terminal observations; completed/aborted/failed partition those observations,
with unknown retained-only coverage. Independent source populations stay separate.


## Project Library

`@kontourai/station-contracts/project-library` owns the Library page
(`ProjectLibraryPage`, version `project-library/v1`): uploads (`kind: upload`,
named by `relativePath`) and kept Task outputs (`kind: task-output`, named by
`outputId`, with `task.state` `present` or `orphaned`). `projectLibraryUploadPath`
is the one path rule: it refuses absolute paths, `..`, control characters,
Windows-reserved names and names ending in ` (deleted)` (Linux's mark for an
unlinked open file), and skips hidden segments and `node_modules`.
`filterProjectLibraryItems`, `projectLibraryTasks` and `sortProjectLibraryItems`
are the page's pure filters. The `projectLibrary` handshake flag says the host
serves the routes; hosted deployments withdraw it.

## Bounded context and reviewed learning

`@kontourai/station-contracts/project-working-configuration` owns the reviewed
repository sources, editable draft, revision/digest and bounded Task context.
Discovery and apply carry Project incarnation and source identity; declared
commands carry no execution authority. The server owns persistence and scope.

`@kontourai/station-contracts/learning-review` owns the seven-stage projection,
typed source selection, proposal/owner intent and receipt views. Source capture,
evaluation, approval, activation, observed effect and retirement stay distinct.
A missing owner fact stays a typed gap. The immutable Project request header
prevents slug-reuse races and is not authorization. Knowledge Kit's public
`knowledge.learning/v1` API owns lifecycle transitions; Station's projection is
not a second store or an inference from raw Knowledge `status`.

A standing Task proposal can opt into `publishToProject: true`. Activation
must confirm that same audience. `PublishedLessonsView` contains the Project
ID, readable `PublishedLessonSummary` references and an optional exact
`PublishedLesson`. It excludes owner evidence text, decision rationale and
session coordinates. Earlier proposals without the option remain unpublished.
`formatLearningCitation(ref)` returns the Task brief source line for a learning
revision, excluding the Markdown quote marker. A citation grants no access.

`@kontourai/station-contracts/conversation-context-boundary` extends the existing
durable boundary with bounded summary and Task-state seeds. Their successor
cuts earlier model history without deleting the transcript; exact source and
summary provenance remain attached. Unknown native state is omitted explicitly.

The conversation-open contract represents a reserved empty-context reset as
`fresh-context-ready`. The reservation names the predecessor that owns the
earlier transcript and the successor that can start on the next send. The
current Session and execution binding become available only with an observed
Session.

The reset dialog saves the request key and selected policy before sending the
reservation. It stores each attempt under the verified Station, author,
conversation and predecessor Session. A competing attempt can only clear
its own key. After a lost reply or a conflict from replaying the POST,
reopening checks the original key with Station. Cancellation requires a
matching reserved status. An older
unscoped browser record can supply a status lookup key. The dialog offers an
action only after Station confirms the same reservation and current author
and predecessor. If verification fails, the record stays a hint. The
conversation-open read can still expose the durable fresh-context continuation
under its own authorization.

`@kontourai/station-contracts/project-supervision` names opt-in supervision,
Task incarnation, checkpoint, coordinator and known wait facts. The server
reconciles through the existing inbox; it does not infer a new workflow DAG.
See [bounded agent work](../guides/agent-efficiency.md) for current consumers and
qualification limits.

`DeviceSettings.showReleaseNotesAfterUpdate` is a device-local boolean,
defaulting to `true`. It controls the installed app’s first-launch changelog
after an upgrade; it does not control update downloads, installation, or
release availability.

### Shared Task agent request contracts

[`task-room-work`](../../packages/contracts/src/task-room-work.ts) declares
separate versions for shared work, context and results. `hasSharedTaskIdentity`
checks the Project ID, Task ID and canonical UTC creation time with millisecond
precision. The enclosing message validator checks the remaining fields.

A shared request identifies the expected actor, original Task, operation,
Agent, exact model, Brief revision and digest, selected published results,
prompt and target thread. The actor and Agent fingerprint are checked against
current access and the reviewed definition. Neither grants permission.

| Operation | What Station checks |
| --- | --- |
| Send a new request | The host advertises `definitionBinding: required`. Include the selected Agent’s `expectedDefinitionFingerprint` (`sha256:` followed by 64 lowercase hex digits). |
| Recover an accepted request | Reuse the original operation ID and request. Earlier v1 records without a fingerprint retain their original digest. Adding a fingerprint changes that digest. |
| Withdraw a waiting request | `SharedWithdrawalCommand` carries the work version, expected actor, Project and Task identity including creation time, operation ID and original canonical input digest. |

Unknown request fields are rejected. A `SharedWorkRefusalReply` adds
`kind: not-sent` and a bounded refusal reason to the withdrawal identity.
Station can confirm refusal only before durable acceptance or mutation.
A missing reply leaves the outcome uncertain.

Result content digests cover the published UTF-8 Markdown, including any
published truncation notice. A reference grants no access to the private
full answer.

`SharedAnswerDecisions` reports the reader’s current `canApprove` and an
`accepted` list. Each `SharedAnswerAcceptance` binds an exact `SharedResultRef`
to the approving account and a server timestamp. A decision contains no
transcript, prompt or model output. Acceptance applies only within the
current Task publication and shared conversation.

`AgentExecutionConfig.sharedTurns` is an operator-owned, versioned model-only
declaration with a nonempty unique allowlist. It is separate from Agent audience
and Project execute permission. The [preview routes](api.md#shared-task-agent-requests)
also check the current publication, participating browser, original sign-in,
saved Agent and provider generations, and exact installed local model.

The retired Activity pane and Activity review pane subpaths are no longer exported.
Child transcript tool calls and results carry an optional engine-issued `toolCallId`;
readers join only matching IDs, leaving legacy unkeyed results readable.
A `ChildWorkTranscriptPage` names its message range with `offset` and
`endOffset`, so a tail read (the latest messages) and a read from a cursor
compose without re-reading earlier pages; a read from past the end names the
end, so a reader can tell the transcript is shorter than its cursor.
