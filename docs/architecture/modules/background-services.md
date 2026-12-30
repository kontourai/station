# Background services and telemetry

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [ExtensionNotificationBindings](#extensionnotificationbindings) | Bind exact observed extension tuples to functional consumers without promoting vendor semantics. | `src-shared/extension-notification-bindings.ts` |
| [OperationalEventOutbox](#operationaleventoutbox) | Persist validated operational facts before isolated notification and expose bounded replay truth. | `src-server/services/operational-events/operational-event-outbox.ts` |
| [OperationalEventDelivery](#operationaleventdelivery) | Claim, settle, retry, and dead-letter one scope-filtered operational fact without duplicate effects. | `src-server/services/operational-events/operational-event-delivery.ts` |
| [OperationalEventSubscriptions](#operationaleventsubscriptions) | Authorize declarative subscribers and isolate projected at-least-once delivery. | `src-server/services/operational-events/operational-event-subscriptions.ts` |
| [SchedulerLedger and BuiltinScheduler](#schedulerledger-and-builtinscheduler) | Own scheduled-job state, occurrence receipts, and safe unattended execution. | `src-server/services/scheduling/scheduler-ledger.ts` |
| [KeepAwake](#keepawake) | Hold off idle sleep while this Station runs work, and say so. | `src-server/services/power/keep-awake.ts` |
| [IsolatedRepairController](#isolatedrepaircontroller) | Bind a canonical Task to immutable source, an isolated execution, exact operator review and one draft-publication grant. | `src-server/services/automation/repair-controller.ts` |
| [AnalyticsSavedViews](#analyticssavedviews) | Persist principal-owned query definitions and render scoped private Insights without granting source access. | `src-server/analytics/saved-views.ts` |
| [PrivateUsageStorage](#privateusagestorage) | Store canonical private pages and checkpoints atomically under an opaque storage capability; Core owns person/source authority. | `packages/telemetry-broker/src/private-usage-store.ts` |
| [ProductTelemetryReceiver](#producttelemetryreceiver) | Commit and query disclosed product observations with scoped source credentials and explicit delivery coverage. | `packages/telemetry-broker/src/store.ts` |
| [PluginTelemetryPublisher](#plugintelemetrypublisher) | Validate signed public publisher declarations and deliver kernel-owned, per-publisher counts under notice/consent policy. | `src-server/services/plugin-telemetry-service.ts` |

## Find the owner of background work

Knowledge, automations, notifications, voice, telemetry and verification each
have their own owner. The [glossary](../../glossary.md#knowledge-automations-alerts-and-checks)
defines the words.

| Responsibility | Owner | Reading |
| --- | --- | --- |
| Knowledge storage, retrieval, and context | [KnowledgeService](../../../src-server/services/knowledge/knowledge-service.ts) | [Knowledge](../../guides/knowledge.md) |
| Signed GitHub events and durable watches | [Webhook intake](../../../src-server/services/automation/github-webhook-intake.ts) and [watches](../../../src-server/services/automation/reactive-watch-service.ts) | [Webhook guide](../../guides/inbound-webhooks.md) and separate observations and actions previews |
| Observe-only GitHub intake and delivery history | [GitHub poller](../../../src-server/services/automation/github-poll.ts) | [Automation preview](../../design/automations.md#observe-only-github-preview); no Task dispatch or model invocation |
| Bounded GitHub Task actions | [Automation actions runtime](../../../src-server/runtime/automation-actions-runtime.ts) | [Bounded Task actions](../../design/automations.md#bounded-task-actions); separate preview and source grant, no automatic publication |
| Isolated GitHub repair proposals and draft publication | [Isolated repair controller](../../../src-server/services/automation/repair-controller.ts) | [Operator setup/review/grants](../../guides/agent-efficiency.md#run-an-isolated-github-repair); separate execution, exact operator review and one publication grant, never automatic merge |
| Job ownership and run accounting | [SchedulerService](../../../src-server/services/scheduling/scheduler-service.ts) | [Monitoring](../../guides/monitoring.md) and [Starter Work](../../guides/starter-work.md) |
| Targeted automation runs | [ScheduledConversationRuns](../../../src-server/services/scheduling/scheduled-conversation-runs.ts) | [Automations](../../user/automations.md) and [the decision](../../decisions/automations-unify-schedules.md) |
| Stored notifications and source actions | [NotificationService](../../../src-server/services/notifications/notification-service.ts) | [Notification delivery design](../../design/notification-delivery.md), with its stated implementation limits |
| Desktop alert delivery | [Native feed consumer](../../../src-desktop/src/notification_feed.rs) | [Desktop alerts](../../guides/desktop-tray.md#desktop-alerts-while-the-window-is-hidden); OS results and user attention remain distinct |
| Voice session lifecycle | [VoiceSession](../../../src-server/voice/voice-session.ts) | [Voice examples](../../../examples/README.md) |
| Disclosed product observations and local delivery health | [UsageTelemetryService](../../../src-server/services/usage-telemetry-service.ts) | [Usage telemetry](../../reference/usage-telemetry.md) |
| Durable product ingestion and received-observation trends | [Product receiver](../../../packages/telemetry-broker/src/store.ts) | [Receiver operation and qualification limits](../../../packages/telemetry-broker/README.md) |
| Principal-owned source grants, sync and saved Personal views | [Analytics route composition](../../../src-server/runtime/routes/runtime-routes.ts) | [Enrollment, private usage and recovery boundaries](../../guides/monitoring.md#source-enrollment-proposals) |
| Product incident cohorts and local issue references | [Incident query](../../../packages/telemetry-broker/src/product-incidents.ts) and [Core link owner](../../../src-server/services/telemetry-incident-links.ts) | [Incident handoff and limits](../../guides/monitoring.md#review-an-incident-draft) |
| Verification selection and completion | [Lane registry](../../../scripts/verification-lanes.mjs) | [Testing](../../guides/testing.md) |

- Knowledge namespaces shape agent context inside projects.
- Automations produce scheduled runs, job logs, notifications, and receipts; a targeted run also produces a turn in its conversation.
- Check-backs and targeted automations hand their turn to the same conversation inbox.
- Terminal processes can support agent work but are not evidence unless captured as command evidence.
- Telemetry describes operations; verification lanes check their declared scope.
- Generated artifacts may support receipts but usually should not be edited like source.

Knowledge documents and their retrieval indexes have separate owners. A local
default doesn't mean that every configured embedding or vector service is local.

Storage, dispatch, and physical delivery have different evidence. A queued
notification is not proof a phone displayed it; an executed check is not proof
its findings passed a gate.

## ExtensionNotificationBindings

**Purpose.** Vendor extension notifications remain opaque until Station has an
exact handling rule for their `(namespace, type)` tuple. The immutable
[shared table](../../../src-shared/extension-notification-bindings.ts) records that
rule, the adapter or protocol variant and an observation, pinned SDK contract or
published vendor contract tag.
`extensionNotificationBinding()` returns an exact match or absence. A matching
namespace prefix, version string or stored capability flag is not a match.

**Current callers.** The [ACP mapper](../../../src-server/providers/adapters/acp-adapter-events.ts)
updates retained commands for `acp.commands.available` and retains bounded
same-turn error context for `acp.turn-error-cause`, and folds Cursor's todo
list into `plan.updated` for `acp.cursor.todos`. It still publishes the
opaque event. The [UI handler](../../../src-ui/src/hooks/orchestration/extensionHandlers.ts)
handles Kiro authentication/compaction, Claude activity and retained task
history, and engine MCP progress. `acp.host-chrome` entries are intentional
transcript no-ops, not visible UI implementations. `transcript.marker` entries
are derived from the [marker table](../../../packages/shared/src/extension-transcript-markers.ts)
that the [transcript projection](../../../packages/shared/src/runtime-event-projection.ts)
reads: an attached-session source's context compaction or rewind, or a Kiro
compaction the ACP mapper saw complete (`kiro-acp/context-compacted`), becomes a
system row with a fixed label, drawn as a quiet line, and the UI handler
leaves it to the projection. The ACP mapper drops an engine notification in a
marker namespace, so only Station mints one. A marker never splits a turn: one that arrives
during a turn is held until the turn closes and follows its single answer row,
so the turn keeps its canonical id and answer eligibility. Consecutive Claude
task notices can share a provider turn before any reply or tool activity. Their
markers appear immediately. A person prompt can displace an empty provider
turn. That closure adds no assistant row. Replay also ignores a late terminal
when a contiguous history window shows an older empty provider turn being
displaced. The projection uses these marker labels when
it encounters a notice stored as prompt text by an older Claude import. One table
entry binds and renders a tuple. The label never comes from the engine payload.
Claude task registry/settled
bindings remain for older replay; current child work uses its canonical event.
Unknown tuples have no application semantics, though bounded diagnostics and
the [replay observer](../../../src-ui/src/hooks/orchestration/replay/observe.ts)
can report their absence.

The `_kiro` v3 spelling never inherits `_kiro.dev` behavior. Its tuples, and
every other engine-to-client Kiro extension (requests and
`session_info_update._meta.kiro` kinds included), are rows of the exported
`ENGINE_EXTENSION_BINDINGS`: each names its exact wire shape, its basis
(`declared`, `client-announced` or `undeclared-engine`), what it was observed
against (the scrubbed kiro-cli 2.35.0 capture in
`src-server/services/acp/__tests__/fixtures/`, a kirodotdev/kirocrew
fixture path, or, for another engine's row, the vendor's own source at a
named commit) and its consumer. Qwen Code's subagent marker is such a row:
a `tool-call-meta-field` wire (top-level `_meta.provenance: 'subagent'`). A row's notification tuple binds only once
`ENGINE_EXTENSION_CONSUMERS` marks its consumer implemented, and never over a
tuple the table above already binds. Today eleven bind: Kiro v2's
`mcp/server_initialized` and `mcp/server_init_failure` (`engine-mcp.status`)
and `metadata` (`usage.context-percent`), v3's `_kiro/mcp/status`
(`engine-mcp.status`), and seven v3 notifications bound as `acp.host-chrome`. The notification table carries no promotion
metadata: a tuple's binding says nothing about which canonical event, if any,
should replace it. The `child-work` consumer is implemented in
[`acp-child-work.ts`](../../../src-server/providers/adapters/acp-child-work.ts):
kiro-cli's `subagent/list_update` keeps its host-chrome notification row while
its engine row reads the roster into `child-work.updated`, and a `tool_call`
whose `_meta.kiro.kind` is `agent-subtask` is read the same way. Qwen Code's
nested subagent tool calls list the subagent under the Agent tool call that
runs it, until that call ends. An ACP engine whose handshake names no reporter
publishes `not-reported` at session start. History replay (`child-work-history.ts`) restores the
statement of a session that never exited (an unclean shutdown), so it does
not read "nothing running"; a later `session.started` on the thread clears it,
live or replayed, because the new start states its reporting afresh. The matrix cell's `perConnection` reason is what
`child-work-projection.ts` and the Agents pane fall back to for an ACP
session with no report seen in this process.

The transcript projection also draws an in-place engine rewind (a
`runtime.warning` with `ACP_SESSION_REWOUND_CODE`) as a marker row and marks
the turns it hid `rewound`, and a rewind the engine applied late
(`ACP_SESSION_REWOUND_LATE_CODE`) as a marker row that marks no turn; the UI
handler neither toasts them nor adds a notice. [`SessionRewind`](../../../src-ui/src/components/chat/SessionRewind.tsx)
offers "Rewind conversation to here" on a user turn of the live session only
while `GET /api/orchestration/sessions/:threadId/continuity` says its engine
rewinds in place.

Engines Station installs and signs in itself have two owners.
[`services/engines/managed-install.ts`](../../../src-server/services/engines/managed-install.ts)
installs a reviewed pin with consent (the manifest digest first, then each
artifact, entry names and the unpacked tree) under
`<STATION_HOME>/engines/<installId>/<version>/`, and `ACPProcess` resolves a
`station-managed:<installId>` command to it at launch (the ACP adapter's
readiness reads the same install, and the connection inspector takes an
engine Station signs in as ready only when that readiness has no required
row missing).
[`services/engine-host-auth/`](../../../src-server/services/engine-host-auth/service.ts)
holds the vault (`security/engine-host-auth.json`), the issuer, the
`_kiro/secret/*` store and the Kiro sign-ins (the device-code flow, and the
Google/GitHub portal flow with its loopback callback in
[`kiro-oidc/social.ts`](../../../src-server/services/engine-host-auth/kiro-oidc/social.ts)), and
`installEngineHostAuthResponders` registers the reviewed responders on a
session or probe registry. Its import graph never reaches Station's own
principals; launch facts are injected at bootstrap.

Remote task engines ([the decision](../../decisions/remote-task-engines.md)) send
work to cloud coding agents.
[`services/remote-task-engines/service.ts`](../../../src-server/services/remote-task-engines/service.ts)
owns connections, the vendor-naming acknowledgement, the gate
(`limits.engines.remoteTasks`, acknowledgement, credential, capability; the
Feature Preview graduated on 2026-12-21) and every
vendor call. The credential sits in the engine host-auth vault, one bucket per
`remote-task-` connection
([`credentials.ts`](../../../src-server/services/remote-task-engines/credentials.ts)).
Each vendor is a binding in
[`bindings/`](../../../src-server/services/remote-task-engines/bindings/index.ts).
[`tracker.ts`](../../../src-server/services/remote-task-engines/tracker.ts)
polls an active task only while a client has read it lately, storing a
bounded window of its messages under `<home>/remote-task-engines/tasks/`, and
[`remote-task-engine-routes.ts`](../../../src-server/routes/remote-task-engines/remote-task-engine-routes.ts)
serves them under `/remote-task-engines`.
[`remote-task-adapter.ts`](../../../src-server/providers/adapters/remote-task-adapter.ts)
is the same work as a chat: the `remote-task` engine, whose model picker lists
the ready connections, polling only inside an open turn.

[Exact-set tests](../../../src-shared/__tests__/extension-notification-bindings.test.ts),
ACP mapper tests and UI handler tests check lookup and current handling.
Observation and pinned SDK contract tags are evidence pointers, not a fresh provider run.
Add or remove a tuple together with its actual handler and evidence; do not
replace exact matching with wildcard vendor routing.

## OperationalEventOutbox

**Purpose.** This is a durable journal for operational facts, separate from
chat's orchestration-event stream. `append(envelope)` returns `appended`,
`duplicate`, `rejected`, or `unavailable`. The separate reader's
`readAfter({ afterJournalSequence, limit })` returns an ordered page, its
retention gap when applicable, or a typed rejection/unavailability.

**State and boundaries.** The [outbox](../../../src-server/services/operational-events/operational-event-outbox.ts)
validates and clones the registered envelope and rejects ephemeral delivery.
Its [SQLite adapter](../../../src-server/services/operational-events/sqlite-operational-event-outbox.ts)
uses the existing EventStore database. SQLite assigns `journalSequence`;
a producer's own `sequence` is not this cursor. Event-ID tombstones survive
payload pruning and restart, so reuse of an ID is a duplicate rather than a
second append. This is identity deduplication, not a promise that two payloads
with the same ID are compared as equal.

The default window retains the newest 1,000 payloads; identity tombstones are
not pruned with that window. Reads default to 100 and admit at most 1,000 rows.
Bounds and rows come from one SQLite snapshot. Reads recheck stored identity,
payload size, JSON and the full envelope schema. Corruption produces
`unavailable`, not a trusted partial page. An old cursor receives the earliest
available sequence as an explicit gap. Append and consumer-specific gap facts
commit together before old payloads are removed; post-commit ambiguity uses
exact readback rather than blindly appending again.

**Current callers and evidence.** [EventStore](../../../src-server/services/orchestration/event-store.ts)
exposes separate publisher and reader capabilities. The production publisher
in [StationRuntime](../../../src-server/runtime/bootstrap/station-runtime.ts)
currently records `ready` and `stopping` lifecycle facts. The registry also
admits a Workspace Pane lifecycle type, but a declared type does not establish
a production producer. A successful append wakes the internal EventBus;
listener failure cannot change its durable result. The
[general event route](../../../src-server/routes/orchestration/events.ts) does not
broadcast the scoped operational-event channel.

[Outbox tests](../../../src-server/services/operational-events/__tests__/operational-event-outbox.test.ts)
exercise real SQLite validation, deduplication, retained identities, readback,
corruption and replay bounds. Keep persistence before notification and keep
the reader's gaps visible. The journal is not an in-memory EventBus history or
a guarantee that a subscriber processed a fact.

## OperationalEventDelivery

**Purpose.** Delivery turns the operational journal into a durable cursor and
retry stream for one declared consumer. `EventStore.openOperationalEventConsumer(config)`
returns a private capability with `claim()`, `deadLetters()` and `close()`.
A claimed event carries a stable idempotency key and attempt; only that claim
can acknowledge it, request a retry or dead-letter it. Gap acknowledgement is
a separate opaque capability, not an arbitrary cursor setter.

**State and boundaries.** The [consumer owner](../../../src-server/services/operational-events/operational-event-delivery.ts)
validates the consumer ID, up to 32 event types and up to eight required scopes.
Reopening an ID with different normalized policy conflicts. The
[SQLite adapter](../../../src-server/services/operational-events/sqlite-operational-event-delivery.ts)
checks those policy rows and claims/advances under `BEGIN IMMEDIATE`. A gap is
recorded only for pruned events matching that consumer's type and scope filter;
nonmatching history does not manufacture a gap. Claimed envelopes are checked
again before exposure.

Each capability has a process/birth owner. A live or unprobeable owner remains
fenced; a dead or explicitly closed owner can be reclaimed. Retry starts at
one second and doubles, capped at 60 seconds. At most five delivery attempts
are admitted; the next eligible reclaim after exhaustion dead-letters instead
of invoking a sixth attempt. The first settlement intent fixes its action,
receipt identity and retry time, so retrying a storage failure does not change
the intended result. A transaction receipt preserves exact readback across
commit ambiguity and temporarily fences another claim until resolved.

The store admits at most 64 consumer identities and retains the newest 100
dead letters per consumer. Closing releases process ownership; it does not
delete the persisted consumer policy. Neither payload pruning nor delivery
cleanup discards the outbox's event-ID tombstones.

**Current callers and evidence.** [EventStore](../../../src-server/services/orchestration/event-store.ts)
composes and tracks these capabilities over its existing database. The active
[subscription registry](#operationaleventsubscriptions) wraps them for installed
plugin observers; registration is no longer merely future work. HTTP, SDK,
CLI and plugin callbacks do not receive a raw consumer or settlement methods.

[Delivery tests](../../../src-server/services/operational-events/__tests__/operational-event-delivery.test.ts)
cover real SQLite filtering, contention, process death, post-commit readback,
retry exhaustion, gaps and capacity. Subscriber effects are at-least-once:
a crash after invocation but before settlement can repeat the same event.
Consumers must deduplicate its stable key. Do not replace this journal with an
in-memory retry queue or silently skip a relevant retention gap.

## OperationalEventSubscriptions

**Purpose.** A subscription combines a declaration, host policy and an observer
without giving the observer delivery authority. The
[registry](../../../src-server/services/operational-events/operational-event-subscriptions.ts)
returns `dispatchOne()` and `close()`. Observer input contains a selected
projection, stable idempotency key, attempt and AbortSignal—not a claim,
cursor, gap acknowledgement or database handle.

**Authorization and projections.** Admission snapshots the declaration and
host authorization. Policy is checked again before claiming and immediately
before invoking. A changed consumer/projection or denial retires the
subscription. Unavailable policy before claiming performs no claim; if the
second check becomes unavailable after claiming, that claim schedules a retry
without invoking the observer. Analytics declarations require redacted
identity/type/time metadata without payload, scopes or correlations.
Sandboxed-plugin declarations require metadata without payload; an authorizer
cannot widen either class to a full envelope. These are API projection rules,
not a process sandbox.

**Delivery and recovery.** One subscription dispatches at a time, with a
maximum 30-second observer deadline. Accepted results acknowledge; explicit
retry or thrown observers schedule a durable retry; rejection or malformed
outcomes dead-letter. Close before invocation records a pre-invocation retry.
Timeout or close after invocation fixes a dead-letter settlement. Storage
uncertainty retries that settlement, not the observer. An abort-ignoring Promise
keeps this subscription busy and its owning registry/EventStore close pending
until it settles. This fence is local to that owner: after the terminal
settlement, a separately opened registry for the same consumer can claim the
next event while the first observer is still running. It is not a global
execution lock across registries. A process crash can also redeliver an
unsettled event, so observer effects must use the stable idempotency key.

Retention gaps remain visible, and subscriber code cannot acknowledge them.
`close()` reports `closed`, `pending` or `unavailable`; callers must honor that
result before treating replacement or shutdown as complete.

**Active composition.** [StationRuntime](../../../src-server/runtime/bootstrap/station-runtime.ts)
starts [PluginOperationalEventSubscriptionService](../../../src-server/runtime/plugins/plugin-operational-event-subscriptions.ts).
It reads installed manifest declarations, checks the current artifact and
`plugin.server`/`events.subscribe` grants, and additionally requires
`events.read-payload` for an envelope. It derives the consumer identity from
the plugin/subscription identity and gives each subscription its own dispatch
queue. Install/update/removal/grant events reconcile that set. Replacement
quiesces subscriptions before server modules and releases those barriers in
reverse order after publication or rollback. Other declaration classes are
supported by the registry contract; this is the current production registrar.

[Registry tests](../../../src-server/services/operational-events/__tests__/operational-event-subscriptions.test.ts)
and [plugin composition tests](../../../src-server/runtime/plugins/__tests__/plugin-operational-event-subscriptions.test.ts)
cover authorization, projection, revocation, settlement, observer fences and
replacement. They do not establish arbitrary plugin cooperation or exactly-once
external effects. Keep grants with the host and keep unresolved close results
visible.

## NativeInvocationRuns

**Purpose.** Direct Agent invocation can return a result without creating an
orchestration Session. `NativeInvocationRuns` records that separate operation.
[EventStore](../../../src-server/services/orchestration/event-store.ts) initializes
and reconciles the private owner before publishing `NativeInvocationStarter`
and `NativeInvocationRunReader`. `begin()` returns a canonical `invoke:*` ID and
an opaque claim, not SQLite or a global reconciliation API.

**Provider boundary and recovery.** The [run owner](../../../src-server/services/orchestration/native-invocation-runs.ts)
persists `starting`, then `running` immediately before a possible provider call.
Only confirmed terminal persistence/readback permits a completed response.
A throw or configuration/settlement failure after that boundary is indeterminate,
including a local check after the provider returned. It has no automatic retry.
On startup, a dead starting owner becomes failed; a dead running owner becomes
indeterminate. Live or unprobeable owners remain fenced. Startup reconciliation
has a bounded retry gate and refuses construction if storage remains unavailable.
Terminal history retains 1,000 rows; active rows are kept independently.

**Actual callers.** The [invoke helper](../../../src-server/routes/agents/native-invocation.ts)
wraps `generateText`/`generateObject` at the provider boundary. The
[Agent routes](../../../src-server/routes/agents/invoke.ts) use it for
`/agents/:slug/invoke` and legacy-named `/agents/:slug/invoke/stream`; the latter
name does not turn its generated response into an SSE stream. [Global invoke](../../../src-server/routes/agents/invoke-global.ts)
can have a completed primary text run and a separate structured-output run.
Its partial error keeps the primary ID and any real secondary IDs, with an
explicit `not_started` or `indeterminate` structure result.

The SDK's ordinary `invoke()` keeps its raw-result contract;
`invokeWithRunReceipt()` adds observation. A lost response is a possible effect
without an invented run ID. [RunService](../../../src-server/services/orchestration/run-service.ts)
requires the reader and projects indeterminate as failed with unknown failure
kind plus `nativeInvocationState`. It deliberately omits invoke and voice
records for hosted tenant authority because those records lack tenant binding.
Recording a run does not grant invocation or read authority.

[SQLite/restart tests](../../../src-server/services/orchestration/__tests__/native-invocation-runs.test.ts)
and [invoke route tests](../../../src-server/routes/agents/__tests__/invoke.routes.test.ts)
cover boundary failures and response compatibility. Keep the durable boundary
beside the actual provider call and preserve uncertainty instead of retrying it.

### VoiceTurnRuns and correlated S2S v1

**Purpose and current path.** [VoiceTurnRuns](../../../src-server/services/orchestration/voice-turn-runs.ts)
records provider-observed voice completions. This is post-effect observation:
`completionStart` means the provider has already begun. The base `IS2SProvider`
remains compatible with uncorrelated lifecycle and `toolUseId` events. A provider
opting into `S2SCorrelatedTurnsV1` supplies exact correlated start/end/tool facts.
The server [VoiceSessionService](../../../src-server/voice/voice-session.ts), composed
in [runtime service bootstrap](../../../src-server/runtime/bootstrap/runtime-service-bootstrap.ts),
receives the ledger. The browser voice registry and plugin clients do not.
Voice crosses no orchestration turn admission, so a session for a suspended
Agent is refused before its provider opens, and suspending one ends its open
sessions.

The durable identity is the voice session, provider session, prompt and completion
tuple. Duplicate starts do not create another `voice:*` run. In correlated mode,
tool content must join that exact tuple and content ID before execution. Missing,
late, end-before-start or post-end correlation executes no correlated tool and
settles no unrelated run. Legacy tool events remain a separate unattributed path;
they are not evidence of a correlated turn.

The Nova parser emits provider identities; the Session service joins them to
private handles. A matching `END_TURN` becomes completed only after already
attached tool operations settle. A tool effect or acknowledgement that throws,
an unrecognized terminal reason, provider loss or dead owner leaves the result
indeterminate. A pre-effect denial/missing tool can be identified separately.
Teardown retains exact terminal obligations across storage unavailability; it
does not infer a turn from timestamps or substitute `toolUseId` as its identity.
These records describe observed provider boundaries, not audio quality or a
listener hearing the reply.

[Parser/Session/SQLite integration tests](../../../src-server/voice/__tests__/voice-run-attribution.integration.test.ts),
[Session tests](../../../src-server/voice/__tests__/voice-session.test.ts), and
[voice ledger tests](../../../src-server/services/orchestration/__tests__/voice-turn-runs.test.ts)
cover correlation, ordering and recovery with fixtures. They are not a live
provider, microphone, WebSocket deployment or physical-device qualification.

## KeepAwake

**Purpose.** [KeepAwake](../../../src-server/services/power/keep-awake.ts) keeps
the Station computer from idling to sleep while this Station runs something. The
server owns it, so the desktop app and a server started from the terminal behave
the same and one Station never asks twice.

**What counts.** Each source is a count read from memory every five seconds:
`OrchestrationService.countWorkingSessions()` for chats and
`SchedulerService.countRunning()` for scheduled runs. A turn that waits for a
person, a turn an earlier process left unsettled and work on another Station
don't count. A service with long jobs of its own adds them with
`watch('jobs', () => count)`; the runtime routes get the instance as
`context.keepAwake`.

**The request.** [awake-hold](../../../src-server/services/power/awake-hold.ts)
starts the system's own program and holds off idle sleep only. Each program ends
with Station however Station ends: macOS watches the process, Linux and Windows
wait on a pipe from it. The
[process test](../../../src-server/services/power/__tests__/awake-hold.process.test.ts)
kills the owner and checks the system's own list where an ordinary user can read
it. A program that fails is started again after a growing pause.
[battery](../../../src-server/services/power/battery.ts) reads the computer's own
battery every 30 seconds while work runs; a computer that can't say counts as plugged
in.

**Start and stop.** The runtime starts it once the scheduler exists. An ordinary
shutdown stops it first, and so does the cleanup after a failed start, before it
stops the services whose work it counts. A second start in the same process
builds its own, so no automation is counted twice.

## SchedulerLedger and BuiltinScheduler

**Purpose.** The scheduler owns jobs and durable attempts independently of an
open chat window. [SchedulerLedger](../../../src-server/services/scheduling/scheduler-ledger.ts)
creates/edits/removes built-in jobs and issues `claimDue`/`claimManual` receipts.
Only the exact receipt can begin invocation, settle an attempt or advance a
proved pre-invocation failure. [BuiltinScheduler](../../../src-server/services/scheduling/builtin-scheduler.ts)
executes those claims through a required `ScheduledTurnAdapter` whose result
is `completed`, `definitely-not-invoked`, `failed` (a turn that ran and ended
in failure, answered with its receipt) or `indeterminate`. A create or a manual
run may carry a `requestKey`: the ledger's `scheduler_request_keys` table binds
the key, in the insert's own transaction, to a normalized fingerprint of the
request and to the job (or, for a manual run, to the run). The same key and
request is answered with the first result; the same key with a different
request is refused as `request_key_reused` before anything is stored. The
table's `job_id` is a cascading foreign key, so the keys go with their job even
when a version that does not know the table deletes it, and opening the ledger
purges any that are left. A key an earlier version kept inside the job's data
is moved into the table on open under a fingerprint that matches any request,
so it answers its own job and makes no second; no read projects a key. A run
key is bound to the job and the run it started, kept seven days by age (not by
count), refused for the seven after, and then forgotten; the route compares a
sent job id before it claims. The built-in scheduler advertises the window as
`requestKeyReplayMs` on its provider row, and Run now's Check sends a key again
only while the press is younger than it less an hour (otherwise it only reads).

**State, retry and authority.** SQLite serializes claims and mutations across
processes. A stable `jobId` is distinct from the job's `name` (a slug that routes and
runs are keyed by) and from its optional `displayName`, the only name an edit
can change; deleting and recreating a job gives it a new scheduled-job
principal. The due claim records
its occurrence and firing time. Terminal outcomes consume that occurrence;
manual runs do not advance the recurring cursor. Claim and `beginInvocation`
persist before their respective effects. A dead initial pre-invocation owner
can release its claim, while an advanced safe retry retains its run/attempt and
budget and is returned to the tick executor even for a manual run. A dead invoked owner becomes indeterminate and is never automatically
replayed. A foreign owner's pid is probed before its recorded birth is read, so
a dead pid releases its claim even when no birth was recorded; a live pid
without one keeps the fence. One unreadable job record is quarantined in place:
`claimDue` skips it and reports it once per record revision (BuiltinScheduler
logs an error), and every other due job still claims. Settling a dead claim on
such a record advances `last_run_ms` without rewriting the unreadable bytes. Exact revision checks let a concurrent job edit/delete win over old
completion. Each claim snapshots its target; a dedicated target reserves its
conversation identity before starting and records the observed conversation
against that run, even if the job is retargeted. An unconfirmed start retains
the reservation without claiming that the conversation exists. A later run adopts an already-started conversation
through the inbox; a changed target gets a new reservation.
Run reads use that target. Pre-change records require the creator and current
conversation read access, except the local operator can read a creatorless,
untargeted legacy job. Scheduler failure and monitor notices use generic public
text because their notification audience is not conversation-bound. Fatigue excludes a claim still
waiting for retry. Post-commit uncertainty requires exact readback; unavailable storage
is a typed error, not an empty schedule or invented successful run.

Automatic invocations use the published
[`SCHEDULER_EXECUTION_LIMITS`](../../../packages/contracts/src/scheduler.ts)
ceiling. Excess first attempts release their occurrence; durable retries wait
FIFO for an invocation permit. Explicit manual runs bypass this admission but
count while active. CPU diagnostics do not decide admission. This concurrency
accounting belongs to one scheduler process, while the ledger protects each
persisted job attempt across processes.

**Operator and internal interfaces.** Jobs accept `cron`, `every` or `at`
schedules; the legacy `cron` field remains for compatibility. The authenticated
scheduler routes, React-free SDK client, CLI and station-control MCP expose the
verbs in `SCHEDULER_OPERATOR_SURFACE`; scheduler SSE and the inbound webhook are
API transport surfaces. `SchedulerService` starts and registers the built-in
provider. `ISchedulerProvider` is an internal composition API, not a public
plugin scheduler-registration SDK. Manual outcomes carry a canonical
RunSummary ID when the owner actually created one; deferred provider output
cannot invent a receipt. In hosted mode, the
[scheduler route boundary](../../../src-server/routes/operations/scheduler.ts)
refuses every read, mutation, SSE stream and webhook because scheduler storage
has no tenant binding. Hosted RunService reads also omit schedule records.

Starter Work uses `prepareStarterManualIntent` to bind one operation to an exact
run before activation. Its durable index admits 100 identities without eviction,
checks replay before capacity, and exposes activate/release only to the owner.
Pre-invocation restart reclaims that run; possible invocation stays indeterminate.
A run that a stop or a crash cut off is recorded as `interrupted` and is never
started again. Once interrupted-turn recovery has finished, the scheduler reads
the run's chat ([reader](../../../src-server/services/scheduling/interrupted-scheduled-runs.ts))
at start, when a turn starts or ends and on its tick. While the turn that Continue
started goes on, the run is running again; then it takes that turn's result. It reads only, and only while such a run exists.
Recovery reads the stored Starter operation identity rather than reconstructing
one from a newer UI definition.

**Active composition and evidence.** [Runtime route support](../../../src-server/runtime/routes/runtime-route-support.ts)
constructs SchedulerService after Agents exist, supplies notifications and the
scheduled-turn adapter, and derives the `{ kind: 'scheduled-job', jobId }`
principal through private async context. Omitted/legacy `default` selects the
public `station` Agent; the adapter alone maps it to the private runtime key.
The operator projection exposes the principal for standing-grant management,
but creation/update does not accept caller-declared execution authority.

**Who can run a job.** On a personal Station the built-in scheduler holds
jobs that belong to somebody else or whose creator it cannot identify as
the Station owner. The job stays on its schedule and `wontRun` says why
it is held. The Station owner can take it over when no run is in progress.
The ledger keeps its history and skips occurrences due before the takeover.
A rule that posts to a chat also needs the Station owner's own chat. Station
checks the current Session and every earlier Session with a recorded owner.

**Project jobs and Project lifecycle (#5069, #5070).** A job with a
`projectId` replaces the scheduled-turn adapter with
[ScheduledProjectRuns](../../../src-server/services/scheduling/scheduled-project-runs.ts):
each run creates a Task in that Project (keyed by run id), dispatches it
through the Task dispatcher, queues the prompt on the Task's chat through
ScheduledConversationRuns, and writes a run summary as the Task summary.
The schedule and its permission checks use the stable Project ID. At Task
creation the runner resolves that ID to the current workspace slug and
checks that the slug still belongs to the same Project before writing.
The dispatcher gets no full-access grant. An Agent bound to an engine
connection gets an explicit `ask` approval mode. Station's own engine has
no per-run approval setting, so the runner pins `station-agent` and sends
no override. Dispatch refuses a different engine if the binding changes.
That Task and turn act as the job's `createdBy` exactly as recorded (#5126):
the dispatch's `ownerUserId` and owner attribution and the queued turn's actor
are the creator's, so the Session's station-control caller, Project role and
scope follow from them. On a personal Station the runner checks that the
creator is the Station owner. It also checks that the creator holds `execute`
in the Project (`createProjectPrincipalPermission`, the dispatch scope's
membership rule) and refuses before creating a Task otherwise; an ownerless
Project job starts nothing and its view carries `ownerNeeded`. A job created
from a device paired with limited access records that standing
(`createdBy.standing: 'narrowed'`), and its runs have no bound-operator reach.
[Agent schedule composition](../../../src-server/runtime/routes/agent-schedule-composition.ts)
supplies the Project existence and creator `execute` checks for creation,
edits, enablement and manual runs. Disabling and deleting use the existing
owner or person-operator admission even after the creator loses `execute`.
The built-in ledger verifies the admitted job ID on update, removal, manual
claim and monitor restart, so a replacement with the same name does not inherit
admission.
Schedule composition uses Project `view` or person-operator authority for job and run reads,
with the run's recorded destination or legacy owner rule still applied.
[ProjectLifecycleService](../../../src-server/services/projects/project-lifecycle-service.ts),
composed in [project-lifecycle-composition](../../../src-server/runtime/routes/project-lifecycle-composition.ts),
is an orchestration turn admission (a paused or archived Project's chats admit
no turn), interrupts a Project's running turns through
`OrchestrationService.interruptTurn`, and tells the scheduler which Projects
hold their jobs: `SchedulerLedger.claimDue`'s `held` predicate leaves those
occurrences unclaimed. A failed Project read preserves a known hold.
[AgentStewardshipService](../../../src-server/services/agents/agent-stewardship-service.ts)
is a second turn admission, for one held Agent rather than a Project. It
shares the [stop sweep](../../../src-server/services/orchestration/stop-turns.ts).
The scheduler still claims a held Agent's jobs. Its direct turn adapter
refuses before calling the model, because that turn skips the admission.
The stop sweep has a 10-second deadline even if an engine never acknowledges
its interrupt. [Project deletion](../../../src-server/routes/projects/projects.ts)
stops if a turn is still running or the held revision changed. Station lists
the schedules before removing that revision and deletes them by provider and
job ID only after removal succeeds. A missing Project keeps any remaining
schedules on hold across restarts. Their history goes with
[the rest of the cleanup](work-and-projects.md#projectdeletioncleanup). Project
schedules run only while the default-off `projectSchedules` setting is on.
Pause, Archive and restoring a held Project remain available with it off.

**Conversation targets (Automations).** A job with a `target` never uses the
scheduled-turn adapter. [ScheduledConversationRuns](../../../src-server/services/scheduling/scheduled-conversation-runs.ts)
queues each run on the target conversation's thread inbox as a framed Station
turn under `scheduler:<runId>`, through the same hand-off check-backs use
([`submitStationFramedTurn`](../../../src-server/services/orchestration/station-turn-handoff.ts)),
and settles from that turn's first completion, abort, settled Stop or
non-retried `runtime.error` within a 30-minute deadline. Station's
`session.stop-settled` closes the attempt as failed even when the engine
acknowledges Stop without emitting a separate abort. When Station could not store
the turn's ending (`turnObservationLost`) and no terminal follows it, the attempt
settles `indeterminate` at once instead of waiting out the deadline. When the
engine exits after the turn started and nothing ended that turn, the attempt
fails with the engine's last Session error as its reason. It holds a permit
from its own pool (`maxConcurrentConversationHandoffs`) only until the turn is
queued, never while it waits. A dedicated target's first run starts its
conversation through the foreground execution seam; the ledger records the id
once, and only if the target is still the one the run started from
(`bindDedicatedConversation`). The run acts as the job's recorded
`createdBy`, which no edit changes, with no full-access grant. The scheduler
route admits a new target only for a person who may send to the conversation
or an agent naming its own (the `automation-target-stays-in-own-conversation`
guard rule), and admits every edit, run, enable, disable or delete of a
targeted job against its stored target the same way. A target refuses
monitors and retries. The ledger records a targeted occurrence more than six
hours late as missed (`skipped: 'late'`, with every passed-over occurrence in
`missedCount`, stamped so the failure outbox skips it). A run still in its
chat's queue at its limit is withdrawn there and settled the same way
(`skipped: 'chat-waiting'` or `'chat-busy'`); the inbox itself refuses one that
an earlier process left behind (`scheduledRunPlacementRefusal`). Fatigue disables a
job after five consecutive failed occurrences (retries of one occurrence count
once; a re-enable resets the count) through `applyFatigue`, one transaction
that disables the job and records its owed notification
(`scheduler_fatigue_announcements`), reconciled at startup, each tick and
after every failed run. The same row stores the one failure the paused runs
shared (`reason`, each occurrence's newest attempt compared as recorded; none
when they differed), and a pause stored before the column existed has none.
The row also stores whether the paused runs each recorded a reason and the reasons differed (`reasons_differed`, null on an older pause). The list read derives `pausedItself` (with that `reason` and `reasonsDiffered`) from that record
(newer than the job's last re-enable, so turning the job back on clears it) and `recentOutcomes`, the last 12
finished occurrences counted the same way. For a reader who may not open all of
the job's runs, the route withholds `pausedItself` and gives the unreadable
outcomes as `unknown`. Without an inbox (hosted) no runner is composed and a
targeted run fails before invocation. See the
[dispatch test](../../../src-server/services/scheduling/__tests__/scheduled-conversation-run-dispatch.test.ts)
and [automation rule tests](../../../src-server/services/scheduling/__tests__/automation-targets.test.ts).

External monitor jobs follow a separate path in the same owner: the
[monitor evaluator](../../../src-server/services/scheduling/external-monitor.ts)
observes its configured source, and runtime support can create an idempotent
Task and dispatch it with explicit Project/Agent identity and monitor limits.
Missing authority or exhausted budget does not fall through to the ordinary
model-turn adapter. When a Task settles without usage, an explicit resolve
reads the stored events of its recorded Session and first turn through the
[Task turn supervisor](../../../src-server/services/scheduling/monitor-task-supervisor.ts),
even after the live observer is gone. The read starts no timer and stops no
turn. It leaves out turns started after settlement, and the monitor stays paused
until every remaining turn has ended and reported tokens. A limit stop can settle
a Task as indeterminate with known usage. The job list then reports
`needsResolution` for that trigger, ahead of any newer one, and restart stays
refused until it is resolved; the recorded usage is kept. This path is not proof
that an arbitrary external source or provider is available.

Automation `github-poll` sources (epic #3439) ride the same tick without a
timer of their own: [BuiltinScheduler](../../../src-server/services/scheduling/builtin-scheduler.ts)
calls the [GitHub poller](../../../src-server/services/automation/github-poll.ts)
single-flight on each tick, and `stop()` aborts, awaits and closes it. The
poller enforces each source's `pollIntervalMs` from the
[Automation ledger](../../../src-server/services/automation/automation-ledger.ts)'s
poll state, lists completed workflow runs through the external monitor's REST
transport and secret-binding credential path, takes the runs in the window and
the next cursor from Telltale's `githubPollStep`, and records each run through the
[normalizer](../../../src-server/services/automation/github-workflow-run.ts) (over
Telltale's `normalizeGitHubWorkflowRun`) and
[intake](../../../src-server/services/automation/automation-intake.ts) as matched,
no-match, refused or duplicate, opening and closing episodes. With the
`githubAutomationObservations` setting on (it absorbed the new issue and pull
request triggers preview on 2026-12-21), the same poll also reads each armed
new item stream through Telltale's listers and keeps that stream's cursor in
the ledger ([new issues and pull requests](../../design/automations.md#new-issues-and-pull-requests)).
Observation alone starts nothing. Each rule has a mode: `off`, `observe` or `live`.
Only a `live` rule opens an episode or retains an intent. For every matched rule,
intake also records a per-rule decision with a bounded action snapshot. An
`observe` rule's `would-start` or `suppressed` decision is evaluated without
claims or attempts
([observe mode](../../design/automations.md#per-rule-observe-mode)). Separately enabled native Task actions and
isolated repairs consume retained intents after source/rule/grant and `live`-mode checks; the
scheduler invokes both consumers and awaits their shutdown before closing the
shared ledger. Both compare an authority-only policy fingerprint, and the native
runtime adopts an instructions/budget amendment or stops a revoked action with
a reason on its Session and Task ([policy changes](../../design/automations.md#policy-changes-and-the-start-mandate)).
The [operator routes](../../../src-server/routes/operations/automations.ts) serve
`AUTOMATION_OPERATOR_SURFACE` ([operator surface](../../design/automations.md#operator-surface)).

While the default-off `githubAutomationTasks` setting is on, a native Task
action may run in ordered steps. The intent waits in the ledger between steps. Only a recorded answer
naming that wait can admit another step in the same Session
([steps](../../design/automations.md#steps)). The
[route proofs](../../../src-server/routes/operations/automation-operator-proof.ts)
require the assigned reviewer's direct session for team answers and the
operator in person for other answers, configuration changes and retries.
The action runtime checks both Project membership revisions on team runs.

[Ledger tests](../../../src-server/services/scheduling/__tests__/scheduler-ledger.test.ts),
[execution tests](../../../src-server/services/scheduling/__tests__/builtin-scheduler-execution.test.ts),
[monitor tests](../../../src-server/services/scheduling/__tests__/external-monitor.test.ts)
and [service tests](../../../src-server/services/__tests__/scheduler.test.ts)
exercise these boundaries. Legacy JSON import is one-time/atomic; corruption,
unsafe database/log paths and output symlinks are refused. Keep occurrence,
principal and retry identity in the ledger, and never replay an indeterminate
provider effect just to obtain a clean log.

## IsolatedRepairController

[IsolatedRepairController](../../../src-server/services/automation/repair-controller.ts)
consumes only `isolated-repair` intents. The native
[Automation action runtime](../../../src-server/runtime/automation-actions-runtime.ts)
continues to own `dispatch-task`; Docker execution never fabricates its native
Session/inbox contracts. Runtime support binds one default-off setting
(`isolatedGitHubRepairs`) and scheduler consumer. [Operator routes](../../../src-server/routes/operations/repairs.ts)
are unavailable when hosted and require current in-person operator authority;
MCP/unattended and paired-device authority cannot grant publication.

The [source owner](../../../src-server/services/automation/repair-source.ts) reads
admitted immutable Git objects, materializes bounded regular files outside the
Station home, and captures bytes/modes only after the exact owned worker is
removed. It derives the review patch and expected Git tree together. No host
Git runs in the model-owned workspace. The [worker adapter](../../../src-server/services/automation/repair-worker.mjs)
uses published Flow Agents Docker/broker APIs, a bounded front relay, durable
request reservations and request-time authority checks. The
[credential owner](../../../src-server/services/automation/repair-credentials.mjs)
parses public Datum references and bounds asynchronous process-group lookups.
Ordinary bridge networking is not outbound confinement.

[RepairStore](../../../src-server/services/automation/repair-store.ts) persists private
profile revisions, run/source/result custody, reviews, grants and publication
checkpoints with file-lock CAS. The [publisher](../../../src-server/services/automation/repair-publisher.ts)
uses GitHub REST APIs, including Git Data APIs for blobs/trees/commits/refs, after
separate reviewed-grant consumption and
worker-stop checks; App keys never enter the worker. A grant is usable only
under the `isolatedGitHubRepairs` setting generation it was given in: turning
the setting off and on again refuses it, and each tick revokes an unconsumed
grant the current generation no longer covers, returning the run to review. Only draft PR publication
is authorized. Operation ids/process identities fence concurrent and late
callbacks. Unknown effects never replay. Explicit operator resolution releases
ledger admission before recording its release receipt, preserving the unknown
run/episode and consumed grant. Archive checks that durable release separately.

The [caller fixture](../../../src-server/services/automation/__tests__/repair-controller.test.ts)
crosses normalized event, actual ledger/Task/Git source, proposal, operator API,
review, grant, publication and recovery controls. Worker and GitHub transports
there are controlled fixtures. The
[broker test](../../../src-server/services/automation/__tests__/repair-worker.test.ts)
uses the real published broker with synthetic transport and a started/canceled
secret-tool child. [Container qualification](../../guides/agent-efficiency.md#qualify-the-container-boundary)
is independent actual Docker/CLI evidence. None proves live inference/billing,
Windows execution, hosted support or successful release. See
[operator setup and recovery](../../guides/agent-efficiency.md#run-an-isolated-github-repair).

## Monitoring history and Agent catalog reads

**Purpose.** These read paths avoid repeating work within a request while
preserving the distinction between diagnostic history, a current catalog and
execution authority.

[RuntimeEventLog.queryEvents](../../../src-server/runtime/conversation/runtime-event-log.ts)
keeps timestamp bounds observed from each file's content, not its filename.
Unchanged files whose ranges cannot overlap a query are skipped. Device/inode,
size and nanosecond modification/change times invalidate that metadata after
an append or replacement; a file changed during a read is not memoized. Entries
for disappeared files are removed. There is no separate fixed entry-count cap
on this map, and it is not a persistent payload cache or a multi-file snapshot.
Missing files/history can yield no events; other filesystem failures propagate.
Malformed JSON or invalid timestamps are skipped, so a successful read does not
prove every stored line was included. The current query returns no skipped-line
completeness receipt. HTTP history pushes visibility, dimension filters and the
requested limit into the reader. Without an explicitly named user, history and
`/api/insights` read the rows owned by the request principal's session-owner
set (itself plus, in personal mode, the operator and paired devices of its
personal conversation account); the live stream applies the same set to owned
rows. Personal account members also read rows OTLP ingest stamps with the
host's OS alias. A bounded heap retains the newest matching
rows by timestamp, up to 10,000 rows and 8 MiB, while a chunk reader caps work
at 32 MiB scanned and 1 MiB per line before parsing. Dropped rows or an exhausted
scan/line budget return `truncated: true`. A truncated scan identifies the latest
rows among scanned bytes; it cannot certify the newest rows in unread bytes.
Out-of-order backfill prevents stopping at the first N matches. Legacy direct
array reads retain their hard-budget exception.

The [Monitoring context](../../../src-ui/src/contexts/MonitoringContext.tsx) owns
chronological reconciliation and the newest retained window. View filtering
preserves that order. Tool disclosures build details on expansion, and the
window's truncation flag lets the view explain that local search covers loaded
events. None of this proves that every telemetry instrument has a producer or
that an exporter delivered it; see [Monitoring](../../guides/monitoring.md).

[AgentService.getAgentCatalog](../../../src-server/services/agents/agent-service.ts)
combines registered and store-only Agents for both the Agent route and boot
aggregation. [ConfigLoader's catalog reader](../../../src-server/domain/config-loader-agents.ts)
loads each definition once per request and carries its spec and metadata through
projection. Later requests read afresh; this catalog is not a process-wide
permission or availability cache. Invalid/unreadable per-Agent definitions are
logged and omitted, so absence from the returned list is not proof no definition
exists on disk. Runtime availability still has its own current-state owner.

[Integration registry listings](../../../src-server/providers/registries/integration-registry-provider.ts)
read definitions afresh with asynchronous filesystem calls. A remote server
(HTTP or SSE endpoint, no command) has no binary and gets no presence status.
[MCP subregistry sources](../../../src-server/providers/registries/mcp-subregistry-provider.ts)
are integration providers beside the built-in catalog; they keep a bounded
last-good copy per source ([design](../../design/mcp-subregistry-curation.md)). Binary-presence
lookups use asynchronous `which`/`where`, coalesce concurrent observations, and
cache definitive positive and negative results for 30 seconds (at most 256 commands).
Timeouts, signals and lookup errors are retried on the next listing.
PATH, PATHEXT or cwd changes invalidate that cache. This status is presentation,
never execution authority; changes within the same PATH may take the TTL to appear.

The [file tree service](../../../src-server/services/projects/file-tree-service.ts)
uses the same asynchronous, workspace-contained 2 MiB preview reader for direct
file reads and the performance-corpus caller. Its EOF/overflow probe reads at
most the cap plus one byte and refuses oversized/binary/nonregular files.

Relevant history, catalog and Monitoring tests live beside these owners. Preserve
mtime/inode invalidation and per-request reads when optimizing; do not replace
storage failures with an authoritative empty catalog or treat loaded diagnostic
rows as a complete execution ledger.

## Native notification feed

**Purpose and interface.** `NotificationFeed` in
[`src-desktop/src/notification_feed.rs`](../../../src-desktop/src/notification_feed.rs)
reads the server's decided notification-delivery feed outside the WebView, so a
window hidden in the tray does not suspend the desktop reader. It consumes
`GET /api/notifications/deliveries`; it does not decide quiet hours, mutes,
urgency or content redaction. A queued server delivery entry is not an OS display
receipt or evidence that a person saw the notification.

**Caller, state and authority.** Desktop startup in
[`lib.rs`](../../../src-desktop/src/lib.rs) manages the state, registers the native
consumer/cursor/click commands, and starts its polling thread. Each read uses
the host-authorized active Station, that profile's credential, and the local
installation identity. Cursor and epoch persist per Station origin and echoed
surface. A cursor for another surface is not reused; a changed epoch marks a
restarted server. The
[WebView adapter](../../../src-ui/src/platform/native/deliveryFeed.ts) asks whether
the native reader owns the feed before reading, and offers an old cursor once
for upgrade handoff. The native owner refuses a handoff that would rewind an
established cursor.

**Delivery and recovery limits.** The nominal poll interval is 20 seconds.
Focus-suppressed, refused and timed-out OS calls consume their entries; a call
that could not start leaves the cursor before that entry. The consumer saves
progress between calls, but a crash or failed save can replay work: this is not
exactly-once presentation. Bounded pending-call and late-result state keep a
stuck OS backend from opening unlimited threads. Linux can retract a notification
this process posted; the current macOS/Windows backends can suppress an unposted
alert but cannot close an already displayed one. Clicks focus Station and pass
only a validated in-app path to the main WebView, with the Station origin the
alert was read from, so the WebView's notification opener opens it on that
Station (`src-ui/src/lib/notificationStationOpen.ts`).

**Evidence and change guidance.** Rust tests in the owner cover cursor/epoch and
surface changes, handoff, focus, malformed feeds, refused/timed-out/unstarted
calls, staleness, bounded stuck calls, late handles, and retraction. The
[WebView handoff tests](../../../src-ui/src/__tests__/deliveryFeed.nativeConsumer.test.ts)
and [delivery tests](../../../src-ui/src/__tests__/deliveryFeed.test.ts) cover its
consumer selection and cursor behavior. These are source and fixture owners;
packaged OS permission, visible delivery, background operation and clicks need
separate platform evidence. Do not revive the deleted `notification_watch.rs`
as a second reader: it would bypass the delivery router's envelope and privacy decisions.
See [desktop alerts](../../guides/desktop-tray.md#desktop-alerts-while-the-window-is-hidden)
for the user-facing lifecycle.

## CanonicalUsageExport

**Purpose and callers.** The
[usage export reader](../../../src-server/analytics/usage-export-reader.ts) serves
`GET /api/analytics/usage-export` through the existing analytics route,
runtime request-principal binder and OrchestrationService. Its
[contract](../../../packages/contracts/src/usage-export.ts) describes retained
canonical observations, not a source grant or complete synced history.

**Authority.** Runtime composition resolves the existing verified person,
refuses unbound Device/operator attribution, and derives SessionReadAuthority
server-side. Individual scope keeps the exact owner; personal-account scope
requires the existing current membership verdict, and hosted scope keeps
exact owner+tenant. Credential/account authority and owner/source facts are
rechecked before queued response release. Continuations carry no authority.

**Data and bounds.** EventStore reuses its canonical receipt SELECT/map inside
one read snapshot, pages committed global sequence through a fixed high
watermark/stream epoch, and projects each selected event through the existing
token/provider-cost receipt owner. Pages contain at most 100 observation events
in a bounded UTC observed-day window. Export-only cumulative-cost projection
admits at most 1,000 combined historical sequences before capped hydration;
excess is unavailable, never a truncated cost segment. Old rollup limits and
clone/mirror reconciliation remain separate.

**Evidence and open work.** Source review repaired binder, person, membership
and cost-budget defects. Focused real EventStore/mounted-route and runtime
composition controls have exercised paging, owner/tenant selection and queued
revocation with controlled identity fixtures. The scoped SDK fetcher and lazy
query leaf validate page facts and refuse changed waiting selections; their
focused controls have executed. Source bounds are not measured latency or full
runtime acceptance. Coverage remains unknown. The grant, credential custody and
narrow admission owners are described below. The [source invalidation
migration](../../../src-server/domain/migrations/023-usage-export-invalidations.ts)
records bounded deletion and scope metadata under actual history mutations.
EventStore snapshots, continuations and queued release bind its revision. A
changed schema or lost retained journal evidence refuses export. Core replay,
receiver index/checkpoint transactions and current-query checks are implemented
in the private usage owners below. The physical-home/recovery activation owner
supplies a separate negative restore fence. Arbitrary clone/mirror identity and
real deployment qualification remain open. The [scoped replay
owner](../../../src-server/analytics/usage-invalidation-reader.ts) serves the
existing narrow grant leaf's explicit invalidations mode. It binds cursor
authority and a fixed journal high water, filters exact owner/tenant, omits
private scope fields, and refuses retained-floor gaps. Historical replay remains
distinct from current fact permission and durable materialization. A backed-up
stream epoch is not a restore fence. See
[monitoring](../../guides/monitoring.md#canonical-usage-export-source).

The [enrollment intent owner](../../../src-server/analytics/source-enrollment-store.ts)
and [routes](../../../src-server/routes/operations/source-enrollments.ts) persist
metadata-only proposals under the same verified-person ingress and owner-selection
policy. The source derives private owner/tenant bindings, checks current authority
through storage and queued delivery, and retains cancellation/idempotency receipts
in a bounded private file. Proposed destinations remain unverified; no source
credential, active grant or copied usage is created by preparing an intent.
The approval, credential custody and export owners below are separate steps;
requester approval, address confirmation and foreground receiving sync are
implemented downstream. The proposal activates none of them; background sync and
real two-Station acceptance remain pending.

The [recipient key owner](../../../src-server/analytics/recipient-store.ts) and
[protected routes](../../../src-server/routes/operations/recipient-candidates.ts)
create separate person-owned analytics encryption/proof keys and return public
candidates only. Both enrollment owners share bounded, non-repairing
[private-file mechanics](../../../src-server/analytics/private-analytics-file.ts).
The [candidate codec](../../../src-server/analytics/recipient-candidate.ts) verifies
signature integrity, not remote identity or authorization. Receiving role derives
from the same canonical person capture; private key materialization remains
owner/tenant scoped and queued replies revalidate current authority. Independent
destination confirmation, source approval and encrypted credential delivery are
still required before any source sync can begin.

The [source approval controller](../../../src-server/routes/operations/source-grant-approvals.ts)
uses the existing consent transaction/listener with an actor-scoped partition and
requester-session-only decision policy. It revalidates the saved source-owner
snapshot and receiving-key binding under the intent's mutation lock before
[recording source consent](../../../src-server/analytics/source-grant-store.ts).
Ordinary operator consent cannot override that personal decision. Approval is
revocable, but remains distinct from credential issuance and export admission.
A receiving key signature is not promoted to remote-person identity. Browser
cookie-host/listener prerequisites refuse explicitly; native operator consent
is not reused for this personal approval family.

The [credential envelope owner](../../../src-server/analytics/source-credential.ts)
seals an approved source credential to the receiving X25519 key. The source
approval store keeps a hash plus recoverable ciphertext; the recipient owner
checks owner/tenant and exact intent/context before private decryption/storage.
Neither API returns plaintext. Custody does not verify the source or activate
export. The [narrow export controller](../../../src-server/routes/operations/source-grant-export.ts)
checks the opaque credential and receiving delivery proof against current source
approval, Device/account standing, tenant and owner set. It shares the canonical
usage reader, binds cursors to the grant generation and fences queued bytes on
revocation. The receiving owner now records a separate requester-session consent for the
exact HTTPS source origin and credential generation. Its
[page reader](../../../src-server/analytics/recipient-source-read.ts) checks that
origin's public Station identity before sending the private narrow credential,
rejects redirects, and validates bounded pages through the shared contract
decoder. Source HEAD authorization and receiving custody/person checks fence
queued release; the receiving reader also requires the captured source mutation
revision rather than accepting a later snapshot. Rotation clears address
confirmation. Explicit receiving sync and bounded durable index/checkpoint owners
are described below; no background synchronization is implied. Live TLS and
installed/native qualification remain separate. Source rotation uses the same guarded mutation owner, with an expected
revision, bounded retained operation IDs and atomic hash/envelope replacement;
receiving materialization rejects revision rollback. Existing personal-token,
peer, MCP and F1 signing authorities
are not reused as analytics credentials.

The [analytics activation owner](../../../src-server/analytics/analytics-activation.ts)
binds private grants, receiving custody and export epochs to the physical home
and its recovery record. The [home archive owner](../../../packages/shared/src/station-home-archive.ts)
publishes fresh recovery provenance for normal restore and before destructive
in-place rollback; interruption preserves that negative fence. Runtime bootstrap
binds the private EventStore epoch independently of generic stream identity.
An unreadable startup activation disables private export until restart; it does
not stop generic Station startup. Recovery provenance grants no identity or
permission, and arbitrary raw clones or verified mirrors remain unqualified.

## AnalyticsSavedViews

The [saved-view store](../../../src-server/analytics/saved-views.ts) keeps definitions
in a private analytics file under the receiving Station. Verified person, tenant
and Station ownership are checked before reads and writes. Source IDs refer only
to that person's owned recipient metadata; they never grant a usage read.
Selection permits at most one connection per advertised Station identity.
Independent identities can overlap; differently identified clones are undetectable
and no cross-source deduplication occurs. This guard does not verify provenance.
Create IDs are idempotent, updates/deletes use expected revisions, and deletion
retains only a minimal ownership/revision tombstone rather than the definition.
The [routes](../../../src-server/routes/operations/analytics-saved-views.ts) reject
agent/plugin callers and body identities. Export returns a checked definition,
not usage or credentials. Runtime composition reuses the same analytics person
capture as enrollment and queries.

The [view contract](../../../packages/contracts/src/analytics-views.ts) supports up
to four source references with actual attribution filters, UTC relative/fixed
windows, previous/fixed comparison, grouping and canonical usage measures. The
[SDK client](../../../packages/sdk/src/client/private-insights.ts) uses scoped
transport and bounded decoders; [hooks](../../../packages/sdk/src/query-domains/privateInsights.ts)
partition every selection and principal. A source validation refusal invalidates
older snapshots across windows and remounts; an older in-flight success cannot
undo it. Only a newer successful source check can restore display eligibility.
Explicit retained-copy history can be dated and shown separately on service
failure while its validity remains; it never becomes a healthy/current result.

The [Personal Insights
component](../../../src-ui/src/components/monitoring/PersonalInsights.tsx) is
shared through the existing Insights dashboard, including Profile. It owns
source/date/group/measure/comparison controls, revision-aware saves and export,
unsaved-change guards, foreground sync/cancellation and progressive
receipt/price details. Saved outcome definitions use completed/aborted/failed
measures with engine/day grouping; the SDK checks `privateOperationalOutcomes`
and the mounted component displays per-source counts and unknown retained
coverage. The full consent-to-PostgreSQL/UI execution journey remains
unverified. Changed selections withhold earlier business rows until applied.
Controlled store/SDK/mounted/browser tests are separate from real source
sign-in, TLS, managed deployment, installed/native and release qualification.
Source enrollment UI and physical-home/recovery negative fencing are implemented
in the owners described here. Background sync, incident handoff, arbitrary
clone/mirror qualification and real two-Station acceptance remain open.

## PrivateUsageStorage

The [private receiver repository](../../../packages/telemetry-broker/src/private-usage-store.ts)
uses a separate PostgreSQL namespace and opaque storage capability; the operator
service can register an empty key hash but cannot read its facts. Its
[HTTP owner](../../../packages/telemetry-broker/src/private-usage-routes.ts) accepts
strict canonical page commits, checkpoint/receipt recovery, bounded historical
observation reads and owner erasure. Product/Lite queries never join this data.

Observation/checkpoint/receipt commits are atomic and expected revisions reject
stale writers. Retained operation evidence detects lost checkpoint state; schema
and capacity evidence fail closed. A recreated store changes receiver epoch,
while copied-backup restoration still needs explicit reconciliation. Retention
pruning runs through the existing receiver maintenance lifecycle.

The [canonical contract decoder](../../../packages/contracts/src/usage-export.ts)
preserves source facts, currencies and immutable pricing provenance without
creating another accounting model. The broker does not resolve persons or
validate current source grants. The receiving owner now supplies a page-bounded
Core consumer: it derives a private storage capability from owned analytics
custody, chooses only the current managed target, records exact write intent and
recovers by original operation receipt. The [bound
client](../../../src-server/analytics/private-usage-client.ts) exposes fixed
operations without keys/URLs in wire results. The managed target retains
operator permission only for empty-bucket provisioning; data methods use private
caps and a final source check. The recipient owner now retains short-lived
preparation requests bound to the actual receiving actor, slot, source
credential revision and managed companion custody. Separate Companion operator
GET/POST leaves review and prepare that exact vault without impersonating the
person. Provisioning allocates only an empty vault and capacity, without source
export, transfer, query authority, source credentials or usage data. The shared
installation lock excludes cooperating install/start/stop during bounded
operations and chunk release. Target and operator probes precede the final
source HEAD; synchronous local person/operator/preparation and held-lease
assertions run at dispatch and enqueue without an intervening await. A source
refusal after allocation withholds success without rolling back the empty vault.
Remote revocation after HEAD is outside this protocol's atomicity; external
Docker administration, filesystem replacement and daemon failure are outside the
cooperating lock guarantee. Preparation responses retain the actual person,
request, source fingerprint and credential revision, expiry, target custody and
current operator checks through first-byte and every-chunk release, using the
shared authority observation response guard. Reading a response never
reprovisions. Restart, expiry, changed authority or changed custody refuses the
request; subsequent person sync uses the already prepared vault. Real
HTTPS/person/PostgreSQL/UI enrollment, native execution, current visual
verification at 390px and 1440px in both themes, and publication remain
unverified. Account-bound Device access uses exact marked leaves in the existing
pairing-scope owner, not an analytics prefix. Generic account-bound
orchestration commands remain closed pending an execution permission policy;
session readability alone is insufficient. Expired outbox bodies are discarded
by runtime health housekeeping and sync actions, with only receipt expectations
retained. The private schema-v2 transaction now applies source invalidations
atomically with capacity, replay checkpoint and recovery receipt. It preserves
newer source captures and fences delayed older writes across windows. Existing
v1 data keeps its receiver epoch and starts replay conservatively at zero.
Missing journal witnesses refuse. Core's same sync action now replays one
bounded journal page before fact advancement, persists private intent and
recovers the original invalidation receipt. Its shared approved-origin transport
rechecks current source permission immediately before writes; retained gaps
return 410. Incomplete replay returns metadata for the next action. Completed
mutations restart the selected fact snapshot. The [private receipt
index](../../../packages/telemetry-broker/src/private-receipt-index.ts) now derives
a selected window in bounded transactions using shared canonical receipt
reconciliation. Its schema-v3 state witnesses progress/counts and never returns
partial-index rows. Core's receiving query pins the current source and captured
checkpoint, keeps private capabilities server-side and fences queued release.
Explicit continuations retain their snapshot during append-only updates;
retention and source withdrawal invalidate derived copies. The [grouped query
owner](../../../packages/telemetry-broker/src/private-usage-summary.ts) now
advances at most 1,000 normalized receipts per transaction, with atomic
accumulator/cursor state and no partial totals released. Schema v4 permits four
independent window caches and bounded per-index group/filter caches. It shares
row arithmetic with the existing interactive fold while retaining that fold's
separate cap. Principal-owned definitions and a shared personal Insights surface
now consume these results. End-to-end installed/native qualification remains
open. Focused PGlite controls prove transaction/HTTP behavior, not real
TCP/fsync, provider, native or release outcomes.

## ProductTelemetryReceiver

The Station-side [companion route](../../../src-server/routes/system/telemetry-companion-routes.ts)
is mounted under `/api/operator/telemetry-companion`. Its prerequisite read uses
the current operator authority at both sides of the asynchronous
[local container probe](../../../src-server/services/telemetry-companion.ts), with
an additional `orchestration:read` pairing scope. The bounded probe pins the selected
local Docker endpoint and returns the shared telemetry-delivery capability
shape. It launches no deployment and grants no artifact, export, source or
personal analytics authority. Installation and ingestion readiness are separate
from this host-capability observation.

The negotiated [parent-envelope check](../../../src-server/services/telemetry-companion-release.ts)
re-verifies pinned channel/source/version/host identity and the shared
[byte inventory, receiver provenance and deployment-image consistency checks](../../../src-server/services/telemetry-companion-artifact.mjs),
without inferring install authority. The
[archive preparation owner](../../../src-server/services/telemetry-companion-archive.ts)
adds a human-operator management POST with a caller operation UUID. Existing
operator identities act directly; other person devices need explicit
`telemetry:manage` promotion and current operator role. Home continuity and
ordinary operation grants do not confer companion authority. It records
private synced intent before download, exact signed size/digest checks and
retained failure receipts. It selects the URL from the signed envelope, accepts
no caller command/path/key policy, and never resumes a pending record or replaces
interrupted data. Receipt reads recheck operator authority. Its
[fixed-file materializer](../../../src-server/services/telemetry-companion-extract.ts)
rehashes the archive, reads fixed members through bounded tar stdout and writes
only private fixed paths. File/directory sync and full payload verification
precede the optional prepared-file receipt. The SDK and pane recover the same
operation after a lost reply or reopening; a pending receipt or lock is not
process liveness. Preparation activates no deployment. Conditional install/start
and product-view owners below compose separate admission and observations;
official qualification and the complete personal source enrollment/sync journey
remain unfinished.

The [conditional installation owner](../../../src-server/services/telemetry-companion-install.ts)
re-extracts authenticated archive bytes, requires matching profile qualification
metadata and current operator authority, and journals Docker effects under a
private server-generated namespace. It prepares service-owned secret copies and
creates stopped containers, retaining data and uncertain outcomes. Installation
receipts are historical operation results. The
[managed controller](../../../src-server/services/telemetry-companion-control.ts)
checks current local home/daemon custody against immutable Docker witnesses,
retained signing trust and snapshot/image identity before explicit start. It
uses exact owned container IDs, waits for authenticated storage readiness and
stops without deleting volumes. A copied cache, pending receipt or lock is not
current authority or liveness.

The [SDK lifecycle/query domain](../../../packages/sdk/src/query-domains/telemetryCompanion.ts)
provides captured-authority query keys, strict bounded response validation and
one-shot mutations. The [managed pane](../../../src-ui/src/views/developer/CompanionManaged.tsx)
requires explicit storage selection for installation, recovers retained operation
outcomes and derives controls from fresh runtime observations. The
[product view](../../../src-ui/src/views/developer/CompanionProductTrends.tsx) reads
Core-mediated received-product aggregates only after current runtime/storage
readiness. Core retains the receiver operator credential and verifies managed
custody/artifact identity before its fixed loopback query. Time/release filters
and bounded group pages preserve producer-clock, retention and unknown coverage
labels; failed refreshes hide earlier results. These are not personal usage or
billing. Mounted route/SDK/UI and simulated browser fixtures are distinct from
real receiver-to-rendered-view acceptance. Official qualified release production,
remote connection, managed upgrade/rollback and the complete installed journey
remain unfinished.

The [diagnostic qualifier](../../../scripts/qualify-telemetry-companion.mjs) exercises
authenticated component queries and same-volume diagnostic restart. Its
[source Station fixture](../../../scripts/lib/telemetry-station-export.mjs) additionally
boots the real entrypoint with private home/temp/process-registry roots, verifies
actual OTel boot and HTTP observations, and requires owned process settlement.
That source/component evidence is not installed-release qualification or an
installation permit.

**Purpose.** The optional [receiver](../../../packages/telemetry-broker/README.md)
accepts the shared disclosed product envelope. Its
[HTTP owner](../../../packages/telemetry-broker/src/app.ts) separates source ingest
and source-scoped receipt lookup from operator source management, storage health
and bounded received-observation trends. The
[PostgreSQL repository](../../../packages/telemetry-broker/src/store.ts) validates
compatible permanent tables and constraints inside every transaction, fences
revocation against ingestion, deduplicates retained source/event UUIDs, and
returns acceptance only after acknowledged durable commit. Database waits and
request concurrency are bounded; uncertainty returns a failure.

The [product incident query](../../../packages/telemetry-broker/src/product-incidents.ts)
folds retained product observations into bounded build/classification cohorts.
Core's managed controller keeps operator storage credentials out of the renderer;
its [incident-link routes](../../../src-server/routes/system/telemetry-incident-link-routes.ts)
and [private link owner](../../../src-server/services/telemetry-incident-links.ts)
store only explicitly supplied issue references under current installation and
operator authority. [The incident view](../../../src-ui/src/views/developer/CompanionProductIncidents.tsx)
refreshes before drafting/copying, and never publishes externally. These aggregate
reads do not expose private source incident detail or establish delivery coverage.

The separate [Lite boundary](../../../packages/telemetry-broker/src/lite-routes.ts)
accepts the foundation's strict `station_daily` contract through public source
IDs mapped to a publisher and its allowed channels, without installation
credentials. The ping's channel must be one the source lists.
[Lite storage](../../../packages/telemetry-broker/src/lite-store.ts) atomically
deduplicates raw pings and records bounded contribution arrays and dimension
jobs. Closed-day finalization uses grouped SQL in separately committed dimension
transactions; retries resume pending jobs and later batches erase contributor
associations for completed publisher/days, even if another publisher's dimension
fails. Retention commits independently. Operator `sto_` routes read exact daily
marginals and weekly sums; weekly contributor counts are contributor-days because
daily salts prevent cross-day deduplication.
The same Lite URL strictly dispatches fixed-enum `TelemetryFeedback`, binding
its publisher to the source. Migration 7 stores feedback separately with a UTC
arrival day and daily hash used only for publisher/action/day dedupe. Closed-day
erasure clears those hashes; retention deletes feedback at the 90-day cutoff.
Only operator daily/weekly responses include exact feedback counts, over retained
days including the current partial period. Public and publisher APIs exclude it.

Public and publisher views release only four closed ISO UTC weeks over ten
profile/adoption fields, excluding counters/friction. The fixed public domain
contains enum values and each publisher's operator-configured public versions,
registry IDs and channels, including zero-count values. There is no true k pre-filter.
Published counts sum distinct daily contributor keys per value (network-days),
so NAT undercounts installations. Sensitivity is 40 per added/removed ping;
ε=1/280 per count gives ε≤1/7 per added ping. A network contributing at most 40
coordinates per day has week sensitivity 280 and ε≤1; arbitrary traffic has the
conservative domain-based bound D/40, computed from stored publication cells. The ideal geometric mechanism
is pure ε-DP; HMAC and finite-precision sampling qualify this implementation.
Migration 6 atomically freezes each publisher/week marker, domain and noisy
estimates; re-finalization is forbidden. Keyset pages contain at most 200 cells.
Reads serve stored publications/finalized days without invoking finalization.
Failed daily/weekly jobs are isolated and recorded in operator diagnostics.
Publication waits for the captured cutoff's arrival fence. HMAC-signed,
publisher-scoped cursors are verified before caching; successful pages cache for
at most 60 seconds and reset at UTC midnight. Cached credential digests route unknown keys into pre-auth
refusal without storage; known product and publisher keys have per-credential
post-auth budgets and storage rechecks. A snapshot stale beyond 60 seconds
returns 503. See the [receiver guide](../../../packages/telemetry-broker/README.md#lite-observations)
for composition, fixed domains, key/publication custody and low-volume utility.

[Lite core](../../../packages/telemetry-broker/src/lite-core.ts) holds the
storage-independent Lite rules: validation glue, normalization and marginals
driven by `STATION_DAILY_FIELDS`, daily network keys, source parsing,
publication cells, cursors and response shapes. It is shared with the
[Cloudflare Worker receiver](../../../deploy/telemetry-worker/README.md), whose
[SQLite Durable Object](../../../deploy/telemetry-worker/src/receiver.ts) stores
nothing that comes from a client address, coded or not, and therefore counts
reports where the Node receiver counts networks. It refuses arrivals for closed
days, finalizes each day once, and adds an exact per-day insights view for its owner
dashboard.
Each receiver keeps only its storage adapter. The Worker implements the Lite
and public routes, not the Full-tier, private-usage or publisher routes.

**Composition and limits.** The
[Unix entrypoint](../../../packages/telemetry-broker/src/main.ts) admits private
operator credentials and composes the database pool separately from Station's
runtime. No endpoint is enabled automatically. This product namespace neither
collects OTel metrics/traces nor authorizes personal receipt synchronization.
Producer clocks and unknown delivery coverage remain explicit in queries;
installation hashes are not people. Retention limits deduplication, and deleted
rows do not guarantee physical database-file shrinkage.

**Evidence.** Focused HTTP mocks own parser/credential/admission behavior. The
[live qualifier](../../../packages/telemetry-broker/qualify.mjs) uses its own PostgreSQL
database to exercise commit/replay, revocation, capacity, corrupt live schemas
and stalled transport recovery. Its [Lite checks](../../../packages/telemetry-broker/qualify-lite.mjs)
also exercise strict rejection, operator-only exact counts, weekly fixed domains,
immutable publication, privacy, publisher isolation, stale credentials and
independent erasure during a blocked dimension.
Neither establishes persistent deployment,
actual Station execution, final-source backup/restore or native acceptance.

Disclosed Full product observations are a separate optional path with their own
inventory, destination, source credential and commit receipt. Identifier-free
built-in Lite daily aggregates use independent per-publisher sinks and send only after a confirmed choice. Plugin publishers default Off and require opt-in; plugin-chosen counts can encode identifiers, so plugin Lite is not identifier-free;
the bounded local ledger is diagnostic accounting, not a receiver commit receipt. They do not
become a person's usage accounting; that uses canonical usage receipts.
Current-process delivery health and content-free connection checks describe
their declared boundary, not complete downstream collection. See
[Usage telemetry](../../reference/usage-telemetry.md) for the contract.

## PluginTelemetryPublisher

[PluginTelemetryService](../../../src-server/services/plugin-telemetry-service.ts)
projects declared SDK counts through the authenticated kernel telemetry route.
[Admission](../../../src-server/services/plugins/plugin-telemetry-admission.ts) binds
selected immutable plugin code to the applied signature receipt, its verified
registry item ID and the operator's public-catalog classification. Declaration
validation runs during install before activation. Counts require a kernel-issued five-minute Pane capability bound to the namespaced registry/item identity, installation and declaration revision; plugin headers confer no attribution authority. Agents cannot count. Pane-marked and capability-bearing requests cannot raise tiers or write consent. Pane-context checks recognize explicit plugin/capability headers and prevent accidental or well-behaved SDK misuse. Same-origin plugin code can omit them, call shell APIs, raise tiers, mint tokens and read the shared query cache; isolation remains a separate platform item.

The service uses the foundation tier resolver, monthly identity helper, atomic
publisher daily state and shared bounded outbox. Plugin publishers default Off; plugin-chosen Lite counts can encode identifiers. A notice alone does not enable sending. Each plugin retains at most 16 live Pane tokens, evicting its oldest; the global cap remains 1024. Each publisher admits at most 100 count requests and 100 Full observations per day; Full sends are batched per flush and drops coalesce by publisher/day/reason. Daily reservations precede I/O;
there is no backlog or automatic retry. Current installation/trust, effective tier,
notice or Full receipt are checked before dispatch. The central uninstall
transaction retires persistent snapshots and receipts; runtime also aborts requests
already waiting to dispatch, with a synchronous final withdrawal fence. Rollback restores persisted telemetry state and allows fresh tokens, while a withdrawal epoch keeps earlier sends fenced. Explicit fixed-enum feedback can send before removal only while enabled; Off and DNT suppress it. Declaration literals and every DNS answer must be public; TLS is pinned to a validated address with redirects refused.
The [route tests](../../../src-server/routes/operations/__tests__/telemetry-events.routes.test.ts)
install a signed fixture, invoke the SDK and real kernel routes, and observe a
loopback receiver. They do not qualify a deployed broker or physical UI journey.
Distribution manifests and broker `plugin_daily` acceptance remain separate work.
