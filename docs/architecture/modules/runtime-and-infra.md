# Runtime and infrastructure

[Module map](../module-map.md)

| Module | Intent | Primary source |
| --- | --- | --- |
| [DesktopStartupReadiness](#desktopstartupreadiness) | Admit the main desktop window only after an exact sidecar identity ticket commits. | `src-desktop/src/startup_readiness.rs` |
| [JsonFileMutationAuthority](#jsonfilemutationauthority) | Serialize bounded JSON read/derive/publish work without blocking the server event loop. | `packages/shared/src/json-file-storage.ts` |
| [StationHomeArchive](#stationhomearchive) | Validate, back up, and atomically restore one inactive Station home. | `packages/shared/src/station-home-archive.ts` |
| [StationHomeRecoveryPreflight](#stationhomerecoverypreflight) | Observe bounded recovery metadata without granting mutation or execution authority. | `packages/shared/src/station-home-recovery-preflight.ts` |
| [RuntimeResourcePostureController](#runtimeresourceposturecontroller) | Report host CPU diagnostics without influencing product work. | `src-server/services/infra/resource-posture.ts` |
| [StationInstanceReconciler](#stationinstancereconciler) | Observe and converge one installed Station instance safely. | `packages/cli/src/commands/station-instance-reconciler.ts` |

## DesktopStartupReadiness

**Purpose.** The [pure readiness transition](../../../src-desktop/src/startup_readiness.rs)
keeps a packaged desktop window from revealing application content before two
facts agree: the native host has proved the current sidecar identity, and the
main WebView has committed its React mount. The ticket binds generation,
instance ID, child boot ID and API base. A native page-start callback permits
identity proof but is not proof that the renderer mounted.

**Packaged runtime.** Desktop's registry helper and owned backend use the private
`station-node` executable beside the app, without changing the user's PATH.
Before claiming a home, Desktop validates the shared saved-connection list.
An unmarked legacy runtime root can offer explicit empty-list creation only
when filesystem and credential inspection find no saved-connection history;
confirmation revalidates under shared locks. Missing metadata after prior
initialization stays a restore-backup refusal. See [desktop build](../../guides/desktop-build.md#packaged-runtime)
and [missing saved connections](../../user/native-recovery.md#missing-saved-connections).

**Identity and reveal.** [Tauri composition](../../../src-desktop/src/lib.rs) owns
the current ticket, the single configured profile bound to the exact channel
home, and one of two startup proofs, chosen before anything is sent. When
the current sidecar generation's readiness line names a pinned listener
(#6019), the [pinned proof](../../../src-desktop/src/pinned_sidecar.rs) is a
handshake pinned to the home's identity key on the port that child
reported, and the Station must name the profile's environment. Otherwise
the home's owner-only local grant secret and the loopback startup-proof
pairing request check instance, boot and environment IDs; a home that took
the local-host cutover has no secret, so startup refuses with a recovery
step instead. Neither proof falls back to the other. That profile may have
no credential reference yet.
It rereads profile binding after network I/O and the supervisor ticket before
commit. Renderer-selected profiles and historical `setupSource` do not authorize
this bundled-startup proof. Native page/ticket callbacks request the proof;
the [eager React liveness sibling](../../../src-ui/src/platform/native/rendererLiveness.tsx)
reports only mount through `useLayoutEffect`, outside `PlatformBootstrap`.
StrictMode/remounts share one module-owned attempt. The host retains early
page/mount facts until DesktopServerState exists and replays them in order.

While waiting on macOS, the host can show a native startup cover drawn like the
renderer startup screen at rest: its background and text colors for the
window's appearance, the channel mark and "tation" in Fraunces as one centered
wordmark, the river track (with its moving crest unless Reduce Motion is on)
and a short centered status line below it. The WebView
stays alive at zero opacity, and the temporary accessibility hierarchy exposes
the cover rather than hidden application content. Reveal removes the cover,
restores opacity and normal AppKit accessibility children, then focuses that
same WebView. Merely hiding the WebView or copying a reveal-time accessibility
snapshot would change those guarantees. Covering always clears first
responder before **Restart** may take it, and WebKit can still
retake it for the hidden WebView, so while the cover is up a window-scoped key
monitor evicts the WebView from first responder and routes every key-down and
key-up event (modifier-only changes still reach the page; they type nothing):
Tab/Shift-Tab/Space operate only the cover's own
buttons, Return, Escape and typing are swallowed, and only the Quit, Close, Hide, Hide
Others, Minimize and window-cycling Command shortcuts pass, identified by the
typed ASCII letter or, when the layout types a non-ASCII character, by the US
ANSI key position (editing shortcuts would target the page). Reveal or
main-window destruction removes the monitor and the retained button target.
Closing the main window only hides it; until the next explicit activation,
startup recovery is deferred, and each cover change decides on the main thread
when it applies whether to order the window front, so neither a queued cover
nor a late reveal brings the hidden window back. Cover
content is requested while the readiness lock is held, so it cannot land after
the reveal of an admitted window.

**Recovery.** Server loss invalidates a pending identity proof without erasing
an already mounted renderer. A new main page invalidates its pre-ready mount
without inventing server loss. Proof is single-flight; a relevant profile write
can wake a bounded retry while waiting. The 30-second deadline is a waiting
threshold, not a liveness verdict: it marks the epoch overdue and offers
recovery once, but never restarts or signals the sidecar. An overdue epoch
still admits the exact late ticket, identity proof and mount, which reveal the
window without user action. The renderer's
[bundled-profile bootstrap](../../../src-ui/src/platform/native/bundledLocalProfileBootstrap.ts)
treats `starting`, `restarting` (the supervisor's attempt cap ends that in
`failed`) and `stopping` (set only by a manual restart, which always respawns)
as progressing. It asks the host whether its WebView is already shown
(`startup_window_admitted`: a non-main window, or the main window once
readiness is Ready or bypassed) when the owned sidecar is `failed` or
`stopped`, and after its fast-poll budget of about a minute. A covered main
window has no wall-clock limit: it keeps waiting in place behind a cover that
offers Restart/Quit after the deadline, so a fresh home still gets the profile
its identity proof requires after a long boot, and an explicit Restart lets the
same bootstrap author and authorize on its normal path. A shown window has only
the in-app recovery UI, so it releases the loader at once for a terminal
sidecar, or after that budget for a progressing one, and then stops polling.
Because the mount commit sits outside `PlatformBootstrap`, identity commit plus
renderer mount can reveal the window while the bootstrap is still authorizing. On macOS the cover switches
in place to a "still starting" message, a line naming the usual causes (a slow
computer, or an update), **Restart** (the default button) and
**Quit**; a background (tray-only) launch defers it until
activation. Hosts without a cover (Windows, Linux, a macOS cover dispatcher
that did not start, or an overdue cover task that failed) show a native dialog
with **Keep Waiting** (the default), **Restart** and **Quit**. The dialog does not block the
main thread; dismissing it keeps waiting and re-offers the choice after 30,
then 60, then every 120 seconds while that epoch is still overdue. Like the
Windows/Linux dialog, a macOS fallback alert can outlive the condition that
showed it (for example after the window reveals); its buttons are then inert.
Restart starts a new epoch: with a current owned ticket it first reprobes
without restarting; a later Restart or a missing ticket restarts only the owned
sidecar. A service-owned/unowned backend re-runs the native recovery commit
instead of signaling a durable service, so a late renderer mount still
reveals. Quit exits only while that same epoch is still overdue. Routing is
exercised through a recording host in the
[desktop crate tests](../../../src-desktop/src/lib.rs).
Activation never restarts anything. Dev has an explicit bypass. Activation
waits for the appropriate state, and startup readiness does not re-hide a
window already admitted as ready.

The status bridge projects sidecar generation/instance/boot identity and clears
child fields after loss; the generation-tagged stdout handshake remains a
separate admission check. The supervisor has no boot or handshake timeout of
its own: it waits for that handshake or for the child to exit. No browser
timer, automatic renderer polling, cache reset or CSP weakening supplies
readiness.

Pure Rust state/claim tests and
[startup wiring tests](../../../scripts/__tests__/startup-readiness-static.test.ts)
cover the decision boundaries, including the fronting decision for a window
the user hid. That AppKit code applies that decision is only a
source-structure pin: each occurrence of a fixed list of window-raising
spellings (order-front, activate, unhide, show and focus variants) in the cover
code must sit inside the fronting gate; other ways of raising a window would
not be detected. These tests do not prove
AppKit pixels, the cover's buttons, OS dialogs, real IPC or packaged
behavior. The [native verification guide](../../guides/native-shell-verification.md)
and [recovery guide](../../user/native-recovery.md) keep those platform checks
separate.

## JsonFileMutationAuthority

**Purpose.** [json-file-storage](../../../packages/shared/src/json-file-storage.ts)
provides whole-document publication and serialized read/modify/write.
`writeJsonFile()` writes the supplied value, optionally checking an expected
fingerprint. `mutateJsonFile()` reads under the path lock and passes the current
value to a synchronous updater. The guarded-read variant lets an owning service
supply its descriptor-based read inside that same lock.

**Commit and bounds.** Ordinary writes/mutations acquire the asynchronous
`${path}.mutation` lock and await publication before releasing it. A plain
whole-value write does not reread the target unless a fingerprint check asks
for that read. Publication serializes JSON, creates a same-directory exclusive
mode-0600 temporary file, writes and syncs it, then renames it over the target.
The rename commits the visible value. Directory sync is attempted afterward;
its failure does not turn already published bytes into a retryable failed write,
and the directory-sync helper is a no-op on Windows. This is not a tested
power-loss guarantee for every filesystem.

The `${path}.mutation` lock is published by hard-linking a
`${path}.mutation.<uuid>.tmp` owner record onto it
([lock protocol](../../../packages/shared/src/lifecycle-events.ts)). Every exit of
an acquisition, including a thrown error, removes that temporary. A process
that dies mid-acquisition can still leave one, so server startup runs
`sweepOrphanedFileMutationLockTemporaries` over the Station home
([startup](../../../src-server/runtime/bootstrap/runtime-startup.ts)). It walks
three levels and at most 20,000 entries, and removes only exactly-named
temporaries at least 24 hours old that are not hard-linked as a lock and name
no live owner. Results are counted as `station.file_mutation_lock.orphan_temporaries`
and logged once when anything is found.

A lock names a live owner, so no other process may clear it. If a release
fails part-way (a full disk, a used-up quota, a refused permission), the owning
process remembers the random token of the lock, guard or claim it could not
remove. Its next acquisition takes that file back, and a background retry frees
it for other processes, at most one second apart. Only an exact token match
allows this: another live process's lock, or one written under a reused process
id, is never touched. The failure is logged once with the file name and the
system error code. If the process exits first, its files name a dead owner and
any acquirer reclaims them.

A caller-supplied `maxBytes` limits the serialized document; there is no default
byte cap. Serialization happens before that size check. Schema validation,
path/root authority and appropriate input limits remain with the owning service.
Updaters are typed synchronous and must not be asynchronous callbacks.
`mutateJsonFile` publishes the returned value even when it equals the fallback;
a no-op that must not create a file needs a conditional transaction instead.

**Composed callers.** `publishJsonFileWithOwnedLock()` deliberately acquires no
lock and does not verify that the caller owns one. Project, integration,
review-receipt, summary and operation stores compose their own broader
capability around it. Summary regenerate/dismiss/show use the same path lock,
including the read for conditional mutations; deletion must share the publisher's
lock. Integration configuration takes integration then credential ownership,
publishes secrets before references and retires old secrets after configuration
publication. CLI portability import awaits those same owners.

Two important exceptions explain why the function name is not enforcement:
[memory-adapter conversations](../../../src-server/adapters/file/memory-adapter-conversations.ts)
use their own per-conversation in-process queue, not this cross-process lock;
the [telemetry disclosure receipt](../../../src-server/services/usage-telemetry-service.ts)
is a complete value with no read-derived update; its writers serialize on the
service's per-home consent lock (`config/telemetry-consent.lock`), not this
path lock. Its acknowledgement must name the displayed current inventory
revision; that consent check remains in the route/service, outside the publisher.
Atomic publication prevents torn values; it does not by itself
prevent a read/modify/write race or coordinate other processes' queues.

[FileStorageAdapter](../../../src-server/domain/file-storage-adapter.ts) and
[integration storage](../../../src-server/domain/config-loader-storage.ts) are
concrete callers. [Contention tests](../../../src-server/services/__tests__/store-async-lock-cutover.test.ts)
and [cross-process configuration tests](../../../src-server/domain/__tests__/config-loader-storage.process.test.ts)
exercise their ownership and failure paths. The source ratchet rejects direct
synchronous file-lock acquisition in production server code; it is not proof
that every transitive startup operation is asynchronous. Keep the owning
transaction and await its result instead of adding a second mutation protocol.

## StationHomeArchive

**Purpose.** [StationHomeArchive](../../../packages/shared/src/station-home-archive.ts)
backs `station home backup|restore`. Backup returns a schema-bound manifest
and a published directory. Restore validates that archive, replaces the selected
home under maintenance ownership and returns the retained previous-home path
when one existed. It copies the selected home, not external Git workspaces,
the entire Station root or an OS keychain. A separate update-backup schema
serves a launcher-run service's supervised update (#2675 D): it omits the
store registry's external paths, records symbolic links as links instead of
refusing them, and has larger default caps. Neither restore accepts the
other's backup; the traversal and caps below describe `home backup`. Update
snapshots preserve real acquisition checkout directories, and the separate
copies beside them (`checkout-N-worktrees`), as external working
copies, using the service's bounded UUID/attempt layout independently of receipt
metadata. Adjacent acquisition receipts, import originals, setup outcomes and
creation requests remain state; Room databases join the SQLite checkpoint list.
Rollback does not undo later external effects or grant execution authority, and
cross-home copies can retain machine-local paths. Full home backup still includes
in-home checkout bytes; update snapshots omit them. Both backup kinds exclude
downloadable `media-tools/` and pinned `engines/` installs. Full restore still
validates and copies files recorded by older archives. Update rollback retains versioned tool
installs; missing required files report `needs-consent` without downloading.
See [media rollback](../../guides/local-speech.md#backup-and-update-rollback).
Restore checks saved file/link
collisions at or beneath preserved external directories and raw-spelling aliases
of retained state containers before removing state; a conflict requires operator
reconciliation. Older admissible POSIX snapshots keep raw filename
segments when excluding checkout descendants, including literal backslashes.

**Ownership and backup.** The archive and the home must be separate trees.
Creation, update snapshot reuse and restore check physical ancestry before
staging or removing state. This also keeps an in-place rollback from deleting
its own source. These checks cannot prevent a concurrent external rename.

[StationHomeLifecycle](../../../packages/shared/src/station-home-lifecycle.ts)
tracks runtime owners by PID and birth identity and gives maintenance exclusive
ownership against cooperating runtimes. Dead owners can be reclaimed;
unverifiable owners remain fenced. Runtime publication makes bounded exact
birth-probe retries for its own PID before refusing startup; probes of other
owners do not retry or fall back to PID-only authority. The lease can represent
multiple runtime owners, while individual callers can impose stricter same-home policy.
[StationRuntime](../../../src-server/runtime/bootstrap/station-runtime.ts) retains
its lease through persistence shutdown. CLI wrappers also check lifecycle
observations for useful offline diagnostics. CLI clean and reset hold maintenance
ownership through their home removal or archive rename; clean also keeps it
through owned build-output cleanup. A live or unverifiable runtime lease refuses
these mutations. These checks do not stop an
unrelated external writer that ignores Station's ownership protocol.

Traversal is sorted and rejects symlinks/non-regular entries. Defaults cap an
archive at 100,000 entries (files and directories), 20 GiB total and 2 GiB per file. Paths are segment
arrays, so a POSIX backslash cannot become a directory separator on import.
Declared volatile files are excluded. SQLite is checkpointed and integrity
checked before copying; backup does not advance the home schema. Each copied
file is checked against its size/hash and synced before the staged archive is
renamed into place. The manifest records schema, creation time, segments,
modes, sizes, hashes and total bytes. Mode preservation follows platform support.
The v2 home and update manifests also record all retained directory paths,
including empty ones. Validation rejects missing/unlisted directories, aliases,
duplicate paths and incomplete parents before destructive restore. Update
restore preserves containers needed by external work. New readers retain v1
support without inventing the missing directory history; old readers reject v2.
This archive version does not change the runtime home-schema marker or provide
post-snapshot effect-history reconciliation.

**Restore and failure.** Explicit confirmation and an inactive home are required.
The owner validates the manifest and every archived/staged byte before
publication. It renames an existing home aside, then renames the staged home
into place. Each rename is atomic; the pair is not one filesystem transaction.
Publication/schema failure attempts rollback, and rollback failure remains an
error. Successful restore keeps the replaced home instead of deleting it and
records that recovery did not transfer execution authority.

SchedulerLedger runs the shared SQLite integrity check before its
schema/migration writes. A completed non-OK quick-check or explicit corruption
error is corrupt; lock, permission, I/O and unknown faults are unavailable.
Neither outcome authorizes an automatic reset of the scheduler ledger.
EventStore has no per-start quick-check: it classifies an explicit corruption
error where SQLite raises it, and its watched connection records a corruption
marker. At the next start, a marker plus a completed corrupt verdict moves the
orchestration store into the home's quarantine directory under maintenance
ownership. A live runtime or an unavailable verdict leaves the store in place.

[Archive tests](../../../packages/shared/src/__tests__/station-home-archive.test.ts)
cover real SQLite round-trip, tampering, bounds, confirmation and publication
faults. Home-lifecycle process tests exercise runtime/maintenance exclusion.
The [operator drill](../../guides/deployment.md#offline-home-recovery-drill) covers
restored Project/Task/room references and missing evidence. Those are offline
recovery checks, not cross-host execution fencing, tenant isolation or a live
workspace backup.

### Detached recovery candidate (fixture-first)

`stageStationHomeRecoveryCandidate()` accepts already-detached bounded UTF-8
JSON records and an absent output directory. It preserves original records as
mode-0600 `.payload` files beneath mode-0700 `inert-evidence`, verifies the file
set/hashes and returns a content-free plan. Its selected-field classifier does
not prove capture consistency or source schema. Credential payload records are
excluded, and ambiguous Agent records stay whole: dropping an external-engine
binding could otherwise change absence into Station-engine execution.

Every candidate remains `publishable:false`. It emits no active home marker,
configuration, Agent store or database; it has no CLI/apply caller. Unknown or
malformed records remain inert evidence. Interrupted/post-publication failures
can leave an inert artifact, so later use must revalidate bytes and acquire real
capture, destination, identity/account and import authority.
[Candidate tests](../../../packages/shared/src/__tests__/station-home-recovery-candidate.test.ts)
exercise that archive entry point; they do not prove live-home capture,
hostile-filesystem containment or physical recovery under #1391/#1388.

## StationHomeRecoveryPreflight

**Purpose.** `station home recovery-plan` calls
[`inspectStationHomeRecovery({ homeDir })`](../../../packages/shared/src/station-home-recovery-preflight.ts)
to inspect selected schema, Engine/Agent reference and owner metadata before a
possible recovery. The CLI requires an explicit home and avoids the normal
argument paths that create temporary homes or initialize keyring state.

**Observation, not permission.** The reader uses bounded no-follow reads and
runtime-home admission but never calls schema ensure, acquires a runtime or
maintenance lease, copies an archive, migrates data or launches a process.
Exact IDs are compared without guessing aliases. Historical, credential,
grant, scheduler and plugin payloads remain unopened where the catalog marks
them outside the selected-field inspection. Malformed metadata, unknown stores,
unsafe paths, changing files and bounds failures remain visible in the report.

The process-existence probe is `kill(pid, 0)`: it cannot establish process birth
or exclude a legacy owner. The report is explicitly non-atomic and always
`applyAllowed:false`. It neither rewrites/quarantines original payloads nor
authorizes a future import, Session resume or scheduled execution. Recovery
must acquire fresh ownership and validate the actual bytes at its own boundary.

The [CLI lifecycle wrapper](../../../packages/cli/src/commands/lifecycle.ts) returns
the same report. [Preflight tests](../../../packages/shared/src/__tests__/station-home-recovery-preflight.test.ts)
and the actual CLI fixture check selected fields, unsafe paths, privacy and
absence of writes/child processes/keyring setup. Keep conversion and publication
with the existing archive/schema/lifecycle owners; do not turn a readable marker
or a surviving PID into an apply token.

## RuntimeResourcePostureController

**Purpose.** [Resource posture](../../../src-server/services/infra/resource-posture.ts)
separates diagnostic CPU observations from engine-start admission. `observe()`
returns raw busy percentage, sample time/age, logical CPU count and descriptive
healthy/degraded/critical/unavailable classification. Concurrent readers join a
sample; recent readers reuse it. The sampler computes busy time from two
`os.cpus()` snapshots separated by its configured interval.

`reserveEngineStart()` is a different capability: one in-memory lease per
controller instance. It does not sample CPU. An interactive start waits FIFO
for the lease, for at most 60 seconds and up to 32 waiting starts. When the
caller supplies an abort signal, aborting it removes that start from the queue.
Other starts are refused immediately with `resource_engine_start_capacity`
while the lease is held, including while it is handed to a waiting person.

A start for an existing Session derives its intent on the server. A cold
Session's respawn for a `sendTurn` waits only when Station classifies the turn
as a person's (`interactive` dispatch origin); an automatic send
(`/chat/background`, including automatic inbox delivery), Automation, Task,
delegation and unclassified turns keep the immediate refusal. A person
joining an in-flight background respawn that was refused starts again under
their intent. Their Stop cancels a respawn still waiting for the lease, and no
provider start follows. A credential-profile restart takes its intent from the
source turn's recorded `resourceAdmissionIntent`, independently of its actor's
`dispatchOrigin`. An automatic send can keep interactive source attribution
while retaining background admission. Legacy events without the policy field
fall back to origin; unrecognized policy values remain background. The recovery
owner's signal reaches admission and preparation. A credential restart takes
the lease before stopping the current provider, so a queued cancellation or
capacity refusal leaves that provider in place. While a person's
start for an existing Session is queued, its summary carries
`engineStartWait`, published through the session-projection update the
composer refreshes from. The wait clears on admission, cancellation, timeout
or failure. A brand-new Session's first start publishes the same wait on the
authorized `orchestration:engine-start-wait` stream, with a pending-start
identity owned by its authenticated caller and tenant. It grants no Session
read or successful-start claim. The identity remains cancellable through
preparation after admission, then clears when the provider start settles.
The stream rechecks read authority before writing; its unscoped event route
never forwards these statuses. Reconnection and overflow snapshots replace
transient status with current owned starts. A `/chat` request's own signal
never cancels a send Station has accepted.

A pending start binds targeted Stop to its accepted submission key, or to the
recovery source's recorded turn/key. A delayed Stop naming another target does
not cancel the current pending start. Untargeted Stop keeps its existing owner
authorization. Recovered portable starts retain a snapshot of the receiver's
admitted coordinate and recheck the offer after capacity and workspace
preparation, immediately before the provider boundary.

[Engine-start preparation](../../../src-server/services/orchestration/engine-start-preparation.ts)
uses the canonical abortable async helper before the provider effect. Stop can
retire the caller's wait, lease and pending identity while a preparation promise
remains unresolved; its late continuation is fenced. Once the adapter is
invoked, cancellation no longer races its result into a pre-start refusal:
possible provider effects retain their normal outcome and uncertainty custody.

Other Station runtimes have their own controllers; this is not the verification
coordinator's host-wide scheduler.

**Composition and limits.** [Runtime initialization](../../../src-server/runtime/bootstrap/runtime-initialize.ts)
creates the controller and supplies it to orchestration and the diagnostic route.
[OrchestrationService](../../../src-server/services/orchestration/orchestration-service.ts)
holds start leases around the provider boundary. Foreground/delegation/webhook/
recovery composition derives intent; clients do not mint a posture override.
The developer System view reads the diagnostic projection.

Automatic Scheduler fan-out has its own deterministic published ceiling.
Excess initial occurrences are released; retries wait FIFO for invocation
capacity. Manual runs bypass admission but count while active. Neither this
ceiling nor the cold-start lease is a claim that the machine has enough memory
or that a provider will start successfully.

[Posture tests](../../../src-server/services/infra/__tests__/resource-posture.test.ts)
and runtime/scheduler composition tests exercise progress at a synthetic
99-percent CPU reading and preserve the product/verification import boundary.
[Capacity tests](../../../src-server/services/orchestration/__tests__/engine-start-capacity-recovery.test.ts)
drive first start, respawn, Stop, timeout and credential restart through the
real service and its published projection. The late-Stop cases hold the
production workspace reauthorization boundary after admission.
[Stream route tests](../../../src-server/routes/orchestration/__tests__/engine-start-wait.routes.test.ts)
exercise principal isolation, reconnect replay, fresh `/chat` production
composition, accepted-request disconnect and the UI status consumer.
[Machine load](../../../src-server/services/infra/machine-load.ts) builds on
the same CPU sample for people to look at. It adds available memory, free
space on the Station volume, and a level for each. The level comes from
waiting work (Linux pressure files, or load per CPU while the CPUs are busy)
or short space, not from a high percentage. macOS reports its own memory
pressure. Viewers share a two-second sample, and nothing samples while nobody
asks. [Load tests](../../../src-server/services/infra/__tests__/machine-load.test.ts)
pin the levels.

Keep CPU and load classification observational; do not make high load a hidden product
refusal, require an override token or import verification scheduling into the
application.

Linux user-service boot separately installs the
[workload resource launcher](../../../src-server/services/infra/workload-resources.ts)
through the [shared child-process seam](../../../packages/shared/src/child-workload.ts).
Owned engines and independent tool/terminal/MCP launches use bounded systemd
scopes outside the control server unit. The resource-posture route adds scope
results and slice memory/pressure accounting without using the CPU sampler as
admission authority. The [development guide](../../guides/development.md#linux-service-workload-budgets)
owns budgets, failure behavior and platform limits; the
[process fixture](../../../src-server/services/infra/__tests__/workload-resources.process.test.ts)
exercises OOM containment, descriptor/PTY behavior and lifecycle cleanup.

Memory budgets resolve in [workload-budget.ts](../../../src-server/services/infra/workload-budget.ts)
(environment, then [saved settings](../../../src-server/services/infra/workload-budget-settings.ts),
then a host-sized default). The launcher attributes a scope to the Session an
engine launch names, which the [workload routes](../../../src-server/routes/system/workload-routes.ts)
and the [workload_status tool](../../../src-server/tools/station-control-workload-tools.ts)
read from cgroup v2 files, including each scope's kernel `oom_kill` count
(scopes launch with `OOMPolicy=continue`, so a command, not the engine, is
normally killed). The launcher polls in bounded batches with a one-second
delay between passes and logs newly observed kills with the scope's largest
processes. It samples pressure less often for scopes well below their limits,
reports pressure transitions, and raises engine commands' `oom_score_adj` above the
active engine baseline. Orchestration raises the engine leader's score at
turn settlement and restores it at turn start. The workload status reads
report the slice's configured aggregate `MemoryMax`.
The idle sweep uses the existing park path for oversized idle engines,
rechecking turn, child and request state under the Session lifecycle lock.
Each pressure transition and
each kill announced while the engine lives is also a workload notice to the
engine process's subscribers (`watchChildWorkloadNotices`), never one per poll;
WorkloadResources knows no adapter. The
[engine notice queue](../../../src-server/providers/adapters/engine-workload-notices.ts)
words, coalesces and counts them per session, and each adapter delivers through
its own channel: Claude through the `additionalContext` of its next
`PostToolUse`/`PostToolUseFailure` hook (a system reminder after the next tool
result) or, with no tool first, its next `UserPromptSubmit`; Codex through a
`turn/steer` into the running turn or, between turns or when refused, an extra
input item of the next `turn/start`. Both adapters also publish a
`runtime.warning` the transcript shows at once. Orchestration's first-turn composition adds the
Project brief recorded at Session start
([`project-session-context-source.ts`](../../../src-server/services/projects/project-session-context-source.ts),
with a receipt on `turn.started` for every engine). The `project-coordination`
preview adds the memory index only when the chat belongs to the Station
owner, nobody else sent the start and nobody else can read the answers.
The first turn also includes the
budget statement for adapters declaring `workloadScope: 'engine-process'`
(omitted, with the chat-images line, when the Session's `session.started`
records that its engine resumed an existing native transcript, which already
holds them; delivered again, with the prompt, Station instructions and Task
brief, on the first turn after an `acp.session-started-fresh` warning, whose
new engine session holds none of them),
a line to use jj rather than Git when the Session's folder belongs to a
repository with a `.jj`
([`version-control.ts`](../../../src-server/services/projects/version-control.ts),
on the same turns as the budget) and
the [memory-exhaustion recovery note](../../../src-server/services/orchestration/memory-exhaustion-recovery.ts)
for a successor of a memory-killed Session. Otherwise, the first turn after any
engine ended with work still running gets the
[interrupted-work recovery note](../../../src-server/services/orchestration/interrupted-work-recovery.ts):
the calls settled `unresolved` since the latest `turn.started` of the
predecessor (for a successor) or of the Session itself (after an in-place
restart). The
[continuation module](../../../src-server/services/orchestration/memory-exhaustion-continuation.ts)
sends that successor's turn through the conversation inbox, automatically
(capped) or on a person's Continue, once per dead turn. The
[budget tests](../../../src-server/services/infra/__tests__/workload-budget.test.ts)
drive the real launcher against a fake systemd manager; they are not Linux
enforcement evidence.

## StationInstanceReconciler

**Purpose.** [StationInstanceReconciler](../../../packages/cli/src/commands/station-instance-reconciler.ts)
coordinates an installed service toward `running` or `stopped`. `inspect(ref)`
is a direct platform observation and can reject. `reconcile()` classifies its
normal operation as converged, already-converged, not-installed, timed-out,
contended, partial or failed. Its observations include manifest, supervisor,
identity, readiness, ports and registry facts together.

**Coordination and deadlines.** In-process work is joined by `instanceId` and
desired state; an opposing request is contended. Each joiner can have its own
deadline. The platform adapter supplies the cross-process lock and OS actions.
`deadlineMs` is a duration converted to an absolute monotonic deadline, checked
around blocking phases. Omitting it creates no overall reconciler deadline.
The normal service command forwards its optional `installReadinessTimeoutMs`;
without an injected value it relies on individual platform/readiness bounds,
not this aggregate timer.

When an action may still finish after a deadline, the module keeps its shared
operation and filesystem lock until that action settles. It returns partial
uncertainty rather than issuing an opposing action. Immediate lock-release
failure changes the returned outcome; delayed release failure after a partial
result is logged because that result has already been returned. Only a coherent
absent installation is `not-installed`.

**Caller and evidence.** [CLI service commands](../../../packages/cli/src/commands/service.ts)
compose launchd/systemd/Windows adapters and use this path for start/stop.
Status can call the direct read, while installation/uninstallation have their
own existing lifecycle—not every service operation is a reconcile call.
The public reconciler exposes no adapter AbortSignal or raw platform mutation.

[Reconciler tests](../../../packages/cli/src/__tests__/station-instance-reconciler.test.ts)
exercise joining, opposing work, deadlines, delayed settlement and failures
with injected platform owners. Platform suites test their concrete projections;
neither establishes a live supervisor on this machine. Keep the exact instance
scope and uncertain settlement visible instead of pre-branching on a stale
manifest or adding an unrelated stop/restart path.

## Transport and diagnostic leaf modules

These small owners keep transport and diagnostic dependencies from forming
cycles or growing a second lifecycle authority.

- **MCP transport.** [mcp-connection.ts](../../../packages/shared/src/mcp-connection.ts)
  constructs transports and negotiates the MCP connection. The published
  [mcp.ts facade](../../../packages/shared/src/mcp.ts) reexports that interface and
  supplies `MCPManager`. Local process custody imports the transport leaf,
  keeping the factory from importing its owner back through the facade. This
  dependency shape does not make an arbitrary MCP server trusted; connection
  admission and process custody remain separate responsibilities.
  [MCP UI policy construction](../../../packages/shared/src/mcp-ui-csp.ts) is a
  separate browser-safe leaf. Its URL-scheme filtering is not full CSP
  source-expression validation or proof of browser network containment; the
  [MCP host design](../../design/mcp-ui-host.md#resource-loading-and-policy) owns
  those limits and the separate frame boundary.
- **Foreground message dispatch.** [dispatchForeground](../../../src-ui/src/lib/foregroundMessageDispatch.ts)
  maps target/model, staged attachments and the approval pick's compare-and-set
  basis into the SDK `sendExecutionMessage` call. Direct chat and
  [queued delivery](../../../src-ui/src/hooks/orchestration/dispatchQueuedMessage.ts)
  share this dispatcher. The [queue drain](../../../src-ui/src/hooks/orchestration/queueDrain.ts)
  loads delivery and retry code only after claiming a message, then rechecks
  the Station and conversation before sending. Queue completion keeps the React
  send hook out of the event stream and preserves attachment and approval checks.
- **Release variants.** [release-variants.mjs](../../../scripts/lib/release-variants.mjs)
  supplies the shared variant definitions used by inventory and SBOM validation.
  Inventory and SBOM owners consume the leaf instead of importing each other.
  Declaring a variant is not evidence that its artifact was built or published.
- **Native diagnostics.** [Login-shell PATH observation](../../../src-desktop/src/login_shell.rs)
  uses its own process group, nonblocking output, a five-second observation
  deadline and a 64 KiB output budget. Framing removes startup banners; missing,
  invalid or over-budget output yields no recovered PATH. Sidecar stderr handling
  in [lib.rs](../../../src-desktop/src/lib.rs) retains at most 64 KiB and 16 lines,
  including the final decoded text, and stops reading on I/O error. While it
  reads, it also latches the first line (at most 4 KiB of its head) that starts
  with the server's managed policy refusal (`STATION_MANAGED_POLICY_INVALID:`),
  and prepends it when the retained tail lost it, so a long diagnostic cannot
  turn a terminal exit into a retry. A line that only mentions a marker is not
  latched; the home-reset marker is classified from the tail. These bounds
  are diagnostic behavior, not proof that a native launch succeeded.

Adjacent transport, dispatch and native unit tests cover these seams. Keep
public exports at the facade and implementation dependencies pointed toward
leaves; preserve owned-process cleanup and output bounds when moving code.
