# Collaboration and shared state

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [SharedWorkingState](#sharedworkingstate) | Converge one authorized text document through versioned causal operations and bounded resync. | `src-server/domain/shared-working-state.ts` |
| [LiveWorkSession](#liveworksession) | Project bounded, separately authorized ephemeral work presence for one exact Project/Task/surface/session. | `src-server/domain/live-work-session.ts` |
| [SharedWorkingStateEditingCapability](#sharedworkingstateeditingcapability) | Plan exact text-edit operation batches from archive#2889 atom snapshots and prove preview/operation identity. | `src-server/domain/shared-working-state-editing.ts` |

## SharedWorkingState

**Purpose and interface.** [SharedWorkingState](../../../src-server/domain/shared-working-state.ts)
owns converged text for one exact Project/Task/document. Production callers
construct `new SharedWorkingState(options)`, which exposes only the untrusted
`apply(operation, authorization)` port. `createSharedWorkingState()` also
returns the adapter-owned `recovery.replay()` and
`recovery.reconcile(currentGrant)` ports; it has no production caller yet. Live results
are `applied`, `duplicate`, `deferred` or a named rejection. Trusted replay can
also return `replayed`; missing dependencies can still defer. The text,
content-addressed revision, snapshot, compaction and resync APIs expose document
state without granting transport, storage or participant-directory authority.

**Invariants.** Version-two operations require well-formed Unicode and exact
document identity. Actor ID and current writer epoch are checked before live
duplicate/defer decisions and again when deferred live work is released.
Same operation ID with a different digest is `operation_equivocation`.
V1 operations and stored atom snapshots remain readable. A v1 snapshot keeps
its exact revision until an accepted mutation writes canonical v2 runs;
resync requires explicit v2 support.
Authoritative replay of an identical deferred operation promotes it to trusted;
recovery without a current grant leaves live obligations pending. Causal parents,
predecessor atoms and tombstones determine ordering, not wall-clock timestamps.
Display labels and Session/run correlations are attribution, not authorization
or convergence identity.

Pending IDs, digests and admission class contribute to revision/checkpoint
identity. A snapshot preserves pending obligations and validates its claimed
revision on restore. Rejecting deferred live work invalidates the affected
replay window; resync returns a snapshot rather than an impossible delta.
Deferred count/byte and replay limits bound those windows, not total process
memory for an indefinitely growing document. Runs retain text once per insert
and compact deleted ranges without losing old scalar anchors. Operation
digests still grow with edits; worker admission enforces the same 512 KiB
snapshot bound as evidence and the unchanged SQLite CHECK. Each small save adds
about 180 B of metadata, for roughly 2.5–3k saves per document before explicit
`document-full`, depending on text and fragmentation. Inserts leave a 16 KiB
deletion reserve in both snapshot and evidence-record budgets; deletes can
spend it even when splitting a run grows stored bytes. That reserve is finite. Ordinary saves coalesce an unclaimed candidate; a
full Station-wide ledger can still refuse a requested immutable reference.
Presence and cursors never enter
the durable document facts. The [design record](../../design/shared-working-state.md)
explains mechanism choices and historical constraints.

**Downgrade.** The pre-v2 reader's exact schema fence rejects v2 snapshots.
Its worker returns unavailable rather than an empty document; the runtime
propagates this and the document route returns HTTP 503 `Room unavailable`.
The stored snapshot is preserved and further settlements refuse. Like room
v4/v5 schema fences, this needs a compatible reader or a pre-upgrade home
backup for rollback; no implicit conversion or document reset is supported.
This compatibility conclusion is source-derived, not an executed downgrade.

**Current composition.** [ProjectTaskRoomWorkingState](../../../src-server/services/orchestration/project-task-room-working-state.ts)
and its worker own private SQLite settlement and snapshots. They instantiate
the live-only `SharedWorkingState`; no production caller composes the
`createSharedWorkingState()` recovery ports yet. [ProjectTaskRoomRuntime](../../../src-server/services/orchestration/project-task-room-runtime.ts)
supplies current authority and projects text/revision through the closed browser
contract. This persistence adapter exists today. The browser neither owns an
operation factory nor receives the atom graph.

**Evidence and limits.** `src-server/domain/__tests__/shared-working-state.test.ts`
checks permutations, duplicate and delayed delivery, compaction, snapshot/delta
recovery and stale/malformed authority. Room working-state/runtime suites test
the persistence composition separately. These are first-party document
contracts, not compatibility evidence for a third-party CRDT wire format.
`station.shared_working_state.operations` emits bounded operation/outcome labels.

## LiveWorkSession

**Intent and Interface.** `LiveWorkSession` owns one bounded, deterministic
ephemeral projection for an exact Project/Task/surface/session. Its public
Interface is join, heartbeat, explicit announce/withdraw/depart, watch, follow,
local input, typing, bounded material replay, projection, revision reference,
and system-authorized export/restore/recovery. Server identity/work and revision
authorities supply attributable product facts. Actor-facing operations re-evaluate
authorization, with independent join/read/write/watch/follow/announce/history-read
capabilities.

**Contract.** No current liveness is reconstructed from replay or recovery.
Private participants are self-only; only a confirmed announcement publishes
targetable state. Explicit departure removes presence; TTL expiry is applied
when the caller supplies time to an admitted operation or projection. A host may
hold back the recorded closure of a lapse (`absenceMs`); the lapsed participant is
hidden either way. The pure
module does not run its own wall-clock timer. Both retain a recoverable material
closure. One announcement owns one canonical closure and reserves its worst-case
count/bytes before publication. Fixed-size
IDs digest an explicit ordered scalar projection including durable occurrence
and request identity. Only indeterminate intents remain pending; terminal facts,
dependencies, ordinals, reservation, terminal-linked self-contained replay, and
safe clock survive a bounded, server-authorized restart record. Actor and recovery
retries have separate rate budgets. Revisions require exact resolver-owned ID/Project/Task/session/run
evidence. Missing Adapters fail before creating/restoring an obligation.

**Current composition.** `ProjectTaskRoomRuntime` constructs the live session,
binds server identity/grant resolution, persists private recovery records and
projects browser-safe presence. It does not restore participants as live after
a restart.
`ProjectTaskLiveWorkHistoryAdapter` is the history seam: it consumes only
`ProjectTaskRoomAuthority` plus a server grant issuer, revalidates an actor/scope/
capability grant for every append, and maps stable live intent IDs to room proposal
IDs. Its async settlement path projects exact committed or duplicate room receipts;
denied/rejected results refuse by named reason, while malformed/throwing/unavailable
results remain indeterminate. It owns no EventStore, worker, SQLite, route, or
transport. `src-server/domain/__tests__/live-work-session.test.ts` and
`src-server/services/orchestration/__tests__/project-task-live-work-history-adapter.test.ts`
are the focused contract evidence. **Do not reintroduce:**
an API/database/UI here, a second message/presence log, caller-authored actor/work
facts, insertion-order IDs, authority inferred from replay, or restored liveness.

## SharedWorkingStateEditingCapability

**Purpose and interface.** [The editing capability](../../../src-server/domain/shared-working-state-editing.ts)
turns a desired text value and selection into exact operations over a private
SharedWorkingState snapshot. `plan({ currentText, desiredText, selection, pending })`
returns unchanged, a bounded refusal, or a frozen batch. `projectPending()`
replays those exact operations; `transformSelection()` maps exact atom
boundaries through pending batches. Neither is an independent text-rebase
algorithm.

**Planning rules.** The capability restores and validates the snapshot, applies
pending batches, and requires the resulting text to equal the supplied editor
base. It clones actor/attribution data and maps UTF-16 selection boundaries to
Unicode scalars and visible atoms. Deletions name exact atoms; remote atoms
inserted later are not swept into that deletion. Insertion names the exact
predecessor. Where immutable RGA sibling ordering would put a retained suffix
before the inserted text, the planner reinserts that suffix to obtain the
requested text. Applying the resulting batch to a cloned document must reproduce
the desired text before the plan is accepted.

Deletion operations are chunked by measured JSON UTF-8 bytes, replacing the
older fixed 128-atom limit. [Shared limits](../../../src-shared/collaborative-edit-limits.ts)
bound each operation to 256 KiB, the sum of operation bytes to 96 MiB, and a
batch to 384 operations. Text has separate 256 Ki code-unit and 256 KiB UTF-8
limits; atom IDs and selections are checked too. These are admission ceilings,
not a promise that every maximum-sized edit has acceptable interactive latency.

**Identities.** RGA siblings render in ascending atom-ID order, so a
mid-document insert lands in place only when its atoms sort below the
predecessor's existing children. The planner passes the planning state's lowest
atom ID to `nextIntentId`, and both server callers mint `lowSortingIntentId`:
`!`, a fixed-width base-36 counter one below that ID's, and a random suffix.
Derived from document state alone, it holds across restarts and writers;
UUID-era IDs sort above `!`. Any other identity stays correct, but the planner
may then delete and reinsert the retained suffix
([#4008](https://github.com/kontourai/station/issues/4008)).

**Callers.** `ProjectTaskRoomRuntime.editPlan()` and `publishAgentDocumentEdit()`
use this capability on the server. Browser edits receive an opaque intent ID
and digest plus text/selection preview, never atoms, operations or a writer
grant. The runtime keeps at most 256 private plans, expires a plan after five
minutes, and settles only its exact scope/principal/digest. If the in-memory
plan is absent, submit can read an already durable matching receipt; it cannot
reconstruct an unsubmitted plan after restart.

**Evidence.** `shared-working-state-editing.test.ts` checks Unicode, exact
preview, byte chunking, insertion ordering, deletion, clone ownership and
selection transforms. `project-task-room-runtime.test.ts` checks the production
server composition; mounted Task editor tests check opaque receipt handling.
Keep those layers distinct when changing planning, retry or browser payloads.

## Evidence-gated and retained internal work

### Project-resource resolver evidence: archive#1501 and archive#1775

The project-resource shadow report is an evidence gate, not a cutover signal. Its own
report says a passing record has no versioned current-resolver provenance and does not
cover caller-supplied-cwd precedence, the home/ACP terminus, or final effective-cwd
existence. Keep archive#1501 slice 3c and archive#1775 explicitly gated until a versioned
current-resolver observation and the remaining owner decisions exist. Do not use
accumulated shadow populations as proof that a resolver migration is safe. See
[`scripts/project-resource-shadow-report.ts`](../../../scripts/project-resource-shadow-report.ts)
and [portable project identity](../../design/portable-project-identity.md).

### archive#2525 retained internal boundaries

Turn deduplication, adoption, recovery, and private credential application are completed
behavioural ledgers. Remaining EventStore details are retained on purpose: command
receipts still participate in adoption's atomic commit; Console delivery progress uses
`readConsoleDeliveryProgress`/`writeConsoleDeliveryProgress`, consumed by
[ConsoleBridgeService](../../../src-server/services/evidence/console-bridge-service.ts),
with monotonic SQLite advancement; and a broader session journal has no
deletion-complete caller family. Wrapping any of these in storage-shaped CRUD would be
shallow. Their disposition and the next evidence required for a deep extraction are in
[EventStore ledger migration](../../design/event-store-ledger-migration.md).

## Cloud move preparation

The private [planned home transfer store](../../../src-server/services/orchestration/planned-home-transfer-store.ts)
owns conditional ownership decisions. The
[paired authority](../../../src-server/services/orchestration/paired-home-transfer-authority.ts)
binds those decisions to current authenticated participants, while
[remote room bindings](../../../src-server/services/orchestration/home-transfer-room-binding.ts)
bind checkpoint observations to enrolled endpoints.

The [admission journal](../../../src-server/services/orchestration/planned-home-admission-store.ts)
blocks transfer commits while effects remain unresolved.
[Control sessions](../../../src-server/services/orchestration/planned-home-control-session-authority.ts)
own private session exclusivity and explicit control-grant checks;
[operator reconciliation](../../../src-server/services/orchestration/planned-home-admission-reconciliation.ts)
settles existing admissions only through a trusted durable-receipt verifier. The
[room-write adapter](../../../src-server/services/orchestration/planned-home-control-room-write-adapter.ts)
binds control-session authority to the private history port and owns cross-room
admission identity.
The [room receipt verifier](../../../src-server/services/orchestration/planned-home-control-room-write-receipt-verifier.ts)
binds one canonical room-write admission and trusted home owner to an indexed,
integrity-checked EventStore receipt read. EventStore returns one immutable
receipt and its stored digest; callers receive no SQLite or receipt-list access.
The [controller guide](../../guides/home-transfer-controller.md) owns setup,
private integration contracts, recovery limits, and reproducible checks.
The [Task replica](../../../src-server/services/orchestration/project-task-room-replica.ts)
reserves an empty destination and copies retained history, receipts, Task
memory, document revisions and linked files under time-limited operator
approvals. A separate target approval lets the controller open that verified
copy for edits while the source stays sealed. Production control-session
transport, operator reconciliation transport and provider admission
remain integration requirements under the
[channel home authority design](../../design/channel-home-authority.md).

`@kontourai/station-contracts/cloud-move` owns the public preview shape.
`@kontourai/station-shared/cloud-move` owns bounded read-only setup inventory and
explicit provider selection. The AWS adapter in `packages/shared/src/cloud-aws-ec2.ts`
renders a deployment template; `packages/cli/src/commands/cloud.ts` is the thin
command caller. Preview is non-atomic and never grants transfer or execution
authority. The preview exports no credential stores, plugin journals, live
capabilities, workspace bytes or Session databases. Separate CLI workspace
commands use [workspace-package.ts](../../../packages/shared/src/workspace-package.ts)
to pack, inspect, unpack and verify an encrypted Git workspace package. Its
receipt explicitly reports no execution-authority transfer or credential
enrollment; source/target quiescence remains the operator's prerequisite.
`cloud import-project` composes unpack/verification with the selected target's
Project creation API and retains an import if that HTTP mutation fails. These
operations do not activate a home transfer or resume an agent.
The [cloud-move design](../../design/cloud-move.md)
owns the remaining transfer, enrollment, fencing, and UI sequence.

Actual filesystem and command tests live in
`packages/shared/src/__tests__/cloud-move.test.ts` and
`packages/cli/src/__tests__/cloud.test.ts`. Template generation and schema
validation do not establish AWS provisioning or application readiness.
