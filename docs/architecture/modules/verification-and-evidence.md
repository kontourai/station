# Verification and evidence

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [RevisionEvidenceModule](#revisionevidencemodule) | Freeze immutable shared-state revisions and resolve Station-local evidence references. | `src-server/domain/revision-bound-evidence.ts` |
| [ActionOperationModule](#actionoperationmodule) | Retain one authorized platform mutation's reconnect-safe execution status without owning its domain lifecycle. | `src-server/services/operations/action-operation-service.ts` |
| [ReviewEvidenceModule](#reviewevidencemodule) | Run independent read-only reviewers over one exact revision range and retain attributable findings without minting a verdict. | `src-server/services/evidence/review-evidence-module.ts` |
| [VerificationCoordinator](#verificationcoordinator) | Coordinate one provenance-bound verification request through admission, execution, and receipt publication. | `scripts/lib/verification-coordinator.mjs` |

## Evidence, reviews and gates

Execution records feed reviews, configured gates and repository readiness, and
each keeps its own owner. Ordinary chat is not automatically a gated Flow run.
The [glossary](../../glossary.md#evidence-reviews-and-gates) defines the words.

**Veritas** owns repository standards and readiness. **Surface** owns trust
bundle semantics. **Survey** owns its review chains. **Flow Agents** supplies
process state, skills, and policies through published contracts. Station
composes these products; it must not copy their private implementations or
claim their state from a UI label.

- A Flow run evaluates gates against evidence and writes reports.
- Veritas produces merge readiness records; Station maps those records into readiness evidence.
- Surface owns trust bundle and trust report semantics; Station renders them.
- Flow Agents policy classes shape process discipline before, during, and after agent work.
- Veritas shadow is the working-tree governance readiness check for Station itself.

**Where each part lives.**

- [Flow policy](../../../src-server/services/orchestration/flow-policy-sidecar.ts)
  attempts a Session binding only for an explicitly selected, non-retired
  `metadata.flowDefinition`; a workspace definition alone is insufficient. The
  public start command does not accept it, so no chat or Task can be started
  with a Flow today.
  [Session attachment](../../../src-server/services/flow/orchestration-flow-gate.ts)
  resumes a saved run only when its Session ID, subject and definition ID
  match. A conflict emits a warning and leaves the saved run and its exceptions
  untouched. The Session can still start. Completion evaluates gates only for
  a binding recorded in Session history.
- [Stopped runs](../../../src-server/services/flow/stopped-flow-runs.ts) finds
  runs that are out of attempts by Project, with or without a chat. The
  [Inbox](../../../src-server/services/projects/attention-projection.ts) lists
  and counts them only for a person who may read that Project and accept the
  exception, until the run goes on or somebody accepts it.
- [Readiness bridge](../../../src-server/services/flow/flow-readiness-bridge.ts)
  attaches the Veritas record as [readiness evidence](../../glossary.md#evidence-reviews-and-gates).
- [Readiness service](../../../src-server/services/evidence/veritas-readiness-service.ts)
  shares a cached or running result only for the same workspace and check.
  A request for one check cannot supply full merge readiness to Flow.
  Refresh joins a matching run or starts a new one. Different checks run
  in sequence within a workspace. Full readiness requires a readable
  evidence record whose run ID matches the CLI summary. If the record is
  missing or mismatched, automatic attachment leaves the gate's missing
  evidence verdict in place and reports the error.
- [Merge readiness](../../../src-ui/src/components/readiness/ReadinessPanel.tsx)
  marks a previous Project's result during a switch and disables setup and
  refresh on that result. After a failed refresh, retry before relying on a
  verdict. [Trust bundles](../../../src-ui/src/components/trust/TrustPanel.tsx)
  show claims for a selected artifact. A verified claim alone does not
  authorize an action or satisfy a gate.
- The [Flow console](../../../src-ui/src/components/flow/FlowRunConsole.tsx)
  separates the original gate verdict from its current standing. Keeping
  an evaluation in a Task retains that specific run, gate and evaluation.
  Changing the Project, evaluation or authority closes an open Task picker.
- [Independent review](../../../src-server/services/evidence/review-evidence-module.ts)
  validates finding structure and exact Git locations. Reviewer confidence and
  reproduction labels remain declarations unless separate execution evidence
  supports them; a readable receipt is not an independent proof of the defect.
- [Exception recording](../../../src-server/services/flow/flow-run-service.ts)
  forwards the gate, reason and authority to Flow. Its route and configured
  policy own access; the displayed authority label is not an identity attestation.
  Flow lets an exception count only when its gate is checked again, so Station
  checks that gate at once, and again later if that fails.
- [Command evidence](../../../src-server/services/flow/flow-command-evidence-bridge.ts)
  and [review attachment](../../../src-server/services/evidence/flow-review-evidence-attachment.ts)
  have separate input and attribution rules.

The [gate card](../../../src-ui/src/components/flow/FlowGateVerdictCard.tsx)
lists missing expectations reported with a wait, block or route-back. A
retained Task evaluation shows the original decision and any recorded
exception. Only a Session block that explicitly requires an exception
prompts for one.

Read the actual receipt and its source revision before interpreting a summary badge.

## RevisionEvidenceModule

**Purpose.** [RevisionEvidenceModule](../../../src-server/domain/revision-bound-evidence.ts)
freezes a settled `SharedWorkingState` snapshot into an immutable,
content-addressed Station receipt. `revision()` reads a defensive copy;
`resolveEvidence()` and `resolveGateInput()` report `AVAILABLE`, `UNAVAILABLE`
or `UNVERIFIED`. Those names describe binding/availability, not a Surface
assessment, Flow gate verdict, Survey decision or Veritas readiness result.

**Identity and attribution.** Freeze restores the untrusted snapshot through
SharedWorkingState and refuses deferred causal work as `pending_state`.
A required server-owned authority derives actor and correlation from the exact
Project/Task/document scope, shared revision and request identity. Caller
attribution is ignored. The module computes its deterministic identity first;
the authority then attests that exact identity, parents, scope, actor and
canonical payload. The attestation cannot change the revision ID. Parents and
proposed-change before/after pairs must have the same scope.

`resolveProposedChange()` uses an injected lookup of the existing change owner;
it does not create a second change lifecycle. Without that lookup it returns
`UNVERIFIED`. The production room bridge currently supplies attribution only
and exposes no proposed-change resolution operation.
With the lookup present, it checks canonical decision shape, transitive ancestry,
exact correlation and snapshot content. Its diff preserves the owner's supplied
snapshots/hashes rather than inventing another hash convention.

**Persistence and limits.** Defaults admit 256 revisions, a 4 MiB portable
bundle, 512 KiB snapshots, 256 KiB text and 768 KiB records; identifier, label
and attestation sizes have separate limits. Import checks entry count before a
cycle-safe escaped-JSON byte traversal, then validates identity, restored state,
parent closure, scope and every authority binding as one batch. Arrays/objects
and nested byte budgets are bounded, including sparse arrays and surrogate
escaping; element and member counts are bounded by the byte budget itself, not
a fixed count (a 4,096-element cap refused Task documents of more than 4,096
atoms, [#4007](https://github.com/kontourai/station/issues/4007)). The room
working-state worker applies the same per-document bounds before it commits a
write (`revisionEvidenceAdmission`). A Task document uses run snapshots, admits
a 12,000-character proposal brief, and compacts deleted ranges while retaining
operation identities and scalar anchors. Runs make the 256 KiB visible-text and
768 KiB record limits reachable; the worker checks both alongside the 512 KiB
snapshot limit, reserving 16 KiB in snapshot and record budgets on inserts for
deletions. About 180 B of metadata per small save gives a document roughly 2.5–3k
lifetime saves before explicit `document-full`, depending on text and fragmentation.
Ordinary saves replace an unclaimed full-snapshot candidate. Task Review claims
the exact revision before creating a plan anchor; only requested references consume
the shared 256-receipt / 4 MiB ledger. A full ledger refuses new references; a
deterministic freeze refusal releases the unmarked claim so later saves can
replace the candidate. See the [freeze policy](../../decisions/revision-evidence-freeze-policy.md).
Missing compatible attribution is `attribution_unverified`; a portable
file alone grants no trust. Returned records, exports and projections are cloned.

[EventStore](../../../src-server/services/orchestration/event-store.ts) composes the
[SQLite persistence adapter](../../../src-server/services/orchestration/sqlite-revision-evidence-persistence.ts).
It preflights count/text/byte limits before 32-row restore pages. A validated
ledger digest is rechecked under `BEGIN IMMEDIATE` before batch persistence;
a stale witness/response-loss path gets one bounded retry. SQLite
write batches use a temporary zero busy timeout. A room worker that saves a
document edit or moves a Task keeps the lock for up to 100 ms while the main
thread answers, and must not stall that thread. A contended freeze retains its
publication outbox; a later person or agent save drains and retries once on
`revision-publication-pending`, with current authority rechecked.
Proposal seeding also rechecks its empty-document precondition inside the worker
transaction, including retries.
Current persisted reads refresh canonical truth. Registration precedes callback-bearing restore,
and lifecycle generations fence every external callback and successful
projection so reentrant close cannot refill or disclose a closed module's cache.

**Production connection.** [ProjectTaskRoomRevisionEvidenceBridge](../../../src-server/services/orchestration/project-task-room-revision-evidence-bridge.ts)
uses bounded freeze grants and domain-separated EnvironmentSecurityService HMAC
attribution in the personal Task room. A consumer requests a specific working
revision; the worker claims it durably before the bridge freezes that exact
private snapshot and publishes a scope-bound revision link. A save alone does
not request evidence. Unknown freeze failures retain the recovery obligation.
Its reader omits full snapshots and attestations; it is not a general ledger
CRUD/import endpoint. Room shutdown closes the bridge before EventStore.

[Domain tests](../../../src-server/domain/__tests__/revision-bound-evidence.test.ts),
[SQLite tests](../../../src-server/services/orchestration/__tests__/revision-evidence-persistence.test.ts),
and [room composition tests](../../../src-server/services/orchestration/__tests__/project-task-room-revision-evidence-bridge.test.ts)
cover identity, authority, bounds, restart, witness races, corruption and
reentrant close. Keep this receipt owner separate from mutable buffers, text
convergence and downstream verdict semantics.

## ActionOperationModule

**Purpose.** [ActionOperationService](../../../src-server/services/operations/action-operation-service.ts)
adds a small durable Activity record around an existing operation. Tasks,
Sessions, runs and domain receipts still own the work itself. The service
provides creation, revision-checked update, authorized get/list/watch and a
cancellation interface. Records use typed domain references/re-entry targets
and bounded progress, with account and optional machine/Session scope.

**Storage and observation.** FileActionOperationStore locks the existing JSON
path, reads inside that lock, derives a cloned ledger and atomically publishes
before returning. There is no process-local authoritative ledger cache.
Defaults allow 25 active rows, 25 retained terminal rows, 50-item pages and a
512 KiB store. List ordering follows creation; watch ordering follows
actor-visible changes. This prunable Activity ledger is not an execution or
evidence archive.

Authorized reads can persist a stale-operation progress change: after 30 minutes
without an update, an active visible row receives `reconciliation-required`
and a new revision/change sequence. It does not become failed merely because
it is old. This is durable observation maintenance, not a purely in-memory
projection. Store/schema failures do not become an empty trusted history.

**Cancellation and active callers.** A supported cancellation needs an adapter
for the exact domain kind and only becomes cancelled after that domain reports
its durable result. A concurrent completion is reread inside the transaction.
The current [StationRuntime composition](../../../src-server/runtime/bootstrap/station-runtime.ts)
supplies no cancellation adapters, so its tracked operations declare cancellation
unsupported; the generic interface is not a working universal stop button.
Runtime passes one service to authenticated routes, conversation fork, attached
Session handoff, personal-host Walkthrough import and fleet observation. [Request authority](../../../src-server/services/operations/action-operation-authority.ts)
derives the account/machine scope and current Session-read check.

[FleetDispatchActionOperationObserver](../../../src-server/services/operations/fleet-dispatch-action-operation-observer.ts)
starts from exact authorized account/Session/correlation identity. The active
row does not yet have a routing receipt; settlement adds the sealed receipt ID
before terminal publication. [Tracking helpers](../../../src-server/services/operations/action-operation-tracker.ts)
use stable handoff identities and catch observation-storage failures so those
failures do not replace the wrapped domain result. The SDK/Monitoring UI consume
these browser-safe records, not the private file store.

The [Monitoring section](../../../src-ui/src/components/action-operations/ActionOperationsSection.tsx)
keeps platform actions separate from filtered sessions: operation records have
account and optional machine/Session scope, without the Project or client-origin
attribution those filters need. Its disclosure shows running and attention counts,
opens for work needing attention, and keeps recent history collapsed separately.
Terminal operation status owns the outcome text; retained progress does not make
a succeeded, failed or cancelled operation read as still working. Active
`reconciliation-required` operations remain visible as needing attention.

[Service tests](../../../src-server/services/operations/__tests__/action-operation-service.test.ts),
[tracker tests](../../../src-server/services/operations/__tests__/action-operation-tracker.test.ts)
and [fleet-observer tests](../../../src-server/services/operations/__tests__/fleet-dispatch-action-operation-observer.test.ts)
cover concurrency, authorization, publication faults and cancellation races with
fixtures. Do not add caller-created rows, arbitrary URLs, global watch cursors
or claims that an Activity status independently proves the underlying work.

## ReviewEvidenceModule

**Purpose.** [ReviewEvidenceModule](../../../src-server/services/evidence/review-evidence-module.ts)
runs a review of one immutable Git base/head range and records attributable
findings. A caller supplies a request ID and one to eight reviewer declarations,
or requests server-owned Repo Map selection. Status/read/list are durable
projections. A completed request means the review workflow produced its receipt;
the receipt can contain failed reviewers and is never itself a gate verdict.

**Selection and execution.** The host resolves Agent identities, rejects
self-review/duplicate reviewer Agents, and pins refs such as `HEAD` before opening
the workspace. Unavailable Repo Map selection records `not-verified` before
allocating a workspace/executor. The current
[runtime composition](../../../src-server/runtime/routes/runtime-routes.ts)
uses [OrchestrationReviewExecutor](../../../src-server/services/evidence/orchestration-review-executor.ts)
with Codex. It checks the engine's native read-only declaration and injects
server-only review isolation at Session start and turn dispatch; orchestration
maps that to read-only sandbox/never-approve settings. Caller input cannot
supply that internal isolation field. Distinct Agent identities and these
settings do not prove independent reasoning or a correct finding.

A durable prepared/invoking record precedes execution. The same request ID joins
in-flight work or returns its existing status; possible invocation is not
replayed after response loss or dead-owner recovery. Reviewer timeout, malformed
output and failure are recorded explicitly, not converted to a clean review.
Finding validation checks schema and the exact file/line in the reviewed Git
head. Confidence and `reproduced`/`reasoned-from-code` are reviewer declarations;
this parser does not independently verify a reproduction command receipt.
Delta mode follows bounded receipt ancestry and checks that each claimed finding
is assessed exactly once.

**Storage and cleanup.** [GitReviewWorkspaceSource](../../../src-server/services/evidence/git-review-workspace-source.ts)
serializes detached workspaces and defaults to eight retained workspaces. Git
location checks read exact blobs and reject symlink entries. Review and Session
worktree creation run against the repository configuration copy Station judged.
Before that copy is removed, creation validates the new directory and Git
registration, then settles the workspace's `.git` pointer to the canonical
registration through its checked file handle. A symlink, hard-linked pointer,
changed identity, or inconsistent registration refuses creation and preserves
the created workspace for inspection. This retains the path-swap limitations
of the repository admission boundary.
[FileReviewReceiptStore](../../../src-server/services/evidence/review-receipt-store.ts)
owns request and content-addressed receipt publication under Project filesystem
authority. Default per-Project receipt capacity is 256; protected evidence is
not silently pruned to admit another request. Aggregate reads cap the Project
inventory at 256 and materialize the newest 512 receipts. They may repair the
reference index under its lock. Unreadable/contended Projects are reported;
a missing workspace contributes no receipts rather than proving it has none.

A definitive start refusal with an exact persisted rejection receipt can release
the workspace. If the start was accepted but the receipt is unavailable, the
executor attempts bounded Stop only for the exact Session returned by the
dispatch owner. Confirmed Stop permits release. Unknown Session identity,
failed shutdown and a Stop that exceeds the cleanup deadline retain the
workspace. A repeated review request returns its original recorded cleanup.

**Task association.** [TaskCodeReviewModule](../../../src-server/services/evidence/task-code-review-module.ts)
projects the submission owner's server-derived Task/Project incarnation binding.
The association is published with request admission, before reviewer invocation;
it is not guessed from titles, commits or receipt content. Requests retain the
original Project ID and creation time as equality preconditions. Recreating a
Project with the same slug and checkout cannot rebind a saved request.
Receipt publication retains the admitted storage identity and rechecks authority
at commit. Project and aggregate readers keep Task-associated evidence behind
the same personal-only boundary; delta ancestry cannot drop that association.
The personal-host [Task code-review routes](../../../src-server/routes/evidence/task-code-reviews.ts)
recheck current Task authority and keep checkout observation, revision freshness
and reviewer outcomes separate. The [Details panel](../../../src-ui/src/views/task-workspace/TaskCodeReviewPanel.tsx)
uses Project-scoped SDK queries and preserves the original request across response
loss. Task checkout facts do not prove placement parity for independent room requests.

For a [requirement check](../../../src-server/services/evidence/task-acceptance.ts),
the Task owner resolves the submitted line numbers against the saved revision.
A fresh reviewer receives the selected text and target commit. The
[parser](../../../packages/contracts/src/review-requirements.ts) checks the
reported commit and exact sequence of lines before retaining observations.
The Task view shows those reports separately from findings. Project receipt
lists, direct receipt reads and aggregates exclude these checks.

**Consumers and evidence.** API, SDK client, CLI and station-control MCP share
`REVIEW_EVIDENCE_OPERATOR_SURFACE`. Project Review UI uses that client; the old
global Review Queue is not its current route. SDK submission has a 30-second
transport bound and recovers/polls by request ID, respecting caller cancellation.
[Flow attachment](../../../src-server/services/evidence/flow-review-evidence-attachment.ts)
uses `station.review-findings` with status `unknown`, never pass/fail/approval.

[Module tests](../../../src-server/services/evidence/__tests__/review-evidence-module.test.ts),
[executor tests](../../../src-server/services/evidence/__tests__/orchestration-review-executor.test.ts),
Git/store/route/SDK tests and the caller uncertainty probe establish specific
contracts. No live reviewer or native sandbox was exercised by this documentation
review. Keep model assertions, validated locations, execution evidence and gate
decisions distinct.

## VerificationCoordinator

**Purpose.** [coordinateVerification](../../../scripts/lib/verification-coordinator.mjs)
coordinates a named verification lane across worktrees on one host. It can
execute, join or reuse matching work and return rejected/cancelled/timed-out
outcomes. `verificationStatus()` projects host scheduling state;
`explainVerification()` shows the request, lane, receipt destination and status.
Callers use these operations rather than mutating leases or output ownership.

**Identity and admission.** [Request identity](../../../scripts/lib/verification-request-identity.mjs)
owns coordinator roots, request/output/receipt paths and execution-equivalence
keys. [Request context](../../../scripts/lib/verification-request-context.mjs)
validates lane/time/capacity, binds revision/worktree and exact Node/npm toolchain
provenance, and checks a submitted request at admission. Once admitted, an
owner executing a lane, or each full-regression phase, first takes a
[host heavy-check slot](../../guides/testing.md#host-heavy-check-slots) and runs its
children under it. Reuse and join take none. Provenance is checked
again before execution and each non-reused completion phase. A same-name lane
or green sentinel alone is not reusable evidence.

[Lease ownership](../../../scripts/lib/verification-lease-ownership.mjs) owns atomic
lease changes, exact process liveness, output fences, cleanup/recovery and
finished-lease retention. [Admission](../../../scripts/lib/verification-admission.mjs)
applies weighted/FIFO/host-pressure rules through that capability; it cannot
execute commands or publish receipts. Host verification pressure is separate
from the product's diagnostic CPU posture and cold-start lease.

**Execution, reuse and publication.** [Completion phases](../../../scripts/lib/verification-completion-phases.mjs)
validate checkpoints and run ordered full-regression phases without taking a
second parent lease. Execution lifecycle, terminal-receipt publication, artifact
projection and submission have their own owners. Output remains fenced until
terminal publication and cleanup establish their required facts. Local receipt
reuse normally reads; an invalid reusable-output receipt can instead be quarantined
and replaced with a tombstone under a narrow artifact-mutation fence.
[Fast diagnostics](../../../scripts/lib/verification-ci-fast-diagnostics.mjs)
attach changed-test evidence by digest/provenance without scheduling another run.

The [command entry point](../../../scripts/run-verification.mjs), submission worker,
stress runner and status CLI compose this interface. The local coordinator
supports diagnostic and explicitly requested completion work; canonical release
promotion evidence comes from the exact-SHA hosted workflow described in
[Testing](../../guides/testing.md). Neither a joined run nor a structural gate says
more than its actual selected checks establish.

[Coordinator tests](../../../scripts/__tests__/verification-coordinator.test.ts)
and [terminal-receipt tests](../../../scripts/__tests__/verification-terminal-receipt.test.ts)
exercise leases, same-worktree coexistence, phase reuse, cancellation, deadlines,
FIFO and publication failures. An import-direction check keeps the extracted
modules from importing the coordinator back; it is a structural check, not
proof of semantic completeness. Keep identity,
lease mutation and receipt construction with their single owners, and do not
bypass an output fence or add recursive command-entrypoint imports.

## Browser test evidence

**Purpose.** `test:fixtures:check`, `test:journeys:profile` and
`test:mutation:smoke` provide different evidence: syntax-policy admission,
measured browser journeys and targeted known-bad changes. `gate:for` calls the
same `fixturePolicyCommands` owner. [The testing guide](../../guides/testing.md#fixture-fidelity-and-test-effectiveness)
defines their intended use; none certifies every browser test by itself.

**Fixture boundary.** [Fixture policy](../../../scripts/test-fixture-policy.mjs)
scans specified syntax and keeps an explicit baseline/strict-file set. It cannot
judge whether assertions reach the claimed behavior. Typed engine/conversation
factories describe backend responses; types do not make a fake backend real.
[fixture-audit.ts](../../../tests/helpers/fixture-audit.ts) fails teardown for requests
sent through `rejectUnexpectedFixtureRequest` when a spec uses its extended
`test` fixture. It is not a global interceptor for every Playwright spec. Its
explicit exceptions return the real routes' answers for requests every mounted
App makes: the focus-presence POST's empty 204, and the managed-policy status GET's
no-policy body (`{ state: 'none' }`, #4518). Two more cover requests every open
conversation makes: the Session continuity GET's no-live-engine body
(`{ live: false, rewind: 'none', fork: 'none' }`) and the automation-hold GET's
not-held body (`{ held: false }`, #5869). Journeys about focus, a managed
policy, an engine rewind or a held chat must model those routes themselves.

**Profiling.** [Journey instrumentation](../../../tests/helpers/journey-profile.ts)
uses Chromium CDP, React commit observation, storage and DOM counters without a
production endpoint. [The runner](../../../scripts/run-journey-profiles.mjs)
selects declared journeys and binds results/raw profiles to the revision and
dirty state. Missing instrumentation fails instead of becoming zero-cost proof.
These are measurements of the named fixture journey and environment, not a
provider, native/device or general performance guarantee.

**Mutation.** [run-test-mutations.mjs](../../../scripts/run-test-mutations.mjs)
requires a clean committed baseline, owns child processes through the shared
process helper, records exact replacement bytes, and verifies baseline,
intended caught failure and restored pass. Restoration refuses to overwrite
intervening edits. A nonzero exit from missing prerequisites or empty selection
is not a caught behavioral defect. Ordinary focused tests apply every
registered edit in memory and look up its named test, so a stale case fails
without injecting anything. The mutation runner starts only the case's
focused test run, not a Station app. The default profiling lane runs each journey
through the canonical E2E runner (`scripts/run-e2e-suite.mjs`), which keeps
ownership of the Station app, home and ports. The opt-in UI-only
profiling lane separately owns a production UI preview and browser process
trees; it does not start a Station server or use a Station home.

Policy known-bad/control tests, factory-to-caller checks, profile-schema tests
and mutation verdict/restoration tests exercise the named contracts. Preserve
the real user action and observable failure when changing a fixture; a static
PASS is not evidence that the UI worked.
