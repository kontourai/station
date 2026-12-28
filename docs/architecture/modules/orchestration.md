# Orchestration and providers

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [StationOrchestrationInstructions](#stationorchestrationinstructions) | Compose the Station tool guidance an Agent receives from the tools its session is actually offered. | `src-server/runtime/agents/station-orchestration-instructions.ts` |
| [SkillExperienceRuntime](#skillexperienceruntime) | Admit one pinned Skill selection at canonical turn boundaries and project immutable Session presentation history. | `src-server/services/orchestration/skill-experience-runtime.ts` |
| [SessionGoalModule](#sessiongoalmodule) | Inspect and control an exact live Session's advertised Goal capability. | `src-server/services/orchestration/session-goal-module.ts` |
| [SessionQueryModule](#sessionquerymodule) | Authorize and project one conversation from one ordered event stream. | `src-server/services/orchestration/session-query-module.ts` |
| [SessionMessageDelivery](#sessionmessagedelivery) | Put one message into another Session once: start a turn, steer the running one, or answer busy. | `packages/monument/src/session-message-delivery.ts` |
| [SessionDigest](#sessiondigest) | Account for a Session's turns from recorded events alone, in pages that never exceed a byte cap. | `src-server/services/orchestration/session-digest.ts` |
| [MilestoneFeed](#milestonefeed) | Answer, at once from the durable event record, which of the Station's operator's own chats ended a turn or need a person, for that one reader. | `src-server/services/orchestration/milestone-feed.ts` |
| [TaskLeadBinding](#taskleadbinding) | Bind a chat a person already started to the Task it will lead, between two turns. | `src-server/services/orchestration/task-lead-binding.ts` |
| [ConversationSessionLineage](#conversationsessionlineage) | Establish and inspect durable conversation-to-execution-session lineage. | `src-server/services/orchestration/conversation-session-lineage.ts` |
| [SessionCommandModule](#sessioncommandmodule) | Execute the closed session-command vocabulary and return an outcome with explicit receipt certainty. | `src-server/services/orchestration/session-command-module.ts` |
| [SessionLifecycleModule](#sessionlifecyclemodule) | Mutate one session lifecycle without racing provider turn startup. | `src-server/services/orchestration/session-lifecycle-module.ts` |
| [SessionTurnBoundaryAuthority](#sessionturnboundaryauthority) | Persist the one-way provider invocation boundary that lifecycle completion must not cross. | `packages/monument/src/session-boundary.ts` |
| [TurnDeduplicator](#turndeduplicator) | Give exactly one owner the right to create a client turn. | `packages/monument/src/turn-dedup.ts` |
| [AdoptionLedger](#adoptionledger) | Own attached-session adoption reservation, legal transitions, and atomic commit. | `src-server/services/orchestration/adoption-ledger.ts` |
| [RecoveryLedger and private CredentialApplicationFactory/Handle](#recoveryledger-and-private-credentialapplicationfactoryhandle) | Persist recovery dispatch truth and exact credential-application settlement. | `packages/monument/src/recovery-ledger.ts` |
| [CredentialRecoveryModule](#credentialrecoverymodule) | Sequence profile staging, replay, settlement, and compensation. | `src-server/services/orchestration/credential-recovery-module.ts` |
| [NativeModelStdioChannel](#nativemodelstdiochannel) | Retain bounded native request/delivery and terminal custody before authority composition. | `src-server/services/connections/native-model-stdio-channel.ts` |
| [MuseCodeAdapter](#musecodeadapter) | Run Muse Code sessions on `muse serve`, with `muse exec` as the per-turn fallback. | `src-server/providers/adapters/muse-adapter.ts` |
| [OutboundDispatchModule](#outbounddispatchmodule) | Queue and dispatch one offline message without replaying a possible provider effect. | `src-ui/src/lib/outboundQueue.ts` |
| [Workspace checkpoints](#workspace-checkpoints) | Capture turn-associated file snapshots and restore one through current workspace and caller checks. | `src-server/services/checkpoints/checkpoint-restore.ts` |
| [TerminalSessions](#terminalsessions) | Authorize Project/binding terminal operations and preserve bounded numbered output across reconnects. | `src-server/services/terminal/terminal-sessions.ts` |

## Follow one execution

How Station starts, observes, continues and stops agent work, and which owner
to read at each step.

An Agent is a working identity. Its engine executes it. Station's engine uses
providers; external engines own their agent loop. The reserved Agent
named Station can use a separately selected capable engine. An engine name,
Agent name, and transport name are not interchangeable.

Default Agents are persisted by the [Agent registry](../../../src-server/domain/agent-registry.ts).
Startup can adopt detected Claude Code, Codex, and Muse CLIs when their
sign-in is available locally. A deliberate removal is retained so
detection cannot undo it. Disabled and unavailable engines keep their Agent
records. Do not recreate the retired synthetic “virtual agent” model.

Prompt, skill, and MCP delivery varies by engine. Read the
[capability matrix](../../../packages/contracts/src/engine-capability-matrix.ts)
and [tool-policy delivery](../../conformance/tool-policy-delivery.md).
An external engine can receive supported Station context without giving
Station ownership of its native loop or every tool it executes.

| Step | Owner | What to inspect |
| --- | --- | --- |
| Select and resolve an Agent | [Runtime Agent registry](../../../src-server/runtime/agents/runtime-agent-registry.ts) | Identity, current engine binding, and availability |
| Start a Session | [SessionCommandModule](../../../src-server/services/orchestration/session-command-module.ts) | Start/reattach sequencing, command receipt durability, and uncertain provider creation |
| Invoke an engine and compose services | [OrchestrationService](../../../src-server/services/orchestration/orchestration-service.ts) | Real provider caller and its cancellation path |
| Admit a turn without replaying an uncertain effect | [Session execution coordinator](../../../src-server/services/orchestration/session-execution-coordinator.ts) and [durable invocation boundary](../../../packages/monument/src/session-boundary.ts) | Client-turn deduplication, provider acceptance, lifecycle exclusion, and retained uncertainty |
| Record and read history | [EventStore](../../../src-server/services/orchestration/event-store.ts) | Persisted events, projections, and replay |
| Change Session lifecycle | [SessionLifecycleModule](../../../src-server/services/orchestration/session-lifecycle-module.ts) | Transition ownership and concurrency with a new turn |
| Attach an optional Flow run | [Flow policy owner](../../../src-server/services/orchestration/flow-policy-sidecar.ts) | Explicit `metadata.flowDefinition`, eligible definition, evidence, and completion verdict. The public start command does not accept it, so no chat or Task can be started with a Flow today |

A Session can contain several turns. `idle` means a finished turn between
messages; `completed` closes the Session. `failed` and `canceled` are stopped
outcomes with different restart rules. Stopped, terminal, and resumable have
different meanings. The [lifecycle contract](../../../packages/contracts/src/session-lifecycle.ts)
owns those predicates and transitions. Preserve that distinction in UI,
approvals, retry logic, and completion reporting.

A conversation can outlive one execution Session. Continuation normally reuses
an at-rest Session; a terminal Session, ended/error engine binding, unsupported
per-turn model switch, or explicit handoff can require a reserved successor.
The [lineage owner](../../../src-server/services/orchestration/conversation-session-lineage.ts)
records that relationship. Reserving a child does not prove its engine started.
Compatible built-in returns can resume an earlier native identity with bounded
intervening context. Durable native ownership prevents old Session aliases from
mutating the transferred thread, and transfer requires confirmed retirement.
An ordinary follow-up after a native return also requires observed completion
of its seed-bearing turn. Failed or uncertain catch-up explicitly refuses the
follow-up instead of silently continuing without that context.
New history-seeded continuations and saved forks follow the same completion
fence, except that a definitively failed or stopped seed turn of an ordinary
(non-native-return) handoff or plain continuation is redelivered by a fresh
successor with a new full seed rather than refused. Known native identities are captured with the prepared invocation. A
first identity learned during the turn must come from its correlated engine
completion, never a later mutable carrier binding; a conflicting report cannot
qualify the seed. A carrier rebind cannot borrow another identity's completion.
The handoff fence runs synchronously again at provider dispatch, including
prepared-turn resumption, after any awaited continuation preparation.
A context-projection failure
retains the canonical terminal and leaves delivery unverified. Opening an owned
saved fork reports `fork-ready` before any provider Session exists.
Provider handoffs retain the Conversation; explicit forks create a new one.
The compact history contract reports these boundaries to tool and SDK callers.
A model change on a Session that never ran a turn stops that predecessor's engine
once the successor has started. The stop runs detached, so it neither delays
nor fails the send. It is decided again when it runs, under the Session's
lifecycle lock: a Session with turn facts, a dispatched or active turn, or that
is again the conversation's current Session is not stopped, so a turn accepted
first wins. A send that has resolved the predecessor but not yet dispatched is
not visible to that check.

Keep the records distinct: a Task records durable work; a command receipt records
acceptance and its durability; a provider boundary records possible execution;
canonical events record what Station observed. A successful command or completed
turn does not by itself prove a Task or review passed. Start failure can occur
after engine creation or during later binding work, and an indeterminate start may have no returned
Session object. Inspect the recorded state before deciding whether to retry. A start is
indeterminate only while something it launched may still be running; an adapter that knows
nothing is left says so, and the chat may start another. A failed start was never given a message.

Delegation carries parent identity, depth, tool restrictions, and approval policy.
Which restrictions reach the engine depends on its capability and tool-policy
delivery contracts; carrying metadata is not proof that every native tool is gated.
Workspace isolation chooses a shared directory or Git worktree; it is not a
substitute for execution permissions. A Flow Agents sidecar records process
state, not the Session transcript or an independent proof of completion.

**Review a change.** Follow the caller into the owning module and its tests. Check response loss,
restart, cancellation, and stale-provider outcomes before calling a start or
continuation successful. Use the [module map](../module-map.md)
for focused evidence. Real-engine compatibility and device delivery require
their own observations; fixture tests do not establish either.

## Durable Station Agent

The [runtime owner](../../../src-server/runtime/agents/durable-agent-owner.ts)
consumes `@kontourai/agent-runtime` through its root contract and explicit `/internal` host integration entry. Its retained SQLite connection uses shared immutable native text, compressed frame blocks, overwritten partial tails, indexed headers and per-turn change cursors. Completed output owns its checked partial prefix; admission and settlement schedule idle reclamation through protected typed reference counts and indexed expiry/garbage queues. Retention pauses while any turn is running; SQLite FULL commits remain synchronous. Terminal replay expires after seven days, leaving a compact refusing identity tombstone and synthesized expiry frames. Uncertain nonterminal turns retain evidence. Model prefixes flush at 16 ms, 64 KiB or 1024 parts; foreground projection transactions flush at 16 ms, 64 KiB or 1024 frames. Each frame keeps its identity. Owner checks and dispatch grants remain transactional. It is bound during
[runtime initialization](../../../src-server/runtime/bootstrap/runtime-initialize.ts)
behind the off-by-default **Crash-durable Station Agent** preview. The private
SQLite journal owns the conversation fence, tool/model receipts, approval
revision and deadline, cancellation request, terminal timestamp and transport
frames. Station retains current Session authorization and native output authority. The frame ceiling is 1,048,576 per turn, above the default 200-step/400-chunk workload. New turns keep provider chunk boundaries; recovery retains the layout recorded by the original turn. Capacity reserves error/terminal positions and yields a typed output-limit message with blocked turn state. Prompt additions for post-tool steers are captured before dispatch and replay without a fresh inbox claim.

[Recovery composition](../../../src-server/runtime/agents/durable-agent-recovery.ts)
waits for the original agent and Session, claims only a proven-dead owner, then
re-enters the actual framework loop. Completed tapes replay, unsafe interrupted
tools surface indeterminate results, and uncertain model dispatch never resends
automatically. [Foreground handoff](../../../src-server/runtime/agents/durable-agent-lifecycle.ts)
retains delivery and cleanup across disconnect. Explicit Stop requests
cancellation. If the relay closes first, the runtime owner publishes the
abort after the journal confirms cancellation. The receipt belongs to the
original invocation, so a later turn can keep running. Stable event identities
prevent duplicate receipts when the relay also observes settlement.

The native conformance suite is
`src-server/runtime/agents/__tests__/durable-agent-conformance.test.ts`; the
route-level disconnect control is
`src-server/routes/chat/__tests__/chat-primary-stream.durable-disconnect.test.ts`.
These use real framework loops and local SQLite with scripted model transport.
See the [package contract](../../../packages/agent-runtime/README.md) for supported
forms and the separate provider, performance and release boundaries.

### Experimental model durability package

[`@kontourai/agent-runtime`](../../../packages/agent-runtime/README.md) is a
private experimental workspace consumer of public Monument contracts. Its
model-only journal and real SQLite BLOB/projection adapters retain effective
framework entry/request bytes, fence proven-dead recovery and withhold native
success/tool-enabling output until completion commits. Its helpers construct
real VoltAgent and Strands VercelModel consumers with scripted-transport
conformance owners in the package. Actual tool bodies refuse and block the run. A drain applies its finite initial
outbox window across pages. Full settled replay expires after seven days.
Eligible records compact only on an authorized write to that exact generation,
after every required journal disposition is acknowledged and applied by the
SQLite sink. Protection lasts thirty days from the same settlement time,
followed by an irreversible expired-generation marker. Raw audit and BLOB rows remain retained; the replay
windows do not establish bounded disk usage. Current host authorization and
callback quiescence still govern effects and explicit cancellation.

Station also adopts the root's separately versioned agent-turn journal behind
the off-by-default **Crash-durable Station Agent** preview. The
[owner](../../../src-server/runtime/agents/durable-agent-owner.ts) fences
recovery; [recovery composition](../../../src-server/runtime/agents/durable-agent-recovery.ts)
reinstates current Session authorization, native authority, approval wait and
stream projection around the actual framework loop. Both adapters journal tool
intent and replay safety and consume completed model/tool tapes. Uncertain
model dispatch blocks automatic resend. Disconnect hands delivery and cleanup
to the owner; explicit Stop cancels. Terminal publication uses the recorded
invocation and event identity, including a crash between settlement and
publication. Approval deadlines remain absolute. New durable waits default to ten minutes; `STATION_DURABLE_APPROVAL_TIMEOUT_MS` configures new waits without renewing existing ones. New approval IDs include durable-turn
scope; legacy IDs remain attached to their recorded tool. Registry replies and
cancellations must match that pending Session. Publication consumes the actual
committed decision identity, including when an older ID is restored.

The package's older model-only consumer helpers retain their conservative
tool refusal. The new Station adapter conformance exercises actual native loops
with a scripted provider, separately from those helpers. It is not live-provider,
physical-crash, cache-benefit or release qualification. Text input is the preview's
supported admission form; unavailable configuration holds recovery.

The opt-in agent-turn writer uses packed delta/frame blocks and shared native text while retaining logical frame and provider chunk boundaries. Writer 12 tracks typed body references under a private connection permit. Indexed expiry/garbage queues drain in bounded idle callbacks after admission or settlement, pausing while any turn is running. FULL SQLite commits remain synchronous, so the cooperative work budget is not a hard wall-clock guarantee. Every terminal state retains replay for seven days, then a compact identity tombstone synthesizes the refusing expiry frames. Uncertain nonterminal turns retain their evidence. See the private package README for migration, work budgets, typed corruption/capacity and real-stream steer replay contracts.

## StationOrchestrationInstructions

[StationOrchestrationInstructions](../../../src-server/runtime/agents/station-orchestration-instructions.ts)
is a pure composer: from a capability description it returns short, bounded
sections (orchestration or delegated-child, Sessions, replies, Browser, devices,
tool loading), their joined text and a digest. The Session resolver applies
the Agent's switch and chooses the channel. The turn provenance fold exposes
the recorded text and delivery status.

**Interface and ownership.** Every tool name in the text is gated on the
`controlTools` set the caller passes, which `effectiveStationControlTools`
derives from the Agent's selection and `stationControlToolListable` at the
engine's assurance (`stationControlAssuranceFor`: Claude `bound`; Codex `bound`
when its bound channel carries the catalog, otherwise `delegated-custody`; ACP,
OpenCode, Muse and the Copilot SDK `delegated-custody`; other engines none). A
section with no offered tool is
omitted. A delegated session gets child instructions and can start another
tracked child when its recorded depth and inherited tool policy allow it.
That request stays on the current Station in the caller's Project or global
space. Station derives the parent and root from the caller's session record.
`list_delegation_targets` is available within the caller's Project scope.
Discovery on a saved Station still requires a bound operator.
Sections stay within 3,500 bytes and the whole within 12,000;
composition throws rather than truncating.

**Evidence.** The
[registry and composition tests](../../../src-server/runtime/agents/__tests__/station-orchestration-instructions.test.ts)
check every named tool against the real control catalog, the Browser tool names
and the discovery tools. The
[tool-choice case set](../../../src-server/runtime/agents/__tests__/station-orchestration-tool-choice.test.ts)
is a deterministic table of what the text names per session shape; it does not
measure model behaviour.

## SkillExperienceRuntime

[SkillExperienceRuntime](../../../src-server/services/orchestration/skill-experience-runtime.ts)
binds explicit foreground selections to the installed source owner and the
canonical Session turn. The package-content lease/journal and Skill scope owner
revalidate pinned source/dependencies; source admission wraps actual send, steer
and accepting request effects. The existing exact turn attribution mechanism
adds only the bounded retained-snapshot reference to an accepted `turn.started`.

[Immutable snapshots](../../../src-server/services/orchestration/skill-experience-snapshots.ts)
live in the same EventStore. Bounded history follows the existing conversation
lineage and Session read authorization. A snapshot without a canonical turn is
not invocation truth; removed sources retain inert history and fail future
admission. Rich pane actions additionally bind the exact current event and hold
the current `agents.invoke` grant. Presentation controls and package-defined
transitions create no second execution lifecycle.

The [contract guide](../../reference/skill-experiences.md) links author/schema,
foreground routes, storage and the independent rich example. Controlled route,
provider-bound and frame transport evidence lives in
`src-server/routes/agents/__tests__/skill-experiences.routes.test.ts`,
`src-ui/src/__tests__/framePaneHost.test.tsx` and
`packages/sdk/src/__tests__/skill-experience-pane.test.ts`. Those tests do not
establish a live model, native-device renderer or release receipt.

## SessionGoalModule

**Interface.** The [Session Goal contract](../../../packages/contracts/src/session-goal.ts)
defines observations, advertised operations and mutation outcomes for engine-
or Station-owned implementations. Unsupported, unavailable and indeterminate
are distinct. A Goal's completion never completes a Task or passes a gate.

**Ownership and authority.** The [module](../../../src-server/services/orchestration/session-goal-module.ts)
uses the exact current live adapter from Orchestration, refusing replaced and
read-only attached adapters. The [route](../../../src-server/routes/orchestration/session-goals.ts)
is behind the default-off Session goals preview. Reads use Session-read
authority; writes require a person and Session mutation authority. Both recheck
authority and adapter identity after provider I/O. SDK hooks partition data by
Station, authority and Session; Chat settings consumes the same capability.

**Current implementation.** The [Codex adapter](../../../src-server/providers/adapters/codex-goals.ts)
uses an already-owned app-server connection and validates native thread identity.
It supports read, save paused, pause and clear, with bounded waits and no
automatic mutation retry. An unacknowledged mutation remains pending after a
timeout. The [Muse adapter](../../../src-server/providers/adapters/muse-adapter.ts)
supports read, pause and clear on a `muse serve` Session and reports no
accounting figures; a mutation applies only once Muse's own `goalChanged`
confirms it. Reads never start or resume an engine. Activation and Station-managed
execution remain unavailable pending durable admission and recovery integration.

**Evidence.** [Route tests](../../../src-server/routes/orchestration/__tests__/session-goals.test.ts)
cover authorization and preview; [service tests](../../../src-server/services/orchestration/__tests__/orchestration-service.test.ts)
check replaced-adapter eligibility. [Adapter tests](../../../src-server/providers/__tests__/codex-goals.test.ts)
exercise a fake app-server pipe, timeouts and foreign native identity. They do
not establish installed-app or autonomous execution qualification. See the
[delivery plan](../../plans/integration-completion-program.md) for remaining work.

## SessionQueryModule

This is the read boundary for a Session’s messages and exact answer/input/result references. It keeps authorization and event interpretation together so routes and Knowledge readers do not each reconstruct a different answer. The [query implementation](../../../src-server/services/orchestration/session-query-module.ts) separates transcript replay from bounded Basis descriptors.

**Interface.** `read({ type: 'conversation', threadId }, authority, prefetched?)` returns a conversation with ordered messages, `not-found`, or `unavailable`. A caller that already read the Session's whole history in the same request (the conversation-open point read) passes those events as `prefetched`; the session lookup and read check still run, and only the second history read is skipped. The same module exposes exact `readAssistantTurn`, `readUserInput`, `readToolResult`, and `readAnswerBasis` operations. It has no mutation operation.

**Behavior.** The Implementation resolves the session, checks authority, then replays its events exactly once in stored order. An absent session and denied authority are both `not-found`, preventing disclosure. Title and messages are derived from that same event set. Exact assistant-answer reads require a normally completed, non-cancelled turn and return its latest eligible answer. Input and result reads use event identity, not transcript position. Basis reads use an exact descriptor-only turn window (at most 1,000 events and 128 KiB at the storage owner); raw replay fallback is rejected, and corruption has a separate outcome. Durable query failure becomes `unavailable`, not an empty successful read.

**Code and evidence.** `OrchestrationService` composes the Module from private session lookup, authorization, and event-reader Adapters. The migrated callers are the orchestration conversation route and `knowledge-store/adapters/conversation-store.ts`; runtime composition passes that same Interface to hosted callers. Quote-source, answer, tool-result, and Basis callers use the corresponding exact-read operation. The connected Chat inventory also reopens exact authored inputs through
`GET /sessions/:threadId/inputs/:eventId?turnId=...`, with route-level current
principal and Session checks adjacent to publication. Its selected-row reader
uses scoped SDK queries; bodies stay outside inventory descriptors. Other inventories remain with their owning modules. Conversation replay carries stored attachment references; the attachment route fetches retained bytes on demand. Large runtime event content is stored out of line in `orchestration_event_content` and the event keeps a typed reference ([event content spill](../../design/event-content-spill.md)); readers that owe exact content opt in to `EventStore.resolveEventContent` or join the table in SQL, and the session content route serves a body on demand under the window read's authority. The request content-binding route returns the server's single definition of what an allow must load (the request and its bound `tool.started` events) and the digest the gate expects. Internal binding and lifecycle readers select their event methods, and inbox existence gates use an authorized session point read. Lifetime usage keeps each session's fold in the event store (`orchestration_usage_projection_cache`) and refolds only sessions with events past a durable `global_sequence` watermark; delete and update triggers drop a session's fold whichever connection edits its events, and a missing, other-version or ahead-of-store watermark, or **Rebuild usage**, refolds every session (#373). Token, cost, activity, attribution and relay-mirror rules still belong to the shared usage fold. These caches hold read results, never authorization. The message-list route maps `not-found` to an empty list; exact-answer routes use non-disclosing refusals. The focused real contract is `src-server/services/orchestration/__tests__/session-query-module.test.ts`. **Do not reintroduce:** route-local authorization plus event replay, or expose the event store as a query Interface.

### Reading the Session inventory

Session and Agent run lists share a [read-only SQLite worker](../../../src-server/services/orchestration/session-inventory-worker.ts).
The worker reads the inventory, durable owners and revision in one
transaction and closes the connection before replying. It uses the same
ownership predicate and ordering as a single Session read. Ownerless rows
remain invisible to users. Archived and live-only Sessions use the store's
regular lookup. The inventory's owner facts stay private to that listing.
Changes to `provider_session_state` and insertion, modification or deletion
of `session.started` or `session.configured` events advance the revision in
the same transaction, including changes from a second connection. Each caller checks the revision on the writer before
using a result. A stale result triggers another read. The service still
applies its own live permissions and filters.

The service selects readable threads before sending projection work to
the worker. The [shared projection reader](../../../src-server/services/orchestration/session-projection-reader.ts)
folds the requested facts and counts events in one read transaction.
After each asynchronous read, the service checks Session visibility and
permissions again. The owning connection checks the latest event sequence
for each selected thread. Only changed threads need another projection.
The request can reuse raw inventory rows while their revision still matches.

Session lists also read [listing facts](../../../src-server/services/orchestration/session-listing-facts.ts)
in the projection transaction. These include conversation lineage and first
prompts, draft and receipt state, open requests, child history needed for
cold reconstruction, owned activity, pending cascade stops and wake-ups.
A receipt or schedule can change without appending an event. Each listing
therefore takes a new snapshot even if every projection is cached. The
service rechecks the selection, inventory revision and event sequences
before applying the result. It resolves local adapter bindings at delivery.
Agent run lists skip the extra queries.

Session list calls with the same authority and scope [share one build](../../../src-server/services/orchestration/session-read-coalescer.ts).
The key covers the deployment mode, principal, tenant authority, home
possession, selected thread ids and newest limit. The caller's declared
purpose is not part of the key. A call never joins a build that has already
started, because that build may predate the caller's own write, a peer's
write or a permission change. It joins the waiting batch instead. That batch
starts in a microtask, or when the running build finishes. Each key
therefore has at most one running build, and every result reflects the state
after its caller arrived. One caller receives the build itself. Every other
caller receives a copy made before any of them resumes. Cancelling one call
rejects only that call. The build stops when every caller has left. A key
does not admit a new build until the stopped build finishes.

No list result is kept after its build. The per-thread projection cache
remains the only reuse. It saves the projection of a thread whose latest
event sequence has not moved, never its permissions. Each build takes a new
listing snapshot and applies live permissions, receipts, archive state,
wake-ups and in-memory turn state. These can change without advancing a
revision. A build therefore refolds only changed threads, and a batch of
callers runs one build. [Coalescing tests](../../../src-server/services/orchestration/__tests__/session-read-model-coalescing.test.ts)
cover concurrent and arriving callers, peer writes, ownership changes,
cancellation and result isolation.

A summary marks a working folder Station made for one chat. To decide, a
build uses one [per-build classifier](../../../src-server/services/orchestration/no-project-chat-folder.ts).
The classifier checks the chat workspace root first, then the legacy home
root. These are separate on Windows and the same path elsewhere. It resolves
each root at most once, and only when a folder is not already inside an
earlier root. It resolves each distinct folder once. A root that cannot be
resolved rejects only folders that no earlier root matched. Its answers are
discarded with the build, so the next read sees the filesystem as it is
then. [Classifier tests](../../../src-server/services/orchestration/__tests__/station-chat-folder-classifier.test.ts)
compare it with the single-folder check, including links and separate roots.

An `/events` subscriber whose live buffer overflows falls back to
snapshots. The stream first replays durable events from the store in
sequence order. It then reconciles present state with a read model
snapshot. Later non-durable notifications only mark the state as changed.
A stream starts at most one reconcile per second. Changes that arrive
meanwhile fold into the next one, and durable pages still go first. The
interval is a minimum spacing, not a latency bound. A reconcile starts after
the interval and any earlier build, and the client's own reading rate also
delays delivery. The stream returns to per-frame delivery once a reconcile
completes with no new change. [Stream tests](../../../src-server/routes/orchestration/__tests__/read-model-coalescing.routes.test.ts)
induce overflow while a build is held. They check reconcile spacing,
durable replay order and convergence on a Session created after a snapshot.

[Conversation history](../../../src-server/services/orchestration/conversation-history-read-service.ts)
uses the same worker. It first [ranks rows](../../../src-server/services/orchestration/conversation-history-query.ts)
by owner, tenant, Environment and conversation. The service hydrates the
persisted Session once per row, checks live access and selects the readable
conversations. The worker then reads provider and model history, owned work
and the latest 1,000 events per selected Session, including archived tails.
It runs the [same lifecycle and model fold](../../../src-server/services/orchestration/session-summary-facts.ts)
as full summaries. Only summary fields and activity observations return.
History skips lifetime event counts and workspace folder classification.

A cold activity projection follows the whole conversation so a long turn
can remain active even after its start leaves the tail. The writer checks
each cold Session's latest sequence before installing that observation.
Only stale observations need another read. The service observes live
answerability, yields between rows and rechecks access before delivery.
Changes to history membership, owner, tenant, Agent binding or Session
lineage advance the inventory revision. So does every stored event, because
each one touches its Session row. When the revision has moved, the writer
compares the listed Sessions' owner, tenant, Agent, provider, status, model,
folder, control mode, latest configuration event and lineage, plus the
number of Sessions in the store. A difference or a changed personal owner
set discards the page. Timestamps and message counts can advance during the
read, so a streaming Session does not restart it. An unlisted Session that
changes owner during the read appears on the next one. [History tests](../../../src-server/services/orchestration/__tests__/conversation-history-read-service.test.ts)
cover these races, cursor order, archived reads and cancellation.

The [queue](../../../src-server/services/orchestration/session-inventory-reader.ts)
admits 64 consumers. Identical inventory and projection-only requests can
share a read. Listing facts and history reads belong to a single request. Aborting one request
leaves the others active. The last cancellation, a ten-second active read
timeout or closing the store stops the worker. A failed read propagates to
the caller. The next read can start a new worker.

In-memory databases and operations inside an existing transaction use
the owning connection. The serving thread retains indexed freshness
checks, attachment hydration, live authorization, initialization of the
schedule store and writes. Retention decisions still use a transaction on
the owning connection.

### Upgrading the orchestration database

Both startup and a direct EventStore open call
[upgradeOrchestrationSchema](../../../src-server/domain/migrations/003-orchestration-events.ts).
For a new, bounded SQLite change, append an entry to the
[ordered registry](../../../src-server/domain/migrations/orchestration-upgrades.ts).
Use the next consecutive version, a unique name and one statement per entry
in `statements`. Leave released entries intact. A correction gets another
version. Earlier migration filenames have overlapping numbers and do not
determine execution order.

The [runner](../../../src-server/domain/migrations/sqlite-upgrades.ts) takes
the SQLite writer lock before checking `station_schema_upgrades`. Each row
records the version, name, SHA-256 of the ordered SQL and application time.
An existing database without a ledger starts at the original idempotent
schema. Pending changes and their records commit together. A failure rolls
them back so reopening retries the same steps. A gap, changed digest or
unknown newer version stops startup. Use a compatible Station build or
restore a verified backup. Deleting history can replay data changes.
Both open paths check the inventory revision row and trigger definitions
before commit. A missing or changed trigger also stops startup.

The registry runs before the remaining legacy column checks and resumable
projection backfills. Depend only on the base schema and earlier registry
entries. Keep long backfills in bounded batches with durable progress.
For an incompatible layout or a move across files, use the
[home schema migration](../../../packages/shared/src/station-home-schema.ts)
and its backup and recovery protocol. A release predating this ledger
cannot enforce its version checks. Keep old readers working through the
rollback window before removing any old representation.

[Upgrade tests](../../../src-server/domain/__tests__/sqlite-upgrades.test.ts)
exercise both open paths, a competing writer, a failed multi-step upgrade
and a restart. Add a fixture with pre-upgrade data and assert the new
reader's result for every new step.

## SessionMessageDelivery

An agent that messages another Session must not deliver twice when it retries,
and must not start a second turn on a Session that is already running one.
[SessionMessageDelivery](../../../packages/monument/src/session-message-delivery.ts)
in `@kontourai/monument` owns the decision and record-before-effect sequence.
Station Control's `send_to_session` and delegated task result delivery import
it through the package's public root entry point; no server copy remains.

**Interface.** `deliverSessionMessage(ports, { threadId, text, mode,
deliveryId, decided?, recordDecision? })` returns `started`, `steered`, `session_busy`,
`no_active_turn`, or `indeterminate`. `decideSessionDelivery(mode, busy)` is the
pure rule: `auto` steers a running Session and starts an idle one, `start`
refuses a running one, and `steer` refuses an idle one. The module performs
no engine invocation itself: the caller supplies the ports for the busy check,
a turn start, and a receipted steer, each already authorized. Monument calls
those ports only after recording a new branch and maps their outcomes without
retrying another branch. Station retains the lifecycle fold, invocation,
authorization, key storage and result consumption. Its existing steer receipt table
is bound to Monument's `steerReceipts` commands; a pending claim is never
reclaimed, and only a matching unconfirmed digest can be confirmed.
The same public module supplies `conversationKeyDecision` and
`startUnlessDelivered` for inbox, foreground and delegated-result starts: the
host inspects the whole conversation before a successor Session can take the
key. A prior started turn replays, a live claim stays in flight, and an
expired or indeterminate effect is never started again. This
primitive adds no storage command or inbox. Recovery-ledger extraction remains open under #3565. Steer receipts use
Monument over the existing EventStore connection, including host rollback and
explicit thread deletion. The conversation inbox below separately persists steer text and placement. Separately, Station atomically records child-steer instructions and target-bound claims, retains key tombstones on Session deletion, and serves authorized instruction pages. See [child steering](../../reference/session-api.md#lifecycle-control-commands) and [instruction reads](../../reference/session-api.md#child-instructions-get-sessionsthreadidchild-workchildidinstructions).

**Provenance.** Station's `send_to_session` and delegated-result host callers
validate their server-owned sender and frame the message (`frameAgentMessage`)
through Monument's optional synchronous `prepareText` host port. Preparation
runs after the deliverable branch decision, before recording or effect. The
kernel imports no Station types or framing code; hosts without preparation
pass opaque text unchanged. The engine reads the sender's lines
quoted under a fixed header the text cannot imitate. The host stamps the same
sender on the turn's
`clientOrigin.sender` beside the unchanged `internal` actor, which is what keeps
`isPersonActor` false and a link in the message from granting `read_conversation`
access. The transcript projection reads the sender from that record, never from
the prompt, and unframes the text for display. The digest reads this sender
from the recorded start event. Engine-opened turns use the adapter's durable
`metadata.trigger: 'provider'` fact; projected assistant rows retain that
cause through settlement and rehydration. Phone transcripts show a compact
cause disclosure, while desktop incoming bubbles keep their sender treatment.
Exact send/receive navigation uses the recorded request key, reads at most
20 older pages to rule out ambiguity, and focuses a uniquely resolved record.
Missing, ambiguous and page-limit outcomes remain visible. The public
`SessionMessageAnchor` travels through the existing region outbox and Chat
binding as one consumed intent, with repeat activations keyed by its token.
Its parser requires a matching Session of 1–512 characters, sent/received
direction and a request key of 1–128 characters; invalid anchors grant
neither exact navigation nor conversation access. Delegation-result delivery
records the settled child Session as its sender on both start and steer,
while retaining the internal actor and the delegating owner’s authority.
Its text uses the same agent-message frame; declaring a sender kind grants
no additional access.
An internal turn with no sender still reads as unattributed, but when its
recorded `dispatchOrigin` is `delegation` or `automation` (and it is not
person-authored) the projection marks the row `stationOrigin`
(`stationTurnOrigin`), and the row names that flow, a delegated Task's brief
or an Automation run, instead of "sender unknown". It grants nothing.

**Idempotence.** `deliveryId` is the `clientTurnId` of a start and the
`clientInputId` of a steer, so the durable turn claim and the steer receipt
deduplicate a re-driven delivery. `decided` pins the branch a first attempt took
(recorded through `recordDecision` before its effect), so a re-drive never turns a
steer into a start because the turn ended in between. An engine without mid-turn
input answers the steer as `session_busy`, never as a start.

**Composition and evidence.** The
[route](../../../src-server/routes/orchestration/session-agent-control.ts) checks
the caller's scope and keys each request in the durable
[request-key table](../../../src-server/services/orchestration/sqlite-session-control-request-keys.ts)
(owned by `EventStore`, with the claim, quota and retention rules in
[`@kontourai/monument`](../../../packages/monument/CONTEXT.md)'s request-key commands)
before it reaches this module. `wait_session` observes
the same lifecycle fold the steer path reads through
[SessionTurnWaiter](../../../src-server/services/orchestration/session-turn-wait.ts),
which never acts on the Session. One waiter per Station also serves the
person's `station sessions wait` leaf (#3427), so their caps are one budget.
That leaf alone asks the waiter to report a turn a restart cut off
(`interruptedTurn`); `wait_session`'s answer is unchanged. The
[Session control guide](../../guides/self-configuring-agent.md#session-control)
distinguishes ordinary idle from a verified requested-work acknowledgement,
including the conservative untagged-history limit. Source tests are the
[delivery decision table](../../../packages/monument/src/__tests__/session-message-delivery.test.ts),
the [key table on SQLite](../../../src-server/services/orchestration/__tests__/session-control-request-keys.test.ts),
the [provenance chain from route to transcript and `read_conversation`](../../../src-server/routes/orchestration/__tests__/session-agent-message-provenance.integration.test.ts)
and the [mounted boundary matrix](../../../src-server/runtime/routes/__tests__/runtime-routes-station-control-session-control.test.ts).
Their presence is not an executed receipt against a real engine. See
[agent configuration](../../guides/self-configuring-agent.md#session-control) for the
tool-level behavior.

**Delegated task results (#3158).**
[DelegationResultDelivery](../../../src-server/services/orchestration/delegation-result-delivery.ts)
delivers a local child's result to the conversation that delegated it through
this module in `auto` mode. The `POST /delegations` route records ownership
only from a `caller-derived` delegation context, so the parent is the calling
Station Control session's own conversation, never an id the request names.
`caller-derived` covers every caller channel, including a copied or app-held
token. The route therefore also records the owner attribution the dispatch
carried: `verified-bound` only for a bound caller acting for an authenticated
owner, otherwise `unattributed-agent`. Delivery replays exactly that attribution
and principal, which is no more than `send_to_session` allows the same caller.
Child settlement is read from the persisted lifecycle fold
after the event bus publishes it, and again at startup. Each transition is one
durable row in `EventStore`, holding the text composed from the child's stored
output. A dispatched child turn that a Station restart interrupted settles nothing, so
it gets its own row instead, keyed by the recovery abort's event id: it tells
the parent the task was cut off and quotes no output, since that turn's text
cannot be attributed to the run without inferring an invocation from a turn
id; a turn the engine opened on its own gets none. Every transition row,
settled or interrupted, is the consumption record shared with `get_task`: the recorded
parent's read of its own child at rest consumes it. `interrupt_task` from the
recorded parent, or from the delegating owner in person, cancels it and
suppresses the one turn it stops. An interrupt that names a turn suppresses only
that turn, whether or not the log shows it yet, and it is suppressed even
if it completed normally. A turn not yet in the log when the interrupt arrived
is matched as the service matches its one pending interrupt (the next turn to
start, until a completion, abort or Session exit on the child's Session, or the
pending-interrupt TTL), and is suppressed only
if it did not complete normally. A transition found after a restart, rather
than as its terminal landed, never takes a suppression made since, and a turn
that runs after a restart never takes one made before it. A refused
interrupt, or one the orchestration service reports stopped nothing
(`no-active-turn`, for example a `turnId` that is not the running turn), undoes
only its own records: a row a read consumed or another interrupt also cancelled
stays closed. An engine without mid-turn steer leaves the row pending
until the parent's turn ends. A start is re-driven only into the Session it
named, and a row that keeps failing or stays unconfirmed is settled
`undeliverable` after five attempts. For a confirmed local delivery, Station publishes a **Sent to** entry marked
**Auto** through the canonical event writer. Its commit also marks the delivery
complete. The entry is separate from the engine's tool provenance. The outgoing
entry and the recipient's turn or steer share an exact navigation key when the
recipient recorded one. Older recipients can still open the Session. The
canonical writer's quarantine and discarded-draft checks apply to the record.
The same store records child requests that need the person. Session-message
subscriptions persist an intent before sending, then bind it to the exact
started or steered turn using the recorded delivery receipt. Pull request
status subscriptions consume the feedback poller's observations without
owning a feedback claim. They record each selected transition and its delivery
row in the same write transaction. Remote and SSH children and hosted Stations
do not use this local delivery. The
[route-level integration test](../../../src-server/routes/orchestration/__tests__/delegation-result-delivery.integration.test.ts)
and the [runtime composition test](../../../src-server/runtime/routes/__tests__/runtime-routes-delegation-result-delivery.test.ts)
use recorded start and steer effects, not a real engine; the integration test
runs its interrupt-outcome cases through the real orchestration service with a
test adapter.

A lifecycle at rest alone does not authorize a result. Before recording a
delivery and again before each effect, the host requires either the exact
invocation terminal disposition or a read-only disposition proving genuinely
inputless storage. Retained capture history, unavailable or contradictory proof,
and ambiguous legacy delivery identity hold the result. Output reads retain the
proved invocation; a reused native turn ID cannot supply another invocation's result.

**Held follow-ups (#3568).**
The chat dock can read and remove server-held entries through
`ConversationInboxMessages` and `useConversationInbox`, with captured request
authority and explicit unavailable and removal-unknown states. This does not
switch all composer follow-ups from the per-tab queue to server placement;
that routing change remains separate.

[ThreadInboxDelivery](../../../src-server/services/orchestration/thread-inbox.ts)
holds a person's follow-up for a busy conversation, so it is sent even if the
app that wrote it closes. `POST /chat` with `whenBusy: 'queue'` submits it when
the conversation's current Session has a turn open (the persisted fold or the
live coordinator) or earlier follow-ups are still waiting, and also when the
dispatch is refused before entry with `provider_turn_in_progress` or
`provider_session_starting`. A begun keyed refusal with one of those busy codes
returns `client_turn_settled` HTTP409 only when the same authorized inspection
of the original key proves its retained settlement. Other first definitive
adapter refusals preserve their original actionable error envelope even when
the key has closed; a subsequent authorized lookup or same-key retry reports
the retained closed-key409. A settled key is never queued again, and Station
does not automatically generate a replacement key. Fresh-input placement may
proceed after guarded interrupted
recovery when the actual durable possible-effect read is available/inactive,
the local coordinator is clear, and the shared structured anchor still names
the fold's open slot. A newer provider or legacy anchor keeps its normal busy
hold. That disposition supplies no wait ACK, result
receipt, invocation association or ordinary retirement witness.
Only a plain continuation qualifies: one the caller may read and change, whose target
names exactly the conversation's bound Agent and workspace
(`followUpTargetMatchesBinding`), from a sender placement would accept;
otherwise the send takes the live path. Inbox ids are canonical conversation
ids (`conversationOf`). The entry is a
[`@kontourai/monument`](../../../packages/monument/CONTEXT.md) inbox entry on
`EventStore`'s connection: idempotent by `clientTurnId` with a digest of the
sender and input, one `placing` at a time. An in-flight or unconfirmed
entry takes precedence, then steers, then follow-ups. Submission order is the
default. The sender can swap adjacent waiting follow-ups, or edit the text
in place while the observed text still matches. Placement runs after a turn
or Session-state event on the conversation, after each submit, at startup,
and on scheduled re-checks, including after a failure during placement.
Station makes up to 30 scheduled checks. Sending or accepting a new message
resets the count. While the owner decides whether a device is theirs, checks
continue past the limit. The first time that wait ends, Station starts the
count over once, even if the device later needs confirmation again.
An explicit promotion atomically withdraws a waiting
follow-up and admits a steer to the observed open turn. Otherwise, placement
starts the next turn. Before each start it rechecks the sender with the live
continuation's rule (`mayContinue`). `deviceMaySendChat` uses
`credentialScopeAccess` to check the sending device or personal access token
by id against the chat route's required scope. An account tied to either
must still be enabled and must not have signed out everywhere since the
message was queued. The check has three outcomes. A pending ownership answer
(`null`) keeps the message in place with its reason. If the device that made
a token changes owners or loses the right to send, Station refuses the
queued message (`false`). With permission (`true`), Station reads the turn
ledger for the key across the whole conversation
(`startUnlessDelivered`, `inspectTurnDelivery`): `started` is settled
`placed` without a send, `indeterminate`/`expired` is `unconfirmed`, a live
claim waits, and only a key no Session holds is started, through the same
`continueExecutionTargetMessage` continuation delegated results use, as the
recorded sender. Delegated results use `startUnlessDelivered` too, so neither
can send twice into a successor Session a continuation reserves, and every
live keyed continuation (`executeForegroundMessage`) applies the same rule
(`conversationKeyDecision`, through `inspectConversationTurnKey`) before it may
reserve one. Known original input is compared before replay: a changed model
conflicts instead of reserving a successor, while matching input (or legacy
unknown proof) can replay or join the earlier turn even after its Session ended. A start that
has not answered within ten minutes is `unconfirmed` (`start_deadline`) until
a later drive reads the ledger: `started` settles it `placed`, a key no
Session holds queues it again (Monument's `inbox.resolveUnconfirmed`). The
ledger is not read for it while the abandoned start is still running in this
process (a cold start claims the key only once its Session exists), so it is
never started a second time alongside itself.
Someone else's entry that may still be sent (`queued`, `placing`,
`unconfirmed`) is listed without its key, and `/chat` and
`/chat/:id/continue` refuse a send under such a key (`inbox_key_held`), and a
live send under a key the inbox is starting now, from before the start begins
until it answers, including past its deadline (`client_turn_in_flight`,
`inFlight`, the in-memory `startsInProgress` set): to its own sender, or to
anyone once the entry is dismissed (a dismissal does not end the start, so
the key stays refused until it answers or Station restarts). Both go only to a
caller who may read the conversation. An `unconfirmed` entry
is never sent again and holds the ones behind it until someone who may send to
the conversation dismisses it; only the sender withdraws a waiting one.
Refusal reasons are stable codes with fixed messages. The delivery lookup
answers `queued` for a waiting entry. `GET`/`DELETE /conversations/:id/inbox`
list it and withdraw it. `deleteThread` forgets a conversation's entries.
Hosted Stations have no inbox. The same machine now holds steer and display
kinds. Submission compares an optional expected head atomically with the write;
steer requires the observed Session-qualified head. Display is immediately
visible and never reaches the model. Display notes have a separate 50-note
capacity and expire after the seven-day settled retention period on the next
submission. Steer keys and dismissed uncertain claims retain their replay fence.

New steer rows persist the text, head and the observed turn's opening event
sequence before the durable claim. Both placement paths recheck that the
target is still current. An ended target settles as refused before any handoff.
Previously stored rows without a target retain their original placement rules.
Recovery settles a confirmed receipt or surfaces an unconfirmed handoff.
The current Station tool-loop hook calls
[inbox step preparation](../../../src-server/runtime/conversation/inbox-model-step.ts)
through VoltAgent's prepareStep after tools settle. The
[post-tool inbox owner](../../../src-server/services/orchestration/post-tool-inbox.ts)
refuses ambiguous runtime ownership without aborting the turn and unregisters
on stop. Prompt preparation leaves the claim in flight; the carrying model
request must return before memory, the canonical steer event and receipt are
recorded and the entry is settled. Tool-call IDs anchor the input before its
later model responses, even when earlier history is compacted. A request error
or an owning turn ending without acknowledgement settles the claim unconfirmed;
late callbacks cannot record it into a successor turn. The existing explicit
review/dismiss barrier then releases following input without a restart.
Delivery rechecks sender/placement policy and current turn confinement before
injecting the text, retains it in later model steps and records the acknowledgement. Other loops use the terminal boundary.
The UI renders server entries and an explicit Review and resend action.
New busy sends and outbox replay use whenBusy queue; replay retains its
background resource-admission class. Unscoped sessionStorage input is retained
for destination review and excluded from automatic drain and authority reassignment. The
[service test](../../../src-server/services/orchestration/__tests__/thread-inbox.test.ts)
restarts a real `OrchestrationService` and `EventStore` around a counting
adapter. The
[route test](../../../src-server/routes/orchestration/__tests__/thread-inbox.routes.test.ts)
runs `/chat` through the production foreground execution with a scripted
engine, including a Session that ends between a crash and its re-drive. The
[runtime composition test](../../../src-server/runtime/routes/__tests__/runtime-routes-delegation-result-delivery.test.ts)
covers the production ports for both deliveries. Runtime shutdown stops both
before the orchestration service shuts down
(`registerConversationDeliveryShutdown` in
[`runtime-shutdown.ts`](../../../src-server/runtime/bootstrap/runtime-shutdown.ts)),
so the `session.exited` events that shutdown publishes place nothing and what
is still waiting stays queued for the next start. Before that shutdown it
waits up to one second per delivery for a placement already in flight.

**Agent check-backs and job proposals.**
[AgentWakeUpDelivery](../../../src-server/services/orchestration/agent-schedule.ts)
holds the one-shot follow-ups an agent schedules into its own conversation
(`schedule_wake_up`), as rows on `EventStore`'s connection beside the agent's
job proposals (`propose_job`). The [route](../../../src-server/routes/orchestration/agent-schedule.ts)
reads the conversation and the sender from the verified station-control
caller (`resolveDispatchActor`), and the central guard refuses a body or a
cancel that names another conversation. Bounds are refusals, counted inside
the insert's write transaction. Timers are in memory: startup re-arms each
waiting row, and a due one is handed to the thread inbox above under a key
derived from its id, so it waits for a running turn and is placed as its
recorded sender with the conversation's existing permissions; a hand-over
repeated after a restart is accepted once. A proposal creates nothing: the
scheduler's `POST /scheduler/jobs`, from a person's own request naming the
proposal with exactly its job, claims it, creates the job and records it
approved. A check-back from an unconfined Session's unbound caller waits for
a person's approval (`needs_approval`), and every due check-back has the scope
rule decided again for its recorded caller before it is handed over.
Hosted Stations have no inbox and so no check-backs, and refuse proposals.
[The composition](../../../src-server/runtime/routes/agent-schedule-composition.ts)
builds the person gate, the delivery and the routes' ports; the
[authority test](../../../src-server/security/__tests__/agent-schedule-authority.routes.test.ts)
drives that composition through the real boundary, guard and routes per
credential channel, with a real thread inbox. A person reads a conversation
schedule with conversation read access; an agent may read its own.
Session read-model lists batch the earliest pending check-back time once per
request, emitting only `nextWakeUpAt` for readable conversations. The shared
work-status selector uses that fact for **Working · Waiting** after a turn settles;
approval proposals are excluded.

**Automation proposals (#4830).** `propose_automation_source` and
`propose_automation_rule` follow the same pattern for Automation sources and
rules ([decision](../../decisions/agent-proposed-automations.md)). The
[routes](../../../src-server/routes/orchestration/automation-proposals.ts) read
the conversation from the verified caller. Only a Session that acts for a
recorded owner may propose, and only from a calling turn that started with
the shared person mark (#4848). The calling turn is the Session's running
turn by its persisted lifecycle fold
(`OrchestrationService.stationControlCallingTurn`); it is `pending` while
`ClientOriginTurnPropagation.holdsTurnStart` holds a start not yet stored.
`proposingTurnId` decides, and the insert decides again inside its write
transaction for the same turn. The calling turn is inferred, not known: a
concurrent steer can clear a delegated continuation's reservation (known
race), and an invocationless legacy start can leave a Session stuck
`pending`; a turn-bound credential replaces the inference ([#4882](https://github.com/kontourai/station/issues/4882)). Everything else
refuses (fail closed), including a delegated result that continues in a
person's chat with `dispatchOrigin: interactive`.
[Validation](../../../src-server/services/automation/automation-proposals.ts)
checks the caller's dispatch scope and refuses `auto` approval and
authority-bearing keys. The only actions are `dispatch-task` and
`post-to-thread`. The latter must name the calling conversation. Station
checks that the chat belongs to the Station owner when the Agent asks,
when the operator confirms and again before the rule writes there. Station
records the untrusted-content mark (#3483) of the conversation, or of a child
it delegated to, with Station's plain description, as a row on `EventStore`'s
connection. It creates nothing. The chat schedule read lists open proposals
as `automationProposals`, with the conversation's current untrusted mark
(`untrustedContentNow`). A person's Confirm also needs the operator in
person. It reruns the scope rule for the recorded proposer and requires each
recorded Agent binding (slug, Project, definition digest and incarnation) to
match. The Agent identity lock holds across the store's creation and activation
writes. Confirm refuses an older proposal whose target lacks the incarnation
binding. It creates through `AutomationStore` under an id derived from the
proposal (`automationIdForProposal`), so retries and startup reconciliation
adopt rather than duplicate. It creates sources disabled and rules observing,
then attempts activation if the confirmation sets `enable`. The chat displays
the distinct save and activation outcomes after the open list refreshes.
Confirm also records the untrusted-content mark. The
[authority test](../../../src-server/security/__tests__/automation-proposal-authority.routes.test.ts)
drives the composition through the real boundary, guard, `EventStore`,
`AutomationStore` and untrusted-content ledger.

## SessionDigest

An agent deciding whether a peer Session is worth a full transcript read needs
a cheap account of it, and that account must be what Station recorded, not a
model's summary. [SessionDigest](../../../src-server/services/orchestration/session-digest.ts)
folds the recorded facts of a conversation's turns into that account for Station
Control's `get_session_digest`, and the
[route](../../../src-server/routes/orchestration/session-project-activity.ts) that
serves it also serves `list_project_activity`. The same module serves the
person-facing leaves behind `station sessions digest` and `station activity`
(#3427). They share the list and digest code through a viewer, which decides
visibility per Session: the agent's Project scope rule, or the person's
Project `view` action.

**Interface.** `EventStore.readTurnDigestFacts(threadIds, { beforeGlobalSequence,
turnLimit })` selects and aggregates in SQLite the facts of a window of turns,
newest first: the turn's `turn.started` (a steer is not a turn) with a bounded
prompt prefix, its last terminal event, a count of `tool.started` by tool name,
the path argument of a successful call whose own `tool.completed` reported an
`edit`, `delete` or `move` kind (and whether any call of the turn reported a
kind at all), and the `pull-request` rows the turn declared.
`EventStore.listThreadIdsStartedIn(projectId)` selects the threads that could
be in one Project's scope from their start records (`session.started` and `session.configured`, as the scope owner reads them), so the list narrows before
it folds; it is a candidate list, never the check.
`digestTurn(facts, children)` bounds each field and `fitDigestPage(turns)` takes
the longest prefix under 8 KiB, refusing (`DigestTurnTooLargeError`) rather
than serving a turn that alone exceeds it; a lineage past 500 Sessions is
refused the same way (`TurnDigestLineageTooLongError`). `encodeDigestCursor` and `decodeDigestCursor` carry the paging
position, the oldest returned turn's `turn.started` global sequence.

**Invariants.** Nothing is summarized and nothing is named that nothing
computes: a fact that was not recorded is absent, and a turn whose engine
reports no tool kinds says `filesReported: false` instead of implying no files;
and a turn with no terminal event is `open`, not
guessed. A Station tool's count also carries a bare-form `label` from
[`station-tool-phrases`](../../../packages/contracts/src/station-tool-phrases.ts)
(#3418). Each field is bounded and says when it was collapsed, so a page ends
for the byte cap, never by cutting a turn, and paging covers each turn once.
Delegated children are the Sessions Station derived as launched from the
conversation (`listSessionsNamingParents`, `stationDerived`) that started within
a turn's window (the parent is recorded per conversation, not per turn), and a child the caller may not see is not counted.

**Composition and evidence.** The route decides authority per Session before
reading anything: the owner-scoped read model, the shared scope rule
(`stationControlScopeRefusal` with the owner's Project `view` action), and no
remote host. A Session out of scope reads as not found. The status word is
`sessionLadderWord` in the
[session-attention contract](../../../packages/contracts/src/session-attention.ts),
the derivation the UI's status ladder also reads. The
[mounted matrix](../../../src-server/runtime/routes/__tests__/runtime-routes-station-control-project-activity.test.ts)
drives every caller kind against same-Project, other-Project, global, other-owner
and remote targets over real events, and the
[fold tests](../../../src-server/services/orchestration/__tests__/session-digest.test.ts)
pin the bounds. Their presence is not an executed receipt against a real engine.
See [agent configuration](../../guides/self-configuring-agent.md#project-activity)
for the tool-level behavior.

## MilestoneFeed

The Station's operator, following several of their own chats from a script or
a terminal, should not have to ask each one to learn that a turn ended or that
a chat needs a person.
[MilestoneFeed](../../../src-server/services/orchestration/milestone-feed.ts) is
a read, not a subscription: each request is answered at once from the durable
event record, and nothing is held between requests. There is no buffer, no
waiter, no slot, no timer, no hook into the code that writes events and no
state to lose in a restart. A follower is a client that asks again after a
pause.

**What a milestone is.** One stored Session event of a Session whose recorded
owner is the operator, in the Project the request names (the Project the
Session's own start record names, with no lineage or host-scope work):
`turn.completed` (`turn.finished`, or `turn.stopped` when the engine reports
it cancelled), `turn.aborted` (`turn.stopped`), `runtime.error` on a turn
(`turn.failed`) and `request.opened` (`person.needed`). The turn kinds are the
server's own terminal classification (`canonicalTerminalOutcome`) read as the
Session digest reads it (`digestTurnOutcome`). Pull request feedback belongs
to a conversation, not to one stored Session event, so it is not a milestone.
A row is the kind, the Session and the time Station recorded the event, and
nothing else: it names no conversation, because that is lineage work. Rows are
never dropped and nothing is counted. The
[contract](../../../packages/contracts/src/milestone-feed.ts) states the shape.

**One row per turn.** A turn is its first terminal event in store order. A
Stop writes `turn.aborted` at once and the engine may later write
`turn.completed` with `finishReason: cancelled`; the digest selects the last
terminal event, which changes after a reader has been given a row, so the feed
takes the first, which cannot. Whether a terminal event has an earlier one is
looked for among the 200 events of the same Session and turn that immediately
precede it, newest first, stopping at the first terminal one
(`readMilestoneTurnEnd`, through the existing `idx_events_thread_turn_sequence`;
no new index). **Limit:** a turn that records a second terminal event more than
200 of its own events after its first would produce a second row. Station does
not write turns that way. Only an event that would become a row (the operator's
Session, in the Project) is looked up, never one skipped for owner or Project.

**Cursor and bounded work.** A cursor is the event record's own position
(`global_sequence`), tagged with the record's identity; one that this record
cannot have produced is refused. One read examines at most 2,000 events after
its cursor, through `idx_events_global_sequence`
(`EventStore.scanMilestoneEvents`: an index-only range seek that stops after
the bound, then a range seek bounded by the last event it saw, with the
store's high-water mark read in the same read transaction). A window that is
not full reached the end of the record, so the cursor moves to the high-water
mark and `more` is false, even when the tail it passed was deleted. `more` is
true while the record has events past the returned cursor. Worst case, in
rows visited: 6 for the cursor and the Project's own record (the record's
identity and head, the head again inside the window's read transaction), 2,000
index entries for the window and 2,000 rows for its candidates, an owner lookup
and up to two Project lookups for each distinct Session with a candidate in the
window (3 x 2,000 at the extreme of 2,000 Sessions), and for each terminal
event that could be a row, at most `limit` (100) of them in one request whether
or not the lookback gives a row (the page ends before the next one, with
`more`), one read of the event and a lookback of
at most 200 index rows (100 x 201): at most
6 + 2,000 + 2,000 + 6,000 + 20,100 = 30,106 rows, and a few hundred in
practice. No lineage is read, whatever the Session's history.

**Whose Sessions.** A Session is in a Project only when its own start record
names the Project's id. A Session attached from outside Station records the
Project's slug and no id, so it is not in the feed yet: it produces no row, and
the cursor moves past it. Matching on the slug is not done, because a slug can
be reused.

**Archived events.** The read covers the events in the live table.
`ConversationRetention` (behind the `conversation-retention` Feature Preview)
moves a conversation's events to the archive only
after every Session of the conversation has been idle for the retention period
(`STATION_CONVERSATION_RETENTION_DAYS`, default 30, least 1:
[`oldEnough`](../../../src-server/services/orchestration/conversation-retention.ts)).
A milestone in a Session archived before it is read is not returned; when the
Session is reopened its events return at their old positions behind the
cursor and are not returned either. The read neither fails nor repeats across
an archived range.

**Admission.** The [route](../../../src-server/routes/orchestration/milestone-feed.ts)
decides first and synchronously, before it reads the query or looks up the
Project: the preview is on, the request is a person's own, it resolves (once,
through the resolver every orchestration route uses) to the operator, and it
has the owner's standing as the pairing records stand
([standing](../../../src-server/routes/orchestration/milestone-feed-authority.ts)).
Everyone else is one `403` `insufficient_scope`, whatever they asked for, and
every response the handler produces is `no-store`. Nothing the route decides
outlives the request, so a revoked device, a turned-off preview or a lost
standing ends a follower at its next read. A hosted Station does not mount the
route (one function, `servesMilestoneFeed`, decides it for the runtime
composition and for the tests, from the host's tenant registry and whether
hosted tenant execution is required); with the preview off the handler passes the request on and Station
answers as for any unknown path under the prefix.

Evidence: the
[read tests](../../../src-server/services/orchestration/__tests__/milestone-feed.test.ts)
write real events to a real `EventStore` and pin the kinds, who and which
Project, one row per turn, the cursor, the limit, the examined-events bound
(also past 2,000 unrelated events), the lookback bound (rows visited by a
terminal event after 5,000 events of its own turn, through the real GET), an
attached Session, a deleted tail, an archived range, a restart and the query
plans; the
[route tests](../../../src-server/routes/orchestration/__tests__/milestone-feed.test.ts)
drive admission (with the real principal resolver and the real standing
check), the headers of the handler's responses, the preview-off answer
against an unknown path, and the SDK over HTTP; the
[mounted matrix](../../../src-server/runtime/routes/__tests__/runtime-routes-station-control-project-activity.test.ts)
drives the operator and the CLI over real session records and the bound
through the real GET; a
[tool-list test](../../../src-server/tools/__tests__/station-control-no-milestone-feed.test.ts)
pins that no Station Control tool reaches the feed. None of them is an
executed receipt against a real engine.

Not built: holding a request open until something happens, pull request
feedback, scheduled runs, readers other than the operator, naming a
conversation on a row, reading archived Sessions, Sessions attached from
outside Station, a second terminal event of a turn more than 200 of its own
events after the first, a Station Control tool for agents in Station, a stream,
and hosted Stations.

## CoordinatorWakeDelivery

A person's coordinator Session (#3628) learns when their work needs them,
fails or finishes, without polling. Its product names live only in the UI copy
source ([`productNames.ts`](../../../src-ui/src/lib/productNames.ts)), which a
guard test enforces.
[coordinator-session.ts](../../../src-server/services/orchestration/coordinator-session.ts)
holds the designation and the wake, on the orchestration database.

**Interface.** `EventStore.coordinatorStore()` returns `designate`,
`undesignate`, `designation`, `designationForConversation`, and the item and
wake records. `wireCoordinatorWakes` subscribes to `NOTIFICATION_DELIVERED`,
maps each record through `coordinatorAttentionOf` (needs-input, failed and
done tiers that name a Session; a requested stop is left out) and hands one
framed turn per burst to `ThreadInboxDelivery.submit`. The person's
[routes](../../../src-server/routes/orchestration/coordinator.ts) read and set
the designation. The agent resolver's `isCoordinatorSession` requests the
coordinator's built-in Station tool servers
(`withCoordinatorCapabilities`).

**Invariants.** One designation per person and at most one person per
conversation; a second is refused unless the request says `replace`. An item
is recorded once per person and remembered for
`COORDINATOR_WAKE_DEDUPE_WINDOW_MS` (7 days), so a repeat in that window is not
sent; producers key items per turn or request, so only a replay can repeat one
later. Read access to each item's Session is decided again when a wake is
composed, and an unreadable item is dropped. A burst waits
`COORDINATOR_WAKE_COALESCE_MS`, and at most `COORDINATOR_WAKE_MAX_PER_HOUR`
wakes go per rolling hour: items past the cap wait for the next slot, and past
`COORDINATOR_WAKE_MAX_PENDING_ITEMS` a new item is refused. The coordinator's
own conversation does not wake it, nor does a delegated child's finished or
failed turn (#3158 already delivers settled turns); a delegated child that
needs the person does. The wake row is committed before the inbox call under a key
derived from its id, so a restart re-submits it and the inbox accepts it once.
When the inbox takes nothing, the items go back and the wake is tried again
after `COORDINATOR_WAKE_RETRY_DELAYS_MS`, within the hourly cap; the attempt
and due time are durable. Replacing, removing (`retire`) or deleting the
coordinator conversation withdraws the wakes still queued in its inbox in one
operation (`ThreadInboxDelivery.cancelQueued`) and clears the old backoff.
The inbox's sender policy (`placementRefusal`) checks each wake at placement:
a retired target, a wake queued over `COORDINATOR_WAKE_QUEUED_MAX_AGE_MS`, or
an unreadable Session refuses it. The routes' `delivery`
(`readCoordinatorDelivery` over `coordinatorDeliveryPorts`) says whether
wakes are blocked (#4051: last turn ended, boundary still held) and whether
the live Session still lacks the Station tools.
The turn replays the person's dispatch actor and an internal client origin.

The default-off `coordinator-session` Feature Preview gates all of this, read
at each branch. While it is off, the routes refuse (DELETE excepted), nothing is
recorded or sent, waiting items are dropped, and the designated chat gets no
coordinator tools or credentials; designations are kept. `station-runtime.ts`
binds it and hands it to the routes, the wake, Station Control caller records
and Project supervision.

The coordinator also keeps bounded, person-scoped conversation notes (the
working picture), part of Coordinator chat since the `coordinator-picture`
preview graduated on 2026-12-18. The bound designated caller writes through
Station Control; the person and coordinator reads recheck each conversation's
access. Finished notes expire after seven days. Deleting a conversation
removes every person's note about it (`forgetConversation`). An unreadable
note is hidden and kept, but a full picture drops the oldest note its person
can no longer read to admit a new one (the route passes the person's read
check, not the narrower coordinator scope). Removing a designation keeps the
notes; the person's read returns none until the next designation. Every wake
asks the coordinator to update them. The `coordinator-session` preview and
normal caller scope gate the operation; the picture is authored context, not an
authoritative live status. For older clients, the preview catalog lists
`coordinator-picture` as on and `graduated: true` wherever the notes are kept
(`createFeaturePreviewRoutes`' `coordinatorNotes`).

For an already-running coordinator, the Claude adapter refreshes its own MCP
server set before the next turn. Other supported engines use the normal
conversation continuation path to start a successor, carrying the native
cursor or an admitted transcript seed. The successor reservation records the
tools-restart reason atomically, and a started Session exposes it to the chat.
Station Control and Knowledge credentials added solely by designation recheck
the designation on every call and are revoked across the conversation's
Sessions on removal or replacement. A process-local generation fences a late
provider start; an independently Agent- or Project-authored server retains its
separate credential. A Claude Session with an earlier coordinator credential
starts a successor after re-designation.
An engine that cannot carry a coordinator's tool server (it declares tool
servers unsupported, or takes only a chat's default Station tools:
`deliversAuthoredToolServers`) remains selectable and the
card and chat show the limitation; no host-wide Codex reload is used.

**Composition and evidence.** The runtime mounts the routes and the wake in
`runtime-routes.ts`, withdrawn on a hosted Station (`servesCoordinatorSession`).
Tests: `coordinator-session.test.ts` (designation across a restart, coalescing,
the hourly and pending caps at max + 1, exclusions, restart hand-over),
`coordinator-wake-dispatch.test.ts` (a worker's turn ending reaches the
coordinator's engine once, on ACP and a Claude-provider seam),
`coordinator.routes.test.ts`, `session-agent-resolution.test.ts`, and
`coordinator-tools-successor.test.ts` (real service and store with a fake
Codex adapter; it does not establish live provider behavior). The preview's
wiring: `runtime-routes-coordinator-preview.test.ts`,
`station-runtime-coordinator-preview.test.ts`,
`runtime-initialize-coordinator-preview.test.ts` and
`context-efficiency-runtime.test.ts`.

## WorkClaimStore

A Session in a Project says what it is on so peers do not duplicate it.
[WorkClaimStore](../../../src-server/services/orchestration/work-claims.ts) holds
those claims in the orchestration database for Station Control's `claim_work`,
`renew_claim` and `release_claim`, the claims `list_project_activity` shows per
row, and the UI's Session-row chip.

**Interface.** `EventStore.createWorkClaimStore({ maxActivePerClaimant })`
returns `claim`, `renew`, `release` and `listUnexpired(query)`, where a query
narrows by scope, Task and claimant Sessions or conversations.
`createActiveWorkClaimReader` and `composeActiveWorkClaimReader` add the
claimant's liveness, read from the runtime's Session state
(`readWorkClaimantStates`), and expose `listActiveClaims({ projectId, taskId? })`
(`projectId: null` is the global space), the read a Task brief composes. It
applies no caller's authority; a route that answers a caller decides that
caller's reach first.

**Invariants.** A claim is information, not exclusion: no claim refuses
another. The claimant is the verified caller's Session and its conversation,
never an argument, and only that claimant renews or releases it. "Active" is
derived when read and never stored: unreleased, unexpired, and its claimant
(the conversation's current Session) not ended (`workClaimSessionEnded`:
closed, dead or completed, or no record). A claim keeps the scope its claimant
had when it claimed. Bounds are refusals: a claimant's active claims, the paths
of a claim and the UI's read each have a maximum.

**Composition and evidence.** The
[routes](../../../src-server/routes/orchestration/session-work-claims.ts) take the
claimant and scope from the verified station-control caller and stamp the Task
from the Session's room execution binding; the
[activity route](../../../src-server/routes/orchestration/session-project-activity.ts)
attaches each row's claims in the caller's scope. Claims are Station-local
because the pinned Flow Agents assignment contract is exclusive, has no renewal,
and stores its record beside the repository, and host-provider selection is
still open upstream (kontourai/flow-agents#1436); this store is the seam a
Flow-backed one would stand behind. The
[mounted tests](../../../src-server/runtime/routes/__tests__/runtime-routes-station-control-work-claims.test.ts)
drive every caller kind against same-Project, other-Project, global and
other-owner targets, and the
[store tests](../../../src-server/services/orchestration/__tests__/work-claims.test.ts)
pin expiry, renewal, release, the bound and the Task scope. See
[agent configuration](../../guides/self-configuring-agent.md#work-claims) for the
tool-level behavior.

## TaskLeadBinding

A Task's own start binds its Session to the Task before the engine runs. This
owner writes the same room execution binding for a chat a person already
started, so the chat can lead the Task.

**Interface.** `OrchestrationService.bindConversationAsTaskLead` answers
`bound` with the Session, `waiting`, or `refused` with a reason. The Task store
records which chat will lead and passes those records in through
`bindTaskLeadWishes`; `settled` reports the outcome back and can be called again
after a crash. `permission` answers whether exactly that record is still pending
and its person may still continue the chat and change the Task.

**Invariants.** The binding is permanent, so a chat leads one Task at most, and
every check is repeated under the chat's lifecycle lock just before the write,
`permission` included. A definite no is refused as `not-allowed`; a read that
fails keeps the record. A chat that is bound already is reported as bound
without asking for permission. Nothing starts, stops or interrupts an engine. A
running reply is waited for: the record is tried again when the reply ends,
before the chat's next turn, by itself after 30 seconds and then at pauses that
grow to five minutes, and after a restart once interrupted turns are settled.
What cannot end by itself is refused: a failed start that may have left an engine running, a turn whose
outcome is unknown, or a next Session that never started. A subagent's, an
automation's or a side chat cannot lead, and Hosted has no such binding. A
failed attempt never fails the chat's turn.

**Evidence.** The [module](../../../src-server/services/orchestration/task-lead-binding.ts)
has [unit and store tests](../../../src-server/services/orchestration/__tests__/task-lead-binding.test.ts)
and [service tests](../../../src-server/services/orchestration/__tests__/task-lead-wish.service.test.ts)
for a chat at rest, a running reply, the next message and a restart.

## ConversationSessionLineage

History listing, execution-provider presentation and accepted-model lookup use
canonical `orchestration_conversation_sessions` mappings. They do not infer a
Conversation from event metadata when that mapping is absent. The accepted-model
read seeks only the mapped Sessions through its partial receipt index;
Environment identity uses a separate partial index on Session and descending
sequence. These indexes keep absent metadata and unrelated histories from
turning each displayed row into an event-log scan.

A conversation is the continuing human thread; an execution Session is the engine instance serving part of it. [Lineage](../../../src-server/services/orchestration/conversation-session-lineage.ts) records their immutable order. [Continuation policy](../../../src-server/services/orchestration/conversation-lineage.ts) decides whether to reuse the current Session or reserve a successor.

**Interface.** `establishInitialSession` records the legacy root,
`sessionsForConversation` returns immutable ordinal lineage, and
`reserveNextSession` atomically chooses one child when the current session
cannot take the next turn.
`backfillLegacySessions` is startup-only composition work. No caller receives a
table operation, SQL handle, or an ability to select a current session.

**Behavior.** This additive slice preserves
`orchestration_conversation_history.thread_id` as the legacy conversation id.
For every persisted provider session it writes at most one ordinal-zero mapping
whose conversation and session ids are equal. The unique session identity and
per-conversation ordinal make repeat startup and concurrent Store instances
idempotent only when every immutable lineage fact matches. A session claimed by
another conversation, an occupied ordinal, or a changed immutable fact fails
with a typed conflict instead of being accepted as an existing mapping. It
copies only an existing provider-session identity and creation
time; a history row without a provider session remains intentionally unmapped.
The unique predecessor index means concurrent continuation attempts receive the
same reserved child instead of creating sibling execution sessions.

The name a person gives a conversation is its own row
([migration](../../../src-server/domain/migrations/034-conversation-names.ts)),
keyed by conversation id, beside the automatic title in the history row. Every
title read prefers it (`conversationNamesForThreads`, the history page's join
and the `conversationName` option of the Session summary), and no title writer
touches it: prompts, title generation and prefix renames keep working on the
automatic title underneath, which is what a cleared name returns to.
`canUserRenameConversation` is the one rule for who may set it.

A conversation keeps one live execution session (#2540). A turn's outcome
is independent of a provider handoff: handoffs append execution Sessions to
the same Conversation, while explicit forks create separate Conversations.
Compatible built-in engine returns reuse the earlier native identity with
bounded intervening context. The private durable native-ownership tables fence
old aliases and require confirmed engine retirement before transfer. The compact
history contract preserves ordered provider boundaries and explicit fork
ancestry; neither a return request nor lineage alone proves native identity.

An ordinary follow-up after a native return requires observed completion of
that handoff's seed-bearing turn. A failed or uncertain catch-up refuses ordinary
continuation before reuse or cursor resume; it does not reopen the accepted-start
boundary or automatically resend context. The same synchronous handoff
check runs at the final provider-effect boundary for fresh dispatch and prepared
resumption, so a native rebind during awaited preparation cannot borrow proof.

New cursorless continuations and history-preserving context starts also pin
text and source cutoffs before provider start. The
[context-start fence](../../../src-server/services/orchestration/conversation-start-context.ts)
uses the [completion witness](../../../src-server/services/orchestration/conversation-context-seed-witness.ts)
for the exact prepared invocation, terminal event and required native identity.
Known native identities are captured with the prepared invocation. A first
identity learned during the turn can be witnessed only by the correlated engine
terminal; conflicting observations do not qualify delivery. A later mutable
carrier rebind cannot borrow that acknowledgement. A failed witness projection
rolls back only that derived update; the observed canonical terminal remains
independently persistable. These private projections remain in the existing EventStore. A consumed start
boundary is not a delivery acknowledgement; uncertain or failed seed delivery
refuses ordinary reuse. A handoff (not a native return) or a plain continuation
(no deliberate context boundary) whose seed-bearing turn definitively failed or
was stopped does not strand the conversation: the next ordinary turn starts a
successor Session with a freshly pinned transcript seed of the whole
conversation, never the failed Session's native cursor, and a stopped
redelivery is redelivered the same way. So is either one whose start the
engine refused (`session.exited` with `start-refused`, not started since, and no
turn): nothing carried its seed. An open or uncertain seed turn, a
failed boundary seed and a failed fork seed stay refused, except the reset a
person's **Start again** records, which is redelivered like a plain
continuation.

A start that failed and may have left its engine running holds the chat
(`heldSessionStart`): every send is refused with `session_start_held`, before
the inbox, so waiting messages stay in order and the person learns why.
`ConversationLineage.continuePastHeldStart` is the only way on. A Session that
never existed gives up its place in the lineage (`releaseUnstartedReservation`),
taking any reset or handoff reserved for it along, and the chat then continues
through the ordinary `continue-from-history` reset: a new Session, never the
engine's saved conversation. `OrchestrationService.startChatAgain` first stops
the old engine if its adapter still has it, and drops whatever it reports later.
Start again works only for a chat Station has a record of. One whose first start
failed has none, and its message begins another chat instead.
An unstarted reset opens as the chat did, also when its start failed. One left
`indeterminate` takes no send, so it opens only while Start again can move past
it.

A plain continuation's reserved Session has no marker. The transcript reads
through its predecessor only while that Session has recorded no start,
configuration or turn. One that did needs its own authorization.

The context-delivery refusals above carry the closed
`conversation-context-unavailable` code. Deliberate empty context and the
framework's native memory companion retain their separate contracts.

[Saved fork context](../../../src-server/services/orchestration/conversation-fork-context.ts)
is an owner-scoped immutable copy with an independent Conversation identity.
The fork route reads its source through
[`readConversationForkSource`](../../../src-server/services/orchestration/conversation-lineage.ts),
the same authorized whole-Session read a handoff's carried history uses
(including rows an earlier fork copied in), before any stored Agent record,
and cuts it at the branch-point turn. Its size is read from SQL first (event count and
stored bytes, out-of-line content included), after authorization, and a history
past the fork read bound is refused before any payload loads. The copy keeps messages whole within its
2 MB bound and only their text past it.
A fork request may mark the fork as a side chat of its source
(`relation: 'side-chat'`, behind the `side-chats` Feature Preview, on a
person's own request, into the source's own Project): the saved context and the
fork provenance carry the marker, and nothing is appended to the source's
stream. A request naming another Project is refused 409
(`sideChatOtherProject`) after the source has been read and authorized.
The marker is a `relation` column of the saved context row (migration 031, which
adds `relation` and `branch_point_turn_id`), written in the reservation's own
statement. `readConversationForkProvenanceBatch`
reads a side chat from that row (indexed by source), so the source's `forkedTo`
list does not depend on any event of the source, and survives its archive. A
source lists at most 50 side chats, counted from the column inside the
reservation, so no snapshot can free a place. Rows saved by earlier development
builds, before the column, read as ordinary forks and are not migrated (nothing
has shipped). The conversation list rows and the
conversation point read return the marker beside fork provenance only while the
preview is on (`gateSideChatMarker`); `read_conversation` and every other read
never carry it. With the preview off the gate asks the store not to look at side
chats (`includeSideChats: false`), so those two reads run `main`'s statements
and a side chat has no fork facts in them. The read-marker version source asks
for no side chats whatever the preview says (a version uses no fork fact), as do
the legacy fork lookup and the legacy replay-seed check; the nested-side-chat
refusal asks for them, and `read_conversation` (the reference read) takes the
store's default, which includes them, so it names a side chat's parent and branch
turn with the preview on or off, without the marker or `sourceSessionId`. The
saved title is an ordinary fork's
(`Fork of …`). A source's
ordinary facts are listed in stream order whether or not it has side chats; the
side chats follow, in creation order, and a deleted unsent side chat leaves no
fact. A side chat's list fact is made of its row's own columns (`relation`, and
`branch_point_turn_id`, written in the same reservation): no inventory read
loads a fork's snapshot, and a damaged snapshot cannot change what is listed,
counted or marked or break a read of another conversation. The fact does not
carry the answering Session. Reading the damaged fork itself is
`main`'s behaviour for any fork, marker or not: the point read answers as it
always did for a fork whose saved context is unavailable.
Opening it returns `fork-ready` without inventing a provider Session. First send
creates the actual Session and carries the saved text projection; canonical
refresh combines copied parent rows with subsequent runtime turns. Deletion
before first send tombstones the context under the lifecycle guard before file
cleanup, so failed cleanup cannot reactivate the seed.

A conversation continued from a paired Station is saved the same way.
`POST /agents/:slug/conversation-imports` in the
[conversation routes](../../../src-server/routes/chat/conversations.ts) builds the
fork context from the sender's bounded text history
([peer-conversation-handoff](../../../src-server/services/peers/peer-conversation-handoff.ts)).
Its source identity names the other Station, so it never resolves to a
conversation here. The sending side is the
[peer chat routes](../../../src-server/routes/environments/peer-chat-routes.ts)'
`conversation-handoffs` leaf, which reads history through
`ConversationLineage.readConversationCarriedMessages`.
The [source check](../../../src-server/services/orchestration/conversation-station-handoff.ts)
requires a settled Session eligible for another turn. Pending sends, uncertain
provider starts and queued follow-ups hold the handoff. The source checks the
destination's public handshake without a credential, then rechecks read access,
the ordered Session IDs and each Session's event sequence before sending the
copy. A new turn invalidates the copy even if it finished during the handshake.
The original conversation remains independent. The destination starts a new
provider Session only when the client sends the first message.

A [reviewed patch](../../design/chat-composer.md#continuing-a-chat-on-a-paired-station)
can accompany the saved text. The source reads the latest completed turn's
checkpoint pair with the caller's Session authority. The receiver stores
quoted context for the first turn. An Agent that already reads history from
Station memory still receives that extra context once. No native Session
or Git state is imported.

Native-fork persistence has a separate, fail-closed recovery boundary. Its
[private SQLite intent](../../../src-server/services/orchestration/event-store.ts)
joins the existing Session-start claim before invocation. A possible native
effect cannot be published as a replay fork or deleted as an unstarted context.
Committing a native child binds its exact owner, workspace, Agent, tenant,
identity and canonical started/configured/fork facts in one transaction.
Event and lineage observers run only after the outer commit is confirmed;
rollback or an uncertain commit publishes no live success.

Recovery reads verify the retained receipt and current stored child separately.
They admit SQL byte and row budgets before transferring payloads, and bind reads
to the runtime's original Request, principal, current credential scope and
release lifetime. The cached activity path accepts only already-warm singleton
source/child lineages with an actual child-work report. Cold caches, growing
lineages and missing affected tenant facts refuse without loading history or
inventing an empty seed. A warm observation is not activation authority.

This is a persistence and read foundation, not built-in native-fork dispatch.
Retained native attempts still return a context-unavailable response at the fork
route, including after a successful warm read; they cannot fall through to
replay success. Native provider activation, general successor-lineage recovery
and live provider/account qualification remain separate work. Ordinary saved
replay forks retain their existing behavior.

A turn's outcome
never ends its session. A finished turn rests it `idle` (at rest and reusable,
not the terminal `completed`), and a failed or stopped turn rests it `failed`
or `canceled`. Once required context delivery is confirmed, the next turn runs
in that session, with its engine still resident, or restarted in place from its
resume cursor. A child is
reserved only when the current session cannot take the turn:
- it was explicitly closed (terminal `completed`);
- its engine binding is `closed`, `dead`, or `error`;
- the engine cannot apply a requested model switch per turn;
- an explicit handoff or a context boundary asks for one;
- what an external engine was launched with (its Agent, tool servers or
  connection) was replaced and the engine cannot resume; the old engine is
  then stopped. A resumable one is instead parked by the turn's dispatch and
  restarted in place under the current configuration.

One caller never takes a child: a stepped automation's turns ask the
resolver for `sameSessionOnly`. Wherever one of the reasons above would
reserve or start a child, the resolver refuses instead
([`ConversationSameSessionRequiredError`](../../../src-server/services/orchestration/conversation-same-session.ts)),
before it reserves, retires or starts anything. Such a turn also names the
Session it belongs to (`expectedInboxSessionId`), so the resolver refuses it
as well once the conversation's current Session is another one, including a
child that has already started
([steps](../../design/automations.md#steps)).

The conversation-open read reports that decision for the next ordinary turn
without reserving anything (`nextTurnStartsSession`, from
`ConversationLineage.nextTurnStartsSession`, #4179): the first two reasons, or
a reserved child that has not started. A model switch depends on the send that
asks for it and is not counted. It reports nothing for a turn the send would
refuse: a handoff awaiting its target, or a continuation, fork, or handoff
context delivery not yet completed on the current Session. The composer only
predicts a new Session when the open read describes its current child and
permits continuation.

An authorized, unstarted empty-context reservation opens as
`fresh-context-ready`. The predecessor's messages remain in Conversation
history and the next ordinary send starts the reserved Session with fresh
engine context. The read publishes the two reservation identities separately
from a current Session or execution binding. Claimed, cancelled, and
indeterminate boundaries do not receive this ready state.

`OrchestrationService` parks an at-rest engine left unused past
`idleSessionParkAfterMs`, provided it is at rest, has no active turn or reported running child work,
has a saved resume cursor, and is not known to lack resume support. "Unused" is
measured from the later of the session row's `updatedAt` and the engine's latest
event, so a backgrounded subagent's progress keeps its engine. An adapter that
implements `hasOpenEngineWork` also vetoes the park while its engine still runs a
task it never reported an end for, whatever the child-work record says.
Parking stops the process but absorbs its exit, so the session stays dormant
rather than ending: the next turn restarts it in place. No worktree, claim or
room effect fires. The same check guards the recovery replay into a failed
Claude turn and the relaunch for full access, so nothing below reaches them.

A Session that is finished by design does not wait for that threshold.
[`FinishedSessionParking`](../../../src-server/services/orchestration/finished-session-parking.ts)
watches every turn terminal the service commits. It parks the engine
`finishedSessionParkAfterMs` (15 seconds) after the turn settled when all of
these hold:

- The Session's newest turn a send produced was unattended: `dispatchOrigin`
  `delegation`, `automation` or `task-dispatch`, or `unknown` in a Session
  started as a delegated child whose context Station derived or attested (a
  delegator's `continue_task` follow-up records no origin). A turn the engine
  opened on its own (`metadata.trigger` `provider`) does not decide.
- No person has, or may have, sent into it. Counted as a person's: a turn
  start placed `interactive` or marked person-typed, every steer (a steer
  inherits its turn's origin, so a person's steer from an unmarked surface
  reads as the turn's) except a child's result Station steered in (Station's
  internal actor with the server-stamped `delegation-result` sender), and a
  turn start with no origin this build recognises (history from before the
  field). Engine-opened turns do not count.
- The engine's adapter declares `openEngineWork: 'complete'` and its
  `earlyParkRefusal` gives no reason. Only Claude declares it. Claude runs
  with `includeHookEvents`, and Station's own hooks are SDK callbacks that
  report no hook events, so any reported hook is one Station did not install
  (user, project, local, plugin or managed): from then on that engine refuses,
  since an `async` or `asyncRewake` hook can outlive the turn. It also
  refuses on a Claude Code older than the one this was checked against, or
  one whose `init` reported no version. It refuses
  while it has a housekeeping task running (`skip_transcript`, such as a
  post-turn memory save), while its last `init` reported any MCP server that
  is not one of Station's in-process (`sdk`) servers or reported none, and
  while its scheduled wakeups (CronCreate, ScheduleWakeup, a loop) are
  non-zero or unknown. They are unknown before any Stop hook reported
  `session_crons` and after any scheduling-tool call until one does again;
  a turn that ends through StopFailure runs none. The refusal is read again
  under the lifecycle lock. Codex, whose background command processes nothing
  tracks, and ACP engines, whose own tools can run processes Station never
  sees, do not declare it, and neither does any engine until it can.

So a delegated child, a dedicated Automation run or a Task dispatch nobody
typed in qualifies when it runs on Claude with only Station's own MCP servers
and hooks, scheduled nothing, and has no housekeeping running. Not seen: a
hook that is configured but has not fired in that engine (nothing of it is
running; one that fires only after idling, such as an idle `Notification`,
does not fire once parked, as after the idle park), and a process a command
leaves running after its tool call returned without making it a background
task. The park is the idle park
with that grace as its threshold, so every refusal above still applies under
the lifecycle lock. An engine event after the settle restarts the grace. A
delegator's follow-up or a queued inbox entry starts a turn, which the park
never stops, and that turn's own settle decides again. A refusal leaves the
engine for the idle sweep.

On a personal Station, the five-minute sweep keeps the four most recently
active eligible chats warm until ordinary idle expiry (30 minutes) or memory
recycling. It can park older chats after two minutes without activity. A
burst of replies can therefore leave more than four engines running. The
next message in a parked chat pays the cost of restarting Claude.

Only persisted Claude Sessions whose latest sent turn was interactive qualify.
Station excludes delegated children and Task-bound Sessions. It requires a
cursor the adapter recognizes, the same complete work reporting and
`earlyParkRefusal` check as a finished run, and no pending provider or
inbox follow-up. Before stopping each engine, the sweep checks activity and
eligibility again under the Session lifecycle lock. The
[parking tests](../../../src-server/services/orchestration/__tests__/finished-session-parking.test.ts)
exercise selection and in-place resume.

An explicit `idleSessionParkAfterMs` disables the warm chat limit. Zero
also disables the idle sweep and finished-session park. Ordinary idle expiry,
memory recycling and recovery keep their existing checks.

`isSessionLifecycleStateAtRest` answers "is this session doing anything";
`sessionLifecycleOutcome` is the one lifecycle-to-outcome mapping.

A model change on a Session that never ran a turn also names it for retirement.
The stop is `OrchestrationService.retireNeverRanSession`, decided under that
Session's lifecycle lock: it refuses a Session with turn facts, a dispatched or
active turn, or one that is the conversation's current Session again. A send that
has resolved the predecessor but not yet called `dispatch` is not visible to it.

A child reservation is not an engine start and carries no caller-controlled workspace,
owner, tenant, cursor, or transcript fact. Those remain composed by the
foreground/orchestration seam from the immutable predecessor binding.
Conversation closure and multi-session event/history aggregation remain outside
this Module. Readers aggregate through the lineage order it records: the
conversation event window and the conversation message read
(`conversationSessionIds`) both cover every Session, oldest first.

**Code and evidence.** `EventStore` composes the
private SQLite persistence Adapter at startup and while it first persists a
provider session. `OrchestrationService` uses its intent-shaped EventStore seam
to reserve one child only after it has observed that the predecessor cannot
take the next turn; foreground execution starts that child with copied binding/cursor or
a bounded transcript fallback. Real SQLite fresh-store, legacy-backfill,
rerun, uniqueness, concurrent reservation, and preservation proof lives in
`conversation-session-lineage.test.ts`; lifecycle-backed service proof lives
in `orchestration-service.test.ts`. **Do not reintroduce:** raw lineage-table
access from routes/services, event/cursor rewrites, inferred workspace
ownership, or an implicit change to completed-session behavior.

## SessionCommandModule

The dormant [Ensemble preparation owner](../../../src-server/services/orchestration/ensemble-presets.ts)
reads the selected preset and holds its file identity and caller binding
through local inventory resolution. It assembles member briefs with
observed Agent, Engine, and model bindings. Catalog validation of authored
model options, authentication in the selected context, and launch
admission have separate owners.

The dormant [Ensemble preset inspector](../../../src-server/services/orchestration/ensemble-inspection.ts)
uses the same holder to project authorized roster and model declarations.
It returns the exact source digest and checks the original file identity
before handing out the observation. Member briefs and private source details
stay with the preparation owner.

The [CLI Session group owner](../../../src-server/services/orchestration/cli-session-group.ts)
is reachable through the personal Station's **Session groups** preview. It
captures the plan before acquiring the storage lock and reserves each member
start before invoking authorized Task dispatch. Flow owns dependency readiness
and claims. Station checks the creating credential and exact reserved Session
and first-turn IDs at the provider boundaries. A missing receipt leaves the
reservation occupied. Cancel targets an accepted initial turn and checks
authority again before interruption or escalation. A zero dispatch allowance
closes admission at creation. The allowance counts reserved member starts.
Dollar, token, and physical-attempt caps are unavailable in this preview.

The [retained activation owner](../../../src-server/services/orchestration/orchestration-service.ts)
serves context sync through the personal Station's Session groups preview.
The group journal reserves one operation and checks each completed member
before admitting an attempt. The retained owner waits for the previous process
exit and resumes the same persistent personal Claude Session with wildcard
tool denial. The adapter qualifies the launched runtime before accepting the
turn. The owner reads the exact terminal event and requires confirmed release
before returning its receipt. An uncertain activation remains fenced until
explicit teardown. A matching group operation can read its stored receipt
without another send.
The [service tests](../../../src-server/services/orchestration/__tests__/retained-session-sync.test.ts)
exercise restricted activation, authority withdrawal, and exit custody.

Starting a Session crosses two boundaries: an engine may start, and Station must record the command’s result. The [command owner](../../../src-server/services/orchestration/session-command-module.ts) reports those facts separately; losing a receipt must not invite a second engine start.

**Interface.** `execute({ type: 'start-session', input }, context)` is the closed caller Interface. It always returns one of `accepted`, `rejected`, `failed`, or `indeterminate`, together with a receipt and `receiptStatus: persisted|unavailable`. `accepted` has a persisted accepted receipt and a session. `rejected` and `failed` report whether their terminal receipt is durable. `indeterminate` covers uncertain provider creation as well as missing accepted-receipt durability; a Session is included only when one is known. The server-only `executeInternal` also carries recovery, Task dispatch, owned-workspace, and portable-execution admission capabilities. Those options are not accepted from public command JSON.

**Behavior.** The Module initializes and records dispatch before launch, then starts, attaches, and binds before persisting `accepted`. For an attributed fresh start, the service binds the prepared owner for command authorization while the adapter's startup event is pending. The first turn can proceed during publication retries; durable ownership and public read access still depend on persisted events. The command check continues to refuse other callers and prefers the durable owner once available. A fault before the provider call can return `failed`; a terminal receipt persistence fault returns `failed` or `rejected` with `receiptStatus: unavailable`. After a session effect, an accepted write/readback fault returns `indeterminate`, never overwrites the accepted attempt with `failed`, and must not be retried automatically. A durable readback matching command ID, thread, command type, and accepted status turns a write-success-then-throw into `accepted`. Ordering and receipt-fault classification stay inside the module. `failed` is not a universal proof that no engine started: ordinary errors in later attachment or binding work also use that outcome. Those failures (recording the start, attachment, the post-start currency check for an aborted start or a replaced adapter, and binding) revoke all Session MCP credentials and attempt to stop the newly started engine. A failed or timed-out stop logs the cleanup failure, preserves ownership and the original error, and retires only a replaced adapter; unrelated Sessions on the current adapter survive. The orphaned Session is recorded as failed (`session.state-changed` to `errored`, binding status `error`) and quarantined, so it refuses every command until its engine's own exit lifts the quarantine; no per-Session process kill exists. Inspect the known Session and receipt rather than inferring retry safety from that word alone.

For an adapter that announces `session.started` before its start returns, acceptance also awaits that start’s durable event. Built-in adapter queues report announcements synchronously at enqueue, independently of consumer progress, and refuse a second active iterator. EventStore closure revokes the service’s consumer and registry subscription; failed runtime initialization shuts down the retained orchestration service. An announced, uncommitted start returns a typed indeterminate failure immediately on consumer loss or settlement by a different service. A committed start retains accepted truth after a later stream fault. A recoverable stream fault settles only a lost announcement already pulled by that consumer; other pending starts keep waiting across its restart. The wait uses a per-thread commit signal and the five-second background publication budget. The same event-settlement hook ends the interim start owner and resolves the commit waiter: only an appended event confirms creation. A declined, abandoned or faulted announcement returns `indeterminate`; expiry does too. Failed-start cleanup settles any interim owner even if provider teardown fails, retaining the Session handle for inspection. Deferred announcements retain their existing acceptance and owner-fallback semantics. The contention, timeout, deferred-owner and failed-stop regressions live in `src-server/services/orchestration/__tests__/start-owner-publication-contention.test.ts`.

**Code and evidence.** `OrchestrationService` composes receipt, session-state, launch-policy, and binding Adapters; orchestration routes and Station Control tools use the public Module. Receipt initialization, dispatch recording, accepted persistence, terminal persistence, and exact readback are total at this Interface: warning observation is best effort and cannot make `execute` reject. Evidence lives in `src-server/services/orchestration/__tests__/session-command-module.test.ts`, `orchestration-service.test.ts`, orchestration route tests, and Station Control tool tests. **Do not reintroduce:** exported callback bags, route-specific start sequencing, an untyped command string, a receipt fault that rejects `execute`, or an automatic retry of `indeterminate`.

### Harness question interaction

`packages/contracts/src/input-request.ts` owns `station.input-request/v1`
(#3390); `@kontourai/station-shared/input-request` owns reading and the one
content validator. Provider normalization
(`src-server/providers/adapters/harness-questions.ts`) maps Claude
AskUserQuestion, Codex requestUserInput, the ACP extension requests
Cursor's `cursor/ask_question` and Grok's `_x.ai/ask_user_question`, and
Muse's `userInput/request` (single or multiple choice; free text only on a
single-choice question) into a form on the canonical
request event, and the MCP edge maps a tool server's elicitation the same
way. SessionCommandModule validates content against the current event's form
before the adapter, which checks it again against its own copy, translates it
back to the harness. Stored pre-#3390 `questionnaire` events read as the same
form.
Optional Codex requests carry `blocking: false` through resolution and
snapshot projection so they do not pause or revive turn progress.

The lazy InputRequestRequest captures the scoped SDK transport and exact
event identity. InputRequestCard renders every form (inline on desktop, in
`RequestSheet` on a phone), marks invalid fields and owns submission. For an
engine's own questions its IndexedDB draft owner keys non-private answers by
the verified durable authority namespace and exact request; transport epoch
changes fence the rendered card without discarding that authority's draft.
Private answers are excluded from drafts and masked as typed. Approvals render
their `decision` options through InputRequestDecision and keep their own
authority path. The transcript keeps one `input-request` record per request
with no tool row, taking its outcome from `request.resolved`. This boundary
does not redact engine history or establish engine acknowledgement.


### Turn dispatch origin

Each `turn.started` a send produces records who caused the turn
(`dispatchOrigin`, #4512): `interactive`, `task-dispatch`, `delegation`,
`automation` or `unknown`. Station classifies it when it admits the
`sendTurn`, never from a request body or an engine. The same classification is
passed to server-owned turn admission observers, which is how the Automation
runtime admits a person's own turn into an automation Session (#4511). A server caller passes
its own classification in the dispatch's internal options
(`dispatchOrigin`); without one, `classifyTurnDispatchOrigin` in the
[orchestration service](../../../src-server/services/orchestration/orchestration-service.ts)
reads a person's client (operator or paired device) as `interactive` and
anything else as `unknown`. Who passes what:

- The delegation start, and any foreground send carrying a delegation
  context Station derived or attested (`executeExecutionTargetMessage`, by
  its `caller-derived`/`runtime-attested` provenance; Station Control
  `send_message` arrives through `/chat/delegated`), pass `delegation` when
  it starts a new conversation (including one whose id the send names but no
  Session holds yet, #4830; an unreadable lineage counts as new) or the
  conversation's current Session is
  itself unattended (`OrchestrationService.sessionDispatchFacts`: bound to a
  Task, or a Station-derived delegated child); an agent's message into a
  person's own chat passes `unknown`. A requester's own `direct-claim`
  context never counts.
- A scheduled Automation's first run on its dedicated conversation passes
  `automation` ([`scheduledDedicatedStartPort`](../../../src-server/runtime/routes/conversation-start-ports.ts)).
- The conversation inbox's placement ([`inboxPlacementStartPort`](../../../src-server/runtime/routes/conversation-start-ports.ts))
  uses [`inboxTurnDispatchOrigin`](../../../src-server/services/orchestration/thread-inbox.ts)
  over the entry and the placing Session's room execution binding, first
  match wins: an Automation action's entry is `automation`; then the
  origin the Station sender wrote on the entry (`dispatchOrigin`: a
  scheduled run's `automation`, a person's memory Continue or Task review
  send `interactive`, an automatic memory continuation the killed turn's
  own origin, coordinator and Project supervision wakes `unknown`);
  then a person's entry is `interactive`; a delegated child's result
  (server-stamped `delegation-result` sender, also delivered through
  `delegationResultStartPort`) is `delegation` when the parent Session is
  itself unattended (bound to a Task, or a delegated child whose first
  start carries Station's provenance stamp; an in-place restart after a park
  does not repeat the stamp), and otherwise takes the parent's own
  newest non-result turn's origin (`readSessionDispatchFacts`), so a
  person's chat stays `interactive`; Station's other entries (a
  Task question wake, a check-back) are
  `task-dispatch` on a Session bound to a Task and `unknown` elsewhere.

[`ClientOriginTurnPropagation`](../../../src-server/services/orchestration/client-origin-propagation.ts)
stamps the value. A classified origin holds an early start back until the
send is accepted, as a client origin does, and an engine-supplied value is
dropped. Readers use `turnDispatchOrigin` from
`@kontourai/station-contracts/runtime-events`, which reads a missing or
unrecognised value, including every event persisted before the field, as
`unknown`. Steers and engine-opened turns carry none. The value is the
admitting Station's claim: a `turn.started` mirrored from another Station
carries that Station's, so restart recovery must act only on this Station's
own Sessions. The [approval guardian](../../../src-server/services/approvals/guardian-conversation.ts)
reads it only as a routing fact (#4827): an `interactive` newest turn is what
lets an external engine's guardian escalation ask a person. It never reads the
field as authorship, because a child's result delivered into a person's chat
is `interactive` too. Authorship is a separate, positive mark: the same
propagation stamps `authoredBy: 'person'` only for a send or steer that a
composer route proved a person typed (`personTypedRequest`), or that such a
route queued on the inbox, and drops any value an adapter supplies.
[`isPersonAuthoredTurn` and `isCurrentTurnPersonAuthored`](../../../src-server/services/orchestration/turn-authorship.ts)
are the one shared reading of it. The dispatch origin's one consumer that
acts on a Session is [`RestartContinuation`](../../../src-server/services/orchestration/restart-continuation.ts)
(preview `continue-unattended-after-restart`): after boot it continues each
`task-dispatch` or `delegation` turn interrupted-turn recovery settled
(`whenInterruptedTurnsRecovered`), once, through the conversation inbox under
the chat's Continue key, oldest Task first, skipping restart continuations,
moved-on Sessions and done/canceled/blocked Tasks. The inbox pins the
interrupted Session with `expectedInboxSessionId`. Before starting a queued
continuation, including after another boot, it checks the preview, recorded
owner and Task again. A Task resume record retires the former lead's
conversation from automatic recovery. The latest state change must still
identify the same interruption and follow the newest turn start. A steer
belongs to its open turn. The check uses `latestOwnTurnStarted` to read
that turn's origin. A turn that recovery settles only on its once-a-minute
retry, after `whenInterruptedTurnsRecovered`
has answered, is not continued. An Automation's run is never continued or
replayed: the scheduler records a run whose owner died after invocation as
`indeterminate` (`reconcileDeadClaims` in
[`scheduler-ledger.ts`](../../../src-server/services/scheduling/scheduler-ledger.ts)),
while an already queued turn can still reach the conversation inbox at
the next start. Standing Agent routines also require the original active
scheduler claim, current home access and matching instructions and notes.
The inbox refuses a routine whose claim has settled.
`isTurnInterruptedContinuationTurn` marks every turn started under the
Continue key (`turnInterruptedContinuation`), whoever sent it, and
`isStationRestartContinuationTurn` the ones Station sent itself
(`stationRestartContinuation`). The transcript draws both as the marker
**Continued after restart**, not as the person's message; the second says
Station continued the work. Evidence for the continuation:
`restart-continuation.test.ts` (real service, inbox and production start port
across two restarts) and `MessageBubble.stationRestartContinuation.test.tsx`. Evidence: `turn-dispatch-origin.test.ts` (real service and event
store, early engine start), `client-origin-propagation.test.ts`,
`conversation-start-ports.test.ts` (the production start ports over a real
room binding), `scheduled-conversation-run-dispatch.test.ts` (a scheduled
run into a Task-bound chat reads `automation`), `coordinator-wake-dispatch.test.ts`,
`task-review-send.test.ts`, `task-dispatch-agent-binding.routes.test.ts`
(a real dispatched Task Session) and the classifier table in
`thread-inbox.test.ts`.

### Delegation grants

[DelegationGrantStore](../../../src-server/security/confinement/delegation-grants.ts)
stores operator choices and resolves the narrowest matching scope. The
[configuration route](../../../src-server/routes/system/delegation-grants.ts)
requires a current operator principal. The
[delegation executor](../../../src-server/tools/station-control-delegation.ts)
combines caller proof, resolved target, and verified workspace ownership
before handing a grant to the session lifecycle. The runtime's worktree
provisioner uses the same per-repository queue for delegation and Task
worktrees. The
[turn-admission boundary](../../../src-server/services/orchestration/orchestration-service.ts)
refuses further turns when the standing grant ends. The
[Codex profile owner](../../../src-server/providers/adapters/codex-confinement.ts)
gives confined children private objects and refs, with the shared object
store as a read-only alternate. It protects upstream reference snapshots and
the grant signing key alongside worktree metadata such as `config.worktree`.
Station preserves worktrees with private Git storage at session exit.

## SessionLifecycleModule

Marking a Session complete can race a new turn. The [lifecycle module](../../../src-server/services/orchestration/session-lifecycle-module.ts) coordinates the transition with provider invocation and reruns its checks after completion preparation, so an old view cannot close newly active work.

**Interface.** `transition({ threadId, authority, to, ... })` is the single public lifecycle-mutation Interface. It authorizes and reads the session, validates the legal transition, runs completion gates, revalidates after the awaited completion preparation, publishes one canonical transition, and returns the resulting session projection. A missing or denied session is indistinguishable at this boundary.

**Behavior.** Distinct provider turn startups serialize at the invocation boundary; a caller joining the same client-turn idempotency claim does so before that boundary. Lifecycle mutation takes exclusive ownership with writer preference and the same durable cross-process thread fence. A provider acceptance becomes an active local and durable fact before its asynchronous `turn.started` event can arrive. Completion refuses provisional, accepted, and indeterminate provider effects. If lifecycle wins first, a queued turn start re-reads the completed state and never invokes the provider. Completion gates cannot publish from a stale pre-await lifecycle projection: state and active-turn evidence are checked again before workflow delivery and the terminal event. Observer failures cannot overturn a published transition. Publication precedes the final Session read; a failure of that read can reject the request after publication, so a missing response is not proof the transition did not occur.

**Code and evidence.** `OrchestrationService` composes session reads, Flow/policy completion, workflow publication, canonical event publication, and observation Adapters into `SessionLifecycleModule`; the lifecycle route calls that Module directly. `SessionExecutionCoordinator` composes the durable boundary below and owns process-local waiter fairness; neither is a caller mutation Interface. Direct contract and synchronized integration evidence lives in `session-lifecycle-module.test.ts`, `session-execution-coordinator.test.ts`, `session-turn-boundary.test.ts`, `orchestration-service.test.ts`, and orchestration route tests. **Do not reintroduce:** a lifecycle method on the broad service, a check-before-await without post-gate revalidation, an untracked gap between provider acceptance and `turn.started`, a process-only provider boundary, or a mutex around idempotency-claim joining.

**Owned delegation.** The [ownership projection](../../../src-server/services/orchestration/ownership-tree.ts)
records an exact initiating execution Session as `verified` only from a start's
server-derived caller context. Conversation names, historical mentions and
conversation-only runtime attestations remain `claimed`. The naming index keeps
its existing read contract. A verified owned start enrolls before the provider
effect, so cancellation can discover a child whose start has not returned.
The confirmed edge and its allocated global sequence share the start append.
An explicit `metadata.backgroundBoundary: true` excludes that subtree.

The [cancellation store](../../../src-server/services/orchestration/cancellation-fence.ts)
co-commits each child/trigger-event stop intent with its turn-admission fence.
Explicit Stop and cancel record `session.cancellation-requested` before effects;
canonical exits, aborts and cancelled lifecycle transitions also derive child
obligations. Targeted cancellation validates the committed event prefix under
the writer lock. The request records intention; adapter terminal and settlement
events determine execution outcomes. A fence that wins admission refuses the
new turn inside that same writer transaction. Previously prepared claims also
check the fence before begin or resume, inside their writer transaction.
Available children stop deepest first. A pending local or peer stop holds its
ancestors; unknown child custody never holds an ancestor's own Stop.

`OrchestrationService` consumes pending stops through startup, committed-event
observation (including provider turn completion), adapter binding and the
existing runtime health tick, independently of idle parking and further turns.
Health pickup runs before analytics and provider health checks. Each pass
examines at most 64 pending entries; unknown custody is probed again after
30 seconds. Explicit commands and adapter binding request an immediate recheck.
A held binding delivers locally;
a live peer requires matching PID and birth. This process is never its own peer.
An unbound local claim is surfaced instead of silently waiting on itself.
The process registry has no Session-to-engine mapping and cannot authorize a
guessed stop. Missing, dead or unverifiable child custody stays pending and is
reported while the ancestor proceeds. Delivery is at
least once, and adapters make repeated stops harmless. Muse serve retains its
Session and original host when termination is unconfirmed; a retry does not
signal a departed leader or turn its departure into confirmation. Pending cleanup also
prevents deletion of its evidence. Boundary facts reduce to one row per Session:
the greatest creation sequence defines the activity cutoff, and an unresolved
boundary supplies its owner before historical accepted rows. Any `prepared`,
`invoking` or `indeterminate` boundary prevents settlement, even after an exit
event. Without such a boundary, a current terminal Session with no held binding
or newer admission has nothing left to stop. Delivery and deletion share that
rule. A child stop whose invocation remains unresolved stays pending and is
surfaced as unknown rather than acknowledged complete.

Appending the intent uses SQL facts and one runtime-composed local-binding
dependency. StationRuntime binds each EventStore once at construction to its
current authoritative OrchestrationService. Constructing another service does
not bind or replace that dependency, and a second explicit bind is refused.
Commit observers supply no binding authority. Append performs no process probe
in the writer transaction.
Delivery probes outside that transaction, rereads the boundary afterward, and
compares its snapshot again while recording custody. Completion and release recheck durable facts
under the writer lock. The health tick starts at most one owned-work
maintenance pass without waiting for adapter Stop before other health work or
future ticks. Shutdown first stops cascade delivery and aborts an in-flight custody
probe, then stops future health passes and drains maintenance with a five-second
deadline before closing orchestration services. A late probe cannot write custody
or deliver further stops.

Open reconstructs edges through the naming index and derives stop obligations
from retained request and terminal events. Constructor backfill and append-time
derivation use durable settlement facts before runtime binding exists; reopening
finished children must not create stop obligations or fences. Explicit delivery
rechecks targets at the original trigger sequence with the binding-required guard. Completed, permanently fenced
children are excluded from fresh stop targets; pending stops still redeliver.
Completing root stop delivery releases its temporary root fence while child fences remain.
Ownership candidate and activity reads use one SQLite snapshot. Inventory and conversation-history reads batch owned activity per request. Session
summaries report `running` while verified owned descendants run or stop
obligations remain pending, retaining the own fold in `ownedWork`.
Descendant work activity uses the same event-based lifecycle projection as
the descendant's own summary. An attached child awaiting its first turn and
a finished child with stale provider status both count as idle. A start
reservation enrolls the child for cancellation. The parent shows activity
when a child has an admitted start, an unresolved invocation, active work,
or a pending stop obligation. Parking and archival checks also account for
children whose starts are still reserved.
Turn coordination continues to describe the parent's own turn.
`ownedWork.pendingStops` exposes grouped custody, reason and count;
`ownedWork.state` distinguishes `running`, `stopping`, `waiting-on-peer` and
`unknown`. The shared status ladder carries custody through its existing fact
record and shows **Stopping**, **Waiting on another Station process**, or
**Unknown** in Session lists, detail headers, project work and Inbox status
lines. Unknown cleanup alone goes in the idle lane. Live turns, child work and
cleanup with known custody stay in the busy lane. Approval and failure retain
their existing priority.
Unknown custody also names its reason in plain words. Session detail offers
**Release and remove**, with explicit confirmation that child processes may
still be running and will no longer be tracked by this Session. The command
closes an at-rest parent's retained adapter and removes its unknown cleanup with
the parent record. It preserves cancellation fences against replay, child history and independent stop
intents. Known child owners, changed custody snapshots, and observations not refreshed
after the release recheck refuse release. A probe captures the recheck generation
before awaiting its adapter; custody writes and settled acknowledgements compare
that generation under the writer lock. Effectful delivery and deletion cannot
infer that an unbound terminal child has no local adapter. The raw custody reader retains its
existing default, but service delivery supplies an explicit adapter observation.
This is untracking, not a claim that the child's process stopped.
Lifecycle transition validation and the completed-session send guard use the
own fold, preserving those execution boundaries while the aggregate is busy.

**Ownership evidence and limits.** The real service and SQLite cases are
[`ownership-cascade.test.ts`](../../../src-server/services/orchestration/__tests__/ownership-cascade.test.ts),
[`ownership-tree.test.ts`](../../../src-server/services/orchestration/__tests__/ownership-tree.test.ts)
and [`cancellation-fence.test.ts`](../../../src-server/services/orchestration/__tests__/cancellation-fence.test.ts).
[`ownership-cascade-review.test.ts`](../../../src-server/services/orchestration/__tests__/ownership-cascade-review.test.ts)
covers retained-boundary ordering, active invocations, own-PID rejection,
transactional custody checks, probe budgets and confirmed release. These are
ordinary focused tests; the mutation runner remains unchanged from main.
[`ownership-cascade-gaps.test.ts`](../../../src-server/services/orchestration/__tests__/ownership-cascade-gaps.test.ts)
covers direct service confirmation, stale release observations, unbound settlement
and event-window/history readers without modifying the review fixture.
[`cascade-stop-delivery.process.test.ts`](../../../src-server/services/orchestration/__tests__/cascade-stop-delivery.process.test.ts)
uses a real peer owner and abrupt requester exit, including delivery before a
failed completion write. Built-in repeat-stop behavior is exercised by
[`adapter-conformance.test.ts`](../../../src-server/providers/__tests__/adapter-conformance.test.ts);
[`muse-serve-adapter.test.ts`](../../../src-server/providers/__tests__/muse-serve-adapter.test.ts)
retains unconfirmed host custody. These scripted cases establish local protocol
behavior, with their existing unrelated expected failures and skips preserved;
they do not qualify live providers, devices or installed releases.

## SessionTurnBoundaryAuthority

This owner records when a provider call may have crossed into an external effect. A restart must not turn an unknown outcome into permission to replay. The [Monument authority](../../../packages/monument/src/session-boundary.ts) owns the claim protocol; Station supplies the [event and provider binding](../../../src-server/services/orchestration/session-turn-boundary-binding.ts) and [SQLite composition](../../../src-server/services/orchestration/sqlite-session-turn-boundary.ts).

**Interface.** Legacy `claim` retains prepared/invoking/accepted behavior. Production sends explicitly reserve a boundary, capture their final immutable input, and atomically begin the boundary and any independently owned linked dedup claim. The private claim retains the full begun records, including purpose, creation sequence, complete owners, revisions, intent and submitted digest. Acceptance latches the provider response and revision before its first attempt and uses `turnBoundary.acceptInvocation`; it never rebuilds custody from a UUID. Missing, stale, ambiguous or unavailable acknowledgement preserves the no-replay fence. Explicit authorized resume uses the same protocol and stored bytes. Cancellation and definitive refusal remain distinct trusted settlement operations; the first acknowledged refusal preserves its actionable diagnosis, while a later same-key send reads the retained settled outcome.

**Terminal ownership.** Canonical events supply origin only when the producer has an actual request or stream association. The [host source](../../../src-server/services/orchestration/sqlite-session-turn-boundary.ts) decodes real columns and payload eligibility on the same connection. Its complete eligible invocation set is checked before native/event candidate filters through the shared pure selector. An old or untagged terminal sharing a native ID cannot settle a new invocation; an exact backward-clock terminal can. Deferred errors, recovery aborts and Session-start-indeterminate facts cannot retire an ordinary invocation. A request-owned error without a native ID remains turn-scoped. Unknown or contradictory source evidence retains the fence.

The exact raw observation read checks every field, including false eligibility and an absent boundary. Retirement writes a validated full witness on the same existing `orchestration_prepared_turns` audit row before deleting its boundary. Event insertion, witness, deletion and linked fences share the append savepoint, so an outer rollback restores all of them. There is no second terminal store or independent commit. Complete-set contradiction after a committed deletion makes later acknowledgement stale and holds new result-delivery effects or definitive handoff status. Those reads validate the actual current boundary or its same-audit retirement preimage against the canonical complete scope in one read transaction. They do not recreate a fence or retract an earlier release. Retained witnesses can grow until explicit thread deletion, and dedup retention can make acknowledgement stale.

Stopping an unstarted, lineage-reserved successor does not create a session projection. On boot, legacy closed successor stubs with only exit/warning events, default Station-owned control, no model, folder, cursor, tenant binding or attachment/continuation/retention metadata, and no command receipt or turn intent are removed from the projection. Their lineage and events remain intact, so continuation can retry the reserved identity without granting access to an ownerless session.

**Projection and coordination.** Read-only possible-effect projection and physical observation use the same pure terminal decision. SQL provider-ID/time cleanup applies only to inputless legacy rows. Create and engine-opened acceptance precompose cleanup in their owning writer transaction before kernel dispatch; participant admission never issues another command. Pending retries propagate whole-transaction loss before cleanup can issue another statement or dispatch. Polling uses a deferred read, drains no pending transition and writes no witness. Writer cleanup drains existing private retries before selecting current marker-bearing boundary targets; it collects complete terminal facts only for applicable threads. A no-target cleanup does not read unrelated terminal payloads. Boot cleanup precedes raw dead-owner recovery. Session-wide termination preserves the persisted global-sequence fence and NULL legacy timestamp fallback. Station's own shutdown exit (`reason: 'orchestration_shutdown'`) keeps only turn rows (sent and engine-opened) that may have reached their engine (invoking, accepted or indeterminate): such a turn keeps its row at a graceful stop, and the next boot's interrupted-turn recovery settles it as after a crash. Every other row, an unresolved session start or a sent turn that never invoked among them, retires as on any exit, since that recovery settles nothing else. Recovery's own events project over the closed session row rather than a blank one, so the conversation keeps its folder and engine cursor and continues as after any stop. A retained invocation fence alone does not establish an interrupted turn:
recovery suppresses its notices when that turn has a recorded successful
completion, while preserving captured input's fence when the native completion
has no invocation identity. Transcript and lifecycle projections also ignore
historical recovery aborts and banners after a successful completion of the
same turn; known invocation identities must match, and bounded single and
batched reads retain completion evidence scoped to the current turn. A new
start with a reused native ID resets that presentation evidence. Codex binds
invocation identity and publishes acceptance synchronously with the start RPC
response, before a completion in the same transport chunk can arrive. Unknown
or reused native IDs remain unattributed on notifications. Teardown terminals
use the departing record's attribution even after it has been unregistered. Embedded memory uses local event/fence ordinals and the public pure decisions without a restart claim; unavailable linked custody refuses.

**Lost terminal observation.** If a non-contention terminal append fails,
[OrchestrationService](../../../src-server/services/orchestration/orchestration-service.ts)
can append a separate `session.state-changed` receipt. The
[store](../../../src-server/services/orchestration/event-store.ts)
checks the durable start and unique accepted boundary again inside the writer
transaction. A committed terminal takes precedence. A missing identity, a
warning or a failed receipt write cannot establish this fact. No terminal
is synthesized. The receipt stops visible activity and stall reporting
while preserving partial output, the possible-effect fence and turn waits.
Boot skips interruption recovery and automatic continuation for this exact
receipt. A later matching terminal still settles the turn.
[Restart tests](../../../src-server/services/orchestration/__tests__/restart-continuation.test.ts)
exercise the authorized reads and the no-resend rule across store reopen.
The [shared transcript projection](../../../packages/shared/src/runtime-event-projection.ts)
checks the same receipt as the Session lifecycle. A stale invocation or a
recovery abort cannot supply the missing outcome. The
[Chat restart test](../../../tests/native-conversation-restart.spec.ts)
refuses the completion write for one accepted turn, restarts Station in the
same home and checks the partial reply, warning and adapter request count.

**Held turn starts.** A send whose engine call failed after invocation leaves its row `indeterminate` under this live process, and later starts on that Session are refused, because the turn may be running. Before such a refusal answers, the [execution coordinator](../../../src-server/services/orchestration/session-execution-coordinator.ts) hands this process's own held rows to the service, which settles them through [interrupted-turn recovery](../../../src-server/services/orchestration/interrupted-turn-recovery.ts) once the adapter that dispatched the start reports that its engine has ended. The refusal codes, and what clears each, are in the [Session API](../../reference/session-api.md).

Local begun/accepted identity, early-terminal memory, lifecycle anchors and workspace release follow actual invocation disposition. Acknowledged definitive refusal removes only its local invocation; uncertain settlement retains it. Cold and batched activity seeds preserve the selected invocation, and live tool updates select that identity before changing its tool ledger. Untagged non-provider starts remain observed facts while structured identity and its tools persist. Bounded reads retain the latest structured or genuine provider start before selecting terminal/error companions; a newer provider start prevents reviving an older invocation. A matching partial index on canonical events bounds positive-start seeks, including long raw suffixes and legacy-only histories. Malformed start rows remain decode blockers. Migration builds the index atomically; required-name and definition checks refuse absent or replaced indexes rather than falling back to a history scan. A terminal cannot release workspace custody while a durable effect remains. Untagged terminal acknowledgement and new native/sequence result effects require a read-only host disposition proving inactive, genuinely inputless storage: full current records and retained prepared audits must contain no captured input. This deliberately makes untagged legacy acknowledgement unavailable on a thread with retained capture history, even after its active fence is gone; exact positively scoped current/witness proof remains a separate path. Missing or corrupt proof holds, and local busy state alone grants no authority. Wait and delegated-result consumers carry the proved settled invocation into bounded output reads; keyed native-return status reads the retained prepared association and canonical terminal disposition. Untagged start observations cannot consume an exact invocation reservation or receive invocation or Skill credit. A separate bounded legacy routing slot can stamp the principal, client origin and send key after matching the accepted native turn; that routing key is not invocation or terminal authority. Internal result keys use distinct versioned invocation/native/sequence tuples. Retained older rows deduplicate by semantic identity across states without changing their delivery ids; ambiguous old encodings hold rather than granting effect authority. Earliest native-only result rows retain their format provenance and block a new invocation-key delivery when the native association is ambiguous; their pending effects cannot borrow a later invocation's proof. Stop uses the same retained-start identity decision while preserving deferred-retry targeting. Inputless engine-opened turns retain their separate accepted-row and event co-commit protocol, capacity, provider-trigger provenance and legacy retirement. Task-dispatch, lifecycle and passive settlement audits remain outside ordinary terminal cleanup.

**Evidence and limits.** The owning regressions are `session-turn-boundary.test.ts`, `session-execution-coordinator.test.ts`, `session-lifecycle-service.test.ts`, `session-turn-wait.test.ts`, `delegation-result-delivery.test.ts` and the real service/process fixture `prepared-turn-intent-crash.process.test.ts`. Legacy oracle and append owners remain `monument-boundary-host.test.ts` and `monument-boundary-append.test.ts`; session sequence and migration owners remain `session-turn-boundary-sequence.test.ts` and `turn-boundary-sequence-migration.test.ts`. Fixture execution and source review do not qualify installed providers, supported old writers, hosted landing or release. Raw reused-ID native notifications without positive origin remain unattributed and cannot release an identity-aware fence. Neither terminal disposition nor row absence authorizes another adapter call.

## TurnDeduplicator

A repeated client message should join the same turn instead of invoking the engine again. The [deduplicator](../../../packages/monument/src/turn-dedup.ts) maps a retained `(threadId, clientTurnId)` to its provider turn; the separate invocation boundary records whether a provider effect remains possible. A claim is per Session; a keyed continuation that may move to a new Session first reads the whole conversation's claims (`inspectTurnDelivery`, applied by `conversationKeyDecision`; see Held follow-ups under SessionMessageDelivery). `inspect` marks an unresolved claim that is `indeterminate` only by age (`ageOnly`: past the in-flight bound, owner alive or unknown); the lookup still answers it `indeterminate`, but that pre-check treats it as live. A live claim names its Session, and the continuation joins its turn through the same bounded wait a contended `sendTurn` claim uses (`OrchestrationService.awaitHeldTurnKey`, exposed as `joinHeldTurnKey`). A claim given up after a possible effect, a dead owner's unreclaimable claim, or an expired one is refused as indeterminate. A dead prepared linked claim is also refused conservatively without reclaiming it; explicit settlement has the separate typed refusal below. `client_turn_in_flight` answers `409` on `/chat` and `/chat/:id/continue`.

Before a Session exists, [CreateRequestClaims](../../../src-server/services/orchestration/create-request-claims.ts)
binds request kind, authenticated user/tenant/principal, verified calling
Session and key to input and the reserved reference. A per-request owner lock
prevents concurrent reclaim. The start ports and peer POST boundary persist `starting` before their
effect; an unmarked dead reservation is reclaimable immediately, even with
changed input, without consulting Session existence. Live or unreadable ownership,
a starting mark, and indeterminate tombstones still refuse changed input. A typed
rejected start with no Session releases it. Started/unconfirmed creates stay
indeterminate with an inspection reference. Completed receipts replay for seven
days of elapsed host uptime, then expire. Each ledger write persists the remaining
duration and uptime observation under the mutation lock; forward or backward
wall-clock jumps neither shorten nor extend that duration. If host uptime resets,
the remaining duration is re-anchored without credit for the unobserved interval;
repeated reboots can conservatively prolong protection. Legacy timestamped rows
begin a full window on first observation; unfinished rows without a start time
remain indeterminate. This host-local clock uses the same host scope as the owner
locks, not a cross-host lease. Unresolved claims remain inspection obligations:
after their window, a durable Session start leaves a tombstone; without such a
record the same key can retry and may repeat an earlier unrecorded effect. Before effects,
the owner enforces 1,024 records and 4 MiB with 3 KiB reserved per pending receipt
plus bounded ledger bookkeeping;
capacity is a typed HTTP 429. Legacy unfinished claims remain indeterminate.
Evidence: [claim lifecycle and capacity](../../../src-server/services/orchestration/__tests__/create-request-claims.test.ts),
[SIGKILL cuts](../../../src-server/services/orchestration/__tests__/create-request-claims.process.test.ts),
and the delegation/foreground start-port keepers.

**Interface.** `claim({ threadId, clientTurnId, inputDigest? })` returns an opaque owner `TurnClaim`, `conflict`, `contended`, `indeterminate`, or `expired`; `awaitResolution` observes durable resolution, and returns nothing at its next poll once the claim is released or its owner in this process retains it; `givenUp({ threadId, clientTurnId })` says whether this process's owner still owns the unresolved claim and retained it (never another owner's claim of the key, however old); `inspect({ threadId, clientTurnId, inputDigest? })` is a read-only peek that answers what a claim would meet (`absent`, `resolved`, `in-flight`, `reclaimable`, `indeterminate`, `expired`) without claiming, reclaiming or touching retention. Only the owner capability can `beginInvocation()`, `resolve(turnId)`, `release()` or `retain()`.

A retained explicit prepared settlement makes both `claim` and `inspect` throw `TurnIdempotencySettledError`, with closed code `client_turn_settled` and actual `cancelled | definitively-refused` disposition. Neither returns a provider result or new claim. The service records a rejected, non-retryable command receipt and forwards the code; an ordinary same-key send is refused, so a deliberate new request needs a new key. The delivery GET normalizes only this typed refusal to 409 with its fixed message and disposition, leaving the success DTO unchanged. Conversation read authorization precedes every ledger inspection: an unreadable local conversation retains its 200 not-received answer. Unrelated exceptions, even with matching code fields, retain ordinary error handling. These facade rules consume stored protocol evidence; they do not create a host settlement API.

For a Station-agent relay, only the runtime’s redirect-disabled loopback call
can confirm a refusal before a model call. It requires the per-agent route’s
marked HTTP 409 with `failurePhase: 'refused'` and the allowed code
`model_provider_ambiguous`. The route marks this response only when stored
configuration refuses provider selection or an inactive persisted Agent is
diagnosed before preparation or a launch attempt. Orchestration settles the
key as definitively refused on the durable boundary, or releases it after
acknowledged retirement on a legacy boundary. The terminal diagnostic is
published after that decision. An unconfirmed response or settlement retains
the key. An open event stream establishes transport only. The route
acknowledges the matching turn after the Agent accepts the model invocation.
A stream that fails, ends or reaches its admission deadline before that
acknowledgment leaves delivery unconfirmed. A later stream failure preserves
the accepted turn’s custody.

**Behavior.** The rules below are grouped by concern.

- **Ownership and reclaim.** The SQLite store admits one current owner across concurrent connections and restart. A contending caller may receive an already-resolved turn ID or wait for one; the wait ends early when the owner releases the claim without a result, and the new attempt can receive `client_turn_in_flight`. Foreground delivery keeps the original key and uses delivery inspection before another send. An unresolved claim can be reclaimed only when its recorded process owner is provably dead or its exact birth identity changed, and only when that owner never called `beginInvocation`; unknown liveness remains contended.
- **Invocation record.** The owner calls `beginInvocation` durably before it moves the invocation boundary to `invoking` and calls the provider, and a failure there invokes nothing and releases the claim. A dead owner's claim that began invoking, or a thread row whose invocation is unknown, answers `indeterminate`, and the send fails with the same possible-effect error as a live indeterminate start. Invocation is stored inside the row's owner record, so a writer that replaces the owner without recording it (an older peer or a downgraded runtime) leaves it unknown rather than a stale `pending`. That rule lives on the claim row because the invocation boundary cannot answer it: boot recovery deletes a dead owner's boundary row once it has bannered the interrupted turn.
- **Giving a claim up.** An owner that gives a claim up after a possible effect (the provider call failed after invocation began) calls `retain()`: the row stays unresolved and unreplayable exactly as before, and only this owner's in-memory record (at most 4,096 keys) makes `inspect` answer it `indeterminate` instead of `in-flight` while the process lives, and makes a same-key `claim` in that process answer `indeterminate` instead of `contended`, so a resend is refused at once with the possible-effect error rather than waiting on a claim nothing will resolve; a resend already waiting in `awaitResolution` stops at the next poll and is refused the same way, because after an unresolved wait the service asks `givenUp`, which is true only for a claim this process retained (another process still meets the claim as `contended`). Any other unresolved wait, including one on a live owner's claim older than 15 minutes that `inspect` already calls `indeterminate`, is refused with the retryable `client_turn_in_flight`, because that turn may still be delivered; a read fault in `givenUp` falls through to the same retryable refusal. A fresh claim of the key clears the marker, so a key reused after `deleteThread` reads in flight again; once the owner dies the row answers `indeterminate` durably anyway.
- **Age bound and delivery lookup.** Any unresolved claim whose owner is not proven dead reads `in-flight` for at most `TURN_CLAIM_UNPROVABLE_IN_FLIGHT_MS` (15 minutes), then `indeterminate`. `inspect` backs the foreground delivery lookup (`GET /api/orchestration/conversations/:conversationId/turn-deliveries/:clientTurnId`, [session API](../../reference/session-api.md)), which peeks every Session of the conversation.
- **Transition latch.** A claim latches its exact transition: after a durable write fault the same transition may retry, while a changed transition or double success is rejected.
- **Retry window and tombstones.** Each resolved key is replayable for at least seven days after resolution, measured by Station's wall clock; other threads' pressure does not evict it. The next dedup write expires older resolved rows and leaves key-only tombstones. Legacy resolved rows with no recorded resolution time begin a fresh window on first observation. A malformed resolution time is retained rather than treated as expired. Unresolved claims are never pruned. Thread tombstones last until `deleteThread`; direct `chat:` tombstones have no thread cleanup and remain indefinitely. Resolved rows within their window, unresolved rows and chat tombstones can grow without a count bound. A SQLite deletion fence blocks legacy count-based deletion of resolved rows; the current kernel issues short-lived permits in the same transaction for expiry and explicit thread deletion. This is not a general fence against arbitrary older writes, and a forward wall-clock jump can shorten the elapsed window.

**Bounded input-conflict contract (#3567).** Existing keyed orchestration sends capture a versioned SHA-256 digest after authorization, before transcript, first-turn instructions, ambient prompt composition or model-option preparation. The foreground executor captures exact submitted text and ambient context, requested model/options, target (Environment, Agent, workspace and engine preconditions), privacy and approval picks, selected Skill identity/effect inputs, and ordered authorized attachment metadata/content digests. The content digest excludes staging grants, expiry, stage IDs and base64 representation. A staged send also binds a digest of the authenticated owner and the exact ordered stage identities to the durable claim. Credentials never enter either digest. Direct dispatch captures its submitted text/model/context/attachments and thread scope before preparation; nonempty server metadata is explicitly refused as `client_turn_input_unsupported` because that bag's effects are outside this bounded contract. Keyless direct dispatch retains its prior behavior; the foreground, delegated, background and continuation routes refuse an omitted key.

Keyed owners copy submitted JSON intent before their first asynchronous resolution or session read and use those owned values for both identity and execution, including nested model options, targets and Skill inputs. Authorized attachment hydration is copied immediately on return. Cancellation signals and server-branded authority remain separate live references; the copy neither freezes caller objects nor replaces fresh authorization/binding checks.

Conversation-wide replay and live-key joins compare known original submission digests before returning a turn or reserving a successor Session. The foreground owner checks the existing authorized inbox entry before a live send: different known input conflicts, while identical input returns its existing FIFO receipt without sending. Only trusted placement context lets the inbox deliver its own entry. The durable inbox compares known proof before accepting a queued retry, carries only the server-generated digest alongside its existing payload, and checks it during placement and abandoned-start recovery. A queued start forwards that identity through trusted server context, so reconstructing its bound target cannot replace the original submitted identity. Older inbox entries without that digest retain unknown compatibility. The route's active-placement guard can first return retryable `client_turn_in_flight`; this refusal accepts and replays nothing. A matching staged retry returns the retained turn or authorized queued entry without hydrating or accepting the files again. A different stage under the same key conflicts even when its bytes match. The owner validates and binds staged bytes for a fresh provider send or first queue submission. No holder or proof is invented for a bare tombstone. The production foreground ports carry the request's read authority across the full materialized lineage, and an unavailable lookup refuses the send before any key inspection or staged callback; it never becomes an empty lookup or falls back to internal read authority. Queue admission refuses the same scoped null before submit; the inbox passes its recorded actor ID through its inspection port, and runtime binds current read authority for submit, placement and abandoned-start recovery before any retained proof comparison. Null or unavailable inspection cannot accept a queue entry or authorize replay.

Accepted handoff replay checks the retained turn row's known submitted digest read-only before returning its provider turn or evaluating the older handoff marker digest. This does not restart the terminal Session, claim a turn, resend, or stamp retry input as original proof. When the row has no original digest (or only a key tombstone remains), the older marker's prepared-effect comparison still governs replay; it binds trimmed text and does not prove original raw submission identity. No new marker version or migration is introduced by this replay check.

Canonical JSON sorts object keys, preserves array order and text exactly, and rejects unsupported values (including nested `undefined`, nonfinite numbers, accessors, sparse arrays and cycles) instead of silently omitting them. No whitespace or Unicode normalization occurs. A known digest mismatch returns `client_turn_input_conflict`, with no new adapter send or accepted result. The foreground, background, continue and explicit handoff transports return HTTP 409; SDK execution callers retain the code in `ChatHttpError`. Submission identity is distinct from the prepared model payload or durable turn intent (#3566); this digest slice adds no retrievable input body or resumable intent; the inbox retains its existing queued payload.

Legacy rows without original digest proof remain unknown, even after reclaim. SQLite mirrors the content digest in the current owner JSON and the digest column, and trusts it only when they agree. A staged retry cannot use a legacy resolved row as proof of its exact references. A matching reservation that provably never began invoking can be reclaimed, with the new witness recorded atomically for the new owner while the historical content digest stays intact. An older writer replacing the owner JSON drops that marker, so a leftover column is unknown. Mixed-version operation therefore cannot guarantee conflict enforcement; missing-digest callers and legacy rows retain legacy replay behavior. Tombstone expiry and unresolved-claim safety remain unchanged. This is only the existing-key conflict slice of #3567: mandatory/generated keys, `/chat`'s independent stream ledger, CLI coverage and retention-policy expansion remain outside it.

**Code and evidence.** `EventStore` composes Monument's turn-dedup owner and SQLite commands directly with Station-owned table bindings; orchestration callers receive the Monument Interface. The claim, begin, resolve, release, retention and tombstone rules are the turn-dedup commands of [`@kontourai/monument`](../../../packages/monument/CONTEXT.md), run through its `node:sqlite` adapter on `EventStore`'s own connection and bound to the existing `orchestration_turn_dedup` and `orchestration_turn_dedup_expired` tables, which stay the source of truth. Additive migrations supply nullable `input_digest` and `resolved_at`; the owner id remains `token`. Older binaries can still read and write the tables, but cannot enforce input conflicts. Additive encoding compatibility does not qualify legacy writers for prepared intent; those need host-enforced fencing. What stays in Station is the key scheme (`turnDedupKey`, `chatTurnDedupKey`), the `chat:` rule that reads an unmarked legacy row as `untracked`, the persistent `chat:` tombstones, private prepared-claim custody, process-identity probing, and the metrics. The one-way owner handle lives in Monument. `monument-station-tables.conformance.test.ts` runs Monument's conformance suite against that binding, and `deleteThread` forgets a thread's claims and tombstones through Monument's `turnDedup.forgetPrefix` inside its own transaction, so the prefix comparison is byte-exact for any thread id. `src-server/services/orchestration/__tests__/turn-deduplicator.test.ts` uses real temporary SQLite for ownership, restart, and fault behaviour, and `turn-dedup-crash.process.test.ts` SIGKILLs a real owner process before and after its provider call.

**Direct chat claim lifecycle.** `/chat` claims are tracked like thread claims
([#3581](https://github.com/kontourai/station/issues/3581)).
The route generates a key when omitted and returns it in the exposed
`X-Station-Client-Turn-Id` header. The stream flushes headers before creating
the conversation or invoking the Agent.
[`streamPrimaryAgentChat`](../../../src-server/routes/chat/chat-primary-stream.ts)
claims the key through the
[`/chat` facade](../../../src-server/routes/chat/chat-turn-dedup.ts) before the
response starts. It records invocation durably immediately before
`agent.streamText`, inside the native foreground relay's final guard when
that guard applies. Admission, Agent identity and runtime configuration must
pass that guard first. Cancellation, guard refusal, a failed invocation record
or setup failure before the call releases the key: the Agent was not invoked.

After invocation, the key resolves only when Station drains the stream and
finishes its response without observing an abort, regardless of the model's
finish reason (`stop`, `length` or another value). A thrown or rejected call,
stream error, client cancellation or disconnect, runtime configuration change,
or thrown resolution write retains the unresolved key. This includes a
client disconnect after the model finishes but before Station finishes the
response. A store that silently fails to apply a resolution without throwing
is not detected. Direct `/chat` still aborts its turn when the client
disconnects; it offers no durable continuation or exactly-once model/tool
effects.

Retention uses the bounded process-local marker described under Giving a
claim up. While that marker remains, a new same-key request in the owning
process is refused before streaming with HTTP 409,
`code: foreground_message_indeterminate` and `outcome: 'indeterminate'`.
The SDK's `streamConversationTurn` surfaces this as a `ChatHttpError`. A
same-key request already waiting ends its stream with an error event on its
next poll. Another live process, or the owner after its marker is forgotten,
meets the claim as contended: it waits up to five minutes for resolution,
then ends its stream with an error event. After the owner dies, the durable
invocation record makes the unresolved claim indeterminate. An expired key
also receives the pre-stream 409 refusal. These protections depend on retained
records and compatible writers; the tombstone expiry rules above still apply.

A resolved-key replay sends `conversation-started` with the original
conversation ID and a `finish` whose `finishReason` is always `completed`.
It replays no output or original finish reason; the client reads the
conversation. An unmarked legacy `chat:` row still reads as `untracked` and
keeps the dead-owner reclaim rule; an unrecognised invocation record fails
closed. Newly keyed direct `/chat` sends bind the submitted Agent, plugin,
input, ambient context, project and request options (excluding the key) to a
canonical digest. Reuse with a different known digest returns
`client_turn_input_conflict` before streaming. Older rows without a digest
remain unknown, and this route does not separately bind an authenticated
caller to the key. Inspect the
conversation after an uncertain send; do not automatically resend under a
new key. Use a new key only for a deliberate new request. A pre-call refusal
can leave a created conversation with the user message and a failure marker;
retrying without that `conversationId` can create another conversation.
Unresolved `chat:` rows and their expired-key tombstones remain unbounded;
the resolved retry window is described above.

[`chat-primary-stream.dedup.test.ts`](../../../src-server/routes/chat/__tests__/chat-primary-stream.dedup.test.ts)
drives the route over temporary SQLite, including the real native relay
companion with stub admission.
[`chat-turn-dedup-crash.process.test.ts`](../../../src-server/routes/chat/__tests__/chat-turn-dedup-crash.process.test.ts)
SIGKILLs a real `/chat` owner before its call, while held in the native guard,
after the call and after a retained failure. These fixtures do not qualify
live providers or durable Station adoption. The separate `/chat` facade keeps
its own EventStore family for conversation-ID replay and direct-route
compatibility; it is not a second TurnDeduplicator caller family.
**Do not reintroduce:** a process-local map as the durable authority, raw
`(threadId, clientTurnId)` updates, elapsed-time takeover, pruning unresolved
claims, or a generic ledger wrapper around the retained chat-turn facade.

## AdoptionLedger

Adopting a discovered read-only engine session may fork a provider child before Station can save it. The [adoption ledger](../../../src-server/services/orchestration/adoption-ledger.ts) retains that intermediate ownership so restart recovery can finish or compensate the exact attempt.

**Interface.** `reserve`, `reclaim`, `reservations`, and `reservesProviderCursor` own one attached-session continuation. Owner results carry immutable `OwnedAdoption` with legal methods for forking, provider cursor, Flow binding, rollback, cleanup, and atomic `commit`.

**Behavior.** Pending reservations may record legacy Flow compensation facts, then advance once to forking. New adoption does not attach a Flow run; these fields remain for reservations left by the retired path. Provider cursor is write-once except an identical retry. Commit needs forking, a provider cursor, and matching child/provider/cursor facts; it atomically persists the child and any supplied command receipt while removing the reservation. Rollback is terminal; only there may both cleanup facts be recorded before removal. Ownership loss and invalid transitions are typed outcomes. A durable Adapter failure keeps the exact capability retryable; snapshots cannot forge or alter its owner token.

**Code and evidence.** `EventStore` composes the private `src-server/services/orchestration/sqlite-adoption-persistence.ts` coordinator, injecting the child-session and command-receipt writes its atomic commit performs. `AttachedSessionFollowService` and orchestration adoption paths consume the Interface. Real SQLite contention, restart, fault, legal-transition, and atomicity proofs are in `src-server/services/orchestration/__tests__/adoption-ledger.test.ts` and attached-session/orchestration suites. **Do not reintroduce:** EventStore forwarding methods, unrestricted merge/update operations, caller-supplied ownership tokens, or split commit writes.

## RecoveryLedger and private CredentialApplicationFactory/Handle

Recovery must distinguish a requested retry, an observed provider turn, and an adopted credential profile. The [recovery ledger](../../../packages/monument/src/recovery-ledger.ts) owns dispatch state; the [credential application protocol](../../../src-server/services/orchestration/credential-application-ledger.ts) owns the separate profile mutation and its acknowledgement.

**Interface.** `RecoveryLedger` owns recovery arm, immutable projection, due/profile claim (plus the user's immediate claim of a waiting usage-limit stop; the user's per-stop resume choice is a separate table, [usage-limit-resume-choices.ts](../../../src-server/services/orchestration/usage-limit-resume-choices.ts), which `SessionRecoveryCoordinator` reads in place of the setting when the resume is due), observed provider correlation, terminal/cancel, compensation, and startup reconciliation. A `RecoveryClaim` closes over one dispatch attempt and can replay with correlation, release only before invocation, accept provider evidence, become indeterminate, and prepare a credential application. `prepareCredential` passes the claim-local opaque application key to private `CredentialProfileRecoveryAdapter.stage`; its `ConnectionService` Implementation calls `CredentialApplicationFactory.start` and returns a state-bound `CredentialApplicationHandle` for reserve/stage/settle/ack. This is deliberate dual composition: RecoveryLedger owns dispatch truth while Factory/Handle owns exact credential evidence. The correlation key crosses only the server-owned recovery/connection composition; it is removed from snapshots, route projections, and configuration output.

**Behavior.** A prepared claim is releasable only before external invocation. After invocation, only durable provider acceptance can produce success; observed or unknown provider work is indeterminate and is never silently retried. Startup reconciliation fences abandoned prepared work and returns a typed scan: `available` with the records it observed or changed, or `unavailable` when the coordinator read failed. Only an `available` empty scan proves that storage has no remaining obligations. Boot-time interrupted-turn consumption retries a record whose banner write, publish or row close failed, up to three more times at 250, 500 and 1000 ms, then warns with the unrecovered boundary ids and retries them once a minute until they recover; a row not yet recovered stays for the next boot. Orchestration shutdown stops both the backoff (ending it early) and the once-a-minute retry, and logs a stop during the backoff distinctly (#3562). For the credential scans, rows fenced before a mid-scan failure stay durable and are read again by the next scan. The due scan returns rows successfully fenced before a later failure along with its unavailable result; `SessionRecoveryCoordinator` records those outcomes and retries the remainder every 60 seconds until the scan is readable or the coordinator stops. A write whose result is lost before it can be returned remains a separate uncertainty. Credential application is linked before profile mutation, has exact settlement and acknowledgement, and keeps unacknowledged evidence through restart. The private store retains at most 64 unacknowledged applications, while preserving terminal capacity for an already staged attempt. Claims, startup handles, immutable snapshots, and exact compare-and-set results prevent foreign settlement. Linked obligations receive scoped work; they never fall through to broad cleanup. An unlinked legacy prepared row is conservatively quarantined; it never authorizes a broad rollback. A still-waiting intent (armed, never claimed) can be retired without a dispatch as `manual` or `canceled`, with an `outcomeReason` the projection carries (#3157). Shutdown fences every pending intent except a usage-limit one that only waits for its reset or was left to the user because automatic resume was off; those hold no dispatch, and a restart rebuilds the waiting timer. The startup source-terminal repair and a per-intent `cancelIfSourceTerminated` share one rule (a shutdown cancel request, or a durable terminal event on the source turn). `SessionRecoveryCoordinator` arms timers at startup even when the bulk repair is unavailable, and only reports it; each timer applies the same rule to its own intent before it claims, cancels the intent if its source ended, and re-arms itself every 60 seconds while that check cannot be read. The recovery claim's compare-and-set carries the same rule, so a source that ends after the check is still never resumed. Only usage-limit intents are gated: when one is due, `SessionRecoveryCoordinator` reads the `usageLimitAutoResume` setting and retires the intent if a newer turn started in the conversation, a request is open, or the Session closed; a newer turn also retires one left to the user. Ordinary timed recovery is unchanged.

**Code and evidence.** `EventStore` binds Monument's recovery commands to the existing SQLite table, supplies the event-terminal predicate and composes the private CredentialApplicationFactory/Handle at runtime startup. Shared recovery conformance exercises memory, SQLite and Station's migrated table, including simulated commit and acknowledgement faults; that is not physical power-loss evidence. `SessionRecoveryCoordinator` uses ordinary recovery claims; `CredentialRecoveryModule` receives opaque startup/claim capabilities and the concrete credential Adapter. Real SQLite proof is in `recovery-ledger.test.ts`, `credential-application-ledger.test.ts`, `credential-recovery-module.test.ts`, and `session-recovery-coordinator.test.ts` under `src-server/services/orchestration/__tests__/`. **Do not reintroduce:** `RecoveryDispatchSettlement`, process-local correlation maps, raw attempt IDs, public storage reopen operations, or automatic retry of indeterminate work.

## CredentialRecoveryModule

An automatic profile change is a compensation protocol, not a switch followed by a blind retry. The [recovery module](../../../src-server/services/orchestration/credential-recovery-module.ts) stages a candidate, dispatches through the existing session owner, and commits or rolls back from exact provider and registry outcomes.

**Interface.** `recover`, `complete`, `abandon`, and `reconcile` form one compensation protocol for credential-profile recovery. Each returns a total recovery or reconciliation outcome rather than making callers infer stage/commit/rollback order. A `recover` observation may carry `consentedProfileRef`, a person's "Continue on <label>" choice from a waiting usage-limit stop (`SessionRecoveryCoordinator.continueUsageLimitOnProfile`); the Adapter's `stage` then selects exactly that profile with the consent replacing only the `automatic` opt-in, and `listContinueOnProfiles` offers the candidates. The execution Adapter marks its pre-send boundary explicitly: a failure before the provider's `sendTurn` is called (the profile session cannot restart, posture or workspace checks refuse) throws `RecoveryNotSentError` and dispatches as `rejected` (with `sessionTouched` unless the restart refused before stopping anything, marked with `markSessionUntouched`), so the module rolls the profile back, restores a touched session, and ends the intent `failed`, which the coordinator records (or returns a person's Continue on to waiting, or retires it as `session-ended` when the session had to be quarantined). Any failure after `sendTurn` is called stays indeterminate.

**Behavior.** A recovery call waits for shared startup reconciliation and stages only when its result is `reconciled`. An `indeterminate` result or an unavailable durable scan blocks staging across connections, because an unreadable or unresolved obligation cannot prove that a different connection is safe. The coordinator backs off refused automatic recovery from 60 seconds to a 10-minute cap; only a `reconciled` result latches the startup pass. The module warns when readiness becomes blocked, when its blocking reason changes, and when it recovers. Refused automatic attempts emit `station.recovery.admission_refused` with a bounded reason. Session recovery projections expose a blocked admission reason and next retry time, while preserving the durable intent outcome; the existing usage-limit banner names the credential-read or unconfirmed-change reason and displays the next check time when known. An unavailable scan, like a visible linked receipt, suppresses the identity-free orphan sweep while independent scoped compensation still drains. `unavailable` stage truth alone permits ordinary recovery fallback; a staged or indeterminate attempt remains exact compensation work. Candidate session restore or quarantine happens independently of registry cleanup. Commit, rollback, inspect, and acknowledgement are exact, typed facts; cleanup failure keeps durable authority for later scoped retry. A live completion acts only through its original claim; bulk prepared reconciliation runs only in the startup pass, retried by later callers until it reconciles. Due-claim scans keep their own, independent retry.

**Code and evidence.** `OrchestrationService` composes RecoveryLedger, `RecoveryDispatchAdapter`, credential profile Adapter, session restore/quarantine functions, and clock. `SessionRecoveryCoordinator` routes profile recovery to it. Real lifecycle, compensation, two-instance, and provider-truth coverage is in `src-server/services/orchestration/__tests__/credential-recovery-module.test.ts` and `session-recovery-coordinator.test.ts`. **Do not reintroduce:** credential callbacks on the coordinator, profile policy in a provider Adapter, broad rollback for linked work, or ad-hoc restart maps.

The existing connection recovery policy can optionally rank eligible accounts
with [allowance routing](../../../src-server/services/connections/allowance-routing-policy.ts).
ConnectionService supplies current, authorized profile quota observations and
rechecks admission after probing. The selector adds no credential custody or
scheduler; ordinary application and provider settlement stay with the owners
above. Missing quota/lifecycle facts remain unknown.

## NativeModelStdioChannel

This [#91](https://github.com/kontourai/station/issues/91) prerequisite is not wired
into ordinary Session launch. Its required host callback owns model authority,
provider credentials, reservation, final fetch and accounting; the channel has
no fetch fallback. A request handle separates response delivery from terminal
settlement, and every actual frame write re-enters its captured delivery port.
Cancellation fences admission and signals active owners before awaiting cleanup.

[NativeModelContainer](../../../src-server/services/connections/native-model-container.ts)
retains one namespace owner before startup, checks exact daemon/container/image
identity and isolates its loopback bridge from provider network access. Native
clients receive only a scoped bridge key. Unknown creation or cleanup remains
an explicit retained obligation. The
[contributor lab](../../guides/native-model-channel-lab.md) owns commands, bounds,
actual kernel/native evidence and limits; its synthetic replies qualify neither
provider billing nor inherited delegation authority. The real-worker
[process suite](../../../src-server/services/connections/__tests__/native-model-stdio-channel.process.test.ts)
owns byte-delivery revocation and terminal-lifetime regressions. Do not substitute
worker exit or response completion for accounting settlement.

## MuseCodeAdapter

**Interface.** [`MuseAdapter`](../../../src-server/providers/adapters/muse-adapter.ts)
is the provider Adapter for Muse Code. The Station runtime builds it with
`serve` (and the schema export runner), the shared credential-profile resolver
(#1942) and the engine MCP reader, so each Session runs one `muse serve` host
([session](../../../src-server/providers/adapters/muse-serve-session.ts),
[RPC](../../../src-server/providers/adapters/muse-serve-rpc.ts),
[child work](../../../src-server/providers/adapters/muse-serve-child-work.ts)) and
falls back to a `muse exec` process per turn when that host cannot be used.

**Supporting modules.**
[`muse-serve-discovery.ts`](../../../src-server/providers/adapters/muse-serve-discovery.ts)
runs a session-less query on a short-lived host (`model/list`, `usage/read`)
and terminates it before the read settles.
[`muse-serve-schema.ts`](../../../src-server/providers/adapters/muse-serve-schema.ts)
decides which hosts are used: a verified schema fingerprint, or an unknown one
whose own `muse schema` export still declares the required surface Station
uses.
[`engine-command-dispatch.ts`](../../../src-server/providers/adapters/engine-command-dispatch.ts)
is the engine-neutral slash-command half shared with the ACP and OpenCode
Adapters: parsing the invocation, finding an `adapter-action` route in the
Adapter's own listing, and the outcome line; how a route reaches the engine
stays with each Adapter. Its `dispatchEngineCommand` decides what each route
kind does for an Adapter that hands it a port (ACP, OpenCode).
[`muse-mcp-status.ts`](../../../src-server/providers/adapters/muse-mcp-status.ts)
reads `muse mcp list --json` once per Session into `engine-mcp.status`.
[`muse-auth.ts`](../../../src-server/providers/auth/muse-auth.ts) owns Muse's XDG
config root, credential presence (never opening the file), the unattended
launcher environment for probes, and keeping an ambient `META_API_KEY` out of
credential-profile runs.

**Behavior and limits.** The [contracts reference](../../reference/contracts.md#muse-code-on-muse-serve)
lists what a serve Session supports and what is deliberately left out.
**Evidence.** [`muse-serve-adapter.test.ts`](../../../src-server/providers/__tests__/muse-serve-adapter.test.ts)
replays scrubbed live Muse Code 1.4.18 and 1.4.20 captures and schema-built
frames, and drives the schema check with a stand-in export runner;
[`muse-adapter.test.ts`](../../../src-server/providers/__tests__/muse-adapter.test.ts)
covers exec, and [`app-home-muse.routes.test.ts`](../../../src-server/routes/connections/__tests__/app-home-muse.routes.test.ts)
the profile routes. They do not qualify an installed release or a completed
live sign-in.

## Context compaction and Project supervision

[ContextCompactionService](../../../src-server/services/orchestration/context-compaction.ts)
composes persisted threshold policy, confirmed generation observations, bounded
summary generation and the existing durable context boundary. Summary/Task-state
cold starts cut native and canonical model history while retaining the original
transcript. The private history companion suppresses automatic whole-namespace
Knowledge/RAG injection after that boundary; ordinary interactive continuation
keeps its existing policy. Engine-owned compaction and unknown capacity cannot
become Station automatic-compaction evidence.

[ProjectSupervision](../../../src-server/services/orchestration/project-supervision.ts)
retains opted-in Task incarnations, checkpoints, coordinator generations and
known waits. Reconciliation uses the existing durable inbox and original-key
inspection rather than starting a second agent watcher. Canonical source,
current authority, capacity and uncertainty remain admission gates. Neither a
heartbeat nor idle time proves objective progress. See the
[operator guide](../../guides/agent-efficiency.md) for scope and evidence limits.

## OutboundDispatchModule

### Station connection ownership

The [connection registry](../../../src-ui/src/connections/station-connection-registry.ts)
leases one authority-bound host, direct or relayed connection. The
[resolver](../../../src-ui/src/connections/resolve-station-connection.ts) prefers a
verified direct candidate for new chats; a persisted binding pins the original
principal and route. [StationConnectionsContext](../../../src-ui/src/connections/StationConnectionsContext.tsx)
retires leases at the authority boundary. No surface switches the selected profile
to borrow its credential. Native preparation still requires that profile's exact
host binding; missing custody and unsupported broker routes are unavailable.
JS fixtures do not establish installed-shell qualification.

[ConversationBody](../../../src-ui/src/components/conversation/ConversationBody.tsx),
[useConversationController](../../../src-ui/src/components/conversation/useConversationController.ts)
and the [transport](../../../src-ui/src/components/conversation/conversation-transport.ts)
own the dock, attached-session and coding-tab conversation composition.
Record density changes framing; the adapters retain read-only access and explicit
continuation into an owned child. [SharedTaskHistoryList](../../../src-ui/src/components/conversation/SharedTaskHistoryList.tsx)
receives owner/member/guest history projections and paging ports without changing
their publication or redaction rules. [useInboxPanelController](../../../src-ui/src/components/chat-dock/useInboxPanelController.ts)
owns activation, scope, status filtering, snooze, dismissal and undo for the Inbox.
[ChatWorkspaceLists](../../../src-ui/src/components/chat-dock/ChatWorkspaceLists.tsx)
uses that controller for the chat palette. The activation stays
current while a stored conversation opens and the palette closes on success.

The owning connection also scopes the managed approval-policy summary; remote
controls never inherit the host's ceiling. Shared Stop awaits its action and
retains translated failures, including a failed Task-stop confirmation. Child-work
snapshots, retained reporter aliases and result notices stay in their Station
partition; a structured tool return can replace a provider summary while retaining
result provenance. [Merge integration fixtures](../../../src-ui/src/components/conversation/__tests__/merge-integration.test.tsx)
exercise these boundaries without qualifying native shells or physical devices.

[describeStationFailure](../../../src-ui/src/utils/stationFailure.ts) translates request
failures at this boundary, composing provider repair policy with source/target
attribution. A relay refusal needs the source-authored observation, current lease,
expected target and original mutation key before it proves non-delivery. Unknown
response text remains diagnostic. Locally authored validation and fixed domain
translations use [StationUiError](../../../src-ui/src/utils/StationUiError.ts) to retain
actionable copy without promoting caught diagnostics into UI text. This marker
does not prove delivery or refusal. The [surface manifest](../../../scripts/conversation-surfaces.json)
registers shared owners and error publishers; its exact host/domain and diagnostic
contracts are structural scope declarations, not permission or runtime evidence.

[Orchestration streams](../../../src-ui/src/hooks/orchestration/ensureOrchestrationEventStream.ts)
and [work observation](../../../src-ui/src/contexts/work-observation.ts) partition
runtime state by Station and authority. Peer snapshots cannot prune host chats,
and peer streams cannot publish general host-shell events. Retirement fences late
responses/chunks and clears only the retired partition; host authority teardown
clears all runtime partitions. Bounded initial history and SSE resume replace
the former peer transcript polling loop.

Outbox rows, claims, terminal evidence and lookup/flush operations carry Station,
principal and conversation identity. Edit, reorder, merge, undo and discard controls
pass that same Station and conversation to the durable queue. Dismissing an
unsent message removes its matching durable copy, without touching colliding
host or other-conversation keys. A chat's first-send row also keeps the engine and
account it was shown, a replay states them again unchanged, and a merge refuses such
a row rather than drop them. The [mounted queue tests](../../../src-ui/src/__tests__/OutboundQueuedMessages.station.test.tsx)
exercise these actions against persisted queue state.

[OutboundQueueFlushMount](../../../src-ui/src/hooks/OutboundQueueFlushMount.tsx)
keeps a stable supervisor per retained connection; a host flusher cannot adopt a
peer row. Remote uncertain work requires explicit delivery lookup, not automatic
replay. Legacy rows without an original namespace remain held. The
[legacy recovery view](../../../src-ui/src/components/conversation/LegacyConversationRecovery.tsx)
requires source confirmation before durable import, then commits the canonical chat
before activation. Preview off retains content/drafts while stopping remote work.

The [real browser specs](../../../tests/station-connection-chat.spec.ts) and
[surface adoption spec](../../../tests/conversation-surfaces.spec.ts) use disposable
Stations and a deterministic HTTP provider. Their execution receipts, rather than
file presence or structural drift scans, establish the exercised journey limits.

An offline message is a draft until transport may have started it. After that, the [durable browser queue](../../../src-ui/src/lib/outboundQueue.ts) retains evidence instead of silently resending. The [flush hook](../../../src-ui/src/hooks/useOutboundQueueFlush.ts) supplies the live conversation and send adapter.

**Interface.** `outboundDispatch.enqueue(intent)`, `flush(transport)`, `open()`, projection subscription, and the safe pre-effect `edit`, `retry`, `discard`, reorder, merge, and unmerge operations, plus the user's explicit `dismissUnconfirmed` and the read-only `rowStatus` and `retiredKeys` (which the projection uses to drop a discarded message's bubble, and record a started one, in every window), form the UI's durable outbound Interface. `recordUnanswered(intent, error)` records a request that already ran without a receipt as `invoking`, released for lookup, even when it had no live row. `beginLive(intent)` records a composer or queue-drain send `invoking` (`origin: 'live'`) before its request and returns the send's hold on that row (`accepted`, `refused`, `undeliverable`, `unanswered`, `indeterminate`, `hold`, `notSent`, `observed`); `reconcile(lookup, { station })` and `check(clientTurnId, lookup)` settle rows by Station's delivery lookup; `syncHeld(intents)` keeps the durable copies of a renderer's held follow-ups (`heldBy`). `flush` supplies a state-bound `OutboundDispatchClaim` to its transport Adapter. The adapter returns `accepted(providerTurnId)`, `queued`, `not-invoked`, or `deferred`. A durable inbox `queued` receipt retires the browser row without waiting for a provider turn. The last two are pre-provider outcomes: `not-invoked` consumes an attempt, while a temporary `deferred` gate does not. After invocation it throws or records `indeterminate`. It receives neither IndexedDB storage nor a claim token, and callers cannot place a provider turn id on an intent.

**Behavior.** The rules below are grouped by concern.

After a request loses its reply, delivery lookups reporting either `received`
or `queued` keep the automatic observation backoff active. A `queued` lookup
leaves the browser's invoking row fenced; only a definitive not-received
answer permits replay with the same key. A started answer retires the row.
When its queue projection clears, it also removes stale automatic-retry notices
while preserving unrelated interruption messages.

- **States and outcomes.** The Module persists `pending → invoking` before transport. An explicit `not-invoked` outcome may return an intent to `pending` or `failed`; `deferred` restores it to `pending` without consuming an attempt and blocks that Session for the current flush; accepted transport becomes `accepted` with its exact provider turn id. A structured foreground indeterminate outcome, any transport throw or abort after invocation begins, or any post-effect persistence uncertainty is `may-have-started` evidence. `invoking`, `accepted`, and `may-have-started` are never replayed blindly and are never aged out or evicted; `invoking` and `accepted` block later work in the same session. A `may-have-started` row no longer blocks later rows of its session.
- **Settling an `invoking` row.** The one way back from `invoking` is Station's own answer: `reconcile` takes an `invoking` row whose renderer is gone (its Web Lock is no longer held; on a platform without Web Locks, a row older than `OUTBOUND_ORPHAN_GRACE_MS`), asks the delivery lookup about its exact key, and applies the answer — `not-received` returns it to `pending` for replay with the SAME key, `started` removes it, `received` leaves it to be asked again with backoff, `indeterminate`/`expired`/`unknown` make it `may-have-started`. A failed lookup, or an answer naming another key, never authorizes replay. After three consecutive failed lookups, automatic checks pause in `may-have-started`; the message and failure reason remain visible. A valid answer resets the failure count. A lookup its caller stopped (the flush hook throws `OutboundLookupPausedError` when the window was hidden, went offline or lost its connection while the lookup was out) ends the pass and is not counted. Refresh delivery makes one explicit lookup and reports its result without resending; Copy message preserves a way to recover the text. `check` is the user's version for one row and always stops (`failed`) instead of resending when the lookup proves never received; Retry is a separate explicit action.
- **Composer and queue-drain sends.** A composer send's row follows Station's own answer (its envelope): a refusal removes it; may-have-started keeps it `may-have-started`; a busy-engine refusal keeps it as a held follow-up; no answer through a paired Station keeps it `may-have-started`; otherwise a send this device refused before making its request (not a transport failure) removes it and returns the text to the composer, and anything else, including a non-Station response, releases its claim so `reconcile` settles it by the lookup at the next pass. A queue-drain send's row differs: a definitive refusal (Station's own 4xx that a retry would repeat) keeps it as a not-sent (`failed`) record, may-have-started keeps it `may-have-started`, and any other failure returns it to the queue as its held copy. A live row is hidden from projection (`liveInFlight`) while its own renderer waits on it, and so is a held copy. `beginLive` refuses a key whose row is on its way or possibly started (`OutboundRowInFlightError`), and neither the composer nor the queue drain sends it then; a re-send from the same renderer adopts that renderer's own late-landing `invoking` row instead. A refused queued follow-up's not-sent record carries the send's key, so the projection lists it once and its dismissal discards the durable copy.
- **Held copies.** A held copy (`pending` with `heldBy`) is never sent automatically: the live queue that holds it sends it under the same key, or the user does (`sendHeld`) once it is listed. The projection hides only copies this renderer's queue shows (`heldHere`) and lists every other one (another window's, or one that closed) first, with Send and Discard only (Edit, Merge and Reorder are refused on a held copy); a held copy never holds back later rows, and nothing releases one by a timer or a liveness guess. `syncHeld` takes over an earlier pending copy of a key its queue holds again (a reload restores the queue under a new renderer), and the flush hook syncs after each `reconcile`, before the flush, so a send that was mid-drain at a reload is taken back by the restored queue rather than also flushed.
- **Retired keys.** Discarding a row, or Station accepting its send, retires its key in the shared state: no held copy is re-created for a retired key and `beginLive` refuses one (`OutboundKeyRetiredError`), so a Discard in any window is honoured by the holder's queue and a delivered message leaves no ghost copy.
- **One Station per row.** Every row records its `station` (API base plus verified environment id); `flush`, `reconcile` and `check` act only on rows for the Station named, and the projection marks the rest as waiting for theirs.
- **Discard and dismissal.** `discard` refuses a `may-have-started` row; the only way it leaves is the user's explicit "I checked, discard it" (`dismissUnconfirmed`), which removes it and retires its key in one write. The same dismissal also withdraws an `invoking` row no renderer holds a claim on (a send that got no answer, released for the lookup; public rows mark it `awaitingLookup`), and refuses every other status.
- **Public row markers.** Public rows mark an `invoking` row `sendUnderWay` while another renderer that claimed it is proven running (its Web Lock is held), or while a flush pass of this renderer holds its own claim; a claim of this renderer's that no pass holds (a write-back that failed) is not. A claim whose renderer is proven gone (its lock no longer held) is public `awaitingLookup`, and `dismissUnconfirmed` withdraws it too, rechecking that renderer's liveness under the queue lock and refusing if the claim was re-taken; an unknown liveness is neither.
- **Flush passes.** The flush hook re-projects on another window's change notice. A pass starts from a projection only when a row the previous projection showed held back by an earlier row of its chat (`claimNext`'s rule) is now one this window may send (pending, held nowhere, for this Station, behind no unsent message, in a writable chat); a row that was sendable all along is not retried on every notice. That pass only sends: it neither reconciles (which can release a duplicate tab's held follow-up to pending) nor runs `syncHeld` (re-holding would take back a key a duplicated tab also holds, and that tab would answer in kind). A busy conversation with an identity can accept a durable inbox handoff; a busy chat without one remains blocked until its identity is known. Other non-mutable open states defer the send without spending an attempt. The hook starts a pass when a chat becomes sendable with a pending or `invoking` row, so a claim and its release never retrigger the next send. A queue change during a pass starts none, but when a full pass ends after one the hook reads the queue once: a released `invoking` row for its Station that it has neither asked about nor sent (released while the pass was in a transport call) starts one further pass, at most once per key. A queue read or settlement failure is reported ([`reportOutboundQueueUnavailable`](../../../src-ui/src/lib/outboundQueueReporting.ts)) only on this Station's chats that hold a projected outbox row and have no turn in flight, and the next successful projection clears that report.
- **Deferral backstop and lock failures.** As a backstop, `releaseDeferred` stamps `deferredAt` and `claimNext` skips a row deferred less than `OUTBOUND_DEFER_RETRY_MS` ago, whatever started the pass; the hook keeps one timer for the earliest such wait; when it fires it re-reads the queue (arming the timer for the next row still waiting) and starts a pass, so a skipped row is not stranded even when that pass claims nothing. A renderer whose renderer-lock request failed records its boot id in a bounded shared list, and its claims read as unknown liveness, never as gone; a held copy listed from another window never counts as a waiting row that starts a pass; while any row is `sendUnderWay` it re-projects every few seconds.
- **Capacity and migration.** A full queue evicts the oldest ordinary `pending` or `failed` draft; protected evidence is never an admission victim. An older accepted row without a nonempty provider turn id migrates to `may-have-started` with an explicit migration reason, never a replayable public acceptance.
- **Terminal evidence and live settlement.** Exact `(sessionId, providerTurnId)` terminal evidence lives in the same locked durable queue state as its accepted row, is consumed once, and reconciles a persisted accepted/evidence pair on a later `open()` after an interrupted write; a bounded completed-tuple record ignores a duplicate terminal after that consumption. A terminal never needs to be the currently open turn, but cannot settle a different session with a colliding provider id. A live foreground send may settle its own key when a delivery lookup confirms `started`, or an explicit server-stamped `turn.started.clientTurnId` matches an existing authored bubble. A heuristic match from an older unkeyed event is not retirement evidence. A recorded `started` cannot be downgraded by a lookup already in flight. After such proof, a late transport error cannot queue that message again; acceptance removes overlapping attempts of the same key while retiring it. Durable flush dispatches (`options.dispatch`) retain exact `(sessionId, providerTurnId)` terminal evidence or a delivery-lookup answer for the row's own key. An accepted row has one more way out, for a renderer that never receives its terminal (reloaded, closed or cut off while the turn ran; a snapshot replays no events): [`applyOrchestrationSnapshot`](../../../src-ui/src/hooks/orchestration/snapshotHandlers.ts) publishes the newest conversation activity record known for each conversation the snapshot names through [`outboundAcceptedTurnObservations.ts`](../../../src-ui/src/lib/outboundAcceptedTurnObservations.ts), which the outbox takes as `completeAcceptedTurnsNotOpen` once it has loaded (the snapshot path loads no module itself, and observations made before then wait, the newest sixteen), and an accepted row recorded before that read whose record names another open turn, or none, is removed with the same completed-tuple record a terminal leaves. The record names the open turn exactly; a row whose turn it still names, or whose conversation has no record (an older Station), is left for its terminal. This settles only a row Station's receipt already proved started, never a possible start. The projection calls a chat `queued` only while a row that is not `accepted` remains. A read of the queue that changes nothing writes nothing. Error observers run only after claim classification and cannot undo it.

**Code and evidence.** The implementation privately composes IndexedDB transaction storage, optional Web Lock cooperation, renderer claim identity, pruning, and an in-memory fence for a same-renderer storage fault. `useActiveChatSessionMessaging` is the foreground/replay transport Adapter; `useOutboundQueueFlush`, queued-message controls, and terminal event handling use the same Module Interface. The local steer queue and durable outbound queue are optional ChatDock capabilities: both are dynamically composed only when queue state exists and share `QueuedMessages.css` beside those lazy components, so their code and styles do not consume the always-loaded entry budget. Evidence lives in `src-ui/src/__tests__/outboundQueue.test.ts`, `outboundQueueLiveReconcile.test.ts` (a fresh module instance settling a killed renderer's row), `useActiveChatSessionMessaging.delivery.test.ts`, `useOutboundQueueFlush.test.ts`, `tests/message-delivery-recovery.spec.ts` (a real Station and a reloaded page), `outboundQueueTerminalIntegration.test.ts`, `useActiveChatSessionMessaging.test.ts`, `OutboundQueuedMessages.test.tsx`, and `outbound-queue-css-boundary.test.ts`. **Do not reintroduce:** hook-local mark/release/accept writes, a DOM session-observation event, session-id settlement of a possible start, automatic retry/eviction of possible-effect evidence, or queue-only code/styles in the eager ChatDock/entry surface.

## Session inventory Sources

Sources explains the reviewed-source contribution to one exact answer. It is not a search across the Session or an inferred citation list. The [exact-answer owner](../../../src-server/services/evidence/exact-answer-basis-module.ts) reads the evidence once, and the [inventory adapter](../../../src-server/services/evidence/reviewed-source-session-inventory-adapter.ts) narrows it for display.

**Interface.** `ExactAnswerBasisModule` is the runtime-composed
point-read Interface for one authorized Session answer. It sequences Thread,
assessment, retained narrative, and reviewed-source owners once, fences
authority after every await, then returns the existing Surface Basis projection
and the exact reviewed-source contribution. Station builds the answer's input
and Thread result contributions itself, so when Surface's parser rejects them
the read is `unavailable` (503) and the runtime logs a Station Basis composition
invariant; it never publishes Surface's fallback projection, whose gap would
blame an owner. Whole Task Basis records that answer as an `unavailable` gap.
Session ids are opaque and may contain `:`. `SessionInventoryModule` consumes
that result through the pure `ReviewedSourceSessionInventoryAdapter`; it never
opens a plugin, scans answers, or reads a whole Session to populate Sources.

**Contract and Seam.** Current-answer Sources contains at most one
`surface-answer-contribution`, with the exact reviewed ref plus closed review,
currentness, checked-at, and assessment-revision facts. `contributed-to` is
always explicit; support/citation/counter relationships are never inferred.
Whole Session and Kept-in-Task instead expose the closed
`session-source-index-not-captured` and
`task-source-provenance-not-captured` gaps. Runtime composition occurs after
the assessment/narrative/source owners exist and shares the instance with
orchestration and Task routes; `OrchestrationService` owns no Surface owner.
Without a tenant evidence composition, hosted reads can retain the authorized Thread answer while withholding personal assessment, narrative, and reviewed-source owners. The Sources group then reports the owner’s unavailable/not-captured state; it is not permission to load personal evidence or a blanket refusal of all answer data.

## Workspace checkpoints

A checkpoint preserves repository files observed around a turn. Restoring one changes files; it does not undo the conversation, commands already run, or external services. Capture timing and restore authorization are separate boundaries.

**Purpose and interface.** Checkpoints retain file snapshots associated with a
Session's turn events. `TurnCheckpointCaptureCoordinator` queues `baseline`
and `settle` captures; `CheckpointIndexStore` records outcomes, and
`CheckpointRefStore` owns their Git objects/references. Capture includes tracked
and non-ignored untracked files. Missing directories, refused Git configuration,
capture failures, and pruned objects are distinct from an empty successful diff.

**Capture boundary.** The event subscriber queues work without waiting for it.
The per-thread queue orders captures with each other, not with engine effects.
The checkpoint mutation lock coordinates capture, retention, and restore; it
does not turn a phase label into proof of exact pre-turn or post-turn state.

**Turn patch comments.** The Chat workspace and Parallel worktree changes
previews expose inline feedback through the authorized checkpoint read. Station
binds each comment to a Session, turn, observed checkpoint pair, file, diff side,
and line. Creation rechecks the current principal and Session authority before
saving the authenticated author. The composer carries the comment as removable
context. The local foreground send records the outgoing request key on the
author's matching comments after accepting the message or queuing it in the
conversation inbox. It checks each Session in persisted lineage independently,
including earlier Sessions after a handoff, and rechecks membership and
authority while holding the comment store lock. After Session deletion commits,
cleanup takes the same lock and removes the Session's comment file and recovery
copy for its tenant. A refused deletion preserves both.

**Restore boundary.** `CheckpointRestoreService.preview` binds a short-lived
preview to the caller, Session/turn/phase, checkpoint identity, and current
tree. It shows at most 200 paths and reports truncation. Confirmation rechecks
these facts, repository configuration, and caller authority, records a recovery
reference, materializes the target tree, verifies it, and persists a receipt.
Failure after filesystem work can leave an uncertain outcome; it is not an
automatic rollback of commands, conversation history, or external effects.

[Runtime composition](../../../src-server/runtime/routes/runtime-routes.ts) wraps
restore in `OrchestrationService.runWorkspaceRestore`, which excludes admitted
turns for the same canonical Git working-tree root. It is not a filesystem
lease against arbitrary external editors/processes. The chat control previews
`settle`. The CLI uses the same authenticated SDK endpoints to preview either
phase and requires the reviewed preview ID and tree hash for confirmation.

**Follow the evidence.** Begin with the
[user journey](../../user/workspace-checkpoints.md), then
[capture](../../../src-server/services/checkpoints/turn-checkpoint-capture.ts),
[restore](../../../src-server/services/checkpoints/checkpoint-restore.ts), and
[restore tests](../../../src-server/services/checkpoints/__tests__/checkpoint-restore.test.ts).
These tests use isolated repositories; they do not prove a packaged app or a
restore in the user's working tree.

## TerminalSessions

[TerminalSessions](../../../src-server/services/terminal/terminal-sessions.ts) owns
instance UUIDs, durable Project/binding records, cwd confinement and operation
authority. [ShellHost](../../../src-server/services/terminal/shell-host.ts) supplies
a replaceable process handle. The in-process implementation uses node-pty;
[SupervisorShellHost](../../../src-server/services/terminal/supervisor-shell-host.ts)
is used instead when the process supervisor grants `workloads`. Then the shell and
its journal live in the supervisor's workload host
([PtyWorkloadHost](../../../src-server/services/terminal/pty-workload-host.ts), built as
`station-pty-host.js`), and a running session is reattached after a core restart.
[TerminalJournal](../../../src-server/services/terminal/terminal-journal.ts) owns
serialized sanitized records, a shell's recorded sizes (#4625), bounded memory
and append-only disk segments;
[journal privacy](../../../src-server/services/terminal/terminal-journal-privacy.ts)
keeps them private to Station's user on Windows, where file modes set no ACL.
The [operator control routes](../../../src-server/routes/projects/terminal-session-routes.ts)
are composed by runtime routes and disposed at runtime shutdown. They admit
the operator in person and the operator's own paired devices
([`isTerminalOperator`](../../../src-server/security/coding-authority.ts)); hosted,
account, member, agent and plugin admission is withheld. Engine sign-in, the
Project terminal close and the process projections reach TerminalSessions; no
other terminal service or listener remains. An ACP engine's terminals are
`command` sessions opened through
[AcpSessionTerminals](../../../src-server/services/acp/acp-session-terminals.ts)
(pipes, an output cap, and termination that ends what the command started, from
[command-process.ts](../../../src-server/services/terminal/command-process.ts); on
Windows a Job Object made by the
[Job guard](../../../src-server/services/terminal/windows-command-guard.ts), #4624),
on personal hosts only, through `openAgentCommand`: only for a host-confined
session in its own thread binding (#2497). `restart` keeps a session's id and starts a new
journal segment. Deleting a Project ends its running sessions through
`endProject`, wired into the Project routes as `endProjectTerminals`.
A person's command sessions run a Project package script by
name or an agent's approved command
([command programs](../../../src-server/services/terminal/terminal-command-programs.ts));
a script restarts by name. An agent's `terminal_run` requests wait in
[TerminalRunRequests](../../../src-server/services/terminal/terminal-runs.ts), one
approval per run, and [their routes](../../../src-server/routes/orchestration/terminal-runs.ts)
start an approved one as the approving person.

The `terminalHistory*` [retention settings](../../../src-server/services/terminal/terminal-retention.ts)
are read before each open and usage read: history on or off, the journal
directory (ended journals move there), maximum age and the per-terminal and
total sizes; agent command sessions are retained in a separate 16-record pool
that never expires a user shell. On start, a shell that ended only because its host went away
reopens under the same id below a "restored after restart" divider, only
inside its binding as it resolves then (#492; otherwise it stays ended with a
recorded `restoreRefused` reason); one the
supervisor reattached, or that ended by itself, is not restored. Shell records
carry a stable `ordinal`, and an `adopt` open answers with the binding's
running shell, so concurrent opens of an empty binding share one. The
[history routes](../../../src-server/routes/projects/terminal-session-routes.ts)
report usage per Project and clear ended terminals' history. The
[design](../../design/terminal.md#journal) owns the rules; Ghostty is separate. The
[same-origin gateway](../../../src-server/services/terminal/terminal-gateway.ts)
mounts on the API listener through Station's API server and redeems a
single-use [ticket](../../../src-server/services/terminal/terminal-tickets.ts)
before each upgrade, with per-identity fairness, reserved operator slots,
ping/pong liveness and a maximum lifetime. Its
[channel runtime](../../../src-server/services/terminal/terminal-channel-connection.ts)
owns per-channel byte credit, replay acknowledgement and a bounded command
queue. It uses the same operator admission as the HTTP seam. The SDK's
[session store](../../../packages/sdk/src/client/terminal-session-store.ts) is its
client; the [admission suite](../../../src-server/services/terminal/__tests__/terminal-gateway-admission.test.ts)
drives the store against the real gateway.
Global reservations bound retained record/journal instances, disk storage and raw
tail payload. Ended/failed records can expire; request-triggered eviction checks
operate authority on the victim's stored Project/binding, while live sessions
remain pinned. The [POSIX backend](../../../src-server/adapters/pty-process-groups.ts)
freezes and terminates discovered owned job-control groups. The
[production route test](../../../src-server/runtime/routes/__tests__/runtime-routes-station-control-read-scope.test.ts)
opens real PTYs through HTTP admission, checks both configured Project roots and
refuses cross-Project/binding access. Its credential fixture is not live pairing
or account admission qualification.
Windows ConPTY uses pinned published node-pty 1.2.0-beta.18 prebuilds with the upstream native handle-vector mutex repair, plus the managed [lifecycle patch](../../../patches/node-pty-1.2.0-beta.18.patch). The adapter waits for a positive PID before workload tracking, pauses startup reads until a data subscriber, retains an observed exit for a late subscriber, and rejects failed startup. Close observation and release do not depend on first output. The [adapter tests](../../../src-server/adapters/__tests__/node-pty-adapter.test.ts) cover initial output/exit, invalid-directory refusal, and termination with first output held, without increasing the cleanup bound.
The [socket suite](../../../src-server/services/terminal/__tests__/terminal-gateway.process.test.ts)
qualifies real PTY/socket resume, credit, scope refusals and resize ordering;
its injected identity seam does not qualify live pairing or remote egress. The
[real PTY suite](../../../src-server/services/terminal/__tests__/terminal-sessions.process.test.ts)
checks durable replay, scope/cwd refusals, service-level observer refusal,
journal bounds and history migration. It does not qualify Windows, native
clients, live remote access, or process survival across server restarts. The
[retention suite](../../../src-server/services/terminal/__tests__/terminal-retention.process.test.ts)
covers restore, retention settings, ordinals and a two-client `adopt` race on a
real loopback server.
