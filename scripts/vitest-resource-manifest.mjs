import { spawnSync as defaultSpawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import ts from 'typescript-api';
import { spawnSyncBounded } from './lib/bounded-capture.mjs';

/**
 * The full Vitest corpus is intentionally partitioned by resource ownership.
 *
 * Most files are isolated by Vitest's per-run homes and can use the root
 * four-worker cap. A deliberately explicit set starts child processes or
 * exercises timing-sensitive global state; independent members use a bounded
 * two-worker pool. Tests that exercise host-global ownership stay in a
 * separate exclusive group. The package publish checks share
 * `packages/cli/dist/`, so they also remain a separate one-worker group.
 * Finally, the dogfood-reconcile corpus retains its historical serial
 * treatment.
 *
 * This is a manifest rather than a collection of excludes: validation below
 * proves that every file Vitest itself discovers belongs to exactly one group.
 * Adding a direct `node:child_process` import therefore cannot silently land
 * in the ordinary parallel group.
 */

export const ORDINARY_MAX_WORKERS = 4;

export const SHARED_OUTPUT_VITEST_FILES = Object.freeze([
  // Builds the actual receiver dist before packaging its source-bound companion candidate.
  'scripts/__tests__/package-telemetry-companion.test.ts',
  // Builds the real CLI before checking its shim freshness; owns packages/cli/dist.
  'scripts/__tests__/station-dev.test.ts',
  // Packs the CLI once, then verifies both the symlinked offline layout and an
  // independently resolved npm-tarball consumer. It owns packages/cli/dist.
  'packages/cli/src/__tests__/bundle.test.ts',
  'scripts/__tests__/publish-surface.test.ts',
  // #3565: builds packages/monument/dist (it removes the directory first),
  // packs it and installs the tarballs into scratch consumers. It owns
  // packages/monument/dist.
  'scripts/__tests__/monument-pack-smoke.test.ts',
  // Reads exact generated-policy documentation while other corpus members may
  // regenerate it; one serial lane makes that read a stable input.
  'scripts/__tests__/verification-policy-gate.test.ts',
]);

// These tests intentionally exercise host-global leases/load or carry an
// explicit isolation contract for large replay/overflow workloads. Overlap
// changes the system under test or turns their correctness bound into a
// scheduler-contention measurement.
export const PROCESS_EXCLUSIVE_VITEST_FILES = Object.freeze([
  // #4441: standalone scaffolds retain their real synchronous npm install
  // and esbuild output under an explicit 30-second guard.
  'packages/shared/src/__tests__/plugin-scaffold.test.ts',

  // Checks prompt closure and the room's real 15-second idle recheck bound.
  'src-server/runtime/routes/__tests__/runtime-routes-task-room-members.test.ts',
  // #4204 measures main-thread approval latency while a real room worker
  // holds SQLite's write lock; overlapping suites would distort that bound.
  'src-server/services/orchestration/__tests__/project-task-room-revision-evidence-bridge.test.ts',
  // Disposable Chromium boots retain 15s render/3s policy deadlines; keep
  // sibling runtime boots out of this lifecycle measurement (#4022).
  'src-server/services/__tests__/html-reply-preview.process.test.ts',
  // Real 1,026-part WAL/FULL setup and 1,027 one-at-a-time acknowledgements
  // use a 120-second completion guard, not a throughput assertion. Serial
  // ownership keeps ordinary workers from adding filesystem contention.
  'packages/agent-runtime/src/__tests__/r1-outbox.test.ts',
  // The complete 1,200-thread seed/read/equivalence case owns its original
  // 10-second product-law bound in a fresh file/process lifecycle.
  'src-server/services/orchestration/__tests__/event-store-batched-projection.large.test.ts',
  // #4492: the usage tree's default 5,000-observation bound, seeded and read
  // through a real EventStore under a 120-second guard. It exceeded the
  // ordinary lane's 30-second budget on a loaded hosted runner.
  'src-server/services/orchestration/__tests__/thread-usage-tree.large.test.ts',
  // EventStore owns a high-cardinality SQLite fixture whose large replay and
  // backfill assertions are scheduler-sensitive under the two-worker pool.
  'src-server/services/orchestration/__tests__/event-store.test.ts',
  // Owns detached real-process fixtures, scans live sibling instances, and
  // contains synchronous crash-recovery probes that Vitest cannot interrupt
  // while another process-heavy file is consuming the host.
  'packages/cli/src/__tests__/lifecycle.test.ts',
  'scripts/__tests__/test-reliability-machine.test.ts',
  'src-server/routes/orchestration/__tests__/orchestration.routes.test.ts',
  // station#3218: its correctness bound IS an event-loop responsiveness
  // measurement — it compares how much a `PRAGMA quick_check` blocks this
  // process when run in a child versus in-process. Any overlapping vitest
  // worker turns that comparison into a scheduler-contention measurement,
  // which is precisely what this group exists to prevent. Both arms are
  // measured in the same run and the bound is their ratio, so the host's
  // absolute speed is not part of the assertion.
  'src-server/runtime/bootstrap/__tests__/store-integrity-verification.event-loop.test.ts',
  'src-server/services/orchestration/__tests__/attached-session-follow-service.test.ts',
  // Runs the real Play upload wrapper through SIGTERM escalation and asserts
  // exact owned-PID cleanup; overlap would weaken the ownership boundary.
  'scripts/__tests__/play-upload-retry.test.ts',
  // Composes two real remote-home fixtures, each with EventStore history and
  // working-state workers, plus separate operator-history workers. Source and
  // target open calls are awaited sequentially, but those worker owners are
  // initialized concurrently before the opens and must not share an outer
  // Vitest pool with another bootstrap-heavy file.
  'src-server/routes/environments/__tests__/remote-home-transfer-decision.test.ts',
  // Repeated real cold boots own SQLite homes and search workers. One readiness
  // case exceeded its unchanged 30s bound in the two-worker pool, while the
  // entire 18-case file completed in 28s alone. Keep other bootstrap-heavy
  // Vitest files out of this lifecycle/cleanup measurement.
  'src-server/runtime/__tests__/runtime-cold-start-custom-agent.test.ts',
  // Launches a REAL installed Chrome/Edge through the Browser pane registry
  // to prove an agent's browser_evaluate on a blank tab is refused before it
  // can abort Chrome 158 (and every tab with it). In this group, hosted full
  // regression binds Playwright's pinned Chrome for Testing 158 as
  // `google-chrome`; elsewhere the version-gated case skips, naming why.
  'src-server/services/browser/__tests__/browser-blank-tab-evaluate.real.test.ts',
]);

export const CREDENTIAL_LEDGER_EXCLUSIVE_VITEST_FILES = Object.freeze([
  // station#1309/#1311: coordinates the exact SQLite index drop/create window
  // with multiple real Node children and file barriers. It needs exclusive
  // execution, but not the verification coordinator's remaining phase budget.
  'src-server/services/orchestration/__tests__/credential-application-ledger.test.ts',
]);

export const COORDINATOR_EXCLUSIVE_VITEST_FILES = Object.freeze([
  // station#1354: exercises host-global verification leases, checkpoint
  // recovery, cleanup fencing, and deliberate timeout scenarios for roughly
  // three minutes. Give that authority its own phase budget and receipt.
  'scripts/__tests__/verification-coordinator.test.ts',
]);

// Direct `node:child_process` importers discovered from the root corpus, with
// the reviewed shared-output and dogfood exceptions removed, plus reviewed
// timing-sensitive and other bounded-pool members that import no child_process
// but must not contend in the ordinary pool. Such admissions should be
// annotated inline with their reason; do not infer membership from the import
// alone.
//
// ## The constraint on anything you add here (station#1804)
//
// This group runs on **two workers under a thirty-minute execution deadline**
// (`test-full-process-heavy`), and its members' job is to spawn child
// processes. Every file admitted here therefore raises the contention floor
// under every other file in it — including files whose assertions are bounded
// by wall-clock time.
//
// That is not hypothetical. `verification-stress.test.ts` asserted that an
// admitted coordinator runner records a `timed_out` receipt, using a fixed
// 100 ms deadline that also had to cover the coordinator's admission
// handshake. Sweeping that constant on this host measured the handshake budget
// at 25 ms with no other vitest processes and 50 ms with eight — it doubles
// under concurrent vitest, and the run that actually went red during #1686 did
// so at *lower* aggregate CPU load than the run that passed. Concurrent vitest
// and lease contention are the pressure that matters here, not CPU.
//
// So, before adding a file: a wall-clock bound in this group must be derived
// from something the run itself observes (see `timeoutScenarioBudgetMs` in
// `scripts/run-verification-stress.mjs`), not from a constant chosen on a
// quiet host. A constant only relocates the cliff to a contention level nobody
// has measured — and the branch that reds is then whichever one happened to
// add the next spawn, not the design that made the deadline fragile.
export const PROCESS_HEAVY_VITEST_FILES = Object.freeze([
  // One short `mkfifo`; no timing assertion.
  'src-server/runtime/__tests__/native-output-declaration.process.test.ts',
  // The benchmark route fixture creates a real repository with distinct base and final commits.
  'src-server/routes/orchestration/__tests__/task-benchmark-routes.test.ts',
  'src-server/services/benchmarks/__tests__/task-benchmark-source.test.ts',
  // Benchmark replay creates real repositories and a real worktree per arm.
  'src-server/routes/orchestration/__tests__/task-benchmark-replay-routes.test.ts',
  'src-server/services/benchmarks/__tests__/task-benchmark-replay-runner.test.ts',
  'src-server/routes/agents/__tests__/tools.intake.process.test.ts',
  // The real report subprocess reads fixture databases while the writer is live.
  'src-server/services/infra/__tests__/storage-report.test.ts',
  'packages/shared/src/__tests__/fs-windows-compat.test.ts',
  'src-server/services/orchestration/__tests__/orchestration-service.test.ts',
  // Four short Node children on one home prove that one makes the chat of a number.
  'src-server/adapters/file/__tests__/memory-adapter-chat-number.process.test.ts',
  // Real Node children prove the consent lock holds across processes: one
  // short spawnSync probe and one held child released at the end of its test.
  'src-server/routes/system/__tests__/telemetry-consent-atomic.routes.test.ts',
  'src-server/services/evidence/__tests__/task-code-review-module.test.ts',
  // Short-lived stand-in children: the committed install recipe text run in
  // `sh` against a stub `curl`, and the Windows `irm | iex` form against a
  // loopback server; no download, no real installer and no wall-clock
  // assertion (a host that refuses to start PowerShell fails the case).
  'src-server/providers/llm/__tests__/native-engine-installs.test.ts',
  // One read-only `npm config get prefix` child per case, against fixture
  // config files, to establish what npm itself reads; nothing is installed.
  'src-server/providers/auth/__tests__/npm-prefix.test.ts',
  // Real launcher exit/stderr protocol with in-memory ChildProcess/streams
  // and substituted spawnOwnedChild; no child launch or wall-clock assertion.
  'src-server/services/browser/__tests__/chromium-server-host.test.ts',
  // Real Node sidecars verify native model relay framing, queued delivery and cancellation settlement.
  'src-server/services/connections/__tests__/native-model-stdio-channel.process.test.ts',
  // In-memory ChildProcess streams exercise fixed native exec and channel retirement.
  'src-server/services/connections/__tests__/native-model-container.test.ts',
  // In-memory ChildProcess streams control the boundaries of fragmented LSP replies.
  'src-server/services/lsp/__tests__/lsp-stdio.test.ts',
  // #4828: short-lived `git init`, `git config` and `git status` children
  // prove the persistence protection reads the effective core.hooksPath from
  // git and runs no repository-named program; no wall-clock assertion.
  'src-server/services/plugins/__tests__/untrusted-persistence-protection.test.ts',
  // Short-lived Git children prove delegated worktree placement uses the pinned commit.
  'src-server/tools/__tests__/station-control-delegation.binding-regression.test.ts',
  // #4828 on the OpenCode native transport: short-lived `git init` and
  // `git config` children build a repository whose core.hooksPath the
  // fixture replay's persistence decline reads; no wall-clock assertion.
  'src-server/providers/__tests__/opencode-adapter.replay.test.ts',
  'src-server/providers/__tests__/claude-adapter-native-web-read.test.ts',
  // Runs the bundled Claude engine for one stub-answered turn per case,
  // against a loopback stand-in for the Messages API; no wall-clock assertion.
  'src-server/providers/__tests__/claude-adapter-instruction-files.process.test.ts',
  // The bundled Claude Code writes two short conversations in a throwaway
  // folder, against the same loopback stand-in; no wall-clock assertion.
  'src-server/providers/__tests__/claude-native-session-delete.process.test.ts',
  // #4820: boots the real server entrypoint once against an isolated home whose
  // orchestration store the test holds locked, and waits for its ordinary
  // startup-failure exit. The 120 s bound only stops a hung boot; it is not a
  // timing assertion.
  'src-server/__tests__/runtime-construction-startup-failure.process.test.ts',
  // #4852 review: one short-lived tsx child commits a Project-room file in a
  // second Project on the same home while the parent releases a deleted
  // message's files; no wall-clock assertion.
  'src-server/services/projects/project-room-attachment-release-race.test.ts',
  // #3075: one short-lived tsx child writes a person's first acknowledgement
  // as another process would, while this suite holds the event store open.
  'src-server/services/orchestration/__tests__/thread-content-backfill.test.ts',
  // Reads the real tracked/untracked Git inventory and scans the UI AST corpus.
  'scripts/__tests__/conversation-boundary-gate.test.ts',
  // Runs the real Play readback CLI as short-lived Node children (one against
  // a loopback STS stand-in that never answers); the only wall-clock bound is
  // a 45 s kill for a child that would otherwise never exit.
  'scripts/__tests__/query-google-play-release.process.test.ts',
  // Two owned loopback runtime listeners with real Device grants and live streams.
  'src-server/runtime/__tests__/peer-chat-tunnel-boundary.test.ts',
  // Spawns short-lived fake-Chromium shell scripts through the production
  // launcher (owned process group, CDP pipe); each exits immediately.
  'src-server/routes/__tests__/browser-launch-failure.routes.test.ts',
  // Owns a production AccountEntry Vite bundle and pinned Chromium lifecycle.
  'src-ui/src/__tests__/AccountEntryView.browser.test.tsx',
  'src-ui/src/__tests__/relativeTime.browser.test.ts',
  // Full 4,800-effect WAL/FULL retention backlog; the small case stays ordinary.
  'packages/agent-runtime/src/__tests__/turn-retention.process.test.ts',
  // Creates a private FIFO and reads it in a bounded child so a blocking regression cannot hang Vitest.
  'src-server/services/identity/__tests__/account-sharing-setting.test.ts',
  // Isolated repair caller owns real Git children, private journals, and an actual Task graph.
  'src-server/services/automation/__tests__/repair-controller.test.ts',
  // Exercises the real provider budget/HTTP relay with synthetic transport and Docker command boundaries.
  'src-server/services/automation/__tests__/repair-worker.test.ts',
  // Exercises the serialized CLI UI listener in an owned Node child.
  'src-server/runtime/bootstrap/__tests__/http-receive.integration.test.ts',
  // Runs the preview-docs CLI against private source/doc fixtures and the real repo.
  'scripts/__tests__/feature-preview-docs-check.test.ts',
  // Drives a fake `security` binary through the macOS keyring store's child processes.
  'packages/cli/src/__tests__/profile-keyring-macos.test.ts',
  // Native archive tools and owned recognizer/process fixtures; every home is disposable.
  'src-server/services/media-tools/__tests__/media-tools-acquisition.test.ts',
  'src-server/services/transcription/__tests__/sherpa-transcriber.test.ts',
  'src-server/services/transcription/__tests__/sherpa-transcriber.real.test.ts',

  // Generates a synthetic frame and encodes a private WebM with real FFmpeg when available.
  'src-server/services/browser/__tests__/browser-human-recording.test.ts',
  // Starts one idle Node child that holds a browser profile, and waits until
  // the system no longer lists it, before the profile may go.
  'src-server/services/browser/__tests__/browser-project-deletion.test.ts',
  // Explicit opt-in ffmpeg fixture; owns its video, children and Project home.
  'src-server/services/walkthroughs/__tests__/walkthrough-video.integration.test.ts',
  'src-server/services/walkthroughs/__tests__/walkthrough-media-regressions.integration.test.ts',
  // Real bounded Node children exercise failure receipts without running another corpus.
  'scripts/__tests__/run-vitest-corpus.test.ts',
  // Real private Git fixtures and hardened cat-file verification through the MCP route.
  'src-server/runtime/routes/__tests__/runtime-routes-task-review-engine.test.ts',
  // Small loopback responses exercise dependency stream ownership in naturally exiting children.
  'scripts/__tests__/dependency-http-availability.process.test.ts',
  // Two real Station children (target and source) exchange room setup, copy,
  // a timed listener outage and move over one loopback port.
  'scripts/__tests__/room-copy-live.process.test.ts',
  'src-server/runtime/frameworks/__tests__/voltagent-stream-finish-flush.process.test.ts',
  // Fresh Node children import VoltAgent and record which modules load.
  'src-server/runtime/frameworks/__tests__/voltagent-otlp-on-first-use.process.test.ts',
  // #6081: real stdio MCP children started by the Strands loader record the
  // argv they received; each test owns and retires its own children.
  'src-server/runtime/frameworks/__tests__/strands-secure-arguments.process.test.ts',
  // Fake startup/cleanup owners and real Windows ConPTY releases;
  // an owned child exercises 30 concurrent native shell exits and resizes.
  'src-server/adapters/__tests__/node-pty-adapter.test.ts',
  // Real node-pty shells in isolated homes; no shared ports or host state.
  'src-server/services/terminal/__tests__/terminal-sessions.process.test.ts',
  'src-server/routes/connections/__tests__/engine-setup-actions.routes.test.ts',
  // Real node-pty shells in a private home; one loopback server on port 0.
  'src-server/services/terminal/__tests__/terminal-retention.process.test.ts',
  // Production route/auth composition opens real terminal PTYs in a private home.
  'src-server/runtime/routes/__tests__/runtime-routes-station-control-read-scope.test.ts',
  'src-server/services/terminal/__tests__/terminal-gateway.process.test.ts',
  // The supervisor's workload host with real PTYs (ConPTY on Windows) and
  // command children it kills as trees; a core restart is a second
  // TerminalSessions on the same private home. No ports or host state.
  'src-server/services/terminal/__tests__/supervisor-shell-host.process.test.ts',
  // Command sessions (output cap, exit, ACP agent terminals) and restart of
  // a real PTY, in private homes; no ports or host state.
  'src-server/services/terminal/__tests__/terminal-command-sessions.process.test.ts',
  // Agent terminal runs and package scripts as real command sessions, in
  // private homes; no ports or host state.
  'src-server/services/terminal/__tests__/terminal-runs.process.test.ts',
  // Reads real journal ACLs through PowerShell and icacls (Windows), in
  // private temp folders; no ports or host state.
  'src-server/services/terminal/__tests__/terminal-journal-privacy.process.test.ts',
  // Command processes and the children they start, ended by pid or group
  // (taskkill or POSIX group signals); no ports or host state.
  'src-server/services/terminal/__tests__/command-process.process.test.ts',
  // Two disposable workers contend on private SQLite connections; no shared host output or timing assertion.
  'src-server/services/outside-agent/__tests__/oauth-concurrency.test.ts',
  // Two cache-enabled server bootstrap processes drive real MCP, Strands, CLI and shell children.
  'src-server/runtime/bootstrap/__tests__/server-compile-cache.process.test.ts',
  'packages/cli/src/__tests__/passive-cli.test.ts',
  'scripts/__tests__/server-scenario.test.ts',
  // Builds and starts an isolated Station on free ports, runs the bundled
  // Claude engine against a loopback stub, and owns detached process trees.
  'scripts/__tests__/station-weight.end-to-end.process.test.ts',
  // Detached and double-forked node children, a CPU-burning worker, git
  // fixtures and the runner's gate as a child process.
  'scripts/__tests__/station-weight.process.test.ts',
  // Real IPC child observes the native histogram at reset acknowledgement and blocks for 80ms.
  'scripts/__tests__/server-scenario-probe.test.ts',
  // Tiny disposable user-service/scope budgets exercise actual OOM containment.
  'src-server/services/infra/__tests__/workload-resources.process.test.ts',
  // A real detached engine-shaped process and the scope holder Station spawns.
  'src-server/services/infra/__tests__/workload-scope-holder.process.test.ts',
  // Fake systemd manager; one case starts and reaps a real short-lived process.
  'src-server/services/infra/__tests__/workload-budget.test.ts',
  // Fake systemd manager; reaps one real short-lived process for a dead pid.
  'src-server/services/infra/__tests__/workload-scope-cleanup.test.ts',
  'scripts/__tests__/run-biome.process.test.ts',
  // #5120: runs a copy of the readiness wrapper as a node child against a
  // disposable Git repository with short-lived git children; no wall-clock assertion.
  'scripts/__tests__/run-veritas-readiness.process.test.ts',
  'scripts/__tests__/component-style-hygiene.process.test.ts',
  // Runs the UI copy length gate as a node child against a disposable Git tree.
  'scripts/__tests__/ui-copy-length.process.test.ts',
  // Runs the UI copy style gate as a node child against a disposable Git tree.
  'scripts/__tests__/ui-copy-style.process.test.ts',
  // Runs the UI CSS slop gate as a node child against a disposable Git tree.
  'scripts/__tests__/ui-css-slop.process.test.ts',
  // Real second-process Task/share writers contend with the publication fence.
  'src-server/services/projects/project-room-agent-task-context.test.ts',
  // Reviewed setup launches real bounded commands and verifies durable outcomes.
  'src-server/services/projects/__tests__/operator-setup-service.test.ts',
  // Repository acquisition drives real hardened Git clone and checkout processes.
  'src-server/services/projects/__tests__/repository-acquisition-service.test.ts',
  'src-server/services/projects/__tests__/repository-acquisition-service.cancel.test.ts',
  // A second process links an outside file in and out of the Library while reads race it.
  'src-server/services/projects/__tests__/project-library-uploads.link-race.process.test.ts',
  'src-server/utils/__tests__/git-exec.cancellable.test.ts',
  // The Windows stop assertion spies on execFile without launching a child.
  'src-server/utils/__tests__/process-group-exec.test.ts',
  'src-server/routes/projects/__tests__/project-working-directory-authority.test.ts',
  'packages/agent-runtime/src/__tests__/body-process.test.ts',
  // Four bounded SIGKILL owner probes; private SQLite per child, no speed assertion.
  'packages/agent-runtime/src/__tests__/turn-prefix-process.test.ts',
  // Immutable Git extraction and one private SQLite runner; no shared output or timing assertion.
  'packages/agent-runtime/src/__tests__/sqlite-compatibility.test.ts',
  'src-server/runtime/mcp/__tests__/mcp-ui-network.process.test.ts',
  // Real temporary Git repositories; isolated home per case.
  'src-server/services/pull-requests/__tests__/pull-request-review-guide.test.ts',
  'src-server/routes/pull-requests/__tests__/pull-request-routes.test.ts',
  'src-server/runtime/routes/__tests__/runtime-routes-station-control-declare-pull-request.test.ts',
  // Creates real FIFOs with bounded mkfifo to check prompt CLI attachment refusal.
  'src-server/routes/orchestration/__tests__/delegation-files.integration.test.ts',
  // Real server esbuild children and executable workflow-policy negative controls.
  'scripts/__tests__/author-telemetry-build.test.ts',
  // Real `sandbox-exec` kernel probes (git, open, setuid) and one bounded live
  // Claude handshake; skips loudly where Seatbelt cannot apply (non-macOS).
  // A skip still passes, and no hosted corpus lane runs on macOS, so the
  // corpus never runs the kernel legs. They run on a developer Mac, or in
  // `.github/workflows/seatbelt-kernel.yml` on a hosted macOS runner (main
  // pushes that touch confinement paths, or dispatch), where
  // scripts/check-required-tests-ran.mjs fails the run unless the pinned legs
  // passed. The live Claude handshake runs only on a Mac with `claude` on PATH.
  // #4769 adds the restricted-network legs: real
  // `sandbox-exec` children under the broker-only profile, local loopback
  // listeners and an in-process egress broker, and one bounded live Claude
  // turn through the broker to a local stand-in model endpoint.
  'src-server/security/confinement/__tests__/seatbelt.process.test.ts',
  // #4770: real `bwrap` kernel probes (git, hidden paths, namespaces) and
  // one bounded live Claude handshake (`claude` on PATH, else the Agent
  // SDK's own binary); skips loudly where the production bubblewrap sandbox
  // cannot apply (macOS, Windows, a Linux host without bwrap or without
  // unprivileged user namespaces). A skip still passes. Where a hosted Linux
  // corpus lane can apply it, the legs run there and must pass; nothing in
  // the corpus fails if they skip. The dispatch-only
  // `.github/workflows/bubblewrap-kernel.yml` installs bubblewrap and fails
  // unless the legs pinned in scripts/required-test-profiles.json passed.
  'src-server/security/confinement/__tests__/bubblewrap.process.test.ts',
  // #6019 S4: an in-process pinned-host Station (real TLS listener and
  // enrollment routes) and real children under the production confinement
  // for this host (Seatbelt or bubblewrap), each bounded by a deadline and
  // an output cap; skips loudly where neither applies.
  'src-server/security/confinement/__tests__/host-trust-confinement.process.test.ts',
  // #6019 S3: real children (an environment-dumping script) started through
  // production spawn sites (git, in-process PTY and command terminals, the
  // vended bash tool, stdio MCP, the Claude and Codex engine spawns, a
  // Project's Veritas CLI, the plugin draft build worker), with a runtime
  // launch tracer patched over child_process and worker_threads for each case.
  'src-server/security/__tests__/spawn-environment-absence.process.test.ts',
  // The stale-session reaper case spawns one short-lived Node child to obtain
  // a pid that has exited.
  'src-server/security/confinement/__tests__/seatbelt.test.ts',
  // Invokes the real pinned actionlint parser against isolated stdin fixtures.
  'scripts/__tests__/actionlint-queue-compat.test.ts',
  // Owns a bounded Datum child and a private fake CLI; asserts exact cancellation cleanup.
  'src-server/services/secrets/__tests__/telemetry-credential-materialization.process.test.ts',
  // Real OTLP loopback receiver and SDK providers own sockets and export timers.
  'src-server/__tests__/telemetry.test.ts',
  'src-server/__tests__/telemetry-span-privacy.test.ts',
  // Real author-build children refuse FIFO definitions/Skills; timeout follows observed startup.
  'packages/shared/src/__tests__/skill-experience-author.test.ts',
  // Exercises the health CLI refusal before any GitHub request.
  'scripts/__tests__/ci-health.test.ts',
  // Three short Bash children execute the trusted-source bootstrap with isolated transport fixtures.
  'scripts/__tests__/ci-ubuntu-bootstrap-source.test.ts',
  // Runs the evidence CLI against temporary Git roots and a loopback Actions API.
  'scripts/__tests__/qualification-evidence.test.ts',
  // #2675: runs the Nightly plan step's shell under bash in a temporary dir.
  'scripts/__tests__/ios-web-build-version.test.ts',
  // Executes cancellation against a loopback Actions API; owns one short Node child.
  'scripts/__tests__/pr-ci-supersession.test.ts',
  // Runs the main-push verdict step as one short Node child against a loopback Actions API.
  'scripts/__tests__/ci-merge-group-verdict.test.ts',
  // Builds small Git graphs and runs the main landing range step as one short Node child each.
  'scripts/__tests__/main-landing-base.test.ts',
  // One short Node child proves that the step refuses unusable input.
  'scripts/__tests__/main-first-paint-budget.test.ts',
  // Runs the Nightly source-gate receipt step as one short Node child against a loopback Actions API.
  'scripts/__tests__/nightly-source-gate-receipt.test.ts',
  // Runs the source-policy publisher CLI as one short Node child against a loopback Actions API.
  'scripts/__tests__/source-verification-policy.test.ts',
  // #3101: runs the conflict-deferral CLI against a loopback GitHub API.
  'scripts/__tests__/pr-source-admission.test.ts',
  // Executes repair publication against real temporary checkouts and a loopback API.
  'scripts/__tests__/qualification-repair.test.ts',
  // Runs the real Vitest corpus runner on tiny fixture projects (one child
  // Vitest per case, including a leaked child and a deadline kill) and the
  // real phase driver once, to assert the failure manifest they write.
  'scripts/__tests__/qualification-failure-manifest.test.ts',
  // Runs the repair prepare CLI against a loopback API with on-disk
  // failure manifests and a temporary known-failure list.
  'scripts/__tests__/qualification-failure-signal.test.ts',
  // Runs the real Playwright test runner on tiny fixture projects (no
  // browser) to assert the e2e failure manifest built from its JSON report.
  'scripts/__tests__/playwright-failure-manifest.test.ts',
  // #3101: runs the dequeue report as a child against temporary Git remotes
  // (git fetch + merge-tree) and a loopback GitHub API.
  'scripts/__tests__/merge-queue-dequeue.test.ts',
  // #2908: runs the sweep's --upsert step as a short Node child with a fake
  // `gh` (a sh script that spawns one more Node child for `issue list`).
  'scripts/__tests__/dated-todo-sweep.test.ts',
  'src-server/services/connections/__tests__/browser-code-login.test.ts',
  'scripts/__tests__/learning-atlas.browser.test.ts',
  // Starts a nested Vitest run of its probe under a simulated merge-queue env.
  'scripts/__tests__/ci-event-environment.test.ts',
  // Runs the required-tests check as short Node children over report
  // fixtures (one with the hosted workflow's own arguments, one over a FIFO
  // from a bounded mkfifo), and one nested Vitest collection (no test bodies
  // run) of the Seatbelt process file to compare its ids with the pinned
  // profile.
  'scripts/__tests__/check-required-tests-ran.test.ts',
  // Builds disposable Git repositories to prove the real-ledger freshness
  // check keeps the job's event mode through the worker env scrub.
  'scripts/__tests__/docs-freshness-job-env.probe.test.ts',
  // Disposable Git history and isolated HTTP adapter fixtures for the public example.
  'examples/repository-knowledge-graph/__tests__/repository-knowledge-graph.test.mjs',
  // Real MCP stdio child and a loopback Station session-read fixture.
  'examples/station-sessions-mcp/__tests__/server.process.test.mjs',
  // Starts tiny loopback servers laid out like a finished macOS app, and the
  // script that checks one, as short Node children.
  'scripts/__tests__/packaged-server-start.test.ts',
  // Lets PowerShell read the Windows app's scenes where it is installed.
  'scripts/__tests__/desktop-scenes-windows.test.ts',
  // Runs the real portable-archive smoke against a fake archive whose start fails.
  'scripts/__tests__/portable-smoke-diagnostics.test.ts',
  // Copies the tracked tree and runs the repo-governance lane CLI twice (clean and violating).
  'scripts/__tests__/proof-family-route-error-egress.test.ts',
  // Real CLI prerequisite probes, a loopback listener, and the SQLite runtime owner.
  'src-server/tools/__tests__/station-control-delegation.provider-quota-connected.test.ts',
  // One bounded mkfifo child checks source-file refusal in independent temporary Station homes.
  'src-server/routes/plugins/__tests__/registry-marketplaces.routes.test.ts',
  // Creates FIFOs with mkfifo to prove plugin validation refuses them without blocking.
  'src-server/routes/plugins/__tests__/plugin-validate-routes.test.ts',
  // Creates FIFOs and a git repo to prove plugin preview refuses untrusted manifests (#2342).
  'src-server/routes/plugins/__tests__/plugin-preview-untrusted-manifest.test.ts',
  // Creates a FIFO, a listening unix socket and git repos to prove a plugin with special files can be updated and removed.
  'src-server/routes/plugins/__tests__/plugin-special-files-lifecycle.test.ts',
  // #2998: builds disposable git origins and clones; the update route runs git pull.
  'src-server/routes/plugins/__tests__/plugin-install-trust-legacy-update.test.ts',
  // #4521: builds throwaway git origins and runs real git (init, commit,
  // remote) to prove a refused registry origin is never fetched on update.
  'src-server/services/plugins/__tests__/plugin-update-check-git-provenance.test.ts',
  // #4523: converts real configuration profiles with /usr/bin/plutil
  // (single-shot spawns, no wall-clock assertion).
  'packages/shared/src/__tests__/managed-policy-macos.test.ts',
  // #4524: validates the generated ADMX/ADML against Microsoft's schema with
  // xmllint (single-shot spawns, no wall-clock assertion).
  'packages/shared/src/__tests__/managed-policy-templates.test.ts',
  // #4515: runs the real `station start` CLI with an invalid managed policy
  // on free ports and probes the server and UI ports while it runs.
  'packages/cli/src/__tests__/start-managed-policy-invalid.process.test.ts',
  // Resolves real Git roots through bounded child processes in temporary repositories.
  'src-server/services/orchestration/__tests__/workspace-identity.test.ts',
  // Runs the source CLI twice against one private SQLite root to prove init recovery.
  'scripts/__tests__/self-hosted-broker-cli.test.ts',
  // A real short Node lifecycle supplies the dead-child prerequisite for broker successor preparation.
  'scripts/__tests__/native-fresh-relay-fixture.test.ts',
  // Races two real worker-owned SQLite connections at one lease CAS barrier.
  'src-server/services/connections/__tests__/self-hosted-broker-service.test.ts',
  // Exercises owned Pion child lifecycle and injected teardown faults.
  'src-server/services/connections/__tests__/pion-application-adapter.test.ts',
  // Launches real descendant trees and verifies signal/early-exit cleanup.
  'scripts/__tests__/dev-desktop-process.test.ts',
  // Real framework signal handlers run in bounded, isolated child processes.
  'src-server/runtime/bootstrap/__tests__/runtime-signal-ownership.test.ts',
  // Owns bounded TLS endpoints, OpenSSL children and TCP relay processes.
  'scripts/__tests__/connection-key.test.ts',
  // Offline identity CLI and OpenSSL connector custody fixtures.
  'scripts/__tests__/self-hosted-connector-identity.test.ts',
  // Boots the normal source Station against an owned metadata broker.
  'scripts/__tests__/self-hosted-connector-startup.test.ts',
  // Restarts the source server with an isolated home and a gated ACP child.
  'src-server/__tests__/acp-waiting-restart.process.test.ts',
  // Boots the source server with an isolated home and ACP children.
  'src-server/__tests__/reserved-session-actions.process.test.ts',
  // #4516: boots the source Station with injected managed policies (refused
  // and accepted) and runs `station policy show` against it; private homes.
  'src-server/__tests__/managed-policy-startup.process.test.ts',
  // Real supervisor handoff through the CLI's policy preflight, in a private home.
  'packages/cli/src/__tests__/lifecycle-restart-policy.test.ts',
  // #4521: boots the source Station with every capability switch off and
  // drives its routes over HTTP; private homes, ephemeral ports.
  'src-server/__tests__/managed-capability-switches.process.test.ts',
  // Boots the source Station with a stand-in for the address of Amazon's
  // machines and notes who asks it; private home, ephemeral ports.
  'src-server/__tests__/no-unasked-aws-lookup.process.test.ts',
  // #4519: boots the source Station under a local-only managed policy with a
  // stand-in Tailscale CLI in a private temp dir; private homes.
  'src-server/__tests__/managed-remote-clients.process.test.ts',
  // #4519: runs the real `vite dev` CLI on this repo's config with a
  // private policy file and ephemeral loopback ports.
  'scripts/__tests__/vite-managed-host.process.test.ts',
  // #4518: boots the source Station with an injected approval ceiling and
  // drives its routes over HTTP; private homes, ephemeral port.
  'src-server/__tests__/managed-approval-ceiling.process.test.ts',
  // #4516: runs `station policy check` as a CLI child on private fixtures.
  'packages/cli/src/__tests__/policy-command.test.ts',
  // #4517: runs offline `station config set` and `station registry` as CLI
  // children on private homes with an injected managed policy.
  'packages/cli/src/__tests__/managed-settings-offline.test.ts',
  // #5401: runs offline `station config set` as a CLI child on private homes.
  'packages/cli/src/__tests__/config-route-written-offline.test.ts',
  // #4522: runs `station upgrade` as a CLI child in a private directory.
  'packages/cli/src/__tests__/upgrade-managed-policy.process.test.ts',
  // #4516: runs `mkfifo` once to create a FIFO fixture in a private temp dir.
  'packages/shared/src/__tests__/managed-policy.test.ts',
  'src-server/runtime/bootstrap/__tests__/self-hosted-connector-config.test.ts',
  'scripts/__tests__/device-connection-trust.test.ts',
  'scripts/__tests__/pending-pairing-journal.browser.test.ts',
  // Executes the hosted Android identity admission step in bounded bash children.
  'scripts/__tests__/android-channel-release-generation.test.ts',
  // Runs the release identity shell step and real Android helpers on private fixtures.
  'scripts/__tests__/android-pairing-scheme.test.ts',
  'scripts/__tests__/local-collaboration-lab.test.ts',
  // Owns a UDP relay child and private command-output diagnostics.
  'scripts/__tests__/browser-transport-fixture.test.ts',
  // Real HTTP requests in isolated children exercise fatal socket-option faults.
  'packages/shared/src/__tests__/node-http-compat.test.ts',
  // Launches Chromium to reject prompt-only evidence in the composer helper.
  'src-ui/src/__tests__/agent-composer-reply-evidence.test.ts',
  // Launches one owned, short-lived native-companion fixture and waits for its exit.
  'packages/cli/src/__tests__/desktop-companion.test.ts',
  // The shared observer fixture also creates real POSIX FIFOs and runs two
  // bounded Node children to prove the exact open-boundary blocking race.
  // Epic #2323 S3: real FIFOs (`mkfifo`) as plugin inputs, and a bounded
  // child process for the tsconfig read a regression would block.
  'packages/shared/src/__tests__/plugin-build-fifo.test.ts',
  // #699: every buildPlugin call starts esbuild's service child. The file
  // imports no child_process itself, so the direct-import detector cannot
  // see that seam; under the ordinary four-worker corpus two of its cases
  // timed out at canonical phase load.
  'packages/shared/src/__tests__/plugin-build.test.ts',
  // The plugin builders launch npm and its children through the build API.
  'packages/shared/src/__tests__/plugin-dependency-install.test.ts',
  'src-server/routes/plugins/__tests__/plugin-bundles-npm.test.ts',
  // Builds the docs bundle with esbuild and invokes the verified stdio child
  // through the Claude SDK server's MCP interface.
  'src-server/tools/__tests__/station-docs-bundle.test.ts',
  // Parses each fixture bundle with esbuild, which starts esbuild's service
  // child; the file imports no child_process itself.
  'scripts/__tests__/server-static-imports.test.ts',
  // Compiles the real composer graph with the browser's device-settings stub.
  'scripts/__tests__/test-fixture-policy.test.ts',
  // Epic #2323 S3: each draft build forks a disposable process that is
  // killed at its deadline; the test observes that process and a FIFO.
  'src-server/services/plugins/__tests__/plugin-draft-build-process.test.ts',
  // #3406: spawns the attached-session path probe's helper child (a FIFO
  // stands in for a hung mount) and a short-lived Node process that must exit.
  'src-server/services/orchestration/__tests__/attached-session-path-probe.test.ts',
  'src-server/routes/projects/__tests__/project-delete-hung-folder.test.ts',
  // #3406: every poll reads folders through the shared path probe, which
  // spawns one helper child; no direct child_process import.
  'src-server/services/orchestration/__tests__/codex-rollout-follow.test.ts',
  'packages/shared/src/__tests__/station-home-recovery-preflight.test.ts',
  // The CLI fixture imports child_process only to forbid every launch while
  // patching builtin exports around the real read-only dispatch seam.
  'packages/cli/src/__tests__/home-recovery-plan.test.ts',
  // #577: runs the interactive-workspace bridge spec through the real
  // Playwright CLI as a child (a runner plus one worker) to prove a
  // non-reference host launches no browser and provisions no Station.
  'scripts/__tests__/interactive-workspace-performance-host-gate.test.ts',
  // Owns Chromium and esbuild children for the real exposed-binding artifact seam.
  'scripts/__tests__/interactive-workspace-driver-artifact.test.ts',
  // Real runtime identity probes and SQLite workers for source-absent recovery.
  'src-server/services/orchestration/__tests__/home-reference-recovery.test.ts',
  // Sets a real Windows access rule on a temporary picture folder.
  'src-server/services/orchestration/__tests__/host-image-capture.windows.test.ts',
  // Owns a real loopback listener and fsync-backed source records; no child process.
  'src-server/routes/knowledge/__tests__/knowledge-source.routes.test.ts',
  // Runs real `git init` and `git config` children to give the scanned folder a
  // checkout whose core.ignorecase it can set; no listener.
  'src-server/services/knowledge/__tests__/knowledge-scan-utils.test.ts',
  // Actual authenticated search routes include Task/transcript worker owners.
  'src-server/runtime/routes/__tests__/runtime-routes-device-session-chat-principal.test.ts',
  // Hono routes composed with the real Task and transcript worker owners.
  'src-server/services/search/__tests__/runtime-search.test.ts',
  'src-server/services/orchestration/__tests__/isolated-transcript-search.test.ts',
  // Creates real Git and POSIX FIFO fixtures within its isolated workspace.
  'src-server/routes/projects/__tests__/coding-content.routes.test.ts',
  // #2374 (epic #2323 S6): real `git` plumbing and pushes into temp bare
  // repositories, through the production publish service and route.
  'src-server/routes/projects/__tests__/plugin-publish-routes.test.ts',
  'src-server/services/projects/__tests__/plugin-publish-service.test.ts',
  // Creates and observes real Git checkouts through the portable identity owner.
  'src-server/services/projects/__tests__/project-identity-service.test.ts',
  // #6582 exercises real Git checkouts and hardened status reads during inspection.
  'src-server/services/projects/__tests__/project-open-factory.test.ts',
  'src-server/routes/projects/__tests__/project-open-factory.routes.test.ts',
  'src-ui/src/views/project-settings/__tests__/ProjectOpenFactorySection.test.tsx',
  // Owns real CPU-blocking worker_threads and canonical TaskGraph file fixtures.
  'src-server/services/search/__tests__/isolated-task-search.test.ts',
  // Type-only child_process import; the macro's spawn boundary is simulated
  // with streams, so this adds no real child launches or timing assertion.
  'scripts/__tests__/run-connected-agent-tests.test.ts',
  // Owns a real detached process group with a delayed sidecar-like descendant
  // to prove shell cleanup waits for descendants before removing its root.
  'scripts/__tests__/tauri-shell-fixture-cleanup.test.ts',
  // Real peer EventStores share one disposable SQLite home and survive owner death.
  'src-server/services/plugins/__tests__/package-mcp-admission.test.ts',
  'src-server/services/plugins/__tests__/plugin-tree-v2-compatibility.test.ts',
  'src-server/services/plugins/__tests__/plugin-installation-restart.test.ts',
  // Real child-process installation transport, MCP custody, and Git fixtures.
  'src-server/services/plugins/__tests__/plugin-installation.integration.test.ts',
  // Real installer processes, killed partway through a removal or an update.
  'src-server/services/plugins/__tests__/plugin-interrupted-change.test.ts',
  'src-server/services/plugins/__tests__/plugin-interrupted-change.routes.test.ts',
  // Real Git repositories, for the update of an app that is a checkout.
  'src-server/services/plugins/__tests__/plugin-folder-change.test.ts',
  // Admission fixtures execute real Git worktree operations and native cleanup.
  'src-server/services/plugins/__tests__/workspace-pane-host-admission.test.ts',
  // Two real SQLite EventStores share durable selected-generation fixtures.
  'src-server/runtime/bootstrap/__tests__/station-runtime-package-selection.test.ts',
  // fsync-backed AgentRegistry fixtures compose the runtime bootstrap path;
  // they own durable state but can share the bounded two-worker pool.
  'src-server/runtime/bootstrap/__tests__/runtime-service-bootstrap.test.ts',
  // Builds two tiny real repositories to prove CLI artifact provenance ignores
  // hostile inherited Git routing and sees a staged dirty index.
  'packages/cli/src/__tests__/build-metadata.test.ts',
  // Builds throwaway Git repositories and runs the real-time wait gate as a
  // child process, so its exit status (0/1/2) is what the assertions read.
  'scripts/__tests__/test-realtime-wait-gate.test.ts',
  // station#1648: runs the Playwright install script as a child process behind
  // a fake `npx` on PATH, because the exit status and the argv it really
  // builds are the two things an in-process call cannot prove. Each child is
  // one short-lived Node process that exits immediately; classified here
  // because a child_process importer is never placed implicitly, not because
  // it is resource-hungry. No wall-clock assertion.
  'scripts/__tests__/install-playwright-browsers.test.ts',
  // Both fixtures repeatedly invoke real Git and create detached worktrees;
  // their process ownership is the behavior under test, not a test helper.
  'src-server/services/evidence/__tests__/git-review-workspace-source.test.ts',
  'src-server/services/evidence/__tests__/review-lens-router.test.ts',
  'src-server/services/evidence/__tests__/repo-map-review-selection.test.ts',
  // Builds a throwaway Project repository (and a second clone for a head
  // that is not local) with real Git; the head reviewer runs Git in it.
  'src-server/services/pull-requests/__tests__/pull-request-head-review.test.ts',
  // Creates two disposable Git roots and invokes the transfer gate's real Git
  // provenance/capture boundary under a hostile hook environment.
  'scripts/__tests__/orchestration-transfer-gate.test.ts',
  // Runs the real capture barrier and the real capture entrypoint as child
  // processes to prove the configured bound reaches them.
  'scripts/__tests__/transfer-capture-barrier.test.ts',
  // #3302: runs scripts/liveness-scale.mjs as a child to prove the exit status
  // and stdout contract the pre-push hook consumes, and a real fallow spawn.
  'scripts/__tests__/liveness-scale.test.ts',
  // #2355: creates real linked worktrees, removes them with `git worktree
  // remove`, and holds one open with a live child process whose cwd is inside
  // it, because the in-use probe (lsof/proc/ps) is the behavior under test.
  'scripts/__tests__/transfer-baselines.test.ts',
  // station#4294: owns a real loopback listener, fresh HTTP sockets, a
  // streaming SDK transport, and a temporary SQLite EventStore.  The test's
  // barriers are stream facts, never a wall-clock budget, but the host
  // resources still require the two-worker process-heavy pool.
  'src-server/runtime/__tests__/orchestration-transfer-budget.integration.test.ts',
  // Spawns a copied Node ESM CLI from a path containing spaces to prove the
  // executable entrypoint, not merely its imported helper, emits JSON errors.
  'scripts/__tests__/ios-local-release-preflight.test.ts',
  // Two bounded, short-lived Node probes prove per-process stdio caller
  // separation while sharing one fixture internal credential; no real services.
  'src-server/tools/__tests__/station-control-caller-binding.process.test.ts',
  // A same-user Node child replays copied Codex tool headers over loopback.
  'src-server/runtime/mcp/__tests__/codex-bound-tools.test.ts',
  // #2377: one bounded Node child runs the stdio entry's install and the
  // stdio tools' own REST helper with a copied internal token against an
  // in-process guard, proving a real caller-less child is refused every
  // route (slice D); no real services.
  'src-server/security/__tests__/station-control-authority-pooled-child.process.test.ts',
  // #3160: one bounded Node child registers the real station-control server
  // as a caller-less stdio child and calls the three Session tools over an
  // in-memory transport, proving each refuses before any request; the child
  // exits after its one probe and no real service is reached.
  'src-server/tools/__tests__/station-control-session-tools.process.test.ts',
  // #3159: bounded single-shot Node children act as an external engine
  // calling `read_conversation` over HTTP MCP against the production route
  // composition on a loopback listener with a temporary SQLite EventStore;
  // each child exits after its calls. No real services.
  'src-server/runtime/routes/__tests__/runtime-routes-station-control-conversation-read.test.ts',
  // station#4457 drives the registry bridge's stdin/stdout entry point through
  // bounded single-shot Node children to prove exact success/refusal protocol
  // envelopes; every child exits after its one requested operation. #2961
  // adds six claimant children (three desktops each running one bridge claim,
  // three service claims) that stay alive only until the test closes stdin.
  'src-server/tools/__tests__/instance-registry-bridge.test.ts',
  // #2888: binds a real loopback HTTP server and two independently
  // authenticated streaming clients against worker-backed SQLite state. The
  // listener and event streams are owned/closed per test, but must not contend
  // with ordinary isolated tests that do not own sockets or worker databases.
  'src-server/runtime/__tests__/project-task-room-two-context.e2e.test.ts',
  'examples/builder-delivery-viewer/server/__tests__/plugin-server.test.ts',
  // station#1812: the abnormal-exit reaper proof spawns a real detached
  // grandchild in a separate `node` process and SIGTERMs that process to
  // prove the reaper survives, the same resource shape as platform.test.ts.
  'packages/cli/src/__tests__/helpers/longrunning-fixture-child.abnormal-exit.test.ts',
  'packages/cli/src/__tests__/platform.test.ts',
  // #3567: bounded CLI executable children send to a per-test loopback
  // fixture to verify lost-response JSON handles in both entry points.
  'packages/cli/src/__tests__/core-http.test.ts',
  // #3994: spawns the generated UI server as a real `node -e` child and owns
  // per-test loopback listeners (an upstream WebSocket server and the proxy).
  'packages/cli/src/__tests__/ui-proxy-terminal-upgrade.test.ts',
  // Spawns the CLI entry point as bounded children against a per-test
  // loopback HTTP fixture to assert exit status and request shape.
  'packages/cli/src/__tests__/telemetry-producers-command.test.ts',
  // #4521: runs `station telemetry` as a CLI child against a local server.
  'packages/cli/src/__tests__/telemetry-managed-command.test.ts',
  'packages/cli/src/__tests__/telemetry-command.test.ts',
  // station#4458: the stale-profile-lock proof kills a bounded fixture owner
  // and waits for its exit before reclaiming the exact on-disk record. This is
  // a real child ownership boundary, so it belongs in the two-worker pool.
  'packages/cli/src/__tests__/profile.test.ts',
  // Ends a real first use of the saved Stations after each of its file changes.
  'packages/cli/src/__tests__/profile-store-cut-off.test.ts',
  'packages/cli/src/__tests__/service.integration.test.ts',
  // #2917: proves the reinstall remedy's shell escaping by handing the
  // rendered command to a REAL `sh -c` for word-splitting — simulating the
  // shell in JS would test the simulation. Each spawn is one short-lived
  // printf; classified here because ordinary placement is never implicit for
  // child_process importers, not because it is resource-hungry.
  'packages/cli/src/__tests__/service-remedy.test.ts',
  // station#2923: imports commands/service.ts, whose production command probe
  // uses spawnSync; the direct-import detector cannot see that child seam.
  'packages/cli/src/__tests__/service.test.ts',
  // Real listener children prove service startup fencing and refusal cleanup.
  'packages/cli/src/__tests__/service-run.test.ts',
  // #6021: the app-owned macOS backend's install claims against a live
  // sidecar held by a real child process, and drives commands/service.ts
  // (spawnSync seam, as service.test.ts). No OS service is registered.
  'packages/cli/src/__tests__/service-smappservice.test.ts',
  // Opt-in Dockerfile command qualification owns real supervisor/server/UI children.
  'scripts/__tests__/service-container-command.test.ts',
  // station#2689: builds a real git checkout fixture (git init/commit/rev-parse)
  // and drives the real lifecycle stamp check, which runs `git rev-parse HEAD`.
  'packages/cli/src/__tests__/service-build-stamp.test.ts',
  // station#2689: drives runCli through commands/service.ts (spawnSync seam,
  // as service.test.ts) for every source-checkout service entry point.
  'packages/cli/src/__tests__/service-dev-home-entry-points.test.ts',
  // station#2928: the offline ConfigLoader path writes a real Station home
  // through the mutation-identity boundary, not an in-memory config double.
  'packages/cli/src/__tests__/config.test.ts',
  // Proves the owned deadline survives a standalone child with no other live
  // handles; process-isolate it with the other real-child CLI tests.
  'packages/cli/src/__tests__/station-instance-reconciler.test.ts',
  // station#1985: the registry write path proves cross-process safety with
  // two real child processes racing upsertInstance against the same file,
  // the exact shape lifecycle-events.test.ts's race test already uses.
  // Skill usage counters prove the SAME cross-process property with the same
  // shape: two real children racing `trackRun` against one `.usage.json`
  // through the shared file-mutation lock. Its bound is a count (2N), not a
  // wall-clock constant, so it does not add a contention cliff to this group.
  'src-server/services/agents/__tests__/skill-usage-service.cross-process.test.ts',
  // #2961: six real claimants race the one host-owner claim, and a real
  // SIGKILLed process proves stale-sidecar reclamation.
  'packages/shared/src/__tests__/instance-registry.test.ts',
  // Runs one `sh` to prove the command a refusal names is safe to paste.
  'packages/shared/src/__tests__/station-home-update-hold.test.ts',
  // Reads folder permissions with one PowerShell run, on Windows only.
  'packages/shared/src/__tests__/station-home-kept-data.test.ts',
  // Change and read folder rights with short icacls runs, on Windows only.
  'packages/shared/src/__tests__/station-home-folder.test.ts',
  'packages/shared/src/__tests__/station-home-folder.windows.test.ts',
  'packages/shared/src/__tests__/windows-profile-folders.windows.test.ts',
  'src-server/domain/__tests__/provider-keys.windows.test.ts',
  'src-server/providers/app-home/__tests__/app-home-profiles.test.ts',
  'src-server/services/infra/__tests__/server-log-store.private-files.test.ts',
  'src-server/utils/__tests__/private-sqlite.windows.test.ts',
  // Gives one file to the Administrators with one icacls run, on Windows only.
  'packages/shared/src/__tests__/windows-log-owner.test.ts',
  // Runs small node children to prove when a quiet command is ended.
  'packages/shared/src/__tests__/station-home-progress.test.ts',
  'packages/shared/src/__tests__/lifecycle-events.test.ts',
  // Real child processes contend for a lock whose release was made to fail.
  'packages/shared/src/__tests__/file-mutation-lock-release.test.ts',
  // Real child processes migrate and open one home at the same moment. Its
  // waits prove that nobody passes; no step has to finish within a fixed time.
  'packages/shared/src/__tests__/station-home-schema.test.ts',
  // #2012: a real child runtime races the home maintenance ownership fence.
  'packages/shared/src/__tests__/station-home-lifecycle.test.ts',
  'scripts/__tests__/builder-delivery-viewer-import-gate.test.ts',
  // #3565: a real child claims a turn through the node:sqlite adapter and is
  // SIGKILLed; the parent reopens the file. Single-shot, no wall-clock bound.
  'packages/monument/src/__tests__/sqlite-crash.process.test.ts',
  // #3566: SIGKILL a real prepared/begun Station caller and reopen its SQLite file.
  'src-server/services/orchestration/__tests__/prepared-turn-intent-crash.process.test.ts',
  'src-server/services/orchestration/__tests__/create-request-claims.process.test.ts',
  // #3569: real SQLite admission contenders and peer owners; each child has bounded cleanup.
  'src-server/services/orchestration/__tests__/cancellation-fence-race.process.test.ts',
  'src-server/services/orchestration/__tests__/cascade-stop-delivery.process.test.ts',
  // #3565: runs the monument import boundary gate as a child process against
  // throwaway git repositories. Single-shot spawns, no wall-clock assertion.
  'scripts/__tests__/monument-import-boundary-gate.test.ts',
  // Drives the changed-verification CLI through spawnSync against a real
  // fixture worktree to prove its dependency and selection behavior.
  'scripts/__tests__/changed-verification.test.ts',
  // #2709: drives the sharded fast-checks CLI (plan identity via `git
  // rev-parse`, the aggregator's exit status) as child processes against
  // throwaway Git repositories, and plans one real selection through related
  // discovery, which is itself a Vitest child. Single-shot spawns, no
  // wall-clock assertion.
  'scripts/__tests__/fast-checks-shard-cli.test.ts',
  // #5010: plans one recorded incident diff through real related discovery,
  // a Vitest child; it imports no child_process itself. Single-shot spawn,
  // no wall-clock assertion.
  'scripts/__tests__/test-impact-incidents.test.ts',
  // #3101: dependency-free planner CLI output and exit status in child processes.
  'scripts/__tests__/fast-checks-plan.test.ts',
  // Runs the merge-queue regression decision script and the required
  // aggregate's real bash/jq step as child processes over real plans.
  // Single-shot spawns, no wall-clock assertion.
  'scripts/__tests__/merge-queue-regression-decision.test.ts',
  // #2709 re-land: runs the aggregator's real base-controlled bash/jq step
  // from ci.yml against simulated job results. Single-shot spawns, no
  // wall-clock assertion.
  'scripts/__tests__/ci-fast-checks-job-graph.test.ts',
  'scripts/__tests__/pr-delivery-plan.test.ts',
  // Builds a disposable diverged Git graph and runs real Git commands to
  // distinguish candidate-only changes from base-only and direct-push ranges.
  'scripts/__tests__/classify-ci-change.test.ts',
  // #3101 slice F: builds small real Git graphs and runs the pure-merge
  // classifier, and once the real pre-push hook through `git push` with
  // stubbed gate commands, as bounded single-shot children.
  'scripts/__tests__/prepush-pure-merge.test.ts',
  // Runs the real pre-push hook through `git push` against small real Git
  // graphs, with the real push-range and main-conflict steps and the other
  // gates stubbed. Bounded single-shot children.
  'scripts/__tests__/prepush-push-range.process.test.ts',
  // Runs the real pre-push hook through `git push` over the freshness
  // suite's fixture ledger, with the real docs-freshness decision script,
  // the real check and the real record command. Bounded single-shot children.
  'scripts/__tests__/prepush-docs-freshness.process.test.ts',
  // #6676: runs the real pre-push hook through `git push` over an SSH remote
  // address whose `ssh` is a local stand-in that hangs up on an idle client,
  // with the real pass-record steps and the checks stubbed. Bounded
  // single-shot children; one push waits 3 s on purpose.
  'scripts/__tests__/prepush-pass-record.process.test.ts',
  // #3101 slice F: runs the fixture policy's real main() as a child process
  // against a small real Git graph (merge base versus main's tip).
  'scripts/__tests__/test-fixture-policy.process.test.ts',
  // Runs the real pre-push hook through `git push` from a disposable linked
  // worktree with stubbed gate commands, so each gate's Git reads are real
  // subprocesses in the hook's own environment. Bounded single-shot children.
  // (The file keeps its name from the retired pre-push typecheck scope guard.)
  'scripts/__tests__/prepush-typecheck.test.ts',
  // Host typecheck slots: spawns fleets of six short-lived fake compilers
  // against a PRIVATE slot directory (never the host's), SIGKILLs one holder
  // to prove reclaim, and runs one real `tsc` on a two-file temp project
  // three times to prove a warm incremental run still reports errors.
  'scripts/__tests__/typecheck-host-slots.test.ts',
  // Host heavy-check slots: runs the slot runner as short-lived children
  // against a PRIVATE slot directory (never the host's) to prove queueing
  // order, dead-holder reclaim, the bounded wait and nested admission, and
  // starts each self-slotted fallow entry point from an empty directory to
  // prove it queues before analysing anything (#5080).
  'scripts/__tests__/heavy-check-slots.test.ts',
  // Drives verification CLI admission without launching compilers.
  'scripts/__tests__/live-service-verification.process.test.ts',
  // Runs the package-release script as a real child against a stand-in `gh`
  // on PATH, to see the exact commands it gives it. Single-shot children.
  'scripts/__tests__/publish-package-releases.test.ts',
  // Asks git (`check-ignore`, `ls-files`) whether the generated Basis MCP app
  // bundles are ignored and untracked, because .gitignore's text cannot say
  // whether a rule still matches or a file was force-added. Two single-shot
  // children, no wall-clock assertion.
  'scripts/__tests__/basis-mcp-apps.test.ts',
  // #1459: runs the completion-gate summary reporter as a real child process
  // so its EXIT STATUS and its stdout annotations are what the assertions
  // read. Both are the contract — the reporter must never fail a job it only
  // reports on — and neither is observable from an imported function.
  'scripts/__tests__/verification-gate-summary.test.ts',
  // archive#3208: same shape one gate over — parses each static gate it lists in a
  // real child process, so the list cannot name a script that no longer
  // resolves, and runs the guard's own CLI against stub gates.
  'scripts/__tests__/prepush-static-gates.test.ts',
  // Runs the lazy-boundary ratchet against this repository as one bounded
  // single-shot node child.
  'scripts/__tests__/lazy-boundary-ratchet.test.ts',
  // #3045: same shape — the button-cap ratchet runs as bounded single-shot
  // node children against small fixture trees, so its refusal path's EXIT
  // STATUS and the row it names are proven, plus one run on this repository.
  'scripts/__tests__/button-cap-ratchet.test.ts',
  // station 2026-08-28: same shape again — the commit-subject gate's CLI and
  // its .githooks/commit-msg wrapper run as bounded single-shot children so
  // the refusal path's exit STATUS is proven, not just the pure validator;
  // the corpus check additionally drives one `git log` against origin/main.
  'scripts/__tests__/commit-message-gate.test.ts',
  // Real Git index and hook, and the pinned guidance probe with an isolated
  // Codex home. Bounded, single-shot CLI processes.
  'scripts/__tests__/implementation-check.test.ts',
  'scripts/__tests__/agent-hook-doctor.test.ts',
  // station#625: same shape again — the CodeQL SARIF policy gate runs as
  // bounded single-shot node children so its blocked/stale-baseline refusal
  // paths' EXIT STATUS and printed verdicts are proven, not just the pure
  // evaluation functions.
  'scripts/__tests__/codeql-sarif-policy.cli.test.ts',
  // station#1312: same shape again — the issue-lifecycle module graph is
  // loaded in fresh node children, one entry module per case, because only a
  // cold import proves the graph has no evaluation-order cycle; in-process
  // tests inherit whatever order Vitest already resolved.
  'scripts/__tests__/issue-lifecycle-entry.test.ts',
  // station#3749: same shape again — the SDK refusal-message gate is driven as
  // a real child process against throwaway git repositories so its `FAIL:`
  // sentence and its EXIT STATUS are proven, not just its pure decision
  // functions. Bounded single-shot children per case.
  'scripts/__tests__/sdk-error-message-ratchet.test.ts',
  // #2421: same shape again — the test temp-dir ratchet is driven as a real
  // child process against throwaway git repositories so its `FAIL:` sentence
  // and its EXIT STATUS are proven, not just its pure decision functions.
  // Bounded single-shot children per case.
  'scripts/__tests__/test-temp-dir-ratchet.test.ts',
  'scripts/__tests__/architecture-ratchet.test.ts',
  'scripts/__tests__/source-size-ratchet.test.ts',
  // Runs `git init` and the repository's Biome once per case in a scratch
  // repository, so the ledger exclusion is proven against the real config.
  // Bounded single-shot children per case.
  'scripts/__tests__/biome-ledger-scope.test.ts',
  // #2176: its real-tree half, split out for the repo-scans job; same
  // `git ls-files`/child-process shape as the file above.
  'scripts/__tests__/test-temp-dir-ratchet.scan.test.ts',
  // Same shape as the test temp-dir ratchet: the windowsHide ratchet runs as
  // a real child process against throwaway git repositories so its `FAIL:`
  // sentence and exit status are proven. Bounded single-shot children per case.
  'scripts/__tests__/windows-hide-ratchet.test.ts',
  // Runs the type-laundering gate as a real child process from a checkout
  // path containing a space (known-bad and clean control) so the entry check
  // that made it a silent no-op is proven, not just the scanner. Two bounded
  // single-shot children.
  'scripts/__tests__/type-laundering-gate.process.test.ts',
  // #2176: spawns the repo-scans runner through a symlink (`--list`, no
  // Vitest child) to prove its entrypoint guard reaches the runner.
  'scripts/__tests__/run-repo-scan-suites.test.ts',
  // #2682: runs real `node` entry points from temp paths with a space, a `%`
  // and a symlink to prove `invokedDirectly` reaches the script body.
  // Bounded single-shot children per case.
  'scripts/__tests__/module-entry.test.ts',
  // Real coordinator/fork processes verify worker exit diagnostics and fatal behavior.
  'scripts/__tests__/windows-portable-floor.test.ts',
  // #2682: runs the real a11y ratchet (one Biome lint over the tree) as a
  // child process with an empty PATH to prove it needs no npx shim.
  'scripts/__tests__/a11y-ratchet.test.ts',
  // #2682: asks the real fallow CLI (`<subcommand> --help`, no writes) to
  // accept each baseline invocation as built.
  'scripts/__tests__/fallow-baseline.test.ts',
  // #2682: the real-tree half — one `git ls-files` over scripts/ and ops/.
  'scripts/__tests__/module-entry.scan.test.ts',
  // station#1137: same shape again — the crypto.randomUUID guard is driven as
  // a real child process against throwaway git repositories so its `FAIL:`
  // sentence and its EXIT STATUS are proven, not just its pure decision
  // functions. Bounded single-shot children per case.
  'scripts/__tests__/random-uuid-guard.test.ts',
  // #1130: same shape again — the dialog-surface-class guard is driven as a
  // real child process against throwaway git repositories so its `FAIL:`
  // sentence and its EXIT STATUS are proven, not just its pure decision
  // functions. Bounded single-shot children per case.
  'scripts/__tests__/dialog-surface-class-guard.test.ts',
  'scripts/__tests__/dependency-advisory-policy.test.ts',
  'scripts/__tests__/dependency-patch-binding.test.ts',
  // Installed YAML CLI children protect the parser migration's public behavior.
  'scripts/__tests__/js-yaml3-argparse2-compatibility.test.ts',
  // Offline Git children validate encrypted workspace transport against real repositories.
  'packages/shared/src/__tests__/workspace-package.test.ts',
  // Spawns one real Node child per case to prove a child receives the env Station normalized.
  'packages/shared/src/__tests__/git-no-global-config.test.ts',
  // Opens one real terminal whose first shells are missing.
  'src-server/services/terminal/__tests__/terminal-shells.test.ts',
  // Starts a git that is not there, to prove how it fails.
  'packages/shared/src/__tests__/git-command.test.ts',
  // Builds real repositories and worktrees with `git` to prove Browse agrees with `git rev-parse`.
  'src-server/routes/projects/__tests__/fs.routes.test.ts',
  // Real git children prove the hardened launcher drops inherited configuration in every spelling.
  'src-server/utils/__tests__/git-exec.test.ts',
  'packages/cli/src/__tests__/cloud.test.ts',
  'packages/cli/src/__tests__/cloud-project-import.test.ts',
  'packages/cli/src/__tests__/cloud-project-import-durability.test.ts',
  // Bounded disposable npm-shaped children; no registry/network calls.
  'scripts/__tests__/dependency-audit-diagnostics.test.ts',
  // station#1085: builds throwaway git checkouts and drives `git` through
  // `execFileSync` to prove the manifest derives real revision/branch values
  // — same shape as `content-integrity-gate.test.ts` below.
  'scripts/__tests__/desktop-build-manifest.test.ts',
  // The execution-offers real-auth integration builds one throwaway git
  // checkout per setup via bounded single-shot `git` children (init/config/
  // commit/remote), the same shape as the desktop-build-manifest fixture.
  'src-server/runtime/routes/__tests__/runtime-routes-project-contribution-auth.test.ts',
  'scripts/__tests__/docs-reference-gate.test.ts',
  // One bounded node child proving the cli-doc parity entry point.
  'scripts/__tests__/cli-doc-parity.test.ts',
  // Bounded node children run the CLI ↔ Station Control parity entry point
  // against fixture manifests, and read the ratchet base through git.
  'scripts/__tests__/cli-mcp-parity.test.ts',
  // Review a committed diff in a disposable Git repository.
  'scripts/__tests__/open-factory-review.test.ts',
  // Bounded node children prove generation and check failures in disposable
  // roots; bounded git children prove regenerated catalogs merge cleanly.
  'scripts/__tests__/metric-reference.test.ts',
  // Regenerate-and-diff plus real-entry-point runs: docs-index --check and
  // the repo hygiene gate each spawn one bounded node child.
  'scripts/__tests__/docs-index-reachability.test.ts',
  // Same shape as the prepush gate tests above: proves the gate:for npm entry
  // point as one bounded single-shot node child; everything else in the file
  // exercises pure decision composition.
  'scripts/__tests__/gate-for.test.ts',
  // Runs gate:for as a bounded node child on UI and non-UI paths to prove the
  // gallery screen routing it prints.
  'scripts/__tests__/gallery-screen-coverage.test.ts',
  // Runs the gallery findings judge as bounded node children against
  // throwaway galleries and Git repositories, so verdicts are exit codes.
  'scripts/__tests__/gallery-ui-findings.test.ts',
  // Runs the PR workflow's allowlist-ceiling step under bash against
  // disposable Git repositories (fetch, judge child).
  'scripts/__tests__/gallery-allowlist-ceiling.test.ts',
  // Runs the PR workflow's composition, attribution and verdict steps under
  // bash against disposable Git repositories (merge, worktree, judge child,
  // a fake npm standing in for the capture).
  'scripts/__tests__/gallery-pr-composition.test.ts',
  // Runs the nightly's shard admission and merge steps under bash against
  // disposable Git repositories and shard artifacts.
  'scripts/__tests__/gallery-shards.test.ts',
  // Runs the iOS verdict and runner checks in bounded Bash children with
  // local job data and a stand-in for the GitHub CLI.
  'scripts/__tests__/ci-workflow-contract.test.ts',
  // Starts the script once to read a missing part.
  'scripts/__tests__/browser-specs-by-hand.test.ts',
  // Starts the wrapper and a stand-in runner, once through a bash pipe.
  'scripts/__tests__/e2e-public-log.test.ts',
  // Launches one headless Chromium for the gallery audit's fixture pages.
  'scripts/__tests__/gallery-ui-audit.browser.test.ts',
  // Launches one headless Chromium to check that no Gallery screen inherits
  // an earlier screen's theme.
  'src-ui/src/__tests__/gallery-screen-theme.browser.test.ts',
  // Launches one headless Chromium for the gallery error-surface probe's
  // fixture pages.
  'scripts/__tests__/gallery-app-error-state.browser.test.ts',
  'scripts/__tests__/code-hygiene.test.ts',
  // Runs the component/style gate as a child against disposable Git trees.
  'scripts/__tests__/component-style-hygiene.test.ts',
  // Bounded Git fixtures and CLI children exercise documentation catch-up.
  'scripts/__tests__/documentation-impact.test.ts',
  // Bounded Git fixtures run the freshness check and review-record CLIs.
  'scripts/__tests__/documentation-freshness.test.ts',
  // Bounded Git fixtures run the freshness check and review-record CLIs (#3036).
  'scripts/__tests__/review-ledger-guards.test.ts',
  'scripts/__tests__/documentation-review-notes.test.ts',
  'scripts/__tests__/documentation-value-bindings.test.ts',
  'scripts/__tests__/learning-media.test.ts',
  'scripts/__tests__/repo-docs-hygiene.test.ts',
  // Runs the dead-code ceiling CLI with the real fallow analyzer against a
  // disposable project.
  'scripts/__tests__/fallow-ceiling.test.ts',
  // Runs the hygiene report CLI as a child against disposable Git trees and a
  // fake `gh` child.
  'scripts/__tests__/hygiene-report.test.ts',
  'scripts/__tests__/e2e-coverage.test.ts',
  'scripts/__tests__/e2e-manifest.test.ts',
  // station#4464: pins the screenshot comparator's scope-integrity behavior
  // (unknown --screens, !ok-as-failure, unscoped-diff-over-partial-gallery
  // refusal, the pathToFileURL direct-run guard) as real process EXIT CODES,
  // not just its pure decision functions — same shape as the prepush/gate-for
  // gates above. Each child is bounded and single-shot against a throwaway
  // temp gallery/baseline.
  'scripts/__tests__/screenshot-diff.test.ts',
  // Executes the Station-local evidence-classification gate against real and
  // mutated fixture repositories so reachability and candidate exit status
  // are proven at the process boundary. Each child is bounded and single-shot.
  'scripts/__tests__/evidence-check-execution-gate.test.ts',
  // station#1559: the scope-honesty invariant drives real `git ls-files`
  // through `execFileSync` on purpose — its oracle has to be what git actually
  // returns for a pathspec, not a fixture that would pin the bug instead.
  'scripts/__tests__/gate-scope.test.ts',
  // #2529: runs the real `fallow audit` binary (single-shot, ~2s) against a
  // throwaway git repository to prove its base snapshot lands in the Station
  // temp root rather than the system temp directory.
  'scripts/__tests__/fallow-base-cache.test.ts',
  // #5111: runs a fake analyzer through the fallow memory-scope wrapper (and,
  // where a systemd user manager exists, a real 192 MiB user scope whose
  // kernel OOM kill it provokes) to prove the budget refusal end to end.
  // Single-shot children, each bounded by its budget or the fallow watchdog.
  'scripts/__tests__/fallow-memory-bound.test.ts',
  // Runs `install-script-generated.mjs --check` as a child against this
  // checkout and a stale scratch copy, so the gate's exit status is proven.
  'scripts/__tests__/install-script-generated.test.ts',
  // #90 lane C: launches a REAL installed Chrome/Edge (headless, pipe CDP,
  // its own temporary profile and loopback fixture servers) to prove the
  // server browser host's enforcement end to end: scheme blocking, download
  // denial, popup folding, the Station-listener egress deny (HTTP, WebSocket,
  // worker, service worker, rebinding) and crash detection. One browser for
  // the whole file; every case reports an explicit skip when no browser is
  // installed. Never downloads Chromium.
  'src-server/services/browser/__tests__/chromium-server-host.real.test.ts',
  // #1970 hub lockdown: always spawns short-lived guarded node children
  // (the hub guard preloaded via NODE_OPTIONS, loopback ephemeral ports,
  // detached dummy helpers it then kills). When STATION_DEVICE_HUB_TEST_HOME
  // names a home with a completed managed expo-device-hub install it also
  // starts that REAL hub under the guard and stops it. Installs nothing and
  // never downloads; hub cases report an explicit skip without an install.
  'src-server/services/devices/toolchain/__tests__/device-hub.real.test.ts',
  // Builds fixture archives with the host tar executable; bounded, private output.
  'scripts/__tests__/portable-server-archive.test.ts',
  // Stages a fixture Node distribution (this host's node and npm) with the
  // host tar, then runs that npm's `ci` against a loopback registry.
  'scripts/__tests__/portable-node-device-install.process.test.ts',
  // Runs copied user Node executables and shell-free npm/hub entry fixtures.
  'src-server/services/devices/toolchain/__tests__/device-tool-runtime.process.test.ts',
  // station#1649: runs the glyph-coverage ratchet as a real child process
  // against a throwaway git repository, because the thing under test is the
  // gate's EXIT STATUS on a rejection — a guardrail whose failure branch has
  // never executed is unproven. Bounded and single-shot; also builds the
  // fixture with real `git init`/`git add`.
  'scripts/__tests__/ui-glyph-coverage-gate.cli.test.ts',
  // #1780: runs the native cohort decide CLI as a real child process against
  // a throwaway git repository whose checkout ledger and origin/main ledger
  // disagree, because the property under test is WHICH ref the script reads
  // and its exit status when that ref is missing or malformed. Bounded,
  // single-shot children; the fixture is built with real `git init`/`commit`.
  'scripts/__tests__/nightly-cohort-decide.cli.test.ts',
  // Runs the qualified-Nightly decide script as a real child process in a
  // throwaway git repository, because the properties under test are that it
  // reads the ledger from origin/main, peels real ledger commit-backs with
  // git, and its exit status. Bounded, single-shot children.
  'scripts/__tests__/nightly-qualification-decide.cli.test.ts',
  // Runs the evidence-archive generator once as a real child process in a
  // throwaway repository layout to check the manifest note it writes.
  'scripts/__tests__/dogfood-evidence-retention.test.ts',
  // Bounded real CLI with local Actions HTTP responses; no corpus or provider effects.
  'scripts/__tests__/release-pipeline.test.ts',
  // station#928: the placement-vocabulary ratchet enumerates its scan scope
  // through one single-shot `git ls-files` for the same reason as
  // gate-scope.test.ts above — the scope must be what git tracks, not a
  // fixture. Fix-forward: landed via #1478 without this classification; the
  // verification-policy gate caught it on the pull request.
  'src-ui/src/__tests__/placement-vocabulary.test.ts',
  // #2476: the session-directory check trusts only what `git worktree list`
  // reports for the project checkout, so its test builds a real repository
  // with a real registered worktree — a fixture would pin whatever the parser
  // assumed rather than what git prints.
  'src-server/services/projects/__tests__/session-workspace-directory.test.ts',
  // #3412: the same check through the runtime composition (a real
  // orchestration service and Codex adapter) needs the same real repository
  // and registered worktree.
  'src-server/routes/projects/__tests__/workspace-pane-previews.session-composition.test.ts',
  // #2144 slice 5: the `settingsRow` literal reverse guard enumerates its
  // scan scope through one single-shot `git ls-files`, same shape and same
  // reason as the placement ratchet above — a glob pathspec silently drops
  // root-level files and a shrinking scope still reads clean.
  'src-ui/src/__tests__/settings-row-literal-coverage.test.ts',
  // #2513: the Live Activity widget's images are build input under a
  // repo-wide `*.png` ignore, so the guard asks git (one single-shot
  // `git ls-files --error-unmatch`) whether each referenced image is
  // tracked; a filesystem check passes in any working tree that has them.
  'scripts/__tests__/ios-agent-activity-assets.test.ts',
  // #2513: runs the ensure script once as a child process to prove a
  // refusal is a non-zero exit that leaves the spec untouched.
  'scripts/__tests__/ensure-ios-agent-activity-extension.test.ts',
  // #2590: runs the exported-entitlements check once as a child process to
  // prove the Notification Service Extension's refusal is a non-zero exit.
  'scripts/__tests__/ios-exported-entitlements.test.ts',
  // station#3549: drives a single `git grep -l` through `execFileSync` to
  // discover every file that calls `adapter.startSession(` — the same "real
  // git, not a fixture" shape as gate-scope.test.ts above. Fix-forward: this
  // file landed via #3609 without a resource classification, which the
  // manifest gate itself requires for any direct child_process importer.
  'src-server/services/orchestration/__tests__/engine-start-seam.test.ts',
  // One bounded Node child verifies the worker wakes after a real timer deadline
  // with no unrelated handles in the event loop.
  'src-server/services/projects/__tests__/project-worktree-sizes.test.ts',
  // #3163: one bounded `mkfifo` child proves a profile swapped for a FIFO is
  // refused without blocking, like the plugin-build FIFO sibling above.
  'src-server/providers/__tests__/claude-subagent-transcript.test.ts',
  // #2707: builds the SDK barrel import graph from the real repository through
  // `git ls-files` and `git grep -l` (via scripts/lib/sdk-barrel-selection.mjs)
  // — the same enumeration the changed lane uses, so the oracle is what git
  // reports, not a fixture. Three bounded single-shot children, once per file.
  'scripts/__tests__/sdk-barrel-selection.repo.test.ts',
  // station#3615: deliberately mock-free — points the REAL claude/codex CLIs
  // at an empty config home to prove the signed-out exit-1 mapping, because
  // the mocked suite is exactly what let that conflation ship. Bounded
  // single-shot children per case. Fix-forward: landed via #3617 without the
  // resource classification the manifest gate requires for any direct
  // child_process importer.
  'src-server/services/connections/__tests__/credential-enrolment.integration.test.ts',
  // #2036: runs a synthetic launcher and a TERM-resistant child in a private profile.
  'src-server/services/connections/__tests__/device-code-login.process.test.ts',
  // Starts each of Station's own sign-ins as one short-lived Node child.
  'src-server/services/connections/__tests__/sign-in-program.process.test.ts',
  // Runs GitHub's sign-in with a pretend tool as one short-lived Node child.
  'src-server/services/projects/__tests__/github-sign-in.process.test.ts',
  // Runs a short-lived Node stand-in for each Tailscale invocation.
  'src-server/services/connections/__tests__/tailscale-login.process.test.ts',
  // #2787: drives the bounded-capture helper against real single-shot
  // children, one of which writes 64 MiB to prove the rejection path. It
  // imports no child_process itself; the helper under test does.
  'scripts/__tests__/bounded-capture.test.ts',
  // A child ignores SIGTERM to prove the test command deadlines.
  'scripts/__tests__/test-process.test.ts',
  // station#2822: shells out to the packaging dry-run and the publish
  // boundary script, so it spawns children like its install-script sibling.
  'scripts/__tests__/ecosystem-manifest.test.ts',
  // Asks Node for its version, in the place of an engine, and Git once for the
  // list of files.
  'scripts/__tests__/no-installed-engines.test.ts',
  // #2675: runs the manifest signer CLI (sign, verify, assemble) as bounded
  // single-shot children for each golden vector.
  'scripts/__tests__/release-manifest-vectors.test.ts',
  // #187: runs install.sh's accepted-release functions (cut from the shipped
  // script) as bounded single-shot `sh -c` children, two per parity case.
  'scripts/__tests__/accepted-release-parity.test.ts',
  // #2675 slice E: drives the manifest signer and the Nightly publication
  // helper CLIs as bounded single-shot children (dry-run sign and verify).
  'scripts/__tests__/portable-nightly-publish-workflow.test.ts',
  // #3593: runs the nightly-desktop retention step's own bash as bounded
  // children against a recording `gh` stand-in.
  'scripts/__tests__/nightly-desktop-asset-retention-workflow.test.ts',
  // #2959: runs the release publication and signer CLIs, the release and
  // publish workflows' own bash steps, and install.sh as bounded children.
  'scripts/__tests__/portable-release-publish-workflow.test.ts',
  // station#4389: runs the root shell launcher against isolated PATH stubs to
  // prove lifecycle delegation and launch sequencing at the process boundary.
  'scripts/__tests__/dependency-lifecycle.test.ts',
  // Real child verifies pnpm audit alias dispatch and terminal failures.
  'scripts/__tests__/pnpm-advisory-command.test.ts',
  // Probes a pinned package-manager executable before selecting an install command.
  'scripts/__tests__/pnpm-lifecycle.test.ts',
  // Real child process proves the fixed installer guard excludes a second owner.
  'scripts/__tests__/dependency-install-retirement.test.ts',
  // Imports the budget gate in a child process to prove the import stays
  // inert (the delta report imports it for its measurement).
  'scripts/__tests__/ui-bundle-budget.test.ts',
  // #1703: runs the bundle delta report as a real child against an
  // unresolvable base to prove its could-not-measure path still exits zero.
  'scripts/__tests__/ui-bundle-delta-report.test.ts',
  // #1153: spawns the starved-PR reporter without GITHUB_REPOSITORY to prove
  // its refusal path exits non-zero and names the remedy.
  'scripts/__tests__/starved-pr-report.test.ts',
  // #1120: spawns the backlog gate without GITHUB_REPOSITORY to prove its
  // refusal path exits non-zero and names the remedy.
  'scripts/__tests__/backlog-priority-policy.test.ts',
  // Desktop host installer extracts a real archive and runs its version command.
  'scripts/__tests__/desktop-host-installer.test.ts',
  'scripts/__tests__/install-script.test.ts',
  // Short installer runs that end once their working folder is chosen.
  'scripts/__tests__/install-private-folder.test.ts',
  // #2675 D: runs the real fixed service launcher as a process, with real
  // versioned child processes, against throwaway install roots and homes.
  'scripts/__tests__/service-launcher.test.ts',
  // Runs the installed entry that picks a launcher, one short child per start.
  // Its limits count timer ticks the child saw, so a busy host stretches them.
  'scripts/__tests__/service-launcher-select.test.ts',
  // Runs the real process supervisor and server on throwaway homes, ephemeral
  // ports, to prove which process may open a home whose update is trialled.
  'scripts/__tests__/service-update-admission.test.ts',
  // Settles a failed update against the real launcher, as service-launcher.test.
  'scripts/__tests__/service-update-recovery.test.ts',
  // Stops applying a choice at every change to the disk, one short child each,
  // and starts the real launcher on what is left; no wall-clock assertion.
  'scripts/__tests__/service-update-interruptions.test.ts',
  // #2675 D: installs two fixture archives with the real install.sh and runs
  // the real launcher, whose child stages with install.sh again.
  'scripts/__tests__/service-launcher-e2e.test.ts',
  // #2675 W1: runs install.ps1's embedded installer core as a bounded
  // single-shot node child per case, whose own `--version` self-check spawns
  // the fixture archive's runtime once.
  'scripts/__tests__/install-ps1.test.ts',
  // #2675 W2: the same core's full install and uninstall, one bounded node
  // child per run, whose fixture CLI (stop/start) is a short node child too.
  'scripts/__tests__/install-ps1-full.test.ts',
  'scripts/__tests__/installer-tool-output-parsing.test.ts',
  'scripts/__tests__/local-verification.test.ts',
  'scripts/__tests__/native-release-config.test.ts',
  // CLI round-trip: drives the updater-manifest script as a real child
  // process to prove its output matches the direct function call.
  'scripts/__tests__/tauri-updater-manifest.test.ts',
  // Generates and signs temporary Java archives through keytool/jar/jarsigner
  // to prove strict Android App Bundle signature outcomes, including the
  // combined chain-validation plus unsigned-entry exit bitmask.
  'scripts/__tests__/verify-android-aab-signature.test.ts',
  // Executes the Android nightly shell installer against a hermetic adb/build
  // fixture so launch-readiness retries are proven by its real exit status.
  'scripts/__tests__/nightly-android-install.test.ts',
  'scripts/__tests__/ios-store-signing-config.test.ts',
  // Runs the TestFlight workflow's Live Activity resolve step through bash
  // (which calls node) for each channel, so the enabled mapping is proven by
  // executing the step rather than by matching its text.
  'scripts/__tests__/testflight-live-activity-workflow.test.ts',
  // Runs the macOS Nightly build-only installer through a hermetic fixture
  // home and fake toolchain to prove owned staging/lock cleanup on failure.
  'ops/nightly/macos-build-only-cleanup.test.mjs',
  'ops/nightly/macos-build-only-artifact.test.mjs',
  'ops/nightly/macos-embedded-signing.test.mjs',
  // Runs the signing-identity CLI as a child process so the installer's
  // designated-requirement transition refusal is proven by its exit status.
  'ops/nightly/macos-signing-identity.test.mjs',
  // Uses a real short-lived child that ignores SIGTERM so the notarization
  // runner proves its owned timeout escalation without relying on a mock.
  'ops/release/macos-notarized-artifacts.test.mjs',
  'ops/release/macos-signing-readiness.test.mjs',
  // Uses real local Git repositories to prove two owned Nightly source
  // advances never reset, switch, or clean the provenance checkout.
  'ops/nightly/owned-source-checkout.test.mjs',
  // These tests start real children through the owned-process helper rather
  // than importing node:child_process directly.
  'scripts/__tests__/owned-process.test.ts',
  'scripts/__tests__/windows-owned-protocol.test.ts',
  // #2269: drives the REAL muse adapter (production spawnOwnedChild +
  // production terminateProcessTree, no injected terminate) against tiny
  // Node fixtures emitting valid Muse JSONL with short injected idle/total
  // bounds — no model, no billing, no 30-minute waits. Wall-clock values
  // are observed bounds only: cases wait for stream facts (terminal events,
  // pid files, process death) with generous caps, never exact firing times.
  // Each case owns one child plus one grandchild at most, all under
  // Station-owned tempdirs with the registry pointed at a disposable dir.
  'src-server/providers/__tests__/muse-adapter.real-child.process.test.ts',
  // Spawns one short python3 child per probe to read POSIX locks on an
  // OpenCode fixture's -shm with F_GETLK; the probe must run in another
  // process. No wall-clock bound; skipped where python3 or fcntl is absent.
  'src-server/providers/sessions/__tests__/opencode-session-source.locks.test.ts',
  // Forks the real Windows owned launcher with an IPC channel and a fake guard
  // (node itself, exiting on a bad module path) to prove the production
  // `onState` wiring delivers settlement-state messages to the coordinator.
  // Bounded, single-shot, and disposed with SIGTERM.
  'scripts/__tests__/windows-owned-launcher.test.ts',
  // Executes the Node UTC conversion used by the reusable fleet workflow;
  // retain the process boundary so a host-local offset cannot be mistaken for
  // the canonical portable-release timestamp contract.
  'scripts/__tests__/native-release-promotion.test.ts',
  'scripts/__tests__/package-portable-release.test.ts',
  // station#1686: runs the shadow-record reader as a real child process so
  // its REFUSAL path (`--gate` on a home that has never observed anything)
  // is proven by an actual exit status rather than a returned number.
  'scripts/__tests__/project-resource-shadow-report.test.ts',
  // Executes the release compensation shell transaction in isolated fixture
  // directories to verify its real exit codes and rollback behavior.
  'scripts/__tests__/publish-mobile-feed-transaction.test.ts',
  // Runs the Tauri context CLI's --help path as a child process to prove it
  // prints only usage and exits 0, with no host report.
  'scripts/__tests__/tauri-context.test.ts',
  // Runs short-lived bash fixtures through the owned-process fixture runner
  // to prove its launch, truncation, deadline and descendant-reaping refusals.
  'scripts/__tests__/bounded-fixture-process.test.ts',
  // station#2299: runs the repo-guardrail proof itself as a real child
  // process against a mutated copy, because the defect was that the proof
  // died before producing any verdict — only a real exit status can prove it
  // now reaches one. No wall-clock assertions; each case is a bounded
  // single-shot spawn.
  'scripts/__tests__/proof-repo-guardrails-fail-closed.test.ts',
  'scripts/__tests__/release-workflow.test.ts',
  'scripts/__tests__/release-advisory-gate.test.ts',
  'scripts/__tests__/release-advisory-window.test.ts',
  // Bounded Git calls on isolated candidate, policy and database fixtures.
  'scripts/__tests__/native-advisory-gate.test.ts',
  // #2783: runs release-artifacts.mjs assemble and validate as real child
  // processes with release.yml's arguments. Single-shot spawns, no wall-clock
  // assertion.
  'scripts/__tests__/release-artifacts.test.ts',
  // #3591: runs release.yml's desktop-windows signing-mode and receipt
  // staging bash steps as real child processes. Single-shot spawns, no
  // wall-clock assertion.
  'scripts/__tests__/windows-release-signing.test.ts',
  // #3591: on Windows, runs release.yml's Authenticode observation step under
  // real pwsh against MSI/PE fixtures it signs at test time (skipped off
  // Windows). Single-shot spawns, no wall-clock assertion.
  'scripts/__tests__/windows-release-authenticode.process.test.ts',
  // #2977: runs release.yml's assemble-draft admission step as a real bash
  // child against a download-artifact-shaped fixture root.
  'scripts/__tests__/release-admit-producer-assets.test.ts',
  // #4929: runs release.yml's portable, container-descriptor, host-manifest,
  // admission and inventory step text as real bash children, plus the SBOM
  // context and generation CLIs, for a release-candidate producer set.
  // Single-shot spawns under owned temp dirs, no wall-clock assertion.
  'scripts/__tests__/release-candidate-staging.test.ts',
  // Generates throwaway updater keys and signs small archives through the pinned
  // Tauri CLI as real children. Single-shot spawns, no wall-clock assertion.
  'scripts/__tests__/sign-desktop-updates.test.ts',
  // Release lifecycle commands own bounded CLI/Git children and private fixture receipts.
  'scripts/__tests__/release-promotion.test.ts',
  'scripts/__tests__/promote-store-release.test.ts',
  'scripts/__tests__/release-cut.test.ts',
  'scripts/__tests__/nightly-release-base.test.ts',
  // #4929: runs the shared release-tag parser's CLI, which the portable
  // packager calls from bash, as a real child to prove its exit statuses.
  'scripts/__tests__/release-tag.test.ts',
  // #1776: runs the pinned tauri-cli `icon` fan-out twice as a real child
  // process to prove the committed iOS channel sets are byte-reproducible.
  // #1797 adds two more runs for the desktop `.icns`, whose writer was the
  // one output that disagreed with itself between runs.
  'scripts/__tests__/generate-app-icons.test.ts',
  // #1776: on macOS, runs xcrun pngcrush + sips to prove the shipped-icon
  // pixel comparison catches a wrong channel through Apple's CgBI re-encode.
  'scripts/__tests__/ios-channel-icons.test.ts',
  // Runs the pinned Cargo producer against the patched native workspace and
  // owns its deterministic output file; never make release:static host-bound.
  'scripts/__tests__/release-cargo-producer.test.ts',
  // station#1555: runs five repo guardrails as real child processes against
  // known-bad fixture trees, so their exit codes and FAIL: output are proven
  // rather than assumed. Builds a throwaway git repo per case for the same
  // reason content-integrity-gate.test.ts does — every one of those guardrails
  // scopes itself with `git ls-files` or `git grep`.
  'scripts/__tests__/guardrail-known-bad-fixtures.test.ts',
  // The same argument for the rest of them: every gate `verify:static:raw`
  // composes that no test had ever executed now runs here as a real child
  // process — against a known-bad fixture tree where one is affordable, and
  // against this repository where it is not. Bounded single-shot spawns, no
  // wall-clock assertions.
  'scripts/__tests__/guardrail-process-boundary.test.ts',
  // station#1398 security review, M-5: the content-integrity gate's own test
  // builds throwaway git repos and drives `git grep` through `execFileSync`,
  // because the scan is `git grep` over TRACKED files and a fixture written
  // to a loose directory would prove nothing about what runs in CI.
  'scripts/__tests__/content-integrity-gate.test.ts',
  // The excluded-names gate is `git grep` over TRACKED files too, so its test
  // commits fixtures into throwaway repos and runs the gate as a child
  // process to assert the real exit status. Single-shot spawns, no
  // wall-clock assertions.
  'scripts/__tests__/excluded-names-gate.test.ts',
  // #2176: its real-tree half, split out for the repo-scans job; same
  // `git ls-files`/child-process shape as the file above.
  'scripts/__tests__/content-integrity-gate.scan.test.ts',
  // station#1792: drives the newly fixed ci:fast static entry against real
  // tracked NUL/clean fixture repositories. The child is single-shot and has
  // no wall-clock assertion, but still belongs in the bounded spawn pool.
  'scripts/__tests__/run-ci-fast.test.ts',
  // Drives the real Conduit conformance generator through the fast lane
  // against a fixture root; one single-shot child per case.
  'scripts/__tests__/ci-fast-conformance.test.ts',
  // Runs the installed analyzer against committed Git fixtures to prove
  // new-versus-inherited attribution and resistance to candidate rebaselining.
  'scripts/__tests__/code-health-gate.test.ts',
  'scripts/__tests__/run-e2e-suite-ports.test.ts',
  // #2318/#2416: runs the E2E suite runner and the usability-feedback gate as
  // real child processes so "disabled before start" and the DISABLED exit
  // contract are proven against their actual exit statuses. Single-shot,
  // no Station boot, no wall-clock assertion.
  'scripts/__tests__/account-requirement.test.ts',
  // #3851: runs the native platform boundary gate as a child process
  // against temp desktop roots holding each capability bypass shape, and
  // asserts its exit status. Single-shot, no Station boot.
  'scripts/__tests__/native-platform-boundary.process.test.ts',
  'scripts/__tests__/desktop-runtime-pruning.test.ts',
  'scripts/__tests__/server-build-portability.test.ts',
  // #2648: the lease resolves its own exact process identity, which shells
  // out to `ps`. Single-shot, no Station boot, no wall-clock assertion.
  'scripts/__tests__/desktop-runtime-port-lease.test.ts',
  'scripts/__tests__/station-agent-smoke.test.ts',
  'scripts/__tests__/engine-delivery-probes.test.ts',
  'scripts/__tests__/engine-delivery-routes.test.ts',
  // Starts the check's own script once, to see it refuse.
  'scripts/__tests__/engine-install-check.test.ts',
  // Matrix CLI refusals and sends use real routes, SQLite and a fake adapter.
  'src-server/routes/orchestration/__tests__/engine-matrix.integration.test.ts',
  // Drives the deploy-ledger commit-back's
  // bounded re-derive-and-retry against real local git repositories — the
  // two-writer convergence proof, the off-main ancestry refusal, retry
  // exhaustion, and the duplicate re-record refusal all assert real git
  // state, so the child processes are the claim.
  'scripts/__tests__/deploy-ledger-commit.test.ts',
  // Runs the Nightly's real ledger step scripts under bash against a local
  // fixture origin, then every ledger reader as a child process on the
  // resulting history: one commit per run is a claim about real git state.
  'scripts/__tests__/deploy-ledger-nightly-batch.test.ts',
  // Runs the native cohort's real runner-loss decision step and its real
  // incomplete-cohort receipt step under bash, because what they decide is
  // the second verifier attempt and the recorded finality. Bounded,
  // single-shot children against fixture files; no network.
  'scripts/__tests__/nightly-finalize-runner-loss.test.ts',
  'scripts/__tests__/nightly-retry.test.ts',
  // Proves the published-packages
  // JSON parse's success and refusal exit statuses as a real child process,
  // the same "gate as a real child" shape as the entry-point gates above.
  'scripts/__tests__/deploy-ledger-parse-published.test.ts',
  'scripts/__tests__/station-dogfood-health.test.ts',
  'scripts/__tests__/station-dogfood-launch-path.test.ts',
  'scripts/__tests__/station-dogfood-runtime-recovery.integration.test.ts',
  // Owns real detached candidates from immutable instance snapshots and
  // verifies signal-time reaping in a separate fixture worker.
  'scripts/__tests__/helpers/station-fixture-owner.abnormal-exit.test.ts',
  // station#3423/#3435: runs the test-import-existence gate as a real child
  // process (positive/negative controls, the entrypoint-guard space-in-path
  // regression, and the real-repository count check) — same "gate as a real
  // child process" shape as builder-delivery-viewer-import-gate.test.ts and
  // prepush-static-gates.test.ts above.
  'scripts/__tests__/test-import-existence-gate.test.ts',
  // #2176: its real-tree half, split out for the repo-scans job; same
  // `git ls-files`/child-process shape as the file above.
  'scripts/__tests__/test-import-existence-gate.scan.test.ts',
  // #2333: runs the test-path import gate as a real child process against
  // throwaway git repos (known-bad fixtures and false-positive controls) and
  // against this repository, same shape as the entry above.
  'scripts/__tests__/test-path-import-gate.test.ts',
  // Each runs its ratchet in a child Node where one TypeScript entry point
  // throws, to prove that the ratchet no longer reaches it.
  'scripts/__tests__/anchored-menu-ratchet.test.ts',
  'scripts/__tests__/state-primitives-ratchet.test.ts',
  // Runs the durability branch gate in a throwaway Git repository.
  'scripts/__tests__/durability-provider-branches.test.ts',
  'scripts/__tests__/trust-reconcile-manifest.test.ts',
  // station#3465 review (second pass): one assertion shells a real `git
  // ls-files` child process as an independent oracle for packages/connect's
  // tracked test-file count, rather than trusting a floor.
  'scripts/__tests__/vitest-resource-manifest.test.ts',
  'scripts/__tests__/verification-receipt.test.ts',
  // station#4109: the CLI end-to-end preflight test builds a throwaway `git
  // init` fixture worktree (git config, add, commit) and runs the public
  // verification CLI against it as a real child, mirroring
  // workspace-dependency-provenance.test.ts's fixture shape below.
  'scripts/__tests__/verification-environment-preflight.test.ts',
  // station#2923: artifact GC acquires a real process-identity-backed mutation
  // claim through its reporter helper, so it must not contend in ordinary.
  'scripts/__tests__/verification-reporter.test.ts',
  // Executes the Station three-state readiness boundary as a real child so
  // its JSON and 0/1/2 process contract cannot be mistaken for a unit mock.
  'scripts/__tests__/veritas-readiness-evidence.test.ts',
  'scripts/__tests__/veritas-repo-map.test.ts',
  'scripts/__tests__/verification-stress.test.ts',
  'scripts/__tests__/verify-desktop-clean-checkout.test.ts',
  // Vite's real page/worker fixture owns an esbuild service child.
  'scripts/__tests__/vite-import-retry.test.ts',
  'scripts/__tests__/vite-start-packs.test.ts',
  'scripts/__tests__/vite-ui-assets.test.ts',
  // Same real Vite build fixture shape, so the same esbuild service child.
  'scripts/__tests__/vite-third-party-licenses.test.ts',
  'scripts/__tests__/vite-loopback-default.test.ts',
  'scripts/__tests__/vitest-worktree-exclusion.test.ts',
  'scripts/__tests__/voice-realtime-live-smoke.test.ts',
  // Executes the Windows floor's PowerShell staging body against real fixture resources.
  'scripts/__tests__/windows-resource-staging.test.ts',
  // station#3205: builds throwaway `git init` repositories with real linked
  // worktrees and drives the hygiene tool — including its exit statuses, as a
  // real child process — against them. The tool only reads, and so does this
  // file; the fixtures are fresh temp directories removed in `afterEach`, and
  // nothing here addresses this checkout.
  'scripts/__tests__/worktree-hygiene-git.test.ts',
  // Runs workspace-resolution and command provenance checks through
  // execFileSync against real fixture package layouts.
  'scripts/__tests__/workspace-dependency-provenance.test.ts',
  // Filesystem watchers, runtime boot/shutdown, and a 2,050-row SQLite
  // migration are deterministic alone but exceeded their contracts together
  // under the four-worker Linux fleet corpus.
  'src-server/domain/__tests__/config-loader-app-watch.test.ts',
  'src-server/domain/__tests__/config-loader-app.test.ts',
  // Exercises the home-schema gate in a fresh process so module-level
  // initialization cannot mask a cold-start failure, and holds the real
  // home-schema lock in a child while the registry load waits (#5842).
  'src-server/domain/__tests__/agent-registry.test.ts',
  'src-server/providers/__tests__/codex-adapter.test.ts',
  // station#2802: drives real `git` through execFileSync against throwaway
  // fixture repositories to prove checkpoint capture never touches the
  // user's index/HEAD and stays invisible to branch/tag/log --all — the
  // same child-process shape as content-integrity-gate.test.ts.
  'src-server/services/checkpoints/__tests__/checkpoint-ref-store.test.ts',
  // kontourai/station#1419: drives the real legacy Git update route against
  // throwaway fixture repositories through execFileSync, alongside removal,
  // grant revocation and consent-listener approval over one Station home.
  'src-server/routes/plugins/__tests__/plugin-command-effect-lifecycle.test.ts',
  // #6085: drives the real legacy Git update route against a throwaway
  // fixture repository through execFileSync to check the engine an update
  // gives an Agent it adds.
  'src-server/routes/plugins/__tests__/plugin-agent-engine-registry-update.routes.test.ts',
  // station#2923: builds and restores real Git fixture repositories through
  // the transitive execGit process helper, not a direct test-file import.
  'src-server/services/checkpoints/__tests__/checkpoint-restore.test.ts',
  'src-server/services/checkpoints/__tests__/checkpoint-read.test.ts',
  'src-server/services/checkpoints/__tests__/checkpoint-retention.test.ts',
  // #2410: drives the real capture through the EventBus against a fixture
  // repository whose own config plants a clean filter (execFileSync git).
  'src-server/services/checkpoints/__tests__/turn-checkpoint-capture.test.ts',
  'packages/cli/src/__tests__/checkpoints-command.test.ts',
  // #3386: builds real Git repositories and worktrees through execFileSync to
  // prove attached-session attribution by repository.
  'src-server/services/orchestration/__tests__/attached-session-repository-attribution.test.ts',
  // #3386: continues attached sessions from real Git worktrees (execFileSync
  // git) through the real OrchestrationService.
  'src-server/services/orchestration/__tests__/attached-session-continuation.test.ts',
  // #3429: continues adopted children from real Git worktrees (execFileSync
  // git) through the real orchestration and conversation routes.
  'src-server/routes/orchestration/__tests__/adopted-continuation-dock.routes.test.ts',
  // These ACP integration tests do not import child_process directly, but
  // exercise shared discovery/process startup and exceeded their 5s contract
  // under the four-worker ordinary corpus. Keep their feedback deterministic.
  'src-server/providers/__tests__/acp-adapter.test.ts',
  'src-server/providers/__tests__/station-control-mcp-passthrough.integration.test.ts',
  // #2932: the real Agent SDK launches a small Node script standing in for
  // the Claude CLI, through its own spawn and through Station's. The spawn
  // is the SDK's and the adapter's, not a direct test-file import. Each run
  // is single-shot and exits by itself; nothing asserts a wall-clock bound.
  'src-server/providers/__tests__/claude-code-spawn.sdk.test.ts',
  'src-server/providers/auth/__tests__/cli-auth-login-path.test.ts',
  'src-server/routes/plugins/__tests__/plugins.routes.test.ts',
  // One private Node child with exposed GC proves strong lease custody. No
  // shared state or latency assertion; collection is explicitly requested.
  'src-server/services/plugins/__tests__/plugin-composition-custody-gc.test.ts',
  'src-server/domain/__tests__/app-config-observation.process.test.ts',
  // station#2928: retains the durable ConfigLoader/registry adoption seam;
  // production's default CLI detection reaches child_process transitively.
  'src-server/runtime/bootstrap/__tests__/native-engine-adoption.test.ts',
  // #2663: real lookup against a temp HOME — may spawn a fake `$SHELL -ic`,
  // and launches a fake `muse` through the production MuseAdapter spawn.
  'src-server/runtime/bootstrap/__tests__/native-engine-adoption.path-resolution.process.test.ts',
  // station#3218: builds the store-integrity probe exactly as
  // `esbuild.config.mjs` does and runs that bundle as a REAL child against
  // real corrupt bytes, so its 0/1/2/3 exit contract is proven by an actual
  // exit status rather than a returned number. Each spawn is bounded and
  // single-shot, and nothing here asserts a wall-clock bound.
  'src-server/tools/__tests__/store-integrity-probe.test.ts',
  'src-server/services/evidence/__tests__/veritas-readiness-service.test.ts',
  'src-server/services/__tests__/flow-agents-work-item-provider.process-tree.test.ts',
  // #776: drives the vended bash tool's real persistent shell into a stdin
  // EPIPE (exit mid-write, and exit before 'close'). Single-shot shells, a
  // 2s backgrounded sleep at most; nothing asserts a wall-clock bound.
  'src-server/runtime/tools/__tests__/vended-tool-compat.stdin.process.test.ts',
  // station#2238: starts real Station children against one SQLite claims
  // store to prove construction preserves live ownership.
  'src-server/routes/chat/__tests__/chat-turn-dedup.test.ts',
  // Owns SQLite compaction and a SIGKILL-injected retention transaction in child processes.
  'src-server/services/orchestration/__tests__/conversation-retention.test.ts',
  // #3581: runs the real `/chat` stream as an owner process over SQLite,
  // SIGKILLs it before or after its agent call, and retries the same client
  // turn from a reopened store. Single-shot children; no wall-clock bound.
  'src-server/routes/chat/__tests__/chat-turn-dedup-crash.process.test.ts',
  // #3559: runs a real OrchestrationService owner process over SQLite,
  // SIGKILLs it before or after its engine call, and retries the same client
  // turn from a restarted store. Single-shot children; no wall-clock bound.
  'src-server/services/orchestration/__tests__/turn-dedup-crash.process.test.ts',
  // The child process is owned by the hermetic helper rather than imported by
  // the test file; its broken-pipe proof also writes a 4 MiB stdin payload.
  'src-server/services/__tests__/helpers/hermetic-openssh.test.ts',
  'src-server/services/infra/__tests__/process-utils.test.ts',
  // station#1863: spawns REAL detached engine processes, SIGKILLs the owner,
  // and asserts the startup sweep reaps the orphaned group. Same process-tree
  // shape as process-utils.test.ts; must not run under the ordinary pool.
  'src-server/services/infra/__tests__/owned-process-reaping.test.ts',
  // #561: spawns the real Codex app-server path against a stub executable
  // that starts a grandchild in its group, then sweeps and terminates it.
  // Same process-tree shape as owned-process-reaping.test.ts.
  'src-server/providers/__tests__/codex-app-server-owned-process.test.ts',
  // #3800: starts the real `codex app-server` (one a setting names) with a
  // fresh CODEX_HOME to read the sandbox it reports over a planted workspace
  // config, and runs short `codex sandbox` probes of Station's permission
  // profile on macOS; skips loudly without the setting.
  'src-server/providers/__tests__/codex-project-config.process.test.ts',
  // #3800: builds small real Git repositories (init, add, commit) in temp
  // directories to check which nested `.codex` a non-host start refuses.
  'src-server/providers/__tests__/codex-project-config-provenance.test.ts',
  // #561: runs a real Flow shell command (a stub script that leaves a
  // grandchild in its group) to prove the spawn is registered and released
  // only once the whole group exits. Same shape as the Codex test above.
  'src-server/services/flow/__tests__/flow-run-service.owned-process.test.ts',
  // #3873: on Windows, kills a real owner fixture and sweeps its orphaned
  // engine and grandchild through the per-user registry; elsewhere only the
  // policy units run. It runs in the required Windows PR job.
  'src-server/services/infra/__tests__/owned-process-windows.test.ts',
  // #561: wraps the birth-probe primitives pass-through and registers two
  // real detached sleepers to count probes of this process.
  'src-server/services/infra/__tests__/owned-process-owner-birth.test.ts',
  // station#1895: spawns a real node child process (through `tsx`) to prove
  // the durable log sink survives an actual uncaught exception, the same
  // resource shape as `agent-registry.test.ts`'s schema-gate child probe.
  'src-server/services/infra/__tests__/server-log-store.crash.test.ts',
  'src-server/services/infra/__tests__/receipt-bus.production-usage.test.ts',
  // station#2253: crashes and contends a real Node process while it owns the
  // knowledge-root journal/lock, proving prepared multi-file recovery and
  // cross-process serialization without sharing an in-memory test double.
  'src-server/knowledge-store/adapters/__tests__/file-transactions.test.ts',
  // Real Node writers (the pre-move KnowledgeFileTransactions document writer
  // and the current ProjectFileTransactions owner) crash or hold a namespace
  // lock, proving journal recovery and cross-build exclusion on legacy docs.
  'src-server/services/knowledge/__tests__/knowledge-document-transactions.process.test.ts',
  // The observer's FIFO proof swaps a real pipe exactly at native open and
  // kills only its own child after proving the old flags remain blocked.
  'src-server/knowledge-store/__tests__/knowledge-record-observation.process.test.ts',
  // SchedulerLedger starts a real Node owner, proves an independent SQLite
  // connection cannot claim its occurrence, then SIGKILLs it for exact
  // liveness reconciliation. Keep that process lifecycle out of ordinary.
  'src-server/services/scheduling/__tests__/scheduler-ledger.test.ts',
  // BuiltinScheduler holds a real SQLite writer child across bounded
  // not-invoked recovery and shutdown; it must not contend with ordinary
  // Vitest workers or hide a leaked child behind a timing failure.
  'src-server/services/__tests__/scheduler.test.ts',
  'src-server/services/acp/__tests__/acp-process-spawn-failure.test.ts',
  // #3290: spawns an OpenCode-shaped ACP engine through the real
  // ACPProcess, so the launch environment is the one actually delivered.
  'src-server/providers/__tests__/acp-approval-mode.process.test.ts',
  // Installs a fake Kiro agent service with the real installer and launches
  // it through the real ACPProcess, managed and as a custom command.
  'src-server/services/engine-host-auth/__tests__/engine-host-auth-launch.process.test.ts',
  // Runs a managed runtime's `--version` (Node, and a slow shell stand-in
  // killed by an abort) through the ACP adapter's readiness.
  'src-server/providers/__tests__/acp-managed-runtime-readiness.test.ts',
  // Two real processes race one expiring credential through the vault's
  // cross-process refresh lock against a local stub issuer.
  'src-server/services/engine-host-auth/__tests__/engine-host-auth-refresh-lock.process.test.ts',
  // Extracts fixture archives with the host's own tar and runs the installed
  // runtime, so the extraction and launch are the real ones.
  'src-server/services/engines/__tests__/managed-install.test.ts',
  // Launches the fake ACP agent through the real ACPProcess so the agent
  // records the client capabilities `initialize` actually announced.
  'src-server/services/acp/__tests__/acp-client-announcements.process.test.ts',
  // Launches the profile-driven fake engine through the real ACPProcess,
  // adapter and probe; the process boundary is the qualification claim.
  'src-server/providers/__tests__/acp-engine-qualification.process.test.ts',
  // Kiro parity: the fake ACP agent, driven by recorded kiro-cli profiles,
  // through the real adapter and ACPProcess; it records what Station
  // announced and answered.
  'src-server/providers/__tests__/acp-kiro-announce.process.test.ts',
  'src-server/providers/__tests__/acp-kiro-parity.process.test.ts',
  // The fake ACP agent, driven by the recorded Antigravity profile, through
  // the real adapter and ACPProcess: what session and prompt answers carry.
  'src-server/providers/__tests__/acp-session-answers.process.test.ts',
  // #3924: runs the real OpenCode 1.x a setting names, with fresh
  // XDG directories against a planted project plugin; skips loudly where no
  // setting names one.
  'src-server/providers/__tests__/opencode-project-config.process.test.ts',
  // #3957: runs the real OpenCode 1.x a setting names against a local mock
  // model; skips loudly without it.
  'src-server/providers/__tests__/opencode-client-write.process.test.ts',
  // Runs a real OpenCode 2.x `opencode serve` (STATION_TEST_OPENCODE_2_BINARY)
  // through the real server pool against a local mock model; skips loudly
  // without it.
  'src-server/providers/__tests__/opencode-native.process.test.ts',
  // One case stops a real detached node child (the `opencode serve --stdio`
  // stand-in) by process group, so the process boundary is the claim.
  'src-server/providers/__tests__/opencode-serve-pool.test.ts',
  // Runs npm and the real lockfile gate against an isolated two-workspace
  // fixture. The children are network-free and short-lived, but the actual
  // process boundary is the claim, so it belongs in the bounded spawn pool.
  'scripts/__tests__/version-packages-lock.test.ts',
  // Executes the credential guard's real Bash bytes before a fixture action.
  'scripts/__tests__/version-pr-operation.test.ts',
  // Runs real git and the installed `changeset version` in temporary
  // repositories, plus the workflow's own Bash bytes.
  'scripts/__tests__/version-pr-current.test.ts',
  // The room runtime intentionally hard-exits a child after durable history
  // commit and before recovery settlement, then reopens the same SQLite file.
  // That crash/reopen lifecycle must not overlap ordinary workers.
  'src-server/services/orchestration/__tests__/project-task-room-runtime.test.ts',
  // station#3215/#3217: builds a hot-WAL store in a child that exits without
  // close(), then proves the integrity-throw path does not reap the WAL. The
  // dead-writer precondition is why it cannot run in an ordinary worker.
  'src-server/services/orchestration/__tests__/event-store-wal-preservation.process.test.ts',
  // station#3661: two real Node peers first-open one rollback-journal SQLite
  // file and race the `journal_mode = WAL` conversion, one holding the write
  // lock while the other retries. The cross-process exclusive-lock refusal is
  // the whole claim, so it cannot run beside ordinary workers.
  'src-server/utils/__tests__/sqlite-wal.process.test.ts',
  // Shells out to `git grep` for the projection source guard.
  'src-server/services/agents/__tests__/agent-binding-projection.test.ts',
  // #2363: plants repo-local git config and runs plain git beside Station's
  // hardened runner against real temp repositories.
  'src-server/utils/__tests__/git-exec.hardening.test.ts',
  // #4003: runs the GitHub work-item observer against a fake `gh`
  // executable, through the real process-group runner.
  'src-server/services/work-item-providers/__tests__/github-work-item-observer.test.ts',
  // #4508: the Task follow-up poller reads through a fake `gh api graphql`
  // executable, through the real process-group runner.
  'src-server/services/work-item-providers/__tests__/task-follow-ups.test.ts',
  // #4508: the follow-up poller's runtime wiring reads through a fake `gh`
  // on PATH, through the real process-group runner.
  'src-server/runtime/routes/__tests__/runtime-route-support-task-follow-ups.test.ts',
  // #4003: get_task_brief's production route composition re-reads the
  // tracker through the real observer and a fake `gh` executable.
  'src-server/runtime/routes/__tests__/runtime-routes-station-control-task-brief.test.ts',
  // #2363: the coding git routes over real repositories, a real bare remote
  // and plain git as the control for every planted config.
  'src-server/routes/projects/__tests__/coding-git-security.routes.test.ts',
  // The File Preview's per-file Changes read over real repositories, with
  // plain git as the control for every planted `.git` and config it refuses.
  'src-server/routes/projects/__tests__/workspace-file-changes.routes.test.ts',
  // The coding git read routes over real repositories, with plain git as the
  // control for every planted `.git`.
  'src-server/routes/projects/__tests__/coding-git-read-confinement.routes.test.ts',
  // Bounded Node process owns the real coding route outside the UI compiler.
  'src-server/routes/projects/__tests__/coding-worktree-diff-process.test.ts',
  // Task binding mounts the real renderer over a public diff route and real Git fixture.
  'src-ui/src/__tests__/TaskWorkspaceView.test.tsx',
  'src-server/services/projects/__tests__/workspace-diff-service.test.ts',
  // Commits chosen files in real repositories and reads each commit with plain git.
  'src-server/services/projects/__tests__/commit-choice.test.ts',
  // Capture primitives exercise real Git repositories, including storage exclusion.
  'src-server/routes/__tests__/browser-agent-capture.test.ts',
  'src-server/routes/__tests__/device-agent-capture.test.ts',
  // Capture pinning uses real Git, including an index with >16 MiB of staged output.
  'src-server/services/projects/__tests__/workspace-commit-pin.test.ts',
  // Six independent tsx publishers race against one real home's five-blob cap.
  'src-server/services/projects/__tests__/task-capture-blob-store.test.ts',
  // Checkpoint capture and restore over real repositories, with a `.git`
  // swapped or a config rewritten at a chosen git call.
  'src-server/services/checkpoints/__tests__/checkpoint-own-repository.test.ts',
  // #2875: the git-commit preparation adapter over real repositories, with
  // planted repository config, and the delegation path reading a real
  // checkout that a test moves between checks.
  'src-server/services/execution-target/__tests__/execution-preparation.test.ts',
  'src-server/tools/__tests__/station-control-delegation-preparation.test.ts',
  // #4507: Task worktrees over real repositories: provisioning, finalization
  // (planted config, changes between checks and removal), recovery and the
  // keep/close-on-merge route, each spawning real git. Their waits are
  // liveness caps around git work, not deadlines under test.
  'src-server/routes/orchestration/__tests__/task-dispatch-worktree-isolation.routes.test.ts',
  'src-server/runtime/routes/__tests__/runtime-routes-declare-pull-request-engine.test.ts',
  'src-server/services/projects/__tests__/task-worktree-finalization.test.ts',
  'src-server/services/projects/__tests__/task-worktree-ownership.test.ts',
  'src-server/services/projects/__tests__/task-worktree-removal-race.test.ts',
  // #4771: settling a worktree Session's output over real repositories
  // (discard, kept, released, crash convergence, cleanup), each spawning
  // real git against a real orchestration SQLite store.
  'src-server/services/projects/__tests__/worktree-output-settlement.test.ts',
  // #4771: a real StationRuntime's Session-exit handler removing a real
  // worktree and recording it, spawning real git.
  'src-server/runtime/bootstrap/__tests__/station-runtime-worktree-exit-settlement.test.ts',
  // #5957: a real StationRuntime behind the real chat route, provisioning
  // and keeping real worktrees across a Stop and a restart, spawning real git.
  'src-server/runtime/bootstrap/__tests__/project-worktree-chat-route.test.ts',
  // #4771: the settlement route through the production runtime route
  // composition, discarding a real worktree with real git.
  'src-server/runtime/routes/__tests__/runtime-routes-worktree-settlement.test.ts',
  // Pull requests of a chat's separate copy through the production route
  // composition, over a real repository and worktree, spawning real git.
  'src-server/runtime/routes/__tests__/runtime-routes-pull-request-chat-copy.test.ts',
  // Reads which copy of a Project a folder is, from real git worktrees.
  'src-server/services/pull-requests/__tests__/pull-request-repository-context-resolver.test.ts',
  // station#3278: builds the real watchdog bundle and spawns it through
  // symlinked paths to prove the entrypoint guard fires; the esbuild step and
  // child spawns keep it out of ordinary workers.
  'src-server/tools/__tests__/self-update-watchdog-entrypoint.process.test.ts',
  // station#2928: drives deferred compensation through a real SQLite
  // EventStore, with deliberately controlled asynchronous settlement.
  'src-server/services/orchestration/__tests__/credential-recovery-module.test.ts',
  // station#1889: starts a real direct-invocation owner, proves live and
  // unavailable probes fail closed, then SIGKILLs it for possible-effect
  // reconciliation. It has the same SQLite/process lifecycle as recovery.
  'src-server/services/orchestration/__tests__/native-invocation-runs.test.ts',
  // station#1889: starts a real Nova-correlated voice owner, proves a live
  // completion is never stolen, then SIGKILLs it before possible-effect
  // reconciliation. Keep the SQLite child lifecycle out of ordinary workers.
  'src-server/services/orchestration/__tests__/voice-turn-runs.test.ts',
  // station#2863: a real synchronous CLI process owns an integration mutation
  // lock while the server proves its async writer remains event-loop responsive.
  'src-server/domain/__tests__/config-loader-storage.process.test.ts',
  // station#2250: real Node writers exercise both orderings of a nested record
  // mutation racing atomic Project deletion through the shared project fence.
  'src-server/domain/__tests__/project-file-transactions.process.test.ts',
  // station#2254: coordinates two independent Station processes against one
  // durable Kit lifecycle registry and its shared mutation lock.
  'src-server/services/kits/__tests__/kit-observability-registry.process.test.ts',
  // station#2251: launches two independent Station processes against one
  // agent spec to prove the shared identity lock prevents lost edits.
  'src-server/domain/__tests__/config-loader-agents.process.test.ts',
  // station#2562: starts a real Node owner, proves a live birth-fingerprinted
  // claim cannot be reconciled, then SIGKILLs it before reclaiming exactly
  // once. This has the same detached-process lifecycle as event-store.test.
  'src-server/services/orchestration/__tests__/recovery-ledger.test.ts',
  // station#1528: synchronizes four real EventStore processes at one append
  // boundary to prove global ordering and duplicate rejection across SQLite
  // connections. Keep child ownership out of the ordinary worker pool.
  'src-server/services/operational-events/__tests__/operational-event-outbox.test.ts',
  // Two real SQLite writers race against one Project/Task room; this owns
  // child process lifecycle and must not silently land in the ordinary pool.
  'src-server/services/orchestration/__tests__/project-task-room-history.test.ts',
  // station#1528: holds a real delivery owner alive, proves it cannot be
  // stolen, then SIGKILLs it before exact idempotent reclaim.
  'src-server/services/operational-events/__tests__/operational-event-delivery.test.ts',
  'src-server/services/projects/__tests__/task-graph-service.dispatch-claim.test.ts',
  // Task outputs prove the shared-home mutation fence with two real Station
  // processes; a same-process queue cannot establish that storage invariant.
  'src-server/services/projects/__tests__/task-output-module.cross-process.test.ts',
  // Answer-support storage uses the same-home mutation fence; exercise create
  // and CAS replay in independent Station processes.
  'src-server/services/evidence/__tests__/task-answer-support-module.cross-process.test.ts',
  // Persists 100 Task references to verify the hard ownership cap; keep the
  // synchronous filesystem loop out of the four-worker ordinary lane.
  'src-server/services/projects/__tests__/task-graph-service.test.ts',
  // Real Git checkout and bounded revision reads through the Factory run routes.
  'src-ui/src/views/project-settings/__tests__/ProjectOpenFactoryRunsSection.test.tsx',
  // #6584: builds disposable Git repositories and reads them through bounded
  // hardened git children (rev-parse, ls-tree, cat-file, diff-tree).
  'src-server/routes/projects/__tests__/open-factory-run-routes.test.ts',
  // sol review D5 finding 4: runs a REAL `ssh` with a `ProxyCommand=sleep 30`
  // and asserts the whole process GROUP is gone after the probe's timeout.
  // The claim is about how the OS delivers a signal to a descendant, so it
  // owns real child processes and must not run in the ordinary pool. Its
  // waits are `until`-loops on process-table state with generous budgets, not
  // wall-clock bounds chosen on a quiet host.
  'src-server/services/ssh/__tests__/openssh-reachability.process.test.ts',
  'src-server/services/orchestration/__tests__/planned-home-transfer-store.process.test.ts',
  'src-server/services/projects/__tests__/project-room-writer.process.test.ts',
  // Windows uses icacls to widen access on isolated controller and room fixtures.
  'src-server/runtime/bootstrap/__tests__/personal-home-authority-database.test.ts',
  'src-server/runtime/routes/__tests__/project-room-setup-storage.test.ts',
  // Real source process crash and paired loopback standby promotion.
  'src-server/runtime/routes/__tests__/project-room-continuity.process.test.ts',
  'src-server/services/ssh/__tests__/openssh-launch-bootstrap.test.ts',
  // A second process keeps replacing the identity record while this one reads.
  'src-server/services/ssh/__tests__/environment-record-replaced.process.test.ts',
  // #2675: runs the Windows identity probe (System32 PowerShell) against a
  // real child node.exe; it runs only on win32, in the Windows PR job.
  'packages/cli/src/__tests__/windows-process-identity.process.test.ts',
  // The same, for Station's permission program under foreign module paths.
  'packages/shared/src/__tests__/windows-powershell-modules.process.test.ts',
  // Real programs that leave another process holding git's output.
  'packages/shared/src/__tests__/git-held-output.process.test.ts',
  // On Windows, starts a short program through the npm launcher reader.
  'src-server/providers/auth/__tests__/windows-cli-invocation.process.test.ts',
  // Real git on temporary folders, and processes that are ended hard.
  'src-server/services/projects/track-changes/__tests__/track-changes.process.test.ts',
  'src-server/services/ssh/__tests__/openssh-worker-probe.test.ts',
  // Holds the system's own keep-awake request and kills its owner.
  'src-server/services/power/__tests__/awake-hold.process.test.ts',
  // Timing-sensitive responsive-UI suites: no child_process import, kept out
  // of the ordinary pool so a loaded host cannot turn their waits into flakes.
  'src-ui/src/contexts/__tests__/ApiBaseContext.test.tsx',
  'src-ui/src/contexts/__tests__/ApiBaseContext.no-duplicate-connection.test.tsx',
  // Builds a production Vite artifact in a disposable directory to prove the
  // development-only pseudo-locale module cannot ship, so it owns one bounded
  // child process and must not contend with ordinary UI tests.
  'src-ui/src/i18n/__tests__/LocaleContext.test.tsx',
  // #2937: builds a disposable git checkout (fetch and push remotes differ)
  // and resolves it through the real pull-request context resolver.
  'src-ui/src/__tests__/SessionPullRequestConflictChip.pushurl.test.tsx',
  // station#2928: executes vite.config.ts (including its git child probe)
  // and a real Vite middleware server against a per-suite temporary cache.
  'src-ui/src/__tests__/vite-sdk-client-alias.test.ts',
  // Production Vite/HTTP/encoded-stream Capture matrix owns one Chromium.
  'src-ui/src/__tests__/BrowserDeviceCapture.browser.test.tsx',
  // station#3513: launches a real Chromium —
  // launches a real Chromium via `@playwright/test` to measure real cascade-
  // resolved layout at phone viewports.
  'src-ui/src/components/notifications/__tests__/NotificationContainer.touch-target.test.tsx',
  // Owns Chromium to measure the chat dock's failed-session banner inset at a
  // phone viewport, in both stylesheet injection orders.
  'src-ui/src/components/chat-dock/__tests__/ChatDockFailureStack.geometry.test.tsx',
  // Runs real canvas/React startup handoffs with Chromium's controlled clock.
  'src-ui/src/__tests__/startup-presentation.browser.test.tsx',
  // Owns Chromium to render the approval pickers under a managed ceiling (#4518).
  'src-ui/src/__tests__/approval-ceiling-pickers.browser.test.tsx',
  'src-ui/src/__tests__/agent-model-picker.browser.test.tsx',
  // Owns Chromium: jsdom keeps focus on a button that becomes disabled.
  'src-ui/src/__tests__/action-control-focus.browser.test.tsx',
  // Owns Chromium to render the composer approval sheet under a managed ceiling (#4518).
  'src-ui/src/__tests__/composer-mode-sheet-managed.browser.test.tsx',
  // Mounted Coding tool navigation and sticky controls own a Chromium instance.
  'src-ui/src/__tests__/coding-mobile-tools.browser.test.tsx',
  // Owns Chromium for real Station history traversal, including the guard bounce.
  'src-ui/src/__tests__/station-history.browser.test.tsx',
  'src-ui/src/__tests__/FleetPlacement.browser.test.tsx',
  'src-ui/src/__tests__/project-task-connections.browser.test.tsx',
  'src-ui/src/__tests__/linked-history.browser.test.tsx',
  'src-ui/src/__tests__/chat-message-appearance.browser.test.tsx',
  // Mounted local restart notice recovery owns a Chromium instance.
  'src-ui/src/__tests__/local-restart-notice.browser.test.tsx',
  // Owns Chromium to render Project brief, memory, models and usage (#5062).
  'src-ui/src/__tests__/project-coordination-settings.browser.test.tsx',
  'src-ui/src/__tests__/TaskProjectLayouts.browser.test.tsx',
  'src-ui/src/__tests__/TaskOutputDialog.browser.test.tsx',
  // Owns Chromium and a local HTTP fixture for SW offline reload and real IndexedDB.
  'src-ui/src/__tests__/offline-reading.browser.test.ts',
  // Owns Chromium and a local HTTP fixture for strict-durability IndexedDB custody.
  'src-ui/src/__tests__/strict-indexeddb.browser.test.ts',
  // Owns Chromium to decode, resize and encode a real photo into a thumbnail.
  'src-ui/src/__tests__/attachment-thumbnails.browser.test.ts',
  // Owns Chromium (routed origins, no listener) to prove the visual
  // reply viewer's script execution: proxy parity with preview, the srcdoc
  // fallback's inherited-refusal under an app-shell CSP, and the staged
  // scheme's escape from that inheritance.
  'src-ui/src/__tests__/html-reply-viewer-scripts.browser.test.tsx',
  // station#4474: same shape again — launches a real Chromium via
  // `@playwright/test` to measure real cascade-resolved layout (sibling
  // toolbar control x-offsets across connection states).
  'src-ui/src/__tests__/HeaderActions.connection-reflow.test.tsx',
  'src-ui/src/__tests__/chatFeedback.geometry.test.tsx',
  // #2260: owns Chromium for actual mobile close-target geometry and hit testing.
  'src-ui/src/__tests__/ProjectSidebarHeader.mobileCloseGeometry.test.tsx',
  // archive#3331: owns Chromium touch emulation for the sidebar reorder
  // handle's coarse-pointer visibility, size and hit testing.
  'src-ui/src/__tests__/ProjectSidebarReorder.coarseGeometry.test.tsx',
  // #2062: owns Chromium touch emulation for the Boards row menu trigger's
  // visibility, size, hit testing and clearance from the open menu.
  'src-ui/src/__tests__/ProjectSidebarBoards.coarseGeometry.test.tsx',
  // Owns Chromium to measure the legacy action-row wrap and touch-target
  // floor against the real index.css cascade at a phone viewport.
  'src-ui/src/__tests__/legacy-action-row.touch-target.test.ts',
  // #3043: owns Chromium to measure the shared inbox row's height before
  // and during hover, and its action targets at desktop and phone viewports.
  'src-ui/src/components/inbox-row/__tests__/InboxRow.geometry.test.tsx',
  // Owns Chromium to measure that the @ list of a room moves no message.
  'src-ui/src/components/room/__tests__/RoomMentionPicker.geometry.test.tsx',
  // Owns Chromium to measure an agent's and a project's glyph icon font size
  // against the real BrandIcon cascade at two icon sizes.
  'src-ui/src/components/icons/__tests__/BrandIcon.glyph.geometry.test.tsx',
  // Owns Chromium to measure where sidebar project names start when some
  // projects have icons and some do not.
  'src-ui/src/__tests__/ProjectSidebarRow.iconSlot.geometry.test.tsx',
  // #90 D9: owns Chromium to measure the float pill's cascade-resolved
  // control sizes at rest, hovered, focused and pressed.
  'src-ui/src/float-over-chat/__tests__/FloatOverChat.touch-target.test.tsx',
  // Owns Chromium to drive the Appearance page's native radio groups with real
  // arrow keys and Tab, and to read the focus ring on the visible card.
  'src-ui/src/__tests__/appearance-page-keyboard.test.ts',
  // #90: owns Chromium to measure the held page-dialog card's action row
  // (the icon-only Open in pane beside OK and Cancel) against the real
  // cascade, in the float's compact card and the pane's card.
  'src-ui/src/workspace-panes/browser-pane/__tests__/BrowserPageDialog.touch-target.test.tsx',
  // Owns Chromium to measure the Open failure notice's "How to fix" link as
  // a 44px row against the real cascade.
  'src-ui/src/workspace-panes/browser-pane/__tests__/BrowserOpenFailureNotice.touch-target.test.tsx',
  // #2760: owns Chromium and a local HTTP/1.1 server that holds every
  // response open, to measure input against a real browser connection pool.
  'src-ui/src/live-surface/__tests__/liveSurfaceInputHeadroom.browser.test.ts',
  // #4418: owns Chromium to decode a recorded H.264 stream with WebCodecs.
  'src-ui/src/live-surface/__tests__/liveSurfaceVideoDecoder.browser.test.ts',
  // Owns Chromium to lay out the live view's input notice (slim banner,
  // z-order, immersive placement) against the real cascade.
  'src-ui/src/live-surface/__tests__/liveSurfaceInputNotice.browser.test.tsx',
  // Owns Chromium to style the full-screen bar's compact stand picker
  // against the real cascade in both themes.
  'src-ui/src/workspace-panes/device/__tests__/devicePostureSelect.browser.test.tsx',
  // Owns Chromium to lay out a pane route's top-bar crumb at desktop and
  // phone width against the real cascade.
  'src-ui/src/components/header/__tests__/HeaderPaneCrumb.browser.test.tsx',
  // Desktop setup uses Chromium to exercise native command replies and focus.
  'src-ui/src/components/__tests__/DesktopSetup.browser.test.tsx',
  'src-ui/src/__tests__/ImportedConversationPane.test.tsx',
  // station#4474 H1 (review round): same shape again — launches a real
  // Chromium via `@playwright/test` to measure real cascade-resolved
  // layout (a marker's y-offset across the isFetching flip).
  'src-ui/src/components/action-operations/__tests__/ActionOperationsSection.reflow.test.tsx',
  // #1536 E2: same shape again — launches a real Chromium via
  // `@playwright/test` to measure the dock header's cascade-resolved
  // identity/project-context geometry (unclipped overflow and wrapped
  // one-line labels) at a squeezed and a comfortable width.
  'src-ui/src/__tests__/ChatDockHeader.identityGeometry.test.tsx',
  // #1642 (review round): same shape again — launches a real Chromium via
  // `@playwright/test` to prove the readiness adapters classify a real page
  // into the outcome they report, with the stylesheet resolved so the
  // presence-not-visibility guardrail is exercised rather than assumed.
  'src-ui/src/__tests__/RouteViewReadiness.adapterScreens.test.tsx',
  // Real Chromium verification of Web Push Settings with controlled VAPID responses.
  'src-ui/src/__tests__/browser-push-settings.browser.test.tsx',
  'src-ui/src/__tests__/notification-settings.browser.test.tsx',
  // Real React remount in Chromium isolates a possible renderer livelock.
  'src-ui/src/__tests__/LazyBoundary.browser.test.tsx',
  // #1536 B2: same shape again — launches a real Chromium via
  // `@playwright/test` to prove the Task picker's dialog is not trapped by the
  // animating message row it opens from (containing block and stacking
  // context), which no jsdom assertion can observe.
  'src-ui/src/__tests__/TaskPicker.messageStacking.test.tsx',
  // station#235: exercises the actual Connected Session inventory markup in
  // real Chromium so the derived work-item anchor's tab order and native
  // Enter activation are observable rather than inferred from React props.
  'src-ui/src/workspace-panes/__tests__/ConnectedSessionInventory.test.tsx',
  // Same shape
  // again — launches a real Chromium via `@playwright/test` to measure real
  // cascade-resolved row heights (the loading skeleton row vs. the real item
  // row it stands in for).
  'src-ui/src/__tests__/SplitPaneLayout.skeleton-geometry.test.tsx',
  // Same shape again: launches a real Chromium to prove a long Dialog body
  // scrolls and keeps the footer's commit action on screen and hittable.
  'src-ui/src/__tests__/Dialog.chrome.geometry.test.tsx',
  // Owns Chromium for the durable inbox's responsive actions and display notes.
  'src-ui/src/__tests__/ConversationInboxMessages.geometry.test.tsx',
  // Same shape again: launch a real Chromium to measure the Coding layout's
  // rail (scrolling inside the window) and the Chat column's edges (8px
  // borderless splitters, the folded inbox strip's rule colour) against the
  // real stylesheet.
  'src-ui/src/components/coding-layout/__tests__/CodingWorkbenchRail.chrome.geometry.test.tsx',
  'src-ui/src/components/coding-layout/__tests__/CodingWorkbenchSeparators.chrome.geometry.test.tsx',
  // Exercises the release-cohort CLI through real Node subprocesses so its
  // externally persisted receipt boundary is observable end-to-end.
  'scripts/__tests__/release-cohort.test.ts',
  // Injects a fixed command adapter at the protected provider boundary and
  // asserts exact child-process argv/options without using a real credential.
  'scripts/__tests__/verify-release-cohort.test.ts',
  // #1536 F: same shape again — launches a real Chromium via `@playwright/test`
  // to measure real cascade-resolved flex geometry (which of the dock identity
  // row's parts truncates first, and whether any two of them overlap).
  'src-ui/src/__tests__/ChatDockActiveIdentity.overflow.test.tsx',
  // #1666: same shape again — launches a real Chromium to measure the detail
  // header's cascade-resolved flex geometry in a narrowed region, which is the
  // only layer where a collapse-instead-of-wrap is observable at all.
  'src-ui/src/__tests__/DetailHeaderRegionWidth.geometry.test.tsx',
  // #1536 F (review round): same shape again — launches a real Chromium to
  // hit-test the dock header's portalled More menu against the dock it now
  // paints over. `verification:policy:gate` keys on a `child_process` import
  // and cannot see either of these: `chromium.launch()` spawns through
  // `playwright-core`, so the classification is the only thing that keeps a
  // browser launch out of the ordinary four-worker lane.
  'src-ui/src/__tests__/ChatDockHeaderMoreMenu.layering.test.tsx',
  // Chromium renders the routed Agent surfaces and measures the phone controls.
  'src-ui/src/__tests__/first-release-s1.browser.test.tsx',
  // #6067: Chromium mounts the Agent editor's Tools tab over the server's own
  // Station tools read, to walk the row and measure its phone targets.
  'src-server/routes/agents/__tests__/agent-station-tools.browser.test.ts',
  // Chromium hit-testing of the framed mobile detail sheet between a fixed
  // toolbar and dock.
  'src-ui/src/__tests__/SplitPaneLayout.mobileSheet-geometry.test.tsx',
  // #1536 F (round 3): same shape again — launches a real Chromium to read the
  // Layout menu's RESOLVED row/group borders. A text scan could not: the first
  // fix tied on specificity with a rule 90 lines below it and lost on source
  // order while the declaration read correct.
  'src-ui/src/__tests__/menu-primitive.cascade.test.tsx',
  // Launches a real Chromium and walks src-ui/src for every dialog panel class,
  // to read each one's computed overlay surface in both themes.
  'src-ui/src/__tests__/menu-overlay-surface.chromium.test.tsx',
  // #3045: same shape — loads small fixtures and the real ActionRow into one
  // Chromium to prove the rendered action count rejects a row of three and
  // follows the cascade rather than the markup.
  'src-ui/src/__tests__/visible-action-count.rendered.test.tsx',
  // #3045 review M2/M3: bundles a small React entry with esbuild (in memory)
  // and runs it in one Chromium to hit-test an overflow menu opened from
  // inside a dialog, a system-layer dialog and surfaces portalled out of a
  // dialog. The menu's layer comes from computed style, which jsdom lacks.
  'src-ui/src/__tests__/ActionOverflowMenu.dialog-layering.test.tsx',
  // #2112: same shape again — launches a real Chromium to hit-test each header
  // and dock menu's dismiss backdrop against the chrome control that opens it.
  // jsdom returns nothing useful from `elementFromPoint`, and a computed-style
  // read cannot see a stacking context introduced on an ancestor of the
  // toolbar, which is one of the regressions this pins.
  'src-ui/src/__tests__/menu-dismiss-backdrop.hit-test.test.tsx',
  // Same shape: launches a real Chromium to read what a selection over a
  // host-badged chat link serialises to. jsdom's selection ignores CSS, so it
  // cannot see `user-select` keep the screen-reader sentence out of a copy.
  'src-ui/src/components/chat/__tests__/ChatLinkChip.copy.test.tsx',
  // #1616: same shape again — launches a real Chromium to measure whether the
  // workspace pane picker's overlay is taken out of flow using only the entry
  // stylesheet every route loads. jsdom computes no layout and would report
  // the pre-fix inline overlay and the fixed one identically.
  'src-ui/src/workspace-panes/__tests__/ProjectWorkspacePaneCatalog.overlay.test.tsx',
  // #1636: launches a real Chromium to measure whether the workspace pane
  // route's page frame survives on a route that lacks the project-page chunk,
  // composing only the entry stylesheet and the sheets the route's own module
  // declares. jsdom computes no layout and would report the pre-fix
  // edge-to-edge frame and the fixed one identically.
  'src-ui/src/workspace-panes/__tests__/WorkspacePaneRouteView.frame.test.tsx',
  // #917: launches a real Chromium to measure whether the region fieldset
  // holds its toggles' width in an over-full phone toolbar. jsdom computes no
  // layout, and a rule-text check cannot see a cascade override.
  'src-ui/src/components/header/__tests__/RegionToolbarControls.test.tsx',
  // #765 C1 and the collapsed bottom dock: both render the real region host in
  // jsdom, then launch a real Chromium to lay that DOM out against index.css —
  // whether the dock body scrolls inside the shell, and whether a collapsed
  // bottom dock is its bar alone. A rule-text scan could not see an override.
  // Renders the actual child chat DOM in Chromium at desktop and phone widths.
  'src-ui/src/__tests__/child-transcript-navigation.test.tsx',
  'src-ui/src/app-shell/__tests__/CollapsedRegionDockBody.test.tsx',
  // Runs the full-regression phase driver CLI and real npm children, including
  // one it must kill at a deadline.
  'scripts/__tests__/run-full-regression-phases.test.ts',
  // Real device-surface evidence (#1970): spawns ffmpeg to decode H.264,
  // and — only when a hub URL is configured — drives a real simulator or
  // emulator through the device hub. Skips, naming why, otherwise. Its waits
  // are bounded by what the device must do (boot, first frame), not by
  // contention-sensitive constants.
  'src-server/services/devices/__tests__/device-live.real.test.ts',
  // Real Tools drawer evidence (#1971): runs `xcrun simctl` against an
  // already-booted simulator and reads the accessibility tree through a
  // configured device hub. Never boots a device; every case skips, naming
  // why, without both (always on Linux runners).
  'src-server/services/devices/__tests__/device-tools.real.test.ts',
  // #1971 D1: the Tools drawer's host runner against real `/bin/sh`
  // processes that leave a sleeping grandchild holding stdout, proving the
  // deadline and output bound settle without waiting for `close`. A few
  // short-lived children; the grandchildren sleep 3 s at most.
  'src-server/services/devices/__tests__/device-host-tools.process.test.ts',
  // SSH device hosts (#1973): runs the device-host program for real through
  // `/bin/sh` and short-lived node children (a guarded stand-in hub on a
  // loopback ephemeral port, killed when its session's stdin closes), in a
  // private HOME. No ssh, no network.
  'src-server/services/devices/hosts/__tests__/ssh-device-remote-script.test.ts',
  // #2442: the device-host program's `tool` mode for real through `/bin/sh`
  // and short-lived node children, with `adb`/`xcrun` stand-ins (sh scripts;
  // one sleeps 5 s until the deadline kills it) in a private HOME, plus the
  // Station side through the registry with an ssh stand-in that runs those
  // same words locally. No ssh, no network, no device.
  'src-server/services/devices/hosts/__tests__/ssh-device-tools.process.test.ts',
  // Fixed app installer and its admission/cleanup protocol in a private HOME.
  'src-server/services/devices/hosts/__tests__/device-app-install-program.test.ts',
  // Agent workspace intake invokes the bounded snapshot child against a private fixture.
  'src-server/routes/__tests__/device-agent.routes.test.ts',
  // SSH device hosts over REAL ssh to this machine's sshd: one `ssh
  // localhost true` probe at load, then (only with key auth and a known host
  // key, never on CI) Test connection and, with STATION_DEVICE_HUB_TEST_HOME,
  // the real guarded hub through a forward. Skips, naming why, otherwise.
  'src-server/services/devices/hosts/__tests__/ssh-device-host.real.test.ts',
  // #90 wave 2: launches a REAL installed Chrome/Edge (headless, pipe CDP,
  // temporary profile, one loopback fixture server) to prove the Browser
  // pane's live surface end to end: a screencast frame reaches a viewer,
  // human input changes the page, and an alert() is answered without
  // wedging. Explicit skip when no browser is installed; never downloads.
  'src-server/services/browser/__tests__/chromium-screencast-producer.real.test.ts',
  // #90 #122/#123: launches a REAL installed Chrome/Edge (headless, pipe CDP,
  // temporary profile, one loopback fixture server) to prove the browser
  // tools end to end: an agent opens, snapshots, clicks a ref, types through
  // a Playwright locator and waits, and a person's input interrupts it.
  // Explicit skip when no browser is installed; never downloads.
  'src-server/services/browser/__tests__/browser-agent-tools.real.test.ts',
  // #90 review S1–S3: the same real Chromium against hostile pages (lying
  // geometry, a squatted locator global, a covered button, 300,000
  // elements, a page spinning forever). Explicit skip without a browser.
  'src-server/services/browser/__tests__/browser-agent-hostile.real.test.ts',
  // The built supervisor bundle runs the built core server: a parked
  // generation's untouched home, then a handoff under HTTP load across all
  // four listeners; and the source supervisor beside a real home through a
  // schema migration. Builds its own dist-server-* directory; no wall-clock
  // assertion beyond liveness-scaled waits.
  'src-server/runtime/bootstrap/__tests__/supervised-core.real.test.ts',
  // The checkout CLI starts, restarts and stops an instance built from the
  // real server and supervisor bundles, under HTTP load; then a direct start
  // with the opt-out; then service run, killed and stopped with a frozen
  // supervisor. Builds its own dist-server-*/dist-ui-* directories.
  'packages/cli/src/__tests__/supervised-lifecycle.real.test.ts',
  // The built supervisor and workload host bundles run a core built from the
  // production terminal modules: a live shell keeps its pid and journal
  // across a handoff. Builds its own dist-server-* directory.
  'src-server/services/terminal/__tests__/supervisor-terminal.real.test.ts',
  // Process supervisor: real supervisor children fork fixture core
  // generations, hand a held listening socket between them, and hammer it
  // with keep-alive HTTP and SSE clients on an ephemeral port.
  'packages/supervisor/src/__tests__/handoff.test.ts',
  'packages/supervisor/src/__tests__/rollback.test.ts',
  'packages/supervisor/src/__tests__/crash-restart.test.ts',
  'packages/supervisor/src/__tests__/build-root.test.ts',
  'packages/supervisor/src/__tests__/listener-handle.test.ts',
  // A real supervisor child forks a fixture core that records its Node flags.
  'packages/supervisor/src/__tests__/core-node-flags.test.ts',
  // Fixture core generations relay workload requests to a fixture workload
  // host child that runs command children; one test SIGKILLs that host.
  'packages/supervisor/src/__tests__/workloads.test.ts',
  // A SIGKILLed supervisor, its orphaned core, and a second supervisor that reaps it.
  'packages/supervisor/src/__tests__/stale-generation.test.ts',
  // Spawns a sleeper process to prove a mismatched fingerprint is never killed.
  'packages/supervisor/src/__tests__/generation-registry.test.ts',
  // Owners of one home as processes: living, paused, killed with a child left.
  'packages/supervisor/src/__tests__/home-lock.test.ts',
  // runSupervisor in-process, forking a fixture core generation.
  'packages/supervisor/src/__tests__/supervisor-embedding.test.ts',
  // A supervisor whose run directory turns read-only, and one loaded with a fatal-error injector.
  'packages/supervisor/src/__tests__/registry-failure.test.ts',
  // Runs the supervisor entry and its built bundle as child processes.
  'packages/supervisor/src/__tests__/cli.test.ts',
  // The entry as a control client (--request) against a real supervisor child.
  'packages/supervisor/src/__tests__/client-command.test.ts',
  // A launcher child starts a detached supervisor on an IPC channel, then is killed.
  'packages/supervisor/src/__tests__/exit-with-parent.test.ts',
  'packages/supervisor/src/__tests__/bundle.test.ts',
  // Two supervisor processes, raw control-socket clients, and an esbuild bundle run.
  'packages/supervisor/src/__tests__/protocol.test.ts',
  // Forks two children that pass a raw listening handle through this worker.
  'packages/supervisor/src/__tests__/handle-guard.test.ts',
  // Boots the real server entrypoint as a child with an oversized STATION_LOG_FILE.
  'src-server/__tests__/stdout-log-file-rotation.process.test.ts',
  // Boots the real server entrypoint as a child and stops it with SIGTERM.
  'src-server/__tests__/log-repeat-shutdown-flush.process.test.ts',
  // #6048: boots the real server entrypoint as a desktop-style sidecar in a
  // private home, reads its active-local record, and stops it with SIGTERM.
  'src-server/__tests__/desktop-active-local-record.process.test.ts',
]);

export const DOGFOOD_RECONCILE_PREFIX =
  'scripts/__tests__/station-dogfood-reconcile';

export const VITEST_RESOURCE_MANIFEST = Object.freeze({
  ordinary: Object.freeze({ maxWorkers: ORDINARY_MAX_WORKERS }),
  processHeavy: Object.freeze({ files: PROCESS_HEAVY_VITEST_FILES }),
  processExclusive: Object.freeze({ files: PROCESS_EXCLUSIVE_VITEST_FILES }),
  coordinatorExclusive: Object.freeze({
    files: COORDINATOR_EXCLUSIVE_VITEST_FILES,
  }),
  credentialLedgerExclusive: Object.freeze({
    files: CREDENTIAL_LEDGER_EXCLUSIVE_VITEST_FILES,
  }),
  sharedOutput: Object.freeze({ files: SHARED_OUTPUT_VITEST_FILES }),
  dogfoodReconcile: Object.freeze({ prefix: DOGFOOD_RECONCILE_PREFIX }),
});

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function normalizedPath(path) {
  return path.split(sep).join('/');
}

function isSafeRelativeFile(path) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    !path.startsWith('/') &&
    !path.split('/').includes('..') &&
    TEST_FILE_PATTERN.test(path)
  );
}

function isChildProcessSpecifier(node) {
  return Boolean(
    ts.isStringLiteralLike(node) &&
      ['node:child_process', 'child_process'].includes(node.text),
  );
}

export function hasDirectChildProcessImport(source, filename = 'test.ts') {
  const file = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      isChildProcessSpecifier(node.moduleSpecifier)
    ) {
      found = true;
      return;
    }
    if (ts.isCallExpression(node)) {
      const argument = node.arguments[0];
      if (
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === 'require')) &&
        argument &&
        isChildProcessSpecifier(argument)
      ) {
        found = true;
        return;
      }
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      isChildProcessSpecifier(node.moduleReference.expression)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

export function isDogfoodReconcileFile(path) {
  return (
    path === `${DOGFOOD_RECONCILE_PREFIX}.test.ts` ||
    path.startsWith(`${DOGFOOD_RECONCILE_PREFIX}.`) ||
    path.startsWith(`${DOGFOOD_RECONCILE_PREFIX}/`)
  );
}

/** Vitest's own list command is the sole discovery authority. */
export function discoverVitestFiles({
  root = process.cwd(),
  spawnSync = defaultSpawnSync,
  excludes = [],
} = {}) {
  const vitest = resolve(root, 'node_modules/vitest/vitest.mjs');
  if (
    !Array.isArray(excludes) ||
    excludes.some(
      (pattern) =>
        typeof pattern !== 'string' ||
        pattern.length === 0 ||
        /[\r\n]/.test(pattern),
    )
  ) {
    throw new Error(
      'Vitest discovery excludes must be non-empty one-line strings',
    );
  }
  const result = spawnSyncBounded(
    process.execPath,
    [
      vitest,
      'list',
      '--filesOnly',
      ...excludes.map((pattern) => `--exclude=${pattern}`),
    ],
    {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
      // No maxBuffer here: the listing grows with every test file, so it takes
      // the bounded capture's 64 MiB default rather than Node's 1 MiB (#2787).
    },
    { run: spawnSync },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `Vitest discovery failed with status ${result.status ?? 'unknown'}: ${String(result.stderr ?? '').trim()}`,
    );
  }
  const files = String(result.stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => TEST_FILE_PATTERN.test(line))
    .map(normalizedPath)
    .sort();
  if (files.length === 0) throw new Error('Vitest discovery returned no files');
  return files;
}

function explicitFiles(manifest) {
  return [
    ...manifest.processHeavy.files,
    ...manifest.processExclusive.files,
    ...manifest.coordinatorExclusive.files,
    ...manifest.credentialLedgerExclusive.files,
    ...manifest.sharedOutput.files,
  ];
}

/**
 * Compact exclusion projection for the ordinary group.  Keeping the compact
 * argv below the Windows 32,767 character limit matters, but it is never
 * trusted on its own: `discoverVitestResourceGroups` lists its effective set
 * and compares it to the exact manifest partition before a run can start.
 */
export function ordinaryVitestExcludes(manifest = VITEST_RESOURCE_MANIFEST) {
  return Object.freeze([
    ...compactExactPaths(explicitFiles(manifest)),
    `${manifest.dogfoodReconcile.prefix}*.test.ts`,
    `${manifest.dogfoodReconcile.prefix}/**`,
  ]);
}

const BRACE_UNSAFE = /[*?[\]{}(),!+@\\]|\.\./;

/**
 * The same exact files as fewer patterns: the files of one directory become
 * one brace alternation of their literal names, `dir/{a,b}.test.ts`, which
 * matches those files and nothing else. A name holding a glob
 * metacharacter, or `..` (a range inside braces), stays a pattern of its own. Order is deterministic.
 */
export function compactExactPaths(paths) {
  const byDirectory = new Map();
  const literal = [];
  for (const path of [...new Set(paths)].sort()) {
    const slash = path.lastIndexOf('/');
    const name = path.slice(slash + 1);
    if (slash <= 0 || BRACE_UNSAFE.test(path)) {
      literal.push(path);
      continue;
    }
    // Said once for all of them: `.test.ts` or `.test.tsx`.
    const ending = /\.test\.[a-z]+$/.exec(name)?.[0] ?? '';
    const key = `${path.slice(0, slash)}/\0${ending}`;
    const names = byDirectory.get(key) ?? [];
    names.push(ending ? name.slice(0, -ending.length) : name);
    byDirectory.set(key, names);
  }
  const compact = [];
  for (const [key, names] of byDirectory) {
    const [directory, ending] = key.split('\0');
    compact.push(
      `${directory}${names.length === 1 ? names[0] : `{${names.join(',')}}`}${ending}`,
    );
  }
  return [...compact, ...literal];
}

/**
 * Windows caps a command line at 32,767 UTF-16 characters. The check takes
 * the Vitest arguments a runner builds (see buildVitestCommand) and adds a
 * node path of Windows MAX_PATH (260), longer than any real install, plus a
 * quote pair and a separating space per argument.
 */
export const WINDOWS_COMMAND_LINE_LIMIT = 32_767;
const WORST_CASE_WINDOWS_PATH_LENGTH = 260;

function windowsCommandLineLength(vitestArguments) {
  return [
    'x'.repeat(WORST_CASE_WINDOWS_PATH_LENGTH),
    ...vitestArguments,
  ].reduce((total, argument) => total + argument.length + 3, 0);
}

/** Throws when a Vitest command line could exceed the Windows limit. */
export function assertWindowsCommandLineFits(vitestArguments) {
  const length = windowsCommandLineLength(vitestArguments);
  if (length >= WINDOWS_COMMAND_LINE_LIMIT) {
    throw new Error(
      `the Vitest command line could reach ${length} characters, over the Windows limit of ${WINDOWS_COMMAND_LINE_LIMIT}; compact ordinaryVitestExcludes`,
    );
  }
  return length;
}

export function assertOrdinaryVitestSelection(
  groups,
  {
    root = process.cwd(),
    spawnSync = defaultSpawnSync,
    manifest = VITEST_RESOURCE_MANIFEST,
  } = {},
) {
  const selected = discoverVitestFiles({
    root,
    spawnSync,
    excludes: ordinaryVitestExcludes(manifest),
  });
  if (
    selected.length !== groups.ordinary.length ||
    selected.some((file, index) => file !== groups.ordinary[index])
  ) {
    const expected = new Set(groups.ordinary);
    const actual = new Set(selected);
    const missing = groups.ordinary.filter((file) => !actual.has(file));
    const unexpected = selected.filter((file) => !expected.has(file));
    const describe = (files) =>
      files
        .slice(0, 10)
        .map((file) => file.slice(0, 240))
        .join(', ') || 'none';
    throw new Error(
      `compact ordinary Vitest selection does not exactly equal the manifest partition; missing from selection (${missing.length}): ${describe(missing)}; unexpected in selection (${unexpected.length}): ${describe(unexpected)}`,
    );
  }
  return selected;
}

/** Apply the canonical resource ownership map to one exact, bounded subset. */
export function partitionVitestResourceSubset(
  files,
  { root = process.cwd(), manifest = VITEST_RESOURCE_MANIFEST } = {},
) {
  if (!Array.isArray(files) || files.length === 0)
    throw new Error('Vitest resource subset requires at least one test file');
  const normalizedFiles = files.map(normalizedPath).sort();
  if (normalizedFiles.some((file) => !isSafeRelativeFile(file)))
    throw new Error('Vitest resource subset contains an unsafe path');
  if (new Set(normalizedFiles).size !== normalizedFiles.length)
    throw new Error('Vitest resource subset contains duplicate test paths');
  const explicit = explicitFiles(manifest);
  if (new Set(explicit).size !== explicit.length)
    throw new Error('Vitest resource groups must be disjoint');
  if (
    explicit.some(
      (file) => !isSafeRelativeFile(file) || isDogfoodReconcileFile(file),
    )
  )
    throw new Error(
      'Vitest resource manifest contains an invalid explicit path',
    );

  const groups = {
    ordinary: [],
    processHeavy: [],
    processExclusive: [],
    coordinatorExclusive: [],
    credentialLedgerExclusive: [],
    sharedOutput: [],
    dogfoodReconcile: [],
  };
  for (const file of normalizedFiles) {
    if (isDogfoodReconcileFile(file)) groups.dogfoodReconcile.push(file);
    else if (manifest.sharedOutput.files.includes(file))
      groups.sharedOutput.push(file);
    else if (manifest.processExclusive.files.includes(file))
      groups.processExclusive.push(file);
    else if (manifest.coordinatorExclusive.files.includes(file))
      groups.coordinatorExclusive.push(file);
    else if (manifest.credentialLedgerExclusive.files.includes(file))
      groups.credentialLedgerExclusive.push(file);
    else if (manifest.processHeavy.files.includes(file))
      groups.processHeavy.push(file);
    else groups.ordinary.push(file);
  }
  for (const file of groups.ordinary) {
    if (
      existsSync(resolve(root, file)) &&
      hasDirectChildProcessImport(
        readFileSync(resolve(root, file), 'utf8'),
        file,
      )
    )
      throw new Error(
        `direct node:child_process importer needs an explicit resource classification: ${file}`,
      );
  }
  const classified = Object.values(groups).flat();
  if (
    classified.length !== normalizedFiles.length ||
    new Set(classified).size !== normalizedFiles.length
  )
    throw new Error('Vitest resource groups do not exactly cover subset');
  return Object.freeze(
    Object.fromEntries(
      Object.entries(groups).map(([name, selected]) => [
        name,
        Object.freeze(selected),
      ]),
    ),
  );
}

/**
 * Validate and partition a discovered corpus.  Throws rather than returning a
 * partial selection: a false-green test command is worse than a slow one.
 */
export function buildVitestResourceGroups(
  discovered,
  { root = process.cwd(), manifest = VITEST_RESOURCE_MANIFEST } = {},
) {
  if (!Array.isArray(discovered) || discovered.length === 0) {
    throw new Error('Vitest resource manifest requires a non-empty discovery');
  }
  const normalizedDiscovered = discovered.map(normalizedPath).sort();
  const discoveredSet = new Set(normalizedDiscovered);
  if (discoveredSet.size !== normalizedDiscovered.length) {
    throw new Error('Vitest discovery contains duplicate test paths');
  }

  const explicit = explicitFiles(manifest);
  const explicitSet = new Set(explicit);
  if (explicitSet.size !== explicit.length) {
    throw new Error('Vitest resource groups must be disjoint');
  }
  for (const file of explicit) {
    if (!isSafeRelativeFile(file)) {
      throw new Error(`unsafe Vitest resource manifest path: ${String(file)}`);
    }
    if (isDogfoodReconcileFile(file)) {
      throw new Error(
        `dogfood-reconcile file must not be explicitly reclassified: ${file}`,
      );
    }
    if (!discoveredSet.has(file)) {
      throw new Error(
        `Vitest resource manifest path is not discovered: ${file}`,
      );
    }
    if (!existsSync(resolve(root, file))) {
      throw new Error(`Vitest resource manifest path does not exist: ${file}`);
    }
  }

  const groups = partitionVitestResourceSubset(normalizedDiscovered, {
    root,
    manifest,
  });
  if (groups.dogfoodReconcile.length === 0) {
    throw new Error(
      'Vitest resource manifest discovered no dogfood-reconcile files',
    );
  }

  return groups;
}

export function discoverVitestResourceGroups(options = {}) {
  const groups = buildVitestResourceGroups(
    discoverVitestFiles(options),
    options,
  );
  assertOrdinaryVitestSelection(groups, options);
  return groups;
}

/**
 * Historical quarantine list for explicit diagnostic corpus exclusions.
 * Hosted source qualification always includes these files. The merge queue
 * now runs affected integration checks, not the full corpus.
 *
 * This is an overlay, not a partition member: a quarantined file keeps its
 * resource group above (`partitionVitestResourceSubset` and
 * `buildVitestResourceGroups` do not read `quarantine`), so the
 * every-file-in-exactly-one-group invariant is unchanged and the canonical
 * lane's selection is byte-identical whatever this list holds. Moving the
 * file into a group of its own would have forced the canonical lane to grow a
 * phase for it and would have dropped the file's resource isolation.
 *
 * Each entry is `{ file, issue, expires, evidence }`, validated by
 * `vitestQuarantineErrors` from `verification:policy:gate`:
 * - `issue`: the full URL of the OPEN station issue labelled `flaky` that
 *   tracks the fix. The gate checks the format only; it never calls GitHub.
 * - `expires`: `YYYY-MM-DD`, at most QUARANTINE_MAX_DAYS after the day the
 *   gate runs. From that date on the gate is RED: an expired quarantine is a
 *   failure of every pull request until the entry is removed (fixed) or
 *   renewed in a reviewed change with fresh evidence.
 * - `evidence`: the same-commit disagreement — the commit SHA (40 hex) and at
 *   least two distinct run ids (`actions/runs/<id>` or `run <id>`).
 * At most QUARANTINE_MAX_ENTRIES entries. See docs/guides/testing.md.
 */
export const QUARANTINE_MAX_ENTRIES = 5;
export const QUARANTINE_MAX_DAYS = 14;
export const QUARANTINED_VITEST_FILES = Object.freeze([]);

const QUARANTINE_ENTRY_KEYS = Object.freeze([
  'evidence',
  'expires',
  'file',
  'issue',
]);
const QUARANTINE_ISSUE_PATTERN =
  /^https:\/\/github\.com\/kontourai\/station\/issues\/[1-9][0-9]*$/;
const QUARANTINE_COMMIT_PATTERN = /(?:^|[^0-9a-f])([0-9a-f]{40})(?![0-9a-f])/i;
const QUARANTINE_RUN_PATTERN = /(?:actions\/runs\/|\brun\s+)([0-9]{6,})\b/gi;
const DAY_MS = 24 * 60 * 60 * 1000;

function utcDay(date) {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function parseQuarantineDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
    ? null
    : parsed.getTime();
}

/**
 * Policy errors for a quarantine list. `now` is the gate's clock; tests pass
 * a fixed one. `trackedFiles`, when given, is the tracked Vitest corpus a
 * quarantined file must belong to.
 */
function quarantineKeysError(entry) {
  const keys = Object.keys(entry).sort();
  const exact =
    keys.length === QUARANTINE_ENTRY_KEYS.length &&
    keys.every((key, position) => key === QUARANTINE_ENTRY_KEYS[position]);
  return exact
    ? null
    : `must have exactly the keys ${QUARANTINE_ENTRY_KEYS.join(', ')}; found ${keys.join(', ') || '<none>'}`;
}

// A quarantined path becomes a Vitest `--exclude` pattern, so a glob
// metacharacter would widen one entry into many excluded files.
const GLOB_METACHARACTERS = /[[\]{}()*?!]/;

function quarantineFileError(file, seen, tracked) {
  if (!isSafeRelativeFile(file))
    return 'file must be a repository-relative test path';
  if (GLOB_METACHARACTERS.test(file))
    return 'file must be a literal path, without glob metacharacters [ ] { } ( ) * ? !';
  if (seen.has(file)) return 'file is quarantined twice';
  if (tracked && !tracked.has(file))
    return 'file is not a tracked Vitest test file';
  return null;
}

function quarantineIssueError(issue) {
  return typeof issue === 'string' && QUARANTINE_ISSUE_PATTERN.test(issue)
    ? null
    : "issue must be the URL of the open 'flaky' issue, https://github.com/kontourai/station/issues/<number>";
}

function quarantineExpiryError(expires, today) {
  const expiry = parseQuarantineDate(expires);
  if (expiry === null) return 'expires must be a calendar date YYYY-MM-DD';
  if (expiry <= today)
    return `quarantine expired on ${expires}; fix the test and remove the entry, or renew it with new evidence`;
  if (expiry > today + QUARANTINE_MAX_DAYS * DAY_MS)
    return `expires ${expires} is more than ${QUARANTINE_MAX_DAYS} days away`;
  return null;
}

function quarantineEvidenceError(evidence) {
  const text = typeof evidence === 'string' ? evidence : '';
  const runs = new Set(
    [...text.matchAll(QUARANTINE_RUN_PATTERN)].map((match) => match[1]),
  );
  return QUARANTINE_COMMIT_PATTERN.test(text) && runs.size >= 2
    ? null
    : 'evidence must cite the commit SHA (40 hex) and two distinct run ids that disagreed on it';
}

/**
 * Policy errors for a quarantine list. `now` is the gate's clock; tests pass
 * a fixed one. `trackedFiles`, when given, is the tracked Vitest corpus a
 * quarantined file must belong to.
 */
export function vitestQuarantineErrors(
  entries = QUARANTINED_VITEST_FILES,
  { now = new Date(), trackedFiles } = {},
) {
  if (!Array.isArray(entries)) return ['quarantine must be an array'];
  const errors = [];
  if (entries.length > QUARANTINE_MAX_ENTRIES)
    errors.push(
      `quarantine holds ${entries.length} entries; at most ${QUARANTINE_MAX_ENTRIES} are allowed`,
    );
  const today = utcDay(now);
  const tracked = trackedFiles ? new Set(trackedFiles) : null;
  const seen = new Set();
  for (const [index, entry] of entries.entries()) {
    const label = `quarantine entry ${index + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${label} must be an object`);
      continue;
    }
    const keysError = quarantineKeysError(entry);
    if (keysError) errors.push(`${label} ${keysError}`);
    const { file, issue, expires, evidence } = entry;
    const name = typeof file === 'string' ? `${label} (${file})` : label;
    const fieldErrors = [
      quarantineFileError(file, seen, tracked),
      quarantineIssueError(issue),
      quarantineExpiryError(expires, today),
      quarantineEvidenceError(evidence),
    ];
    if (typeof file === 'string') seen.add(file);
    for (const error of fieldErrors)
      if (error) errors.push(`${name}: ${error}`);
  }
  return errors;
}

/** The files the merge-queue regression shards exclude. */
export function quarantinedVitestFiles(entries = QUARANTINED_VITEST_FILES) {
  return Object.freeze(entries.map((entry) => entry.file));
}
