# Testing Guide

Use this page to choose evidence, not to run every lane for every change.
Start with `npm run gate:for -- <paths>` and the affected owner tests.
Normative requirements below describe what a contribution owes; command wiring
and retained benchmarks describe different facts. A listed test, a generated
schedule or a prior measurement is not proof that the current revision passed.

Fast CI requests Veritas readiness as JSON so its existing bounded, redacted
output artifacts retain nested evidence-check commands, exit statuses, stdout
and stderr. Inspect those artifacts for the causal failure rather than
rerunning a failed gate to recover its output. Capture limits still apply;
truncated diagnostics do not establish a complete failure inventory. The JSON
format does not change readiness requirements or promotion evidence.

For a failed Vitest corpus, the runner prints the child exit status and signal.
The failed full-regression artifact also retains `receipt.json`, `stdout.log`
and `stderr.log` in a unique directory for each failed group invocation under
`vitest-corpus/` (from the runner’s temporary directory). The receipt names that
invocation, so a later write cannot mix its logs with an older receipt.
These logs preserve the capture already bounded by the runner, including
diagnostics before the printed tails; they do not recover bytes lost to an
output-limit refusal. A receipt reports cancellation and capture truncation
separately from a test failure.

The [documentation maintenance workflow](documentation.md) and its
[repository skill](../../.agents/skills/documentation-audit/SKILL.md) apply to
instructions and diagrams too. Structural gates check named patterns and
artifacts; independent claim-to-caller review remains necessary. Unimplemented
prevention proposals do not become requirements merely by appearing in a plan.

## Repository-wide code health

`npm run audit:code-health` runs the installed Fallow version's full dead-code,
complexity, and duplication analyses. It also records a byte-hashed inventory
of the tracked and unignored tree, including extensionless launchers and native
entrypoints. Unrecognized files remain visible instead of being silently excluded. The normal
`npm run fallow:audit` command is a changed-file review, not a full-tree audit.
`npm run fallow:dead-code` prints Fallow's dead-code summary grouped by package
for a quick local look; it reads no baseline and gates nothing. Every fallow
entry point waits for a [host heavy-check slot](#host-heavy-check-slots).

`fallow audit` builds a full checkout of its base commit (about 380 MB here) in
its temp directory. The audit runners give each run a private directory under
a disk-backed cache, removed when the run ends, and remove any run directory
older than an hour that a killed run left behind. The cache is
`$XDG_CACHE_HOME/station/fallow` (when `XDG_CACHE_HOME` is absolute), else
`~/.cache/station/fallow`, created owner-only; `STATION_FALLOW_CACHE_DIR`
overrides it. It is never the system temp directory by default: where `/tmp` is
tmpfs, a checkout there is RAM charged to the caller's memory limit (#5080).
The raw `npm run fallow` and `npm run fallow:audit` commands run the analyzer
directly, without that private directory. The runners also hold each fallow
child to a [memory budget](code-quality.md#memory-budget) and, off CI, one
analysis thread.

For ongoing implementation, `ci:fast` runs the [code-health prevention gate](code-quality.md#code-health-prevention)
with an explicit base and reports introduced versus inherited candidates. It
blocks new unused exports/types, retains advisory design findings for PR review,
and uses upstream baselines so local rebaselining cannot hide new debt.

`npm run test:full:audit` is the coordinated full-corpus diagnostic that continues
after independent assertion failures. It has a 60-minute aggregate execution
budget and retains the existing cataloged per-group budgets; individual test
timeouts are unchanged. It retains a failing verdict and stops on
cancellation, truncated output, or unsafe process cleanup. The ordinary
`npm run test:full` retains its fail-fast behavior. Neither is promotion evidence.

For an exhaustive repair pass, collect the complete independent failure set with
`npm run test:full:audit` before starting another repair batch. Record each failure
as a product defect, fixture or assertion defect, environmental failure, or
unresolved; retain its revision, reproduction, and evidence for that classification.
A timeout alone does not establish flakiness. Fix confirmed causes with focused
regressions, then freeze the candidate for completion verification. Any source
change requires fresh evidence for the affected completion scope; diagnostic
passes from different revisions cannot be combined into a green completion claim.

Read `.kontourai/veritas/external/fallow-audit.json` and its linked raw reports.
A missing metric or incomplete tool invocation is an error, never zero findings.
The inventory does not follow symbolic links. Analyzer configuration, supported
languages, public exports, and ignore patterns remain explicit limits; native
code needs the native checks separately. Estimated coverage is not test execution.

Triage candidates against callers before deletion. Worker entrypoints, build
recipes, fixtures, generated browser bundles, and public package exports often
have no ordinary import edge. Complexity alone does not justify extracting
wrappers or splitting a cohesive validator. Keep a ledger of confirmed findings,
false positives with caller evidence, fixes, measurements, and unverified areas.
An exhaustive inventory must never be reported as exhaustive manual review or
as proof that no improvements remain.

Whole-tree analyses create a separate `review.json` beside the raw reports.
Every finding starts `pending`; the analyzer's `completed` field describes only
execution. Record each disposition as `retained`, `fixed`, or `action_required`
with a rationale and evidence references. Run
`node scripts/fallow-review-status.mjs .kontourai/veritas/external/fallow-audit.json`
to check coverage. Missing or duplicate findings, changed reports, dirty source,
and a different source revision prevent a completion result. Exit 1 means review
or remediation remains open; exit 2 means invalid or stale evidence. A new scan
creates a fresh ledger rather than silently carrying old dispositions forward.
The checker validates coverage and identity, not the truth of written judgments;
even complete disposition coverage does not prove that no other defects exist.

## Fixture fidelity and test effectiveness

Structural scans prove only structural rules. Use typed fixtures and real user
actions, and profile before adding a performance abstraction. Review the delta
of every fix round, and bind each measurement to its revision and environment.

Blocking checks must name the failure they prevent. Documentation gates should
verify runnable commands, links, schemas, generated references, and disclosure
boundaries; prose wording and line wrapping are editorial, not release criteria.
For shared behavior changes, inspect dependent callers and tests, and exercise
the production integration point rather than a retired helper or mock seam.
Keep a known-bad catch case and a harmless-change control when repairing a gate.

Fixtures that hold startup or shutdown gates must release them during teardown
even when an assertion fails. Wait for the owned lifecycle signal within the
test's existing overall budget instead of adding an unrelated polling deadline.
Cached data alone does not prove that a refresh succeeded; cover failed refreshes
and subsequent recovery when asserting readiness or performance marks.
Record both ends of a reference timing interval through the same clock
representation. Keep the ordering validator strict; epoch conversion can lose
precision even when both values came from the same browser clock.
Match browser apply marks to the committed authority revision using browser-local
ordering. A server timestamp is not an operation identity. Preserve raw times
and let timing validation reject incompatible clock evidence; never clamp it.
For bundle growth, compare emitted rules as well as source imports. Tailwind
scans text, including comments and fixtures, so a prose-only change can emit an
unused utility. Attribute the generated rule before changing a CSS ceiling;
remove accidental utility generation instead of charging it to a feature.
Exercise read-only POST routes through the global HTTP middleware as well as
their route handler. They must not broadcast data-change invalidations: doing
so makes an active query refetch itself. Keep positive controls for real writes,
and preserve authentication and request-budget enforcement independently.

For read-cost regressions, assert file reads or payload construction through the
real request/component owner, then change the backing data and re-read. A cache
that is fast only because it returns stale or cross-user data is a regression.
Time-window pruning must use observed event timestamps, not ingest filenames.
Collapsed payloads should construct their bodies only after expansion. Browser
geometry requires the real component, styles, and normal user actions; CSS-text
checks cannot prove that a target is visible or clickable. Helpers used only by
tests cannot establish that their intended caller still exists. Each contract
has one primary test owner at the strongest boundary; a second layer needs its
own distinct risk, such as a transport or lifecycle failure the owner cannot
reach. Prefer extending a table-driven case or shared fixture over adding a
near-duplicate test.

The manual [native protected Project pilot](native-shell-verification.md#native-protected-project-pilot)
uses real macOS WebView/IPC/Keychain boundaries and an isolated StationRuntime
with the real local account provider, broker, TURN and Pion. Its helper accepts
the Project invitation through the account API and verifies active Viewer
membership before native pairing; registration alone is not membership. Keep
bootstrap HTTP, protected DataChannel traffic and cleanup observations separate.
A development run with uncommitted harness inputs is preliminary evidence;
record a final source/binary-bound result only after freezing those inputs.
This manual lane is separate from the default sweep and does not qualify fresh
relay-only enrollment or ordinary native UI activation.

The fixture guard rejects the narrow `if (stored) { expect(...) }` pattern when
`stored` is a localStorage observation and there is no alternative assertion.
It is a syntax check, not a general assertion-strength proof. Seed legacy values
and inspect the current store's persisted envelope when testing migrations.


Local unsharded changed-test diagnostics retain up to 32 explicit test targets even when broader
verification is deferred. Their failures block fast feedback; their passes remain
provisional and leave the broader obligations pending. When the deferral drops
related discovery for a changed UI component, directly importing UI suites
join the explicit fallback if the combined selection fits within 32. The
summary reports when the cap omits those additions, and the selection artifact
lists their paths. Normal related discovery and hosted planning use their
existing budgets.


Use this route for weak-test cleanup, fixture repairs, and performance work. The owning modules are in the [module map](../architecture/module-map.md#browser-test-evidence). Run `npm run gate:for -- <paths>` before editing; it prints the current fixture policy command when the change touches this surface.

| Work | Owner / command | What it establishes |
| --- | --- | --- |
| Engine fixtures | `tests/helpers/connection-fixtures.ts` | Canonical `config.engineId` and typed connection envelope; obsolete `executionClass` alone cannot bind a fixture. |
| Restored conversation fixtures | `tests/helpers/runtime-conversation-fixture.ts` | An explicit backend `/open` result and canonical conversation event window, independently of client storage seeds. The caller declares continuation authority. |
| Unknown API reads | `tests/helpers/fixture-audit.ts`, `station-shell-fixtures.ts` | Explicit method/response shapes; omitted requests fail the audited test instead of returning false empty inventories. |
| User interaction policy | `npm run test:fixtures:check` | Detects known source patterns that bypass Playwright actionability. The `test:fixtures:guard` command runs this check plus its known-bad, fixture, recovery, and profile-schema tests inside `verification:policy:gate` and therefore `ci:fast`. |
| Repo guardrail proof | `npm run proof:repo-guardrails` | Checks that guarded files still hold the shapes their rules look for. It runs on every pull request inside `verification:policy:gate`, because editing a guarded file can break the proof without touching its script. |
| Test temp directories | `src-server/__test-utils__/temp-dirs.ts`, `npm run test-temp-dir:ratchet` | `trackTempDirs()` removes each directory in an after-hook, so a failing test does not leak it into the shared temp dir. The ratchet holds raw `mkdtemp` calls per test file at its baseline inside `verification:policy:gate`; lower a row with `--update` after migrating a file. |
| Critical assertion strength | `npm run test:mutation:smoke` | Baseline green, known injected defect caught by the named assertion, source restored, restored green. |
| Journey diagnosis | `npm run test:journeys:profile -- --samples=3` | Raw browser CPU/heap profiles, React commit counts, DOM mutations, storage calls, long tasks, and timings on registered user-journey phases. No uncalibrated latency threshold. |

### Authoring fixtures

The E2E runner confines external-session observation to temporary history roots
using `STATION_EXTERNAL_CODEX_SOURCE_ROOT`,
`STATION_EXTERNAL_CLAUDE_SOURCE_ROOT` and `STATION_EXTERNAL_OPENCODE_SOURCE_ROOT`. All browser suites isolate CLI configuration by default.
Only a named account spec with explicit permission can use the host's sign-in. Fixture
writers always receive temporary provider directories; never seed test history
into the host's authenticated CLI home or treat an empty auth directory as
evidence that the host is logged out.

#### OpenCode engine captures

The `opencode` engine's native transport is tested against what a real
OpenCode 2.3.0 server sent, not hand-written frames. The
[capture script](../../src-server/providers/__tests__/fixtures/capture-opencode-serve-fixtures.mjs)
is run by hand with `--opencode <2.x binary> --work <empty scratch dir>`. It
runs OpenCode with `HOME`, `XDG_*` and `TMPDIR` inside the scratch directory,
against an inline mock model on loopback ports from `--port-base` (default
47300). No model account is used. It writes one scrubbed
`opencode-serve-<version>-<scenario>.jsonl` per scenario, plus the served
`openapi.json`, which must be formatted with Biome before committing. The
replay harness
([`opencode-serve-replay.ts`](../../src-server/providers/__tests__/opencode-serve-replay.ts))
serves those exchanges over `node:http` to the adapter suites.
[`opencode-serve-fixtures.test.ts`](../../src-server/providers/__tests__/opencode-serve-fixtures.test.ts)
checks three things: that every replayed scenario was captured (the
`subagent-gap` scenario raises `experimental.subagent_depth` in the capture's
configuration so a child can start its own child), that no
credential, machine path or private name remains, and the findings the
design relies on. The fingerprint allowlist entry is recomputed from the
captured document
([`opencode-serve-fingerprint.test.ts`](../../src-server/providers/__tests__/opencode-serve-fingerprint.test.ts)).
Re-capture when a new OpenCode version is to be allowlisted.

A test never runs an engine program because one is installed: that program
belongs to a person, with their settings and sign-in. Every Vitest run starts
with a `PATH` that hides them and tells Station's own search to look nowhere
else (`hideInstalledEngines` in [`vitest.global-setup.ts`](../../vitest.global-setup.ts)),
so a computer with engines behaves like one without. A test that means a real
program uses [`real-engine-program.ts`](../../src-server/__test-utils__/real-engine-program.ts),
which runs only the one a setting names by its full path, with an empty home:

| Setting | Tests |
| --- | --- |
| `STATION_TEST_CODEX_BINARY` | `codex-project-config` |
| `STATION_TEST_OPENCODE_1_BINARY` | `opencode-client-write`, `opencode-project-config` (over ACP) |
| `STATION_TEST_OPENCODE_2_BINARY` | `opencode-native`, a real 2.x server through the real pool |

Without the setting each skips loudly, with the reason in its title. A setting
that names an unusable program or another version is an error. CI sets none, so
a skip there is no evidence about the real engine.
[`no-installed-engines.test.ts`](../../scripts/__tests__/no-installed-engines.test.ts)
fails when a test looks for an engine another way.

Use the shared typed factory and assert the rendered engine/model/approval state before exercising that path. A chat titled “Claude” is not evidence that it runs in the external-engine mode. For restored chats, supply the authoritative conversation-open response and the conversation-scoped transcript endpoint; sessionStorage is only a client seed. In a mock API router, declare optional reads with their actual envelopes or a deliberate unavailable response. End an unknown branch with `rejectUnexpectedFixtureRequest` and use the audited `test` fixture so those failures cannot disappear at teardown.

User journeys use normal `click`, `fill`, keyboard, and pointer actions. Do not use forced clicks, `dispatchEvent('click')`, DOM `.click()`, or remove a disabled/inert guard to get past an obstruction. Establish the right surface first, then assert its prerequisite. A test may deliberately inject provider protocol events or a clipboard payload when that is its named seam; this is not a substitute for a user's click.

The syntax checker has deliberate limits: it recognizes the listed AST shapes, not arbitrary aliases, every dynamically constructed option, or assertion semantics. Existing out-of-scope findings are reported as **legacy unqualified sites**, with exact fingerprints in `scripts/test-fixture-policy-baseline.json`; PASS does not bless them. New baseline entries are refused once an introduction commit or upstream baseline exists, and removed sites must be removed from the baseline. Inspect the live inventory with `npm run test:fixtures:check -- --inventory`. Keep structural protocol/security tests when syntax or ownership is the actual contract; replace them when they claim a rendered or runtime result they never exercise.

### Profiling

Home history profiles pin the fixture epoch and the browser's `Date.now()` and
zero-argument `Date` behavior so the recent and mixed-age corpora do not age
between samples. Explicit date arguments, native performance clocks and timers
remain unchanged; this cohort does not qualify clock progression or expiry.
The path attachments `home-initial-authority-corpus.json` and
`home-refreshed-authority-corpus.json` retain the four selected successful
response payloads. `home-refresh-request-timing.json` separately retains their
request start times, the time the pull ended, and native document time origins and
URLs before and after refresh. Its `completedAt` is observed after corpus
attachment, not the profiler endpoint or refresh latency. These are selected
responses, not a complete request census. Timing metadata adds runner-side work;
compare only matched instrumentation and establish a fresh baseline when it
changes. Corpus files exclude that metadata so payload equality is independently
checkable across widths and repeats.

UI-only captures accept `--trace=off`, `--trace=on`, or `--trace=retain-on-failure`; the default remains `retain-on-failure`. For example, use `npm run test:journeys:profile -- --ui-only --group=long-transcript-stream --samples=3 --trace=off` to measure without Playwright action snapshots. Ordinary E2E diagnostics are unchanged. Receipts record the effective Playwright trace mode and version, rather than echoing a requested environment setting. Summaries reject mixed trace modes for a journey; historical receipts without the mode remain `unknown`, not implicitly `off`. Compare matched workloads and instrumentation modes. A reduction caused by disabling profiler snapshots measures observer overhead, not an application improvement.

Commit first, then run `npm run test:journeys:profile -- --samples=3`. `--allow-dirty` is an explicit diagnostic escape hatch; it cannot produce a clean-revision observation. The command uses the canonical isolated E2E lifecycle and writes a fresh `.kontourai/journey-profiles/<run>/` directory. Never reuse a summary from another revision or hardware/build mode as current evidence.

The workloads are a 10,000-turn corpus with bounded loaded windows and streaming updates, an authoritative two-conversation round trip, Home with 1,000 session records at desktop and mobile widths, multiline reply typing and clearing over a 400-turn transcript, and desktop files/task-context/editor navigation beside usable chat. Home navigation and subsequent composer typing have separate profiles. The initial Home phase awaits the four parsed session, Task, conversation-inventory and supported remote-session responses inside its measured callback, then checks the visible form and history row; its workload records `authoritativeReads: 4`. This includes those responses, not universal downstream quiescence. Establish a fresh baseline rather than comparing it with historical initial-load captures that could end before all four responses arrived. Reply typing retains the existing frame-by-frame transcript-bottom and composer-seam assertions, 4x CPU throttle, video, and layout tracing. Do not compare that workload directly with unthrottled Home typing. The harness records its actual build mode and host/browser versions, plus observed long tasks and their blocking duration above 50 ms during the measured phase. These are journey diagnostics, not Lighthouse TBT or field INP. CPU profiles include idle time; use script/layout metrics and source maps to locate work. Heap allocation is sampled, not an exact allocation census. Storage counters cover the browser's synchronous Storage calls, not server filesystem I/O. Instrumentation adds overhead; compare like-for-like samples and use the established production reference performance contract for release claims.

For a typing sample under load, run
`npm run test:journeys:profile -- --ui-only --group=five-stream-typing --samples=3 --trace=off`.
The 1600×1000 Chromium fixture sends 240 text deltas to each of five open
conversations over the mock orchestration stream. One reader stays visible.
Four rounds surround each of 60 keyboard presses, with a repeatable target
interval of 200–300 ms. The journey checks the entire draft and opens each
conversation to verify every numbered delta in order.

`composerEchoMs` records the time from each trusted keydown to the first
captured frame with a change in at least three composer pixel columns.
That excludes an ordinary caret blink. Each probe retains the most recent
frame before the browser keydown timestamp and up to six subsequent frames.
A missing baseline, a moved composer or an echo missing within that window
and before the next key invalidates the sample. The summary reports the
median across runs of each run's nearest-rank p50 and p95, plus
the slowest observed echo. Only the timings persist. Chromium screencasting
and CPU profiling add overhead, and a captured frame can lag the actual
paint. Compare matching runs. This measures a browser fixture and cannot
qualify native display latency or live provider performance.

The long-transcript and conversation-switch profiles opt into a quiet, open legacy `/events` feed. An empty-data `ping` on the orchestration stream must show Catching up before `orchestration:caughtUp` clears recovery through the production event parser. Both measured phases start after reconnecting, catching-up, unavailable and restored status pills disappear; switching checks settlement at each destination. Streaming also requires the rendered Working status before the first content delta. Receipts record `caughtUpMarkers: 1` and `keepaliveFrames: 1`; establish a fresh baseline rather than comparing these workloads with historical reconnect/catch-up captures. These are settled checkpoints, not proof of uninterrupted health between them. The fixture does not qualify real-server replay, multiplexed transport or reconnect behavior. Explicit outage scenarios keep their own recovery fixtures.

Home also records a separate refresh phase at each width (`home-refresh` and `home-refresh-mobile`). It starts after the initial session, task, conversation-inventory and supported remote-session reads. The fixture keeps session identity, ordering and timestamps stable while changing the title of the work its Project offers and adding one Task. The measured action pulls Home down (both widths send synthetic touch input), requires successful responses to requests issued after the pull ended from all four sources, the new rendered title and open-Task count, and the retained draft with its focus. A failed Task read then checks that the rows and the draft stay, marked with their age, and that the read comes back without a press. Failure and recovery are outside the successful profile. This covers fixture-backed read/render behavior, not backend refresh latency, scroll retention or Inbox refresh.

The separate `home-history-mixed-age` group runs the same Home journey with four minute-spaced recent sessions and 996 sessions aged eight to ninety days. Each generated session starts before its last update. Home does not list the aged rows; the group measures reading and sorting them. Its six phase IDs append `-mixed-age`, and receipts record the aged-session count and maximum age. The original recent-history group remains unchanged. Use the same committed fixture on both sides of a comparison; do not compare these timings with recent-only history or interpret a date-heavy workload gain as an application-wide improvement.

For fixture-backed UI diagnosis on a host without the POSIX Station E2E lifecycle, use `npm run test:journeys:profile -- --ui-only --samples=3`. This opt-in lane builds the production UI with source maps, enforces its bundle budget, and owns its preview and Playwright process trees through the platform ownership primitive. It uses a free loopback port, fresh browser fixture credentials, one browser worker, and no retries. It does not start a Station server or use a real account. Unknown fixture requests still fail, and cleanup must settle before a summary is written. Receipts label this lane `fixture-backed-ui-only`, retain the source diff digest, viewport and browser device characteristics, and cannot qualify real-server latency, authentication, physical mobile, or native shells. The existing mobile journeys use mobile-width desktop Chromium, not phone hardware or mobile CPU/network emulation. Three repeats support a diagnostic median, not a p95/p99 claim.

Inbox refresh has its own group, `--group=inbox-refresh`, in `tests/chat-dock-inbox-open.spec.ts`. Its desktop and mobile-width phases (`inbox-refresh` and `inbox-refresh-mobile`) use 64 session rows and an open, writable stored conversation. The fixture keeps session identities, timestamps and ordering fixed while changing one non-retained title; rendered row identity and ordering are not independently asserted. Initial reads, draft entry, list expansion, nonzero list scrolling and opening the actions menu precede the measured phase. **Refresh chats** must issue successful post-click session, Task, conversation-inventory and supported remote-session reads, display the changed title, return focus to the actions trigger and retain the list's final scroll position within 2px. After the phase, mobile returns to the reader; both widths check the same URL, draft and answer position. This does not prove transient frame stability, a scrolled-away transcript, failure recovery, pull-to-refresh or backend latency.

Background session churn has its own group, `--group=session-projection-churn`, in the same spec. With the desktop Inbox and Home open over the same 64 rows, eight `session-projection-updated` frames each advance one quiet row's event counter and last-event time, as a turn-progress tick does. The last frame also renames that row. Each frame must cause exactly one successful session read-model read, and the renamed row must appear. The phase measures what the UI re-renders for a list read that changed one row; it does not model a megabyte list, server projection latency or the read throttle's timing.

To diagnose one registered spec independently, add `--spec=tests/task-first-home.spec.ts`, `--spec=tests/mobile-chat-composer.spec.ts`, `--spec=tests/transcript-load-stability.spec.ts`, or `--spec=tests/chat-dock-inbox-open.spec.ts`. To isolate a workload group, use `--group=home-history` (navigation, typing and explicit refresh at both Home widths), `--group=inbox-refresh` (explicit Inbox refresh at both widths), `--group=session-projection-churn` (background session read-model refreshes), `--group=long-transcript-stream` (transcript and conversation switching), `--group=reply-composer` (multiline typing and clearing), `--group=desktop-workspace`, or `--group=route-navigation` (sidebar navigation, Settings search and command palette typing). The summary records `selectedSpecs` and `selectedGroups`; a focused capture does not qualify omitted journeys. Retain failures from broader attempts rather than presenting the focused selection as an application-wide pass.

To profile with the account's Expressive motion (page and component
transitions) on, set `STATION_JOURNEY_MOTION=expressive` for the run, for
example
`STATION_JOURNEY_MOTION=expressive npm run test:journeys:profile -- --ui-only --group=route-navigation --samples=3`.
The runner passes its environment to each spec. The shared shell fixtures and
the route-navigation journey then answer the account-preferences read with
`motion: 'expressive'`. The navigation journey also emulates
`prefers-reduced-motion: no-preference` and checks for
`data-motion="expressive"` before measuring, and its workload records
`expressiveMotion: 1`. Every profile records `expressiveMotion`: whether the
root carried that value when the measured phase ended. Unset, journeys run
with the default (System). Compare only profiles with the same value. Only
Chromium is profiled, so this does not measure WebKit or the native shells,
which may lack the View Transitions API.

Long-task records are drained at the browser-clock snapshots and filtered to the recorded interval. Their scope is the final document: a navigation resets the start boundary to that document's time origin and does not retain outgoing-document tasks. Metric endpoints exclude profiler startup and teardown; raw CPU/allocation sampling still has instrumentation overhead.

The UI-only lane runs Chromium. Its 50ms long-task detection boundary is distinct from the exposed duration: [Chromium 158.0.8127.18 coarsens the endpoint timestamps before truncating their difference to whole milliseconds](https://github.com/chromium/chromium/blob/158.0.8127.18/third_party/blink/renderer/core/timing/performance.cc#L822-L841), so a qualifying task can report 49ms. Receipt validation accepts integer durations of at least 49ms, preserves the reported values and keeps blocking time at `max(0, duration - 50)`. A 49ms entry counts as an observed long task but contributes zero blocking time above 50ms. Phase bounds and aggregate consistency remain strict. This is a Chromium capture contract, not a cross-browser timing tolerance or independent authentication of the recorded browser version.

Each phase retains `hostObservation` from the Playwright runner host: CPU count (`null` when unavailable), total memory, and samples at phase entry, nominal one-second intervals, and phase exit. Samples contain monotonic offsets, free memory, host-wide busy percentage from deltas of Node's reported CPU ticks, and Unix 1/5/15-minute load averages. The first CPU percentage is `null`, as are unavailable CPU deltas; Windows load averages are `null`, not an idle reading. Short phases may have only the two boundary samples, and a delayed timer can leave longer gaps. Host sampling has its own runner-clock boundaries: elapsed timing includes initialization but ends before the final synchronous sample; browser endpoint reads follow that sample. Its overhead is not calibrated. These observations include Station, the browser, profiling overhead and unrelated host work; they do not identify competing processes, I/O wait, container CPU quotas, physical-phone load or a cause for a timing change. Inspect the retained context and same-source repeatability controls before interpreting small gains. No automatic contention threshold or performance verdict is applied. Compare only captures with the same instrumentation.

Each journey receipt also retains `inputTiming`: browser Event Timing records with a positive interaction ID, filtered to the same final-document interval. Observation starts before the app loads and requests a 16 ms duration threshold. Raw records contain only event names, browser-clock times, durations and interaction IDs, not keys, text or element selectors. Durations are browser-rounded and threshold-censored: unreported events are not zero-latency input. `supported: false` means observation is unavailable; a supported empty capture still has `worstObservedInteractionMs: null`. Event counts and distinct observed interaction counts differ because several events can belong to one interaction. The worst observed duration is not field INP or a per-keystroke census. Separate keyboard records from the initial focus click when assessing typing, and compare only captures with the same instrumentation.

Each UI-only receipt also retains `layoutStability`: Layout Instability API records for the same final-document interval. Each record keeps its browser-clock start, value, `hadRecentInput`, and up to five sources named by tag, id, test id and classes, never text. `cumulativeShift` sums every shift, including those within 500 ms of a press or key, because a navigation's own reflow is what the navigation journey measures. `unexpectedCumulativeShift` and `largestUnexpectedSessionWindow` exclude those shifts and window the rest with a 1 s gap and a 5 s cap, as CLS does. Shifts a person caused by filtering a list are expected; read `topSources` before treating a value as a defect. This is a journey diagnostic, not field CLS.

The `route-navigation` group moves through Home, Automations, Customize and Settings from the sidebar twice, then uses browser Back, at 1440px with 200 sessions and a 4x CPU throttle. The first pass is each destination's first visit, so it shows whether the sidebar's idle and hover warming (`src-ui/src/app-shell/route-preload.ts`) reached the destination before the press; the second returns to code the browser already has. `observations.hops` records, per hop, the press-to-arrival time (the first animation frame showing the destination heading with no route placeholder in `main`), placeholder frames, frames with no page heading, chat dock absence, the longest frame gap and layout shift during the hop. Frame times are read when each `requestAnimationFrame` callback runs, not at compositor presentation. The same test then profiles `settings-search` (type and clear a five-letter Settings filter) and `palette-typing` (type and clear eight characters in the command palette). Settings sections whose reads the fixture does not model answer 503 and render their compact failure state on both sides of a comparison.

Per-journey files describe the measured phase; only a completed wrapper summary means every selected test, including fixture teardown, succeeded. Profiles retain `.cpuprofile`, `.heapprofile`, per-journey JSON, source maps when emitted by the opt-in build, and a median summary. Inspect before choosing a fix. Preserve the real journey's assertions, then compare the same workload after the change. A counter can become a regression assertion when it represents a deterministic contract, such as one store read per request. Do not turn a noisy single-host timing into a blocking gate merely because a cleanup improved one sample.

The initial web/UI hill-climb target is a 25% reduction in median scripting and a 20% reduction in median journey elapsed time, with no initial bundle growth against a fresh matched baseline. Compare alternating baseline/candidate runs on the same host, production build mode, corpus, viewport and measurement interval; reject a candidate without a useful measured gain. These are improvement goals, not achieved release budgets. Preserve immediate composer input, draft/focus retention, canonical navigation intent, touch targets and reader position. Measure input-to-paint separately: readiness timings and typing-journey elapsed time do not establish per-key interaction latency. Typing elapsed includes Playwright transport, intentional key delays, stability waits, assertions, and profiling overhead. A failed transcript, conversation or workspace journey leaves the application-wide baseline incomplete even when Home passes; physical phones and native shells require their own evidence.

### Real-server performance scenario

Commit first, then run `npm run perf:server-scenario`. The
[runner](../../scripts/bench/server-scenario.mjs) rebuilds the selected server
source, starts a foreground real Station in a temporary home with an instance
name and free non-default ports, and exchanges its local-grant secret. It never
dispatches a model turn. Its deterministic canonical event tape is written
through EventStore's session and event APIs, including attachment blob projection.

The default workload contains 1,000 sessions and one 10,001-event history
(2,500 completed turns), including 20 deterministic 128×128 PNG attachments
(about 64 KiB each) in its newest 20 turns.
The runner validates the authenticated Home `/api/boot` sections, session detail,
`/event-window?turnLimit=20` transcript page and session list read model before
accepting their timings. Missing data or a failed request fails the scenario;
there are no pass/fail latency thresholds. This measures server HTTP reads,
not browser rendering or engine invocation.

For a populated home, run `npm run perf:server-scenario -- --busy` (#6305).
It adds 500 completed turns to each of 120 other sessions. The seed verifies
251,000 events across the same 1,000 sessions, including each session start.
In `fixture`, `events` counts the primary history and `totalEvents` covers the home.
After the usual phases, `concurrentReads` runs 120 rounds. Each starts a
20-turn window for the next populated session and a public handshake, adding
a session list read every tenth round starting with the first. A round waits
for all its responses. The runner checks the latest completed turn and the
handshake contract and Station identity. A failure invalidates the run.

Compare `readCounters.beforeIdle` with `afterIdle` and `beforeConcurrent` with
`afterConcurrent`. Subtract the earlier totals for each purpose to find reads,
thread-scoped reads, build time, refolded and reused projections, and refreshed
and reused counts. A missing purpose has had no reads. Maximums are cumulative.
The samples use the serving worker’s diagnostics outside the timed phases.
Only numeric read counters enter the receipt. `seedMs` times the fixture writer,
which groups text events in batches of up to 200 and writes attachments separately.

Read `concurrentReads.handshakeMs` for the sample count, nearest-rank p50 and
p99, and maximum round-trip time. The phase's `latencyMs` covers the entire
batch. Client JSON parsing and scheduling can affect those observations.
Compare them with the serving process's event-loop delay.

The `streaming` phase repeats those requests while a separate EventStore
connection commits one text delta per round to the primary session. Each round
waits for its write. The final HTTP window must contain the start, all 120
deltas in order and the completion. Compare `afterConcurrent` with
`afterStreaming` for the read costs as the history grows. This controlled
writer exercises SQLite and serving-worker freshness. Live engine dispatch,
event delivery to subscribers and browser interactions need separate evidence.

For each phase, `eventLoopDelayMs.stallsOverOneSecond` counts gaps longer than
one second between 10 ms probe ticks, including the gap to sampling.
`stallsPerHour` is null until that phase has an hour of observations. For a
completed phase at or above an hour, the runner divides the count by the
actual observed hours (`elapsedMs / 3600000`).

To observe an hour of concurrent streaming, use a quiet host.

```sh
npm run perf:server-scenario -- --busy --stream-seconds=3600
```

Add `--idle-seconds=3600` for a full idle hour on the same fixture before the
read and streaming phases. Each flag accepts 1–3600 whole seconds. Without
these flags idle lasts 60 seconds and streaming ends after the original batch.

On a heavily loaded host, seeding the fixture can exceed its 180-second setup
deadline. `--seed-timeout-seconds` raises only that deadline and accepts the
same range. The build and every runtime phase keep their own deadlines. The
receipt's `setup` records `buildTimeoutMs`, the `seedTimeoutMs` in effect and
whether `seedTimeoutOverridden` was set, including on a failed run.

`--identity` requires `--busy`. It times an authenticated
`GET /api/system/identity` beside each round's public handshake in the
concurrent, streaming and sustained phases, and adds `identityMs` (`samples`,
`p50`, `p99`, `max`) to each of those phases. The runner gives the server a
boot id, which the identity route requires, only when this flag is set.
Each answer must name the expected instance, that boot id and the source
revision, and any mismatch fails the run. The receipt records the expected
values as `identity`. Each round sends one more request, so compare request
counts and latencies only between runs that both used the flag. Without it,
the workload is unchanged.

`--stream-seconds` requires `--busy` and adds `phases.sustainedStreaming`.
The [runner](../../scripts/bench/server-scenario-sustained.mjs) uses one
continuous serving-worker probe across successive 120-round batches. Each
batch starts a new writer and a distinct turn. It checks every committed
delta through the HTTP window before accepting the batch, finishing the
last batch even if it crosses the requested duration. The observation includes
writer setup, final reads and probe settlement. Existing request, probe and
writer deadlines still apply. Compare the pooled `handshakeMs.p99` with the
target below 1,000 ms (#5739). For each purpose, subtract `afterStreaming`
from `afterSustained` and divide the read delta by elapsed seconds to get
reads per second. Compare reuse and refresh deltas over the same interval.

Check `outcome` first. A failed request or incomplete batch fails the run.
`sustained` records the requested duration, the last verified `observedMs`,
`completedBatches` and any `pendingBatch`. Retain failed receipts and report
missing time separately. Only completed runs supply qualification evidence.

Receipts and bounded server logs land under
`.kontourai/server-scenario/<exact-source-SHA>/<run-id>/`. A receipt records the
source SHA, harness identity and server bundle digest, hardware/Node/load,
spawn-to-listening-handshake and spawn-to-Home-boot times, HTTP response bytes
and latency through JSON parsing, and in-server event-loop delay p50/p99/max
with sample counts at 1 ms resolution. Startup, Home boot, 60-second idle,
detail, transcript page and list phases each have CPU time and RSS samples.
Idle and post-workload samples include descendant process counts. Idle has no
HTTP polling: its CPU delta and observed inbound request count describe the
idle cost; CPU time is not a hardware wakeup count. Instrumentation adds
overhead. Before each HTTP or idle action, reset waits for a real post-reset
histogram observation so the monitor is primed before the action starts. A
sample waits for an observation newer than its request; an empty histogram or
an expired probe never becomes a timing sample. Each probe has a 30-second
parent monotonic deadline. The child uses the remaining budget to bound its
local observation work; IPC transit does not extend the parent's deadline.
For phases that reset the probe, CPU, elapsed time and histogram measurements
span reset handling through the actual sample observation, including reset
priming and sampler settlement. HTTP `latencyMs` measures the action through
JSON parsing and excludes those settlement steps. Startup is sampled after the
listening handshake without a reset; synchronous work before the histogram's
first observation may be absent from its delay sample. Cancellation and
deadline rejection do not establish child
settlement; the scenario's owned-process cleanup remains separately required.
Build and fixture seeding are outside the measured phases; boot uses the empty
home and the read workload follows seeding in that same server.

To compare two revisions, create clean sibling worktrees at pinned commits,
run `npm run dependencies:ci` in each, and use the **same harness** from this
branch: `npm run perf:server-scenario -- --root=/absolute/path/to/worktree`.
The selected tree is rebuilt each time; existing build output is not trusted.
Run at least three samples per SHA on the same quiet host and Node version.
Compare `spawnToReadyMs`, `spawnToBootMs`, each phase's `latencyMs` and
`eventLoopDelayMs`, idle `cpuMs`, and RSS/child counts. Check workload and harness
identity, host load and completed outcome first; retain all samples and report
medians and spread. These observations do not establish a speedup by themselves.
`--out=/absolute/path` selects a receipt directory. `--allow-dirty` is diagnostic
only and records that limit. Linux and macOS are supported; Windows process
inventory is not qualified by this runner.

The [manual workflow](../../.github/workflows/server-scenario.yml) runs this
scenario on a hosted Linux worker and uploads receipts/logs for 30 days.
It has only `workflow_dispatch`, no schedule and no merge-blocking latency gate.

### Weekly engine compatibility

[Engine compatibility](../../.github/workflows/engine-compatibility.yml)
runs on Mondays and on manual dispatch. To reproduce on macOS or Linux
after `npm run dependencies:ci`, run
`node scripts/engine-compatibility.mjs /tmp/engine-compatibility.json`.
It downloads platform binaries into temporary directories with lifecycle
scripts disabled. The [runner](../../scripts/engine-compatibility.mjs)
compares the installed Claude Agent SDK's binary and a fixed Codex control
with each package's current stable release. Equal versions run once.

The [scenario](../../scripts/lib/engine-smoke.mjs) uses the Claude SDK and
Codex app-server with fresh homes, synthetic keys and a loopback model.
It requests a shell tool, declines permission, checks that the refusal
reaches the model, resumes with prior history and interrupts a pending turn.
This checks the engine protocols independently of live accounts, model
quality and Station's UI. No paid model is called.

A failure at either version or during setup fails this scheduled check.
Main Health tracks it separately from PR admission. Check the version and
stage in the job summary. A failure confined to the newer release warrants
investigation before upgrading. A setup failure gives no compatibility
verdict. Only the version and outcome report is uploaded.

### Weekly engine installers

[Engine installers](../../.github/workflows/engine-installers.yml) asks every
Monday, and on manual dispatch, whether
[Station's own install commands](../../scripts/engine-install-check.ts) still
work. On a fresh macOS, Linux and Windows machine it runs each engine's
installer as Station does, then checks that Station finds the program and can
start it; an engine Station has no other start for has to give its version. An
engine that fails gets one second try in a new home, so a short outage does not
count. The table also names the engines without an install command there.

**Red does not mean that `main` is broken.** A vendor changed its installer, or
its server didn't answer. Nothing waits for this workflow: no merge, no queue,
no Nightly. Main: Health keeps its one ticket, which names the engine, the
system and the step that failed, and the next green run closes it.

Whoever maintains the engines' installers (`builtin-acp-engines.ts`,
`native-engine-installs.ts`) looks at that ticket:

1. Start the workflow again by hand, once.
2. Red again: compare the vendor's instructions with our command and correct
   ours, with a changed recipe or, for a new launcher on Windows,
   `windows-cli-invocation.ts`.
3. The vendor's own command is broken too: say so in the ticket and leave the
   recipe. The next green run closes it.

The same jobs fetch GitHub's own tool the way Station does and start it
([`github-tool-check.ts`](../../scripts/github-tool-check.ts)). Red there means a
new pin in `github-tool.ts`.

The jobs start no sign-in and receive no repository secrets. GitHub enforces
[`cache-mode: none`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#cache-mode)
for every job, so a manual or scheduled run can neither restore nor save
Actions caches. The scripts also remove runner settings from the environment
they pass to installers and engines. **Never run this check on a computer
somebody uses.** It runs vendors' installers and requires a disposable
GitHub-hosted runner.

### Idle weight and request overhead

`npm run perf:station-weight` is the per-PR check for Station's weight at rest
and the text and tools it adds to the Claude engine's first request. It runs
the real launcher against a loopback model stub, so it costs no model spend.
It compares with a committed baseline and fails on growth past headroom, on
any budget it could not compare, and when the fixture's `CLAUDE.md` or
`AGENTS.md` does not reach the first request; `--report-only` serves hosts
without a baseline. Its end-to-end test is process-heavy, so the full-regression
workflow runs it on Linux. The [reference](../reference/station-weight.md)
owns its metrics, budgets, baseline recording and gaps.

### Mutation safety and interpretation

`test:mutation:smoke` runs curated source and fixture defects covering rendering, scope and engine identity, repeated reads, storage migration, indexed-event selection, API-base publication, readiness-fixture premises. The readiness cases prove that missing or mismatched decoys fail the fixture premise instead of passing while testing nothing. Select one with `--case=<id>`. The runner registry owns the case inventory; new cases must name the mutation and exact failing assertion. Budget three runs of the target file per case: baseline, injected, and restored.

The runner requires a clean linked worktree, takes an exclusive lock, owns the test process tree, and retains baseline/injected/restored logs and recovery bytes under `.kontourai/test-mutations/`. An import error, missing test, wrong root, timeout, truncated output, or unrelated failure is not catch evidence. Restoration only replaces the exact injected bytes; intervening edits are preserved. After an abnormal interruption, inspect the record and run `npm run test:mutation:smoke -- --recover=<path/to/recovery.json>` on the same revision. Recovery refuses a live owner and verifies original bytes against git. Run the case again after recovery.

The mutation suite is deliberately focused and opt-in. Its runner safety and policy catch tests run in ordinary focused verification; the application mutations themselves are not injected during general CI or while another process owns the worktree. Those catch tests also apply every registered edit in memory and check that its named test still exists, so a case that no longer matches the source fails on the change that moved it. That does not show the assertion still catches the defect: after repairing a case, run it.

## Actions workflow inventory

Dependency advisory scans are not part of PR, merge-queue or Nightly feature
verification. Nightly publishers check a
[separate decision](dependency-security.md#nightly-publication). The central scheduled scan retains one assigned actionable tracker;
Stable RC/final publication runs a fresh exact-source audit using trusted policy.
This does not remove secret scanning, dependency review, signatures, integrity or
functional checks. See [dependency security](dependency-security.md#where-the-scan-runs).

Routine documentation readiness runs repository-validation suites, including
actual ledger/capture freshness, links, generated artifacts and public-content
checks. The impact, freshness-policy and review-note framework suites use
disposable fixtures; they run through affected selection for tooling/schema
changes and full qualification, rather than every readiness invocation.
Dependency/runtime changes retain full-test escalation. This removes repeated
framework testing without treating stale repository documentation as valid.

On open PRs, title and body edits run only `PR title status publisher` in `PR: CI`.
Edits after closure skip the publisher and leave the title status unchanged.
The publisher sets the `PR title policy` commit status to pending,
then success or failure after live validation. Trusted workflow code validates
all open main-target PRs sharing that exact head; a truncated inventory fails.
Publishers serialize by SHA and never wait for source jobs or install dependencies. Source pushes and base retargets still run the
source checks. On metadata-only events the skipped source aggregate has a
different name, so it cannot replace a failing `fast-checks` result, which the
required `Source verification policy` context reconciles.
The `PR title policy` status is required before queue admission. Its merge-group
job acknowledges that admission; it does not revalidate titles after enqueue.
That merge-group acknowledgment POST retries explicit HTTP 500, 502, 503 and 504
responses at most twice, after 100ms and 200ms, within one 30-second operation
budget. Every attempt publishes the same context and verdict on the same
candidate SHA. Other HTTP errors, malformed responses, network failures and
budget exhaustion remain failures. PR metadata reads and publications do not
use this retry, so a delay cannot extend a previously validated mutable title
verdict. The workflow's existing failure fallback remains authoritative when
publication fails; no source job or candidate is rerun by this handling.

`Repo: Superseded PR checks` runs when `PR: CI` is requested and when a
same-repository main-target PR closes merged. The merged-close path retires
qualified optional delivery as described below. It accepts the queue-only
`Cold Home first paint` job on a PR only when GitHub reports it skipped. On a new CI request, it reads the
current same-repository PR head and cancels queued, pending or running checks for older
heads in CI, iOS, Windows, security, Gallery and Docs kit workflows. Each
cancellation rechecks the PR head and run attempt. The PR-head path never cancels
merge-group, main-push, manual diagnostic or publication runs.

A new merge-group Source request also retires older candidates for the
same leading PR, only when a live GitHub queue ref and GitHub's merge-queue entry
bind the replacement commit and its base to the current same-repository PR head.
Retirement covers the queued, pending or running merge-group run of any
workflow (present or future) on an older candidate commit, not only Source.
GitHub does not document it, but run history (2026-11-04 to 11-15) shows every
group in flight at a direct push to main, such as a deploy-ledger commit,
discarded and rebuilt on the new tip; before this, the dead group's other runs
ran to completion for nothing. The repository-wide run listing must account
for every run. GitHub's count can disagree with the returned page while a new
group's runs are created, so a truncated, changing or duplicated listing is
read up to three times in all, two seconds apart; if it stays inconsistent the
pass warns, cancels nothing and succeeds, and the next queue event retries.
The merged-PR path keeps an incomplete inventory fatal.
A run is retired only if its candidate is older than the replacement and names
the same PR; another PR's group built on the dead commit waits for that PR's
own replacement request.
The entry identity and source binding are re-read before each cancellation.
This supports squash candidates: the raw PR head need not be an ancestor of the
synthetic commit. A missing, mismatched, changed or unmergeable entry cannot
authorize retirement. GraphQL errors remain errors, not an empty queue.
The old queue ref must be absent or point elsewhere. Complete job inventories and fresh owner/run/attempt/ref reads
fence each normal cancellation; an active old ref, changed owner or attempt,
unknown runner metadata or API failure prevents it. This path can normally
cancel an assigned runner doing obsolete work, but never force-cancels. A 202
is a request, not terminal settlement. A 409 refusal, here and when retiring a
merged PR's optional delivery runs, cancels nothing and is reported as a
warning; the pass continues. A retired run of a dead candidate reports
`cancelled` only on that candidate's commit: `Main: Health` and the main-only
trackers ignore queue branches, and the source status publisher reads only
Source runs, which were already retired. It never cancels a live candidate's
runs or replaces any regression result with success.

After a change to this path, check the job's recent failure causes
(`gh run list --repo kontourai/station --workflow pr-ci-supersession.yml
--status failure`, then each run's log) and that no `cancelled` merge-group run
sits on a commit that reached main (compare `head_sha` of
`actions/runs?event=merge_group` runs concluded `cancelled` against
`git rev-list origin/main`).

For the one-candidate throughput trial and its before/after measurements, use
[the throughput epic](https://github.com/kontourai/station/issues/3101). The live
ruleset is the configuration authority; fewer speculative builds do not prove
higher delivery throughput.

Missing PR attribution leaves ordinary PR runs alone; API failures stop the sweep. GitHub has no atomic head-conditional
cancellation API, so the final head read bounds rather than eliminates the race
with a concurrent force-push. Existing per-SHA concurrency groups remain in
place to prevent delayed events from cancelling newer-head checks (#1445).
The sweep checks out only the workflow's trusted revision and installs no
dependencies. Its owner is `scripts/pr-ci-supersession.mjs`.

The merge queue fast-forwards main to the candidate it tested, so a queue
landing's push would repeat the merge-group verdict on the same SHA. On a
main push, `PR: CI` still runs its classifier, then
`scripts/ci-merge-group-verdict.mjs` skips the heavy lane only when the newest
merge-group run for that exact SHA succeeded, its queue base equals the push's
`before`, and its `fast-checks` and `Merge-queue regression` jobs succeeded.
That proof covers one landing only. If an earlier landing is still unproven, the
lane runs over both ([main landings](#landing-without-the-merge-queue)).
Direct or admin pushes, pushes carrying several queue entries, and any API
error or unexpected response keep the classifier's full lane. Every answer an
ordinary push cannot produce (a failed, refused or unreadable lookup, a
truncated listing, an unrecognized queue branch, a missing or duplicated
required job) also raises a warning annotation, so a condition that repeats on
every push cannot end the saving unnoticed; the `classify` job declares
`actions: read` for it rather than relying on the repository being public. The push run
still concludes, so `Main: Qualify landed repair` and the dogfood reconcile,
which read a successful push run for the exact main SHA, keep working.
`PR: Docs kit` has no push trigger: its merge-group run is a superset of a
push run and nothing consumes a main-push result; the next merge-group run
checks the whole corpus, including any commit that reached main outside the
queue. `PR: Secret scan` scans the history reachable from the PR merge ref
and again from the merge queue candidate. Its main-push scan also covers
bot ledger commits that bypass the queue. `Main: Health` tracks that result.

### Verify and recover the secret scan

Before requiring `Secret Scan / gitleaks` on main or changing the scanner,
run **Tool: Secret scan controls** from Actions on the reviewed revision.
It uses a temporary Git repository and Station's scanner configuration.
The clean history must pass. The second scan must find the deleted synthetic
sample in its original commit and redact it. Neither a scanner error nor a
missing finding passes. The diagnostic has its own job name and cannot
satisfy the production check. When updating the shared workflow pin, match
its Gitleaks release and verify the Linux archive digest in the diagnostic.

Check the production job on both the PR and the queue candidate, including
docs-only changes. Confirm that it scanned the intended history. A missing
job can indicate a trigger, concurrency or reusable workflow problem.
Inspect the event, ref and job annotations before retrying. For runner or
download failures, retry only the affected run after resolving the cause.
If the queue dropped the PR, confirm the head and checks before requeuing.

Treat a possible credential as private. Follow the [security policy](../../SECURITY.md),
revoke or rotate exposed credentials and remove them from the affected
history. A later deletion leaves the original commit in scope. Never paste
a finding into a PR or relax the allowlist to unblock a merge. Keep push
protection enabled. If a required check stops reporting, restore the
reviewed workflow and job name, then verify both events before resuming
normal admission.

### Scheduled workflow failures

Every scheduled workflow's red run opens or updates one issue. `Main: Health`
is the only reporter: it watches each scheduled workflow by name and keeps one
tracker per workflow, titled `Main pipeline red: <workflow name>` and labelled
`bug` and `P1`, plus `ci:red` once the owner has created that label (until
then trackers open unlabelled with it and the job log says so). The tracker is
found with one consistent listing of the issues the workflow bot opened, not a
scan of every issue or a search; report and close runs for one workflow share
a concurrency group, so a second red reads the first one's tracker. When
several trackers with one title are open, the oldest is kept and the others
are closed as duplicates; a tracker closed as a duplicate is never reopened.
In `main-health.yml` and `container-smoke.yml`, a job holding any write scope
checks out only the default branch, without credentials (a test pins this for
those two files; release, Nightly and TestFlight jobs elsewhere legitimately
check out the exact source they build). Only an issue whose body Main: Health wrote (its marker, or the `Workflow:
<name>` line) counts as a tracker, so a bot issue a person renamed to a
tracker title is neither reused nor closed. A tracker closed as not planned is
reopened by the next red: to stop watching a workflow, remove it from the
watch list. Only exact titles match: a tracker a person renamed,
or the tracker of a workflow that was renamed, is left as it is and the next
red opens a new one. Its body is rewritten for each red run with the run URL, trigger, head
SHA, failing jobs and steps, and up to 15 failing annotation lines, so an
agent can start from the issue alone. Comments follow the
[comment policy](../../scripts/main-health-comment-policy.mjs): a new comment
only when the failure changes, the tracker reopens, or a day has passed. The
next fully green run closes it once the green has held: a tracker stays
open while the workflow had a red run on `main` in the preceding day, and a
red within a day of a close reopens it without a comment. Replaying
2026-10-17..11-16 this cut tracker comments from 199 to 129 (Main:
Qualification health from 66 to 20, Nightly from 40 to 20); opening is
never delayed.

For `PR: Windows`, Main Health requires the landing range, portable floor and
landing verdict to pass on the same attempt of a push to `main`. Only the
PR input classifier may skip. A green verdict with a skipped floor leaves
the tracker open, even if the merge queue already verified that commit.

For `Main: Daily-driver baseline`, the baseline, Chromium, WebKit, speech and
Keychain jobs must all pass in one attempt. Only `packaged-start` may skip.
A manual packaged start runs separately and has its own tracker with the
suffix `(packaged start)`. Each mode can clear only its own tracker. The
one-day hold still covers the whole workflow.

Known gap: the failure and success jobs of one workflow share a concurrency
group, so a newer queued job replaces an older pending one. A failure that is
followed by a success before it could be reported is not reported, when no
tracker exists yet.

A cancelled run is attributed from its jobs' annotations. Only a person's
cancel ("The run was canceled by @…") and a run superseded in its concurrency
group ("Canceling since a higher priority waiting request for … exists") write
nothing. Main Health reports jobs that never acquired a runner, lost their
runner or exceeded the job time limit. GitHub may mark a timeout as
`cancelled`. The tracker identifies it from the maximum execution time
annotation and quotes the limit. An unexplained cancellation also opens a
tracker. The one-day hold checks run conclusions only, so it counts
`failure`, `timed_out` and `startup_failure` but excludes `cancelled` even
when a job timed out.

Watched workflows also report pushes and manual runs on `main`. For example,
`Main: Room copy across operating systems` checks whether separate runners can
exchange a Room copy after a change to the transfer code or workflow.
For Room copy, Main Health reads the jobs from the triggering attempt. If
every unsuccessful job was cancelled before any step ran, has no assigned
runner and carries only GitHub’s hosted runner acquisition failure, Main
Health warns that Room copy was not checked. It leaves any existing tracker
unchanged. A failed job alongside that cancellation still opens or updates
the tracker.

A schedule that stops firing is a failure as well. On every Main: Health run,
its `overdue-schedules` job reads each watched scheduled workflow's cron from
the workflow file, takes the longest gap between firings as the interval, and
opens the same tracker with a "has not run on its schedule since …" body when
both the newest scheduled run and the commit that last changed the file's cron
lines (when the current schedule took effect) are older than max(2 × interval,
20 h), so a cron that just landed or changed gets one full tolerance first and
an unrelated edit to the file does not postpone detection. GitHub fires
this repository's schedules late and sparsely (largest gaps measured
2026-10-17..11-16: 10.8 h for hourly crons, 15.8 h for six-hourly, 28.6 h for
daily, 170 h for weekly), so the tolerance is 20 h, 20 h, 48 h and 14 days.
Browser journeys use 30 hours so a missed night is visible before the next run.
Only a successful scheduled run can close a tracker opened for a missed
schedule. For the [dependency audit](dependency-security.md), the overdue
notice preserves the last failure. Recovery requires the npm scan, Cargo scan
and native decision upload to succeed in the same `audit` job and run attempt.
Main: Health checks the scheduled run's creation time against the cron tolerance
and applies the usual one-day hold after a failure.

The check runs only when Main: Health runs, that is when some watched workflow
completes on `main`. Hourly `Nightly` and `Repo: Starved PR report` and every
main push's secret scan normally trigger it many times a day; on a day when
no watched workflow completes on `main` at all, nothing checks, and the next
completion catches up on every overdue schedule at once. Each schedule is
checked on its own; a failed check does not stop the others, and the job then
fails once, naming what it could not check. Main: Health cannot watch itself,
so when any of its jobs fails, a final job opens or rewrites one `Main: Health
could not run` issue, closed by hand once Main: Health runs green again. A
label API failure never stops a tracker: it opens with `bug` and `P1` and says
the label could not be checked.

`scripts/__tests__/scheduled-failure-reporting.test.ts` refuses a scheduled
workflow that is neither watched nor on its justified allowlist: `Main:
Qualification`, whose repair episode and health trackers report it. An
allowlist entry for a workflow that is gone or no longer scheduled fails the
test.

### Main: Guardian (`PR: CI` push failures)

[`.github/workflows/main-guardian.yml`](../../.github/workflows/main-guardian.yml)
(**Main: Guardian**) watches completed canonical `push`-to-`main` runs of
**PR: CI** (`workflow_run`, filtered to `branches: [main]`, plus manual
`workflow_dispatch` with `run_id`) with least-privilege `contents: read`,
`actions: read`, and `issues: write` under concurrency group
`main-guardian-main` (`cancel-in-progress: false`).

- On `failure` or `timed_out`, [`scripts/main-guardian-incident.mjs`](../../scripts/main-guardian-incident.mjs)
  (`record-failure`) consumes `@kontourai/plumb/incident` (`collectGitHubCiIncident`,
  `formatCiIncidentMarker`) and `@kontourai/plumb/lease` (`GitHubIssueLeaseStore`,
  `escalateCiIncident`) to collect a bounded `ci-incident/v1` packet (failed
  jobs and steps, token-redacted log tails, last green `main` SHA, suspect
  commits and PR numbers), upload it as a 14-day workflow artifact, and
  maintain the issue under Plumb's default `plumb:ci-incident` label.
  Station also applies `ci:red`, `bug`, and `P1`. Manual dispatch checks the
  source run's identity, repository, event, branch and conclusion before
  publishing evidence. The intake waits for the issue to appear in GitHub's
  label index before releasing its lease. A failed readback fails the workflow.
- On `success`, `record-green` looks for matching open episodes. It requires
  the current main tip, a verified Nightly source receipt for that exact SHA,
  non-provisional fast checks, a successful job for each failed job name
  across the episode (including Plumb's `recoveryJobNames`) and proof that
  the failed commit is an ancestor. Incomplete recovery evidence blocks
  closure. Guardian checks Plumb's trusted issue number against a direct
  read, compares the issue body and rechecks the main tip before writing.
  Plumb requires a closed tracker and a verifier comment from
  `github-actions[bot]`. This identity is shared across workflows that use the
  repository token. Limit issue write permissions to trusted workflows.
  If someone closes an unverified tracker, reopen that issue before
  retrying intake. Creating a replacement would lose prior job requirements
  and active leases. Reconcile duplicate trackers before resuming.
  GitHub offers no atomic check-and-close operation. Skipped, unrelated or older
  successes leave the issue open. A changed job name or inconclusive proof
  requires operator review. A matching job name alone cannot prove that an
  individual failing test ran again.

The [Guardian decision](../decisions/ci-guardian.md) describes the
observation period and the evidence required before changing the queue.
The [official plugin](https://github.com/kontourai/station-plugins/tree/main/plugins/ci-guardian)
starts offline. Configure its private GitHub CLI connection and allow the
repository to discover the issue. The workflow records
evidence and recovery. A person still owns remediation.

The sidebar names below describe the primary trigger or delivery family.
`PR:` checks can also run on main pushes or a main schedule; `Main:` qualification runs every six hours or by manual dispatch. `Repo:` identifies housekeeping even when scheduled
or driven by PR events. `Tool:` identifies dispatch-only diagnostics and
maintenance. Manual publication retains `Release:`; `Nightly` keeps its name.
Schedules below are cron expressions in UTC; path filters and job admission
still apply. Renaming a workflow does not change its required job contexts.

Reusable workflows inherit their caller family when it is shared. Two have
callers in several families: `Main: Full qualification` serves main,
release and manual PR CI qualification; `Release: TestFlight delivery` serves
release, Nightly and the internal TestFlight tool. Their names describe their
shared authority rather than implying one exclusive caller. Portable archives
also serve release/Nightly callers and the shared delivery-validation workflow.

| Workflow file | Previous sidebar name | Sidebar name | When it runs |
| --- | --- | --- | --- |
| [`pr-ci-supersession.yml`](../../.github/workflows/pr-ci-supersession.yml) | — | **Repo: Superseded PR checks** | after a source `PR: CI` run is requested (metadata-only runs skip at job level); same-repository main-target PR merged close. |
| [`add-to-project.yml`](../../.github/workflows/add-to-project.yml) | Add issue to org project | **Repo: Add to project** | issue events: opened, reopened, closed. |
| [`agent-context-budget.yml`](../../.github/workflows/agent-context-budget.yml) | — | **PR: Agent context budget** | PR events, including label changes. |
| [`android-test.yml`](../../.github/workflows/android-test.yml) | Android Tests | **Main: Android tests** | after `Main: Android build`; manual dispatch. |
| [`backlog-priority-policy.yml`](../../.github/workflows/backlog-priority-policy.yml) | Backlog disposition policy | **Repo: Backlog policy** | UTC schedule: `23 13 * * *`; manual dispatch. |
| [`bubblewrap-kernel.yml`](../../.github/workflows/bubblewrap-kernel.yml) | — | **Tool: bubblewrap kernel legs** | manual dispatch. |
| [`browser-journeys.yml`](../../.github/workflows/browser-journeys.yml) | Browser journeys result | **Main: Browser journeys** | daily at 07:37 UTC (`37 7 * * *`) and manual dispatch on main. |
| [`browser-specs.yml`](../../.github/workflows/browser-specs.yml) | Browser specs result | **Tool: Browser specs** | manual dispatch from `main`. |
| [`build-android.yml`](../../.github/workflows/build-android.yml) | Build Android verification artifact | **Main: Android build** | main pushes (path filtered); manual dispatch. |
| [`build-ios.yml`](../../.github/workflows/build-ios.yml) | Build iOS verification artifact | **PR: iOS build** | PR events (build skipped for drafts and the unarmed release PR); merge queue; main pushes (classifier-filtered: UI-only landings, and native ones the merge queue did not build); manual dispatch. |
| [`ci-extended.yml`](../../.github/workflows/ci-extended.yml) | CI Extended | **Tool: CI extended** | manual dispatch. |
| [`ci.yml`](../../.github/workflows/ci.yml) | CI | **PR: CI** | PR events; merge queue; main pushes (heavy lane skipped when the merge queue already verified that exact SHA and base); manual dispatch. |
| [`container-smoke.yml`](../../.github/workflows/container-smoke.yml) | Container smoke | **Main: Container smoke** | main pushes; manual dispatch. |
| [`daily-driver.yml`](../../.github/workflows/daily-driver.yml) | Tool: Daily-driver baseline | **Main: Daily-driver baseline** | Tuesdays at 05:17 UTC (`17 5 * * 2`) and manual dispatch, which can also run only the packaged macOS app's start. |
| [`dated-todo-sweep.yml`](../../.github/workflows/dated-todo-sweep.yml) | Dated TODO sweep | **Repo: Dated TODO sweep** | UTC schedule: `41 4 * * 1`; manual dispatch. |
| [`dependency-advisory.yml`](../../.github/workflows/dependency-advisory.yml) | Scheduled dependency advisory floor | **Repo: Dependency advisory** | UTC schedule: `23 2,8,14,20 * * *`; manual dispatch. |
| [`delivery-validation.yml`](../../.github/workflows/delivery-validation.yml) | — | **Delivery validation** | selected after PR core checks; all families after scheduled full qualification. |
| [`desktop-clean-checkout.yml`](../../.github/workflows/desktop-clean-checkout.yml) | Desktop clean-checkout build | **PR: Desktop clean checkout** | reused by `Delivery validation`; manual dispatch. |
| [`desktop-rust.yml`](../../.github/workflows/desktop-rust.yml) | Desktop Rust tests | **PR: Desktop Rust** | reused by `Delivery validation`; manual dispatch. |
| [`docs-freshness-sweep.yml`](../../.github/workflows/docs-freshness-sweep.yml) | Documentation freshness sweep | **Repo: Docs freshness sweep** | UTC schedule: `37 5 * * *`; manual dispatch. |
| [`docs-kit.yml`](../../.github/workflows/docs-kit.yml) | Main: Docs kit | **PR: Docs kit** | PR events; merge queue; manual dispatch. |
| [`ecosystem-packaging.yml`](../../.github/workflows/ecosystem-packaging.yml) | Ecosystem packaging dry-run | **PR: Ecosystem packaging** | reused by `Delivery validation`; manual dispatch. |
| [`focused-tests.yml`](../../.github/workflows/focused-tests.yml) | — | **Tool: Focused tests** | manual dispatch on main for a public branch of this repository. |
| [`fresh-home-walkthrough.yml`](../../.github/workflows/fresh-home-walkthrough.yml) | Fresh-home walkthrough | **Nightly: Fresh-home walkthrough** | UTC schedule: `0 10 * * *`; manual dispatch. |
| [`full-regression.yml`](../../.github/workflows/full-regression.yml) | Hosted full regression | **Main: Full qualification** | reused by `Main: Publish packages`, `Main: Qualification`, `PR: CI`, `Release: Publish`, `Release: Stage`. |
| [`gallery-pr-check.yml`](../../.github/workflows/gallery-pr-check.yml) | Gallery PR check | **PR: Gallery** | PR events, capturing the head merged into the current base (skipped for drafts, the unarmed release PR, and unarmed PRs under `STATION_PR_HEAVY_CHECKS=when-armed`); merge queue (capture skipped). |
| [`install-smoke.yml`](../../.github/workflows/install-smoke.yml) | Portable Install Smoke | **PR: Install smoke** | reused by `Delivery validation`; manual dispatch. |
| [`interactive-workspace-performance.yml`](../../.github/workflows/interactive-workspace-performance.yml) | Interactive Workspace Performance | **Tool: Interactive workspace performance** | manual dispatch. |
| [`internal-testflight.yml`](../../.github/workflows/internal-testflight.yml) | Internal iOS TestFlight cohort | **Release: Internal TestFlight cohort** | manual dispatch. |
| [`ios-rust-cache-warm.yml`](../../.github/workflows/ios-rust-cache-warm.yml) | Warm iOS Rust build cache | **Nightly: iOS Rust cache** | main pushes (path filtered); UTC schedule: `23 5 * * *`; manual dispatch. |
| [`issue-lifecycle.yml`](../../.github/workflows/issue-lifecycle.yml) | Issue lifecycle | **Repo: Issue lifecycle** | opened and reopened issues, `needs:reporter` label additions and reporter comments on issues carrying that label. |
| [`landing-automation.yml`](../../.github/workflows/landing-automation.yml) | Landing automation | **Repo: Landing automation** | PR events; after `PR: CI`. |
| [`main-guardian.yml`](../../.github/workflows/main-guardian.yml) | — | **Main: Guardian** | after `PR: CI` `push` runs on `main`; manual dispatch. |
| [`main-health.yml`](../../.github/workflows/main-health.yml) | Main pipeline health | **Main: Health** | after `Nightly`, `Nightly: Gallery`, `Main: Qualification health`, `Main: Container smoke`, `Main: Daily-driver baseline`, `Main: Browser journeys`, `Main: Engine compatibility`, `Weekly: Engine installers`, `PR: Secret scan`, `Repo: Dependency advisory`, `PR: Security analysis`, `Main: Android tests`, `PR: iOS build`, `PR: Windows`, `Repo: Docs freshness sweep`, `Repo: Backlog policy`, `Repo: Dated TODO sweep`, `Repo: Starved PR report`, `Repo: Duplicate sweep`, `Nightly: Fresh-home walkthrough`, `Nightly: iOS Rust cache`, `Main: Seatbelt kernel legs`, `Main: Room copy across operating systems`, filtered to runs on `main`. |
| [`main-qualification.yml`](../../.github/workflows/main-qualification.yml) | Main qualification | **Main: Qualification** | UTC schedule: `17 */6 * * *`; manual dispatch. |
| [`native-store-preflight.yml`](../../.github/workflows/native-store-preflight.yml) | Native store credential preflight | **Tool: Native store preflight** | manual dispatch. |
| [`nightly-fleet-staging.yml`](../../.github/workflows/nightly-fleet-staging.yml) | Nightly fleet staging | **Nightly: Fleet staging** | reused by `Nightly`. |
| [`nightly-gallery.yml`](../../.github/workflows/nightly-gallery.yml) | Nightly gallery | **Nightly: Gallery** | UTC schedule: `30 7 * * *`; manual dispatch. |
| [`nightly-native-cohort.yml`](../../.github/workflows/nightly-native-cohort.yml) | Nightly native cohort | **Nightly: Native cohort** | reused by `Nightly`. |
| [`nightly-native-stage.yml`](../../.github/workflows/nightly-native-stage.yml) | Nightly native staging | **Nightly: Native staging** | reused by `Nightly`. |
| [`nightly.yml`](../../.github/workflows/nightly.yml) | Nightly | **Nightly** | UTC decision schedule: `47 * * * *`; six-hour minimum publication interval; manual dispatch. |
| [`node-pty-prebuilds.yml`](../../.github/workflows/node-pty-prebuilds.yml) | node-pty Linux prebuilds | **Tool: node-pty prebuilds** | manual dispatch. |
| [`pages.yml`](../../.github/workflows/pages.yml) | GitHub Pages | **Main: Pages** | main pushes (path filtered); manual dispatch. |
| [`portable-nightly-publish.yml`](../../.github/workflows/portable-nightly-publish.yml) | Portable server Nightly publication | **Nightly: Portable publication** | reused by `Nightly`; manual dispatch. |
| [`portable-server-archives.yml`](../../.github/workflows/portable-server-archives.yml) | Portable server archives | **PR: Portable archives** | reused by `Delivery validation` and `Nightly: Portable publication`; manual dispatch. |
| [`pr-duplicate-sweep.yml`](../../.github/workflows/pr-duplicate-sweep.yml) | PR duplicate sweep | **Repo: Duplicate sweep** | UTC schedule: `27 */6 * * *`; manual dispatch. |
| [`publish-packages.yml`](../../.github/workflows/publish-packages.yml) | Publish Packages | **Main: Publish packages** | main pushes; manual dispatch. |
| [`publish-release.yml`](../../.github/workflows/publish-release.yml) | Publish Station release | **Release: Publish** | manual dispatch. |
| [`qualification-after-repair.yml`](../../.github/workflows/qualification-after-repair.yml) | Qualify landed repair | **Main: Qualify landed repair** | after `PR: CI` runs on `main`. |
| [`qualification-repair.yml`](../../.github/workflows/qualification-repair.yml) | Qualification repair | **Main: Qualification repair** | after `Main: Qualification`; manual dispatch. |
| [`recover-terminal-capacity-owner.yml`](../../.github/workflows/recover-terminal-capacity-owner.yml) | Recover terminal physical-host capacity owner | **Tool: Recover terminal capacity owner** | manual dispatch. |
| [`release-advisory.yml`](../../.github/workflows/release-advisory.yml) | Release dependency advisory gate | **Release: Dependency advisory gate** | reused by `Nightly`, tagged staging, protected release publication, manual npm publication and TestFlight. |
| [`release.yml`](../../.github/workflows/release.yml) | Stage Station release | **Release: Stage** | `v*` tag pushes. |
| [`room-copy-platforms.yml`](../../.github/workflows/room-copy-platforms.yml) | — | **Main: Room copy across operating systems** | Path-filtered pushes to main and manual runs. |
| [`seatbelt-kernel.yml`](../../.github/workflows/seatbelt-kernel.yml) | Tool: Seatbelt kernel legs | **Main: Seatbelt kernel legs** | main pushes (path filtered); manual dispatch. |
| [`secret-scan-controls.yml`](../../.github/workflows/secret-scan-controls.yml) | — | **Tool: Secret scan controls** | manual dispatch. |
| [`secret-scan.yml`](../../.github/workflows/secret-scan.yml) | Secret Scan | **PR: Secret scan** | PR events, merge queue, main pushes and manual dispatch. |
| [`security-analysis.yml`](../../.github/workflows/security-analysis.yml) | Security analysis | **PR: Security analysis** | PR events and merge queue (dependency review; CodeQL reported skipped); main pushes (coalesced CodeQL); UTC schedule: `11 9 * * *`; manual dispatch. |
| [`source-availability.yml`](../../.github/workflows/source-availability.yml) | Source availability | **Main: Source availability** | main pushes. |
| [`starved-pr-report.yml`](../../.github/workflows/starved-pr-report.yml) | Starved pull request report | **Repo: Starved PR report** | UTC schedule: `17 * * * *`; manual dispatch. |
| [`testflight-delivery.yml`](../../.github/workflows/testflight-delivery.yml) | Deliver iOS TestFlight channel | **Release: TestFlight delivery** | reused by `Nightly: Native cohort`, `Nightly: Native staging`, `Release: Stage`, `Release: Internal TestFlight cohort`. |
| [`windows-pr-verification.yml`](../../.github/workflows/windows-pr-verification.yml) | Windows PR Verification | **PR: Windows** | PR events (skipped for drafts, the unarmed release PR, unarmed PRs under `STATION_PR_HEAVY_CHECKS=when-armed`, and ordinary PRs whose classifier confirms no Windows-specific inputs unless `full-checks` is set); merge queue; main pushes (floor skipped when the merge queue already verified that exact SHA). |
| [`windows-vitest-diagnostic.yml`](../../.github/workflows/windows-vitest-diagnostic.yml) | Windows Full Vitest Diagnostic | **Tool: Windows full vitest diagnostic** | manual dispatch. |

### Retirement candidates for owner review

These are candidates, not retirement decisions. No workflow was deleted,
disabled or re-enabled. The seven-day counts are the dated inventory in
[epic #3101's latest inventory comment](https://github.com/kontourai/station/issues/3101),
ending 2026-10-03; zero recent runs does not prove a reusable or release
workflow is obsolete. Disabled state was checked through the Actions REST API.

| Candidate | Reason / decision needed |
| --- | --- |
| `Tool: CI extended` | Zero runs in the dated seven-day inventory; confirm continued need. Manual-only; confirm owner and ongoing diagnostic/delivery use. |
| `Main: Full qualification` | Zero runs in the dated seven-day inventory; confirm continued need at its callers. |
| `Tool: Interactive workspace performance` | Zero runs in the dated seven-day inventory; confirm continued need. Manual-only; confirm owner and ongoing diagnostic/delivery use. |
| `Release: Internal TestFlight cohort` | Zero runs in the dated seven-day inventory; confirm continued need. Manual-only; confirm owner and ongoing diagnostic/delivery use. |
| `Tool: Native store preflight` | Zero runs in the dated seven-day inventory; confirm continued need. Manual-only; confirm owner and ongoing diagnostic/delivery use. |
| `Nightly: Fleet staging` | Zero runs in the dated seven-day inventory; confirm continued need at its callers. |
| `Nightly: Native cohort` | Zero runs in the dated seven-day inventory; confirm continued need at its callers. |
| `Nightly: Native staging` | Zero runs in the dated seven-day inventory; confirm continued need at its callers. |
| `Tool: node-pty prebuilds` | Zero runs in the dated seven-day inventory; confirm continued need. Manual-only; confirm owner and ongoing diagnostic/delivery use. |
| `Nightly: Portable publication` | Zero runs in the dated seven-day inventory; confirm continued need at its callers. |
| `Release: Publish` | Zero runs in the dated seven-day inventory; confirm continued need. Manual-only; confirm owner and ongoing diagnostic/delivery use. |
| `Tool: Recover terminal capacity owner` | Zero runs in the dated seven-day inventory; confirm continued need. Manual-only; confirm owner and ongoing diagnostic/delivery use. |
| `Release: Stage` | Zero runs in the dated seven-day inventory; confirm continued need. |
| `Release: TestFlight delivery` | Zero runs in the dated seven-day inventory; confirm continued need at its callers. |
| `Tool: Windows full vitest diagnostic` | Zero runs in the dated seven-day inventory; confirm continued need. Manual-only; confirm owner and ongoing diagnostic/delivery use. |

The hosted inventory also lists **Debug SARIF capture** as disabled with zero
recent runs, but `debug-sarif-capture.yml` is absent from this checkout. It needs
an owner decision in hosted settings, not a source rename. GitHub-generated
**Dependabot Updates**, **Dependency Graph**, and **pages-build-deployment**
are provider-managed entries, not checked-in workflows; leave their names to
GitHub.

The workflow contract test parses every checked-in `workflow_run.workflows`
reference against the current top-level names. It protects downstream triggers
from silently going dormant after a rename; job names and filenames remain
separate identities.

### Investigate repeated CI failures

When several unrelated PRs fail the same source scan, compare the offending
file on the PR head and current main. On a PR the `Repository source scans`
job reads the PR head and is advisory; the merge queue runs it on the queued
candidate and requires it. Reproduce the named test on the composed candidate
in an isolated worktree. If main already contains the fix and the composed
test passes, avoid pushing a main-only refresh that restarts every PR check.
Keep genuine regressions and required failures blocking.

For TypeScript edits, `npm run gate:for -- <paths>` shows a shortest static
import path from the shell or Home to each reachable changed module. Inspect
new value imports along the path. Use type-only imports where no value is
needed and load optional UI when invoked. Dynamic imports, bundler chunking
and runtime requests can change the result. Measure
[Cold Home first paint](development.md#cold-home-first-paint) before arming.
An absent path gives no assurance about the byte or request budget.

## Affected-test selection accuracy

After failed [main qualification](../../.github/workflows/main-qualification.yml),
open the **selection-accuracy** job summary and its 90-day JSON artifact.
The [report](../../scripts/selection-accuracy.mjs) matches a successful
merge queue run on the same commit and base, then compares its fast-checks
plan with failing Vitest files from the qualification attempt. It reads the
existing job manifests. It runs no tests and changes no verdict.

- **Selected** means the file was in the plan. Check the shard receipt
  before concluding a particular test ran.
- **Missed** means a failing file was absent from a plan with no full-suite
  deferral. Check the same failure on the base before attributing a regression.
- **Deferred** means the file was absent and the plan explicitly left
  broader verification to full qualification.

A partial report counts only supported failures. Missing or expired plans,
mismatched revisions and runs without attributable Vitest failures are
inconclusive. Browser journeys, infrastructure errors and unexplained jobs
cannot establish a miss. The report samples failed qualifications only, so
it cannot estimate the fraction of all changes that selection catches.

## CI health history

[`scripts/ci-health.mjs`](../../scripts/ci-health.mjs) recomputes the capacity
and merge-queue baseline for [epic #3101](https://github.com/kontourai/station/issues/3101).
It requires authenticated `gh` and local, non-shallow `origin/main` history.
Fetch `origin/main` before measuring recent ledger changes; the command reads
that ref without checking out or advancing local `main`.

```bash
npm run ci:health -- --hours=6
npm run ci:health -- --since=2026-10-01T00:00:00Z --until=2026-10-02T00:00:00Z --json
npm run ci:health -- --hours=6 --record --issue=<n>
npm run ci:health -- --history --issue=<n>
```

The default window is the last 24 hours; `--since` and `--hours` are alternatives.
`--repo=owner/name` selects another repository, but its ledger measurement
requires the exact same local origin owner/name on GitHub. Default output is
Markdown; `--json` emits one snapshot object. Recording is explicit: `--record --issue=<n>` appends a
human summary and fenced JSON snapshot to that issue through REST. There is no
default issue. No workflow records snapshots; the command is run by hand.
`--history --issue=<n>` reads recorded snapshot
comments into a trend table; `--json` also works for history. The trend table
shows runner-hours per landing, first and last queue entry to merge
median/p90, the share of measured queued landings with multiple entries
and the cancelled-run share. Snapshots recorded before those fields show
`n/a (legacy snapshot)`. New fields are additive under the same
`station-ci-health/v1` schema, so older comments still parse.

| Measure | Definition |
| --- | --- |
| Merge groups built, failed, failure rate | A queue branch fails if any workflow attempt concludes `failure`. For an iOS build with separate attempts, the same run attempt’s `build-ios-verification` job decides success or failure, including a verdict timeout. Without a decisive verdict, use the workflow conclusion. Groups with cancelled or timed-out runs have separate counts (which may overlap failed groups). Rate divides failed groups by all built groups, including unfinished groups. |
| First observed failed jobs | The five most frequent first failures across failed groups. Each queue branch contributes its earliest completed failed or timed-out job across its observed attempts, breaking ties by job ID. When the separate iOS verdict decides the outcome, only that job represents the iOS attempt. Missing job evidence counts as unavailable. This is a triage hint. Check the composed diff and log before attributing a failure. |
| Bot removal to next entry | Minutes from each counted bot removal to the next observed queue entry before the window ends, median and p90. Pending removals contribute no duration. This omits time before removal and excludes PRs without a failed group in the sample. |
| Integration failures and duration | Failed groups containing the required `Merge-queue regression` job; median/p90 elapsed time of concluded, non-cancelled owning workflow attempts (`run_started_at` to `updated_at`, including runner waits). `ci.yml` owns new candidates only when that exact attempt contains the integration aggregate; its custom run display name does not determine ownership. Legacy integration workflows remain measurable; mixed candidates prefer the new owner without counting both. |
| PRs with a failed group, bot removals | PR membership from the queue branch, REST run metadata and synthetic commit subjects; `removed_from_merge_queue` events by actor login `github-merge-queue[bot]` for those PRs inside the window. Other bot actors are excluded. Removals within one minute of a merge are excluded. |
| Re-entries: new commits / passed unchanged | A removal followed by queue entry with a commit or `head_ref_force_pushed` event in between, versus neither event followed by merge without another failed removal. Timeline `created_at` decides event order when present. A commit without event time falls back to committer date, then author date; if neither exists, it cannot establish an intervening change. These are observed correlations, not proof that a code change was necessary. Pending and unresolved unchanged attempts are separate. Outcomes stop at the window end. |
| Executed / skipped jobs; runner-hours / waiting hours | Executed jobs require an assigned runner ID, a non-skipped conclusion and start/end timestamps. Queued jobs can have placeholder start timestamps; those never establish execution. Cancelled jobs without a runner contribute waiting time only. Missing attribution for other running or terminal jobs makes the snapshot incomplete and excludes their timing. Runner-hours remain completed-job measurements; runner and waiting hours are clipped to the window. Unfinished jobs have a separate count and wait-so-far distribution through `until`. |
| Time with >=18 jobs running | Sweep-line share clipped to `since`–`until`, including idle gaps. Only assigned, non-queued jobs occupy runners; unfinished execution extends to `until`. JSON separates hosted and self-hosted concurrency from the combined inventory. Free-pool comparisons use hosted occupancy. Simultaneous completions precede starts. |
| Jobs waiting >5 / >20 minutes; OS wait | Shares among attributed executed jobs, known unfinished jobs and cancellations before runner assignment, using observed wait or wait so far and strict thresholds. Linux/Windows/macOS waits have median/p90 minutes; labels containing macOS or Windows identify those systems, other labels count as Linux as in the baseline. |
| Per PR push / per merge group | Executed jobs, summed runner-minutes, and creation-to-last-completion wall minutes, each median/p90. The baseline approximates a PR push by PR number and ten-minute creation bucket, combining `pull_request` and `pull_request_target` workflows. When a run's `pull_requests` list is empty, its PR comes from the PRs whose head is the run's branch, found by commit and then by branch name: among those created before the run, the ones still open at the run own it, otherwise the latest-created one. A run with no such PR sets `incomplete: true` with a reason naming the run, commit and branch. Queue branches group merge workflows. Groups with fewer than five executed jobs or any unfinished run/job are excluded, so an in-progress merge group is never a completed wall-time sample. |
| Shard setup versus tests | Up to 20 executed jobs per family: `fast-checks shard`, `Ordinary corpus`, `Process-heavy corpus`. Named test/corpus/regression/shard steps count as tests; installation, planning, downloads and uploads do not. Remaining job duration counts as overhead, including teardown and gaps. This is a step-name estimate. Within that overhead, `setupStepMinutes` reports median and p90 minutes and sample counts for checkout and `npm run dependencies:ci`. Each timed step counts once per job, including separate executions on reruns. Skipped steps, missing or invalid timings and post-job cleanup do not contribute to those distributions. |
| Main qualification and recovery | Every available push, scheduled or manual attempt of `Main: Qualification` (including its historical name) on `main`; non-success conclusions count as failed or incomplete. Restore time runs from the first terminal failure's creation to the next successful attempt's update. An episode with no observed success remains unresolved. Repair-step executions are reported separately and do not establish qualification success. |
| PR merges touching the review ledger | First-parent `origin/main` commits with a PR number in the subject and changed paths under `docs/learn/review-ledger/`; count, median and maximum changed record/note files. A note archive and the loose notes a baseline advance deleted into it (#3394) are not counted; notes the same merge adds are. |
| Lane ledger | One row per workflow file, normalized job name and event among the capacity population: executed jobs, runner-minutes clipped to the window and their share of the total, median/p90 full job minutes, median/p90 wait minutes (creation to start) of executed jobs, failed or timed-out jobs, and runner-minutes of executed jobs whose run attempt concluded `cancelled` (superseded runs, including legs that finished first). Counters in job names become `N`, so shard and matrix legs share a lane: `X of Y` ranges (`1-2 of 8`, `ordinary-1-of-8`) and numbers standing alone after a space, `(`, `,` or `/` (`shard 3`, `test (1, 4)`, `1/4`). A number joined to a word by a hyphen (`macos-14`, `windows-2022`, `ubuntu-22`), inside a token (`linux-x64`, `ubuntu-22.04`) or leading the name as a stage ordinal (`1 · Source gate`) names a platform or step and stays; a version written after a space, such as `node 20`, is indistinguishable from a counter and merges. Lane runner-minutes sum to the capacity runner-hours. Rows with unfinished or unattributed jobs carry `incomplete: true`; those jobs already make the snapshot incomplete. A lane whose jobs were all cancelled before runner assignment has no row. The top 25 lanes by runner-minutes are kept; the rest fold into one `other` row. |
| Cancelled-run share | Runner-minutes in run attempts that concluded `cancelled` divided by all lane runner-minutes. |
| PR-level unique catch | Per lane on `pull_request`/`pull_request_target` runs, excluding `ci.yml` itself and `landing-automation.yml` and `pr-ci-supersession.yml`, whose PR triggers are label, dequeue and close events rather than `opened` or `synchronize` and so verify nothing about the head (a test pins this list against the checked-in trigger types): head SHAs with a verdict, SHAs where the lane failed, and of those the SHAs whose `ci.yml` run-level verdict passed. A lane attempt fails when any leg failed or timed out and passes when every leg concluded success, skipped or neutral with at least one success; cancelled or unfinished attempts give no verdict. Any passing attempt on a SHA supersedes failed attempts on that SHA, on both sides, regardless of order. `ci.yml` runs titled `PR metadata` (body edits) verify nothing and give no reference verdict. Both sides see only runs created in the window. The count includes real defects and flakes: an upper bound on a lane's value, not a defect count. The top 25 lanes are kept; `omittedLanes` counts the rest. |
| Cost per landing | Landings are PRs whose `merged_at` lies in the half-open window, from one GitHub search (`is:pr is:merged merged:since..until`, refiltered because search ranges are inclusive). Queue squash commits carry the time their group was built, hours before some reach `main`, so commit dates cannot place a landing in the window; the review-ledger measure above still selects by commit date. Runner-hours per landing divides capacity runner-hours by landings, `null`/`n/a` with no landings or when the search failed. Runner-hours are also split by event: `pull_request` (with `pull_request_target`), `merge_group`, `push`, `schedule`, `workflow_run` and `other`; each is rounded to two decimals separately, so they need not sum exactly to the total. Search errors, incomplete search results, a result without a parseable `merged_at` and more than 1,000 results set `incomplete: true`. |
| Landing latency | For each landed PR, minutes from its last and from its first `added_to_merge_queue` timeline event before `merged` to `merged`, median/p90; their difference is dequeue and re-entry cost. The last entry must still be live at the merge: GitHub logs a `removed_from_merge_queue` with every queue merge, up to a second before it, so only a removal more than one minute before `merged` ends that entry. PRs with no entry, or whose last entry was removed that way and then merged outside the queue, count as not queued at merge and are excluded from the distributions. PRs with more than one queue entry are counted. Each landed PR costs one paginated timeline request unless a failed group already fetched it. A landed PR without a timeline `merged` event sets `incomplete: true`. |

Runs are selected by creation time in the half-open window, including available
attempts. Capacity intervals are clipped to the window and exclude jobs created
after its end. Completed per-PR and per-merge-group cost samples retain full
job durations, even when completion lies outside the window. Percentiles use the baseline's sorted upper-rank definition
(index `floor(n * p)`, capped at `n - 1`); empty populations are `null`/`n/a`.
Any unfinished jobs set `incomplete: true` with reason
`window includes N unfinished jobs` and exit nonzero. Their wait and concurrency
stop at `until`; per-PR and per-merge-group cost samples use full completed intervals.
Collection is not an atomic GitHub snapshot. Re-running a window can change
pending conclusions or reveal additional attempts.

Actions listing queries split recursively at the 1,000-result cap and deduplicate
boundary runs. Unsplittable caps, exhausted pagination, rate limits and other
collection errors set `incomplete: true`, retain reasons and exit nonzero.
Partial numbers must not be read as a complete baseline. Successfully split
caps remain visible as `listingCapHits`. History errors also exit nonzero;
incomplete recorded snapshots are flagged in the trend table. Recording writes
only an issue comment; no snapshot file or workflow is added to `main`.

The recorded comment carries the snapshot as indented JSON. GitHub refuses
comments over 65,536 characters; the lane and unique-catch caps keep a busy
window well under it, and an oversized snapshot falls back to unindented JSON.
A snapshot too large for either form fails recording with its size instead of
posting a truncated record. The snapshot is printed before recording is
attempted, so a refused or failed comment still leaves the measurement in the
output the workflow retains, and the command exits nonzero.

Fixture coverage lives in
[`scripts/__tests__/ci-health.test.ts`](../../scripts/__tests__/ci-health.test.ts).
The mutation cases `ci-health-concurrency-threshold`, `ci-health-reentry-commits`,
`ci-health-bot-login`, `ci-health-listing-cap`, `ci-health-lane-shard-normalization`,
`ci-health-lane-cancelled-run`, `ci-health-unique-catch-supersede`,
`ci-health-unique-catch-non-verifying`, `ci-health-landing-last-entry`,
`ci-health-landing-bypass` and `ci-health-landing-window-end` use
`npm run test:mutation:smoke -- --case=<id>`.

## Philosophy

- **Unit tests** for business logic (services, utilities, pure functions)
- **Integration tests** for HTTP routes (Hono `app.request()`)
- **E2E tests** for user journeys (Playwright)

## Conventions

| Type | Framework | Pattern | Location |
|---|---|---|---|
| Unit / Integration | Vitest | `*.test.ts` | `__tests__/` colocated with source |
| E2E | Playwright | `*.spec.ts` | `tests/` at project root |
| Test utilities | — | named exports | `__test-utils__/` colocated with source |

## Running Tests

### Conversation surface evidence

`node scripts/conversation-boundary-gate.mjs` checks shared owner consumption,
explicit authority, control/capability drift and raw failure sinks, including
durable publishers and `String(error)`. The conversation baseline is empty.
Exact manifest contracts distinguish host/domain composition and diagnostic
Details from conversation policy; a changed fingerprint is reviewed again.
`failureSurfaces` registers error publishers without misclassifying settings or
other host views as conversation adapters.

Run the gate's known-bad/control tests and the affected consumer tests. The
browser route is `tests/conversation-surfaces.spec.ts`: local/direct/relay controls,
owner/member/guest history, attached continuation and desktop/mobile Inbox.
Typecheck browser fixtures with `npm run typecheck:e2e` and run
`npm run test:fixtures:check` before the product and smoke-live lanes. Those runners
require their supported POSIX host; Windows component fixtures do not qualify
runtime authentication, process settlement or a native shell.

For component captures use production components and CSS, typed domain/failed
request fixtures and ordinary user actions. Capture 390/1440 pixels in light/dark,
retain geometry and PNGs outside source, and open every image. State whether a
capture shows a complete parent or its shared error region; neither substitutes
for the actual failed-request or two-Station journey.

### Default implementation loop

```bash
npm run test:changed -- --base=origin/main --explain
```

Read the selector's bounded terminal summary, then run its exact focused Vitest
file or named public lane. The full changed paths, reasons, and commands live
in `.kontourai/test-impact/changed-selection.json`; terminal output names only
the selected targets and lanes so it stays useful in an agent transcript.
Failed assertion names and excerpts are retained separately in
`.kontourai/test-impact/changed-diagnostics.json` before Vitest's temporary JSON
report is removed. That diagnostic is count-bounded, byte-bounded, redacted,
and digest-bound by the changed-verification receipt. A failing run explicitly
marks incomplete identities instead of presenting aggregate counts as a
diagnosable bundle, and `incompleteReasons` names every shortfall in words
rather than leaving a bare `complete: false`. `complete` is derived from the
recorded deferral: a run that defers `ci-fast` or `test-full`, or selects
targets and executes no test, is incomplete. Hosted `fast-checks` still passes
such a plan when its bounded mapped tests and invariants pass, but it reports
the pass as provisional with a warning that names the deferred
lanes, and the required `Source verification policy` status stays success with
a provisional note in its description. The `fast-checks` aggregate output
triggers the `Mark fast-checks provisional` workflow step. The source policy
publisher reads that step's name and conclusion from the jobs API. The required `Merge-queue regression` job can still admit the candidate based on
the exact bounded integration plan and its successful receipts. Main
qualification owns the deferred full corpus. An E2E, desktop or pre-push
deferral is owned outside the selection and leaves the run complete.

A companion Vitest reporter keeps failed-test error names, primary messages,
nested causes, stacks and durations separate. Excerpts prefer the observed
primary message and cause; missing, malformed or ambiguous companion data falls
back to standard JSON's excerpt with an explicit `primaryErrorUnavailable`.
Standard JSON remains authoritative for test outcomes. The existing verdict
rules still check counts, parsing, child status and provenance.

Suite-hook errors are retained separately as `suites` in the companion report
and the execution's `structuredErrorReport`, with `omittedSuites` recording
entries excluded by the count or byte limit. The reporter also writes the
retained suites' redacted primary messages and stacks to stderr. A setup failure
can therefore retain its cause even when every assertion is skipped; those
diagnostics do not count as failed assertions or change the run's verdict.

Before temporary reports are removed, a failing unsharded run writes redacted
standard and companion JSON under
`.kontourai/test-impact/failed-reports/<test-changed-request-key>/`, within the
changed and fast-feedback lanes' declared outputs. Filenames include the digest
of the retained bytes, so later failures for the same request preserve earlier
reports. The changed receipt
and its attached diagnostic bind the retained paths and SHA-256 digests; PR CI
uploads this failed-report directory separately from canonical text artifacts
under verification-output. Retention parses each raw report as JSON, redacts the structured values, then serializes
it as JSON. Missing or invalid JSON reports, raw reports exceeding 16 MiB, and redacted
serialized reports exceeding that limit produce explicit omission files; malformed input
is not repaired. If retention cannot write,
`retentionFailure` names the error and private temporary directory, which is
preserved for recovery. Reporter diagnostics and retention failures never turn
a failed run into a pass or change test selection or deadlines.

Changed-test execution discovers Vitest's related files first, combines them
with the enabled explicit manifest targets, and runs each selected file once.
Two kinds of explicit target are derived from the tree rather than hand-kept:
a test that reads a source file's text selects on that file, and a test that
spawns a `scripts/*.mjs` entry point (itself, or through a test helper)
selects on the script and on every file the script imports, directly or
transitively (#2922). Vitest's import graph sees neither edge; the
hand-maintained manifest keeps the edges these derivations cannot see. A
file imported by the scripts of more than 16 spawning tests, such as the
`module-entry.mjs` entry shim, defers those tests to the `test-full` lane
instead of running them inline, so one shared-helper edit cannot exceed the
`ci:fast` budget. When that deferral is the only reason a lane is deferred,
the other changed files keep their related discovery and only the deferring
file leaves the inline run. In local unsharded feedback, any other deferral,
such as an escalation or an unavailable related path, still defers the whole
related selection. Hosted shard planning instead retains the other mapped
related paths and concrete explicit targets, including selections over 32,
while preserving every unresolved lane obligation. This produces earlier
failures without declaring global coverage complete.
A third derivation covers native files that a test names by a literal
repository path (#4891). A change under `src-desktop/**` only names the deferred
`verify-local` lane, yet many suites assert on the text of Rust, Kotlin, Swift,
plist, manifest and Tauri configuration files they read through a cwd-relative
literal such as `readFileSync('src-desktop/src/lib.rs')`, which the path-read
scan refuses by design. In a test under `packages`, `scripts`, `src-server` or
`src-ui`, a string literal whose whole value is a path to an existing file under `src-desktop/`,
`tests/ios-runtime-smoke/`, `scripts/templates/` or `deployment/`, or to a
`Dockerfile` or `docker-compose` file, that is not a JS or TS module
and not in a generated tree selects that test when the file changes. The
`verify-local` deferral is still reported; the edge only adds tests. A literal
in a fixture string or an error message counts too, so some selections are more
than a read. In local unsharded feedback, which runs an escalated diff's explicit
targets only up to 32 of them, a test that only this derivation selected is the
first to be left out, so these edges cannot push a diff past that bound; the
hosted shard plan keeps every one. It does not see a path built from several segments
(`join('src-desktop', 'src', 'lib.rs')`), a template literal with a
substitution, a literal inside a longer string, or a suite under `tests/`, which
a pull-request shard cannot run. For a path that also escalates, such as
`Dockerfile`, the escalation is still reported and the named tests run beside it.
Hosted planning also checks [inline browser fixtures](../../scripts/lib/dependency-change-scan.mjs)
for literal imports starting with `./src-ui/src/` in UI `*.browser.test.ts(x)` files.
A changed TypeScript component selects a fixture that imports it directly or
through one intermediate module. Vite sees the fixture program as a string.
This extra selection preserves normal related discovery and does not follow
computed paths or longer chains inside the fixture.

A fourth kind is derived per diff, from its base content: when a `package.json`
dependency section or a `pnpm-lock.yaml` importer's resolved version changes
for a sibling `@kontourai/*` package that is not a workspace package, the
suites that import that package by name are selected (#3149). A version bump
changes no source file, and both files escalate, so these explicit targets are
what such a diff runs. Transitive lockfile changes are not followed, and a
package imported by more than 16 suites defers them to `test-full`.
A test-runtime environment package is the exception to both the sibling scope
and that limit (#4631): when a manifest or the lockfile importers change the
version of the package behind a Vitest environment (`jsdom` for the
`@vitest-environment jsdom` docblock, by Vitest's own environment-to-package
rule, with the root config's `test.environment` as the default), every suite
running in that environment is selected, so the hosted plan runs the whole
jsdom corpus in fast-checks and the merge queue instead of deferring it. The
manifest edits' own `ci-fast` and global-rerun `test-full` deferrals remain
and stay provisional. Vitest itself is not in that set: a Vitest bump affects
every suite, which stays the full corpus `test-full` owns. The scan refuses a
root config whose environment it cannot read exactly (a computed value,
`environmentMatchGlobs`, `projects`).
A workspace `package.json` must not reach related discovery: Vitest's default
`forceRerunTriggers` match every `package.json`, so a hosted checkout selects
the whole corpus and overruns the shard budget, while a checkout under a
dot-directory selects nothing. Give a changed manifest explicit readers in the
impact manifest instead, as the contracts, SDK and Basis pane manifests do.
An escalated path (`ESCALATION_PATHS`: `packages/shared/`, `packages/contracts/`,
root configuration, workflows, the selector's own files) records `ci-fast` and
gets no related discovery, because most of the corpus imports it. The hosted
shard plan (#5010) also runs the suites near each escalated file that exists
and Vitest can import (a JS, TS or JSON file): every suite that reaches it
through at most one intermediate module when there are at most 100 of them,
otherwise every suite that imports it directly when there are at most 100.
The distances come from the Vite module graph related discovery walks, in the
same child process, matched by real path; a diff whose only importable changes
are escalated files now starts that child. Only a path whose chosen set is
non-empty counts as covered. A path over both limits, a path whose chosen set
is empty, and a path missing from Vitest's graph each add a `ci-fast` reason
that names it; an escalated workflow, lockfile or deleted file has no importer
graph and is named as such. A file re-exported through a widely imported
barrel (`packages/contracts/src/index.ts` has 70 direct importers) is usually
over the limit at two steps, so it gets only its direct importers, and often
none. The union of suites the rule adds beyond what the plan runs anyway is
capped at 250; above that the rule adds none for the diff and one `ci-fast`
reason gives the count. The plan never runs an arbitrary part of a set. The
plan's `escalatedImporters` field records each path's outcome, depth and
counts, and the plan step prints the union and every path not covered. The
`escalation:` reason and the `ci-fast` obligation stay either way, so the plan
remains provisional and main qualification still runs the full corpus. Local
unsharded feedback is unchanged. A failing discovery child (a timeout, a
non-zero exit, malformed output or an unmatched seed) fails the plan for every
diff alike, including an escalated-only diff that started no child before;
the error names the escalated-importer query, so a broken rule cannot degrade
into silently running less. Over the 150 merges before 2026-11-16 the rule
added a median of 0 files and at most 95 to a plan, and deferred no path.
It misses a suite further away, or one intermediate module away from a file
with more than 100 such suites (`runtime-port.test.ts`, through
`runtime-port.ts`, from `runtime-path-resolver.ts`, which has 134), and a
suite that reads a changed file by path rather than importing it.

Every test worker starts without the triggering event's environment:
`vitest.setup.ts` removes each `GITHUB_*` variable except `GITHUB_ACTIONS`,
and the Station variables workflows derive from the event
(`scripts/lib/ci-event-environment.mjs`). A test therefore behaves the same
in a pull request's checks, in the merge queue and locally; a test about an
event sets the variables it needs explicitly. The one deliberate exception is
the real-ledger documentation freshness checks: `vitest.setup.ts` keeps the
removed variables on the process object, and their `JOB_ENV` adds them back,
so a pull request stays scoped and the merge queue stays advisory.
It also sets `STATION_PUBLIC_AGENT_REGISTRY=off`, so a runtime a test builds
never downloads the public agent registry; tests of that source construct it
with an injected `fetch`.
It sets `STATION_LOG_REPEAT_LIMIT=0`, so the logger writes every repeated
warning a test asserts on; the limiter's own tests turn it back on with
`configureLogRepeatLimit` ([logger](../../src-server/utils/logger.ts)).
The subset uses the same resource groups and worker limits as `test:full`:
ordinary files use four workers, process-heavy files use two, and exclusive
or shared-output groups run serially. Groups run in sequence. Deferred lanes
remain deferred; this grouping does not broaden a bounded CI selection.
Discovery retains a 1 MiB output limit. Its timeout is calculated after SDK
barrel refinement from the caller's remaining discovery budget, reserving
30 seconds for child settlement and receipt or plan writing. Local `ci:fast`
allocates a quarter of the selector's allowance to discovery so tests retain
time to run; the hosted shard planner uses its five-minute planning allowance.
A caller without a deadline keeps the 60-second timeout. With a deadline,
less than 60 seconds remaining after the reserve is refused before discovery
starts; it is not rounded up. Invalid deadlines and timeouts above the
fifteen-minute lane ceiling are also refused.
`STATION_TEST_CHANGED_DEADLINE_AT` carries an absolute epoch-millisecond
deadline to the selector and is removed from discovery and test child
environments. Discovery and test commands own their process trees, including
cancellation and settlement.
Missing or unsafe selected files and discovery failures stop execution and
produce a preparation error in the diagnostic; they never count as executed
tests or a passing empty selection.

Test outcomes are read from Vitest's own report, never derived by subtraction.
`executed` counts what actually ran (`passed + failed`); a deliberate skip
(`describe.skipIf`) and a `test.todo` are itemised as `skipped` and `todo`
instead of being attributed to failures. That distinction is the point: a
deliberate skip is accounted for, while a *silent* non-execution is not. Any
outcome the report leaves unaccounted for, any overlapping tally, and any test
Vitest reports as still running or queued is a `parser_error`, and a selection
in which every test declined to run escalates to `test-full` rather than
reading clean. A skipped-only run still cannot pass: the receipt requires
`passed === executed` with `executed > 0`. Pair it with the affected `tsc` project and Biome paths. A
changed receipt is diagnostic: with `--explain`, exit 0 only confirms an
explanation was emitted; without it, exit 0 is a completed focused result. Exit 3 is
provisional/deferred and must name the next lane; neither replaces final
completion evidence. Do not repeatedly run broad suites during edits. The
coordinator exposes active leases and capacity through
`node scripts/run-verification.mjs status`, and prints bounded summaries whose
redacted raw output is digest-addressed under `.kontourai/verification-output/`.

Ordinary pull requests use focused local evidence, normal push hooks, and required hosted checks.
Run local `npm run ci:fast` only to reproduce a specific failure or when
explicitly requested. It runs affected tests and fixed invariants within a
fifteen-minute budget. Normal push hooks and required hosted checks own the
broad verification; do not add a routine local pass before them.
GitHub's merge queue runs the required checks on the synthesized latest-main candidate.
The iOS relevance check compares pull-request and merge-queue candidates from
their merge base to the candidate head, so changes added only to a newer base
do not trigger a candidate build. The shared change classifier retains direct
before-to-after ranges for push classification, while the iOS workflow keeps
running every admitted push and manual dispatch. The `pull_request_target` job
executes the base-controlled classifier and runs the iOS check when that
classifier is missing, fails, or returns anything other than one exact
`relevant=true` or `relevant=false` line.
Do not run `npm run full:regression`
locally merely because `main` moved.

A same-repository pull request that GitHub confirms is conflicted with `main`
(two consecutive `mergeable: false` observations a few seconds apart) is deferred
by the `PR source admission` job (`scripts/pr-source-admission.mjs`) before the
plan, shards and statics run, because it cannot merge and that work would be
discarded. Only the job's explicit `admitted=false` output defers: mergeability
still being computed, an API failure or the job failing to start admit the run.
A conflict fails `fast-checks` with an annotation naming the conflict. The
pre-push hook warns about the same conflict before the push, against the
`origin/main` the checkout last fetched (`scripts/prepush-main-conflict.mjs`);
that `main` may be stale, so the warning never refuses a push. Merge `main`
(a new head starts a new run), or, when `main` has since cleared
the conflict without a head change, use "Re-run failed jobs" on the run: the
source-policy publisher reads each run's newest attempt, so the rerun supersedes
the deferred verdict. Merge-queue, dispatch and push runs never evaluate it.

For same-repository Dependabot PRs, source admission also reads the lockfile
and lifecycle approvals at the event's head SHA. A confirmed root version
mismatch fails admission before the plan, shards and statics. Review the
[dependency change](dependency-security.md#lifecycle-scripts-are-reviewed-capabilities)
and push the correction. If the files are unavailable, normal checks run.
Independent workflows can still start and enforce the frozen install checks.

#### Heavy checks when armed

The repository variable `STATION_PR_HEAVY_CHECKS` chooses when a
same-repository pull request runs the heavy part of `PR: CI`. With the
variable unset or set to `every-push`, every push runs the PR inner-loop checks.
With `when-armed`, an unarmed push without `full-checks` is zero-compute:
`fast-checks-plan`, `fast-checks-shard`, `fast-checks-statics`,
`fast-checks-journeys`, `repo-scans`, `ui-bundle-delta`, `delivery-plan`,
`actionlint-artifact`, `PR: Gallery`, `PR: Windows`, and `PR: iOS build` all
skip. Only lightweight PR admission, PR title policy, and Secret Scan run; the
`fast-checks` aggregate records the deferral without checkout or Node setup,
and `Source verification policy` stays pending. Arming runs the slim Linux PR
inner loop with `fast-checks-plan`, affected-test shards (up to four running
at once, with Chromium restored only on slices whose tests use Playwright),
and `fast-checks-statics` (lint, typechecks, Veritas readiness, `git diff
--check`, and workspace smoke, with no Chromium). Slow outer-loop checks —
`fast-checks-journeys`, `Repository source scans`, `UI entry bundle delta`, and
delivery validation — stay off ordinary `pull_request_target` runs and run on
coalesced `push: main`, `merge_group`, `workflow_dispatch`, or when the
`full-checks` label is set on the PR. The pinned actionlint download waits for
the jobs that use it. This avoids spending compute on iterative pushes and
keeps armed PR feedback fast on GitHub's hosted pool.

The merge queue and coalesced pushes to `main` run the full outer loop
including `fast-checks journeys`, `Repository source scans`, and `UI entry
bundle delta`. Delivery validation runs on PRs carrying `full-checks` and in
scheduled main qualification. Merge groups, pushes to `main`, manual dispatches
and fork pull requests always run heavy checks. The `PR source admission` job
decides with
[`pr-heavy-checks-decision.mjs`](../../scripts/pr-heavy-checks-decision.mjs)
and prints its reason; anything it cannot read decides heavy.

Arming (`auto_merge_enabled`, run name `PR armed`) starts a run that spends
the heavy part on the current head, and a push to an armed pull request runs
heavy. Re-arming a head that already reads verified runs only the cheap part.
A new `PR armed` run cancels an older one still live on the same head.
Under `when-armed` a head whose newest run deferred the heavy part reads
`Source verification policy` pending ("heavy checks run once armed"), never
success, so arming cannot enqueue it before the armed run passes; a head
already verified enqueues at once. The source policy ignores a `PR armed` run
until its `PR source admission` job has completed (with the switch off that
job is skipped, so the run never counts), and once a head has a successful
proof it ignores newer runs that recorded a deferral, so a cheap run or its
re-run can neither pend nor fail a verified head. A newer run that may be
heavy (in progress, failed or cancelled) still decides, as before.

To get a full run before arming, add the `full-checks` label, then push or use
**Re-run all jobs** on the newest `PR: CI` run: that re-runs `PR source
admission`, which reads the label and the live auto-merge state. **Re-run
failed jobs** does not re-run a successful admission job, so it repeats that
run's earlier decision. To roll back, set the variable to `every-push` or
delete it; a head left pending by a cheap-only run needs one push or **Re-run
all jobs**.

Ready same-repository PRs also defer Gallery capture, Windows and native iOS
work under `when-armed`. An armed push, arming event, `full-checks` on the
event or an explicit platform rerun admits them. Arming refreshes these
workflows even under `every-push`. To request early platform feedback after
adding the label, push or rerun each workflow as well as `PR: CI`. The
automation app's release PR retains its exception. The merge queue still
runs the Windows floor and classifies native iOS inputs on every candidate.

With deferral enabled, source approval also requires the latest Windows
and iOS evidence for the same PR head on a compatible base. A skipped Windows
floor needs a successful base-controlled classification explicitly confirming
no Windows-specific inputs (`Confirm no Windows-specific inputs`). A skipped
iOS build needs a successful base-controlled classification explicitly
confirming no native inputs (`Confirm no native iOS inputs`). Platform
completions can wake the publisher if CI finishes first. It reads both
platforms again before publishing. A verified head from before rollout keeps
its prior approval until a new admission runs.

Before statics also moved to arming, the 2026-11-09 to 11-16 sample
put the estimated saving for `PR: CI` alone at roughly 350–480 runner-minutes a day (about 3,330 a week: 11,871 heavy minutes
before arming, less a full run for each first arm and a cheap run for each
re-arm), about 1.6% of daily runner time. Before enabling deferral, with the switch still off, arm one pull request and confirm a
`PR armed` run appears (GitHub delivered the event), then push to that armed
pull request and confirm its `Decide whether the heavy checks run` step prints
`pull_request.auto_merge populated`. Under `when-armed` an arming run's step
prints which path it took: `head already verified: cheap`, `not verified:
heavy` or `status unreadable: heavy`.

On a pull request, an ordinary armed run executes the slim Linux inner loop
and runs Windows or iOS platform builds only when their classifiers find
Windows-specific or native inputs (or when `full-checks` is set). Coalesced
pushes to `main`, merge groups, and `full-checks` runs execute the full browser
journeys, repository source scans, and cold Home probe.

### Landing without the merge queue

The checks below work with and without the merge queue. The ruleset decides
which of them GitHub requires.

**On a pull request** the source publisher sets a second status,
`Landing proof`. It succeeds only when all of this is true for the exact head:

- One `PR: CI` run holds the slim PR inner loop: the sharded affected-test plan
  valid for that head, all its shards, and `fast-checks statics`. When the
  outer-loop jobs (`fast-checks journeys`, `Repository source scans`, and
  `Cold Home first paint`) ran — for example under `full-checks` or in a merge
  group — they must also succeed; on ordinary slim PR runs they are skipped by
  design. The `fast-checks` job judges that and records it in the step
  `Record complete landing proof`; the publisher reads only that record.
- The newest `PR: Windows` run passed its complete floor, or the trusted Linux
  classifier confirmed that no Windows-specific input changed
  (`Confirm no Windows-specific inputs`).
- The newest `PR: iOS build` run built, or the trusted classifier confirmed that
  no native input changed (`Confirm no native iOS inputs`).

GitHub can mark the iOS workflow as failed when a Mac request never
reached a runner. For both pull request statuses, the publisher accepts
a replacement only in that same workflow attempt. Each earlier Mac job
must have been cancelled with no runner or steps, and its Linux check must
have confirmed the loss. The second or third Mac must pass packaging and
the simulator startup check, and `build-ios-verification` must pass.
The publisher checks the full jobs response for the current attempt.
Lost and unused jobs must have empty step lists. A missing or null list
cannot establish that a job never started. A cancelled workflow,
conflicting job records or a failed build still blocks landing. See [how the Mac retries work](mobile-release.md#pre-release-ci-verification-unsigned-debug-only--not-this-docs-flow).

An empty test selection, no UI build input and no native input are results: the
plan or classifier says so. A skipped, missing, deferred, cancelled or
unmeasured part is not. When the plan defers tests to the full regression, the
status says "provisional". That is the same bound as in the merge queue, and
not the same as an empty plan. The status stays pending for a fork, for a run from
before these checks, and while another open pull request on the same commit
lacks its own proof. Landing does not chase main: a proof stays valid while
its base is an ancestor of main.

A ruleset can bind a required status to GitHub Actions only as a whole, not to
one workflow. The governance proof therefore refuses any job outside the reviewed
publishers that may write statuses or check runs, or that is named like one of
these statuses ([`ci-workflow-governance.mjs`](../../scripts/ci-workflow-governance.mjs)).

**On main** every push is judged by `Main landing verdict` (`PR: CI`) and
`Windows landing verdict` (`PR: Windows`). Runs coalesce: one runs, one waits,
and a newer landing replaces the waiting one. The checked range starts at the
newest main commit whose verdict was green, so a replaced or red landing stays
in the range until a later run has passed over it. For commits from before
these verdicts, the merge queue's proof of that exact commit counts instead.
[`main-landing-base.mjs`](../../scripts/main-landing-base.mjs) fails the run when
it cannot prove a starting point. A commit that the merge queue already proved
is not checked twice, and neither is a direct landing whose files are exactly
those of the proven pull-request head on the same parent. In both cases an
earlier landing that is still unproven brings the checks back; Nightly's record
commits change only generated documentation and do not. The iOS push
run builds native inputs too, unless the queue already built that commit.

If a push to main fails, Main Guardian records CI failures and Main Health
opens a tracker for Windows or iOS. The owner coordinates a pause, identifies
the first failing check in the combined range and lands a repair through the
same required checks. Verify the repaired range on main before resuming.
A skipped Windows floor leaves its tracker open.

These verdicts have the same bounds as the merge queue: tests that the plan
defers belong to the full regression, which a release still needs on its exact
commit.

`Main cold Home start` measures the start over the whole range when a UI build
input changed in it. The range may grow by what its landings were allowed: the
normal allowance each, or, where the owner approved more for a head, what was
measured on exactly that head
([`main-first-paint-budget.mjs`](../../scripts/main-first-paint-budget.mjs)).
Growth beyond that comes from the combination and fails. A failed build,
browser or lookup fails too, but says that nothing was measured.

On merge groups alone, a failed shard stops its matrix siblings.
The shards and statics check the public jobs API with
`scripts/check-queue-failure.mjs` before setup and again before their main
work. Statics also checks before browser smoke. A completed failure of first paint, the
source scans, the diff, the plan or statics on this run, attempt and commit stops the job
with an error. Inspect that original failure first. An unavailable result
continues verification. A stopped job cannot supply a passing receipt.
Only shards that started upload receipts. Any missing required receipt
still fails verification. Independent workflows keep their own verdicts.

On a merge group, `Merge-queue regression` checks the diff, integration plan,
source scans and aggregate, then uses the trusted queue base to publish source status on
the same runner. The separate workflow-run reconciler can recover a missed
publication after the run ends; it does not run when a merge group starts, because
it shares that job's lock and could hold a finished merge while waiting for a
runner. Landing still requires both contexts.

Source execution and admission are separate: the `fast-checks` aggregate validates
the actual plan, statics and shard receipts. The trusted source-policy publisher
reconciles that result for the newest applicable exact-head source run, keeping
metadata-only suites from replacing it. A cancelled metadata run is ignored
only when GitHub's metadata labels, its referenced main policy revision and the
immutable CI run-name policy agree, the title job is cancelled, and every source
producer is skipped. Ambiguous metadata remains non-passing. Missing or incomplete
source proof remains pending; failed or cancelled source proof remains non-passing. The required-context
rollout is described in [releasing](releasing.md#qualification-cadence-and-evidence-reuse).

On GitHub's runners, ordinary PRs and trains share ten FIFO slots for
affected tests. The PR number rotates shards 1–5 through five slots. Shards
6–10 use the same rotation in a second set, and 11–16 reuse the slots for
1–6. `fast-checks-statics` and `fast-checks-journeys` are separate jobs, each
with its own slots. For ordinary PRs each uses three by the PR number's last digit
(0, 2, 4 and 6 `even`, 1, 3 and 5 `odd`, 7, 8 and 9 `third`). For a train
(a `train/…` branch in this repository), each uses two by PR number parity.
Merge groups have independent slots. A
[paid provider](private-runner-partition.md#choosing-who-runs-ci) gives each
PR run its own groups. GitHub queues up to 100 pending jobs per group
(`queue: max`) and cancels additional jobs. The
release-bot PR (head
`changeset-release/main` from this repository, opened by
`station-automation[bot]`) is re-pushed whenever a main push changes what it
releases, and also on a conflict, unreadable state, a dirty checkout or a probe
timeout, where it fails open ([releasing](releasing.md#release-procedure)), so its shards and
both matrix jobs share one dedicated `ci-pr-release-bot` slot and never enter the
shared buckets; supersession cancels its older heads as for any PR. A job holds
its bucket while it waits for a runner. Waiting jobs consume no runner. `pull_request_target` reads these
groups from the base branch, so a bucket change applies to PR runs created
after it lands. Let older trains finish before admitting a full-width train,
as the older workflow used separate shard slots. Different-head
supersession still cancels obsolete source runs, including native FIFO
`pending` waiters, after rechecking the live PR head and run attempt. A normal
cancellation request is followed to its observed state. If the same obsolete
attempt still waits after a bounded settlement check, the controller may issue
one force-cancel after revalidating the PR and run identities and confirming
that no unfinished job has an assigned runner. A run that does not settle in
the pass (an assigned runner has not yet acted on the cancellation, GitHub
refuses it with HTTP 409, or a force-cancel is not yet terminal) is reported
as a warning, and the pass continues to the branch's other obsolete runs; the
next `PR: CI` event for the branch tries again. Ambiguous job metadata,
changed identities and any other API failure still fail the controller;
cancellation never becomes source PASS. Same-head
duplicates wait rather than cancelling another run's proof. Merge-group, push and manual
diagnostic jobs use separate source-specific groups. These nine PR computation
slots exclude planners, security checks, platform builds and status publishers;
they are not a total repository or organization capacity reservation.

The reusable hosted workflow `.github/workflows/full-regression.yml` owns the
exact-source full qualification receipt. Scheduled main qualification and tagged Stable RC/final
use it, along with manual dispatch (including `Main: Qualify landed repair`). Every canonical phase and the Android viewport suite must succeed, with
bounded exact-source reuse. Qualification completion triggers Main:
Qualification health, whose result is watched by Main: Health.
A manual `workflow_dispatch` of `PR: CI` remains the explicit diagnostic escape hatch.

Nightly runs independently. Its hourly decision checks the default six-hour
minimum publication interval before running lint, all typecheck lanes, native
boundary checks and deterministic browser smoke against one exact source SHA.
Those checks span `fast-checks statics` and `fast-checks journeys` in `ci.yml` on the
exact commit in a `merge_group` run or on a heavy `push` to `main`. The gate
first looks for that receipt ([`nightly-source-gate-receipt.mjs`](../../scripts/nightly-source-gate-receipt.mjs)):
either exactly one successful `merge_group` run of `ci.yml` from a
`gh-readonly-queue/main/` branch at the Nightly source SHA, or—when no
`merge_group` run exists—exactly one successful `push` run of `ci.yml` on
`main` at that exact SHA, with both jobs and their respective `ci:fast`
and browser steps successful in the same attempt. For older runs both steps
must have passed in the single statics job. It then records
that run in a notice and the job summary and skips its own checks; the job,
its name and its `source_sha` output are unchanged for everything downstream.
Anything else, including a deploy-ledger or docs-only commit (where
`fast-checks statics` is skipped, and a pass on a ledger-equivalent ancestor
never counts because tests read the ledger), several runs, an API
error or a failure of the lookup itself, runs the checks as before.
Installation and the Chromium cache steps run either way.
Signing, staged inventory, provenance, provider admission and readback remain
mandatory. This usability gate does not claim full qualification.

Optional PR delivery checks wait for core fast checks, source publication and
the existing repository-scan, bundle-delta and title jobs to settle. The trusted
base-owned `scripts/pr-delivery-plan.mjs` checks the live PR is still open at
the same head and repository before selecting affected families through
`scripts/pr-delivery-paths.json`. Closed or superseded heads select no delivery
work. `delivery-validation.yml` sequences install,
portable, native, desktop and ecosystem families; scheduled main qualification
runs them all after the corpus succeeds. The families retain every exercise
while reducing 20 jobs to 15: installer eight to six, native four to one,
portable five, desktop two and ecosystem one. Installer waves and portable
fanout are capped at two, so one invocation uses at most two runners. The shared native FIFO group admits one background invocation before any
runner starts; required integration and release qualification have separate
classes. Other workflows and repositories can overlap; this is not an
organization-wide reservation.
A trusted merged-PR close handler can retire remaining optional delivery in
that PR run after verifying successful source checks and a complete recognized
current-attempt job inventory. It rechecks the run, PR and shared-head ownership
before requesting cancellation. Missing evidence, unknown jobs, failed source
or another open PR sharing the head prevents cancellation. Manual, merge-queue,
release and qualification runs are excluded. A cancellation request is not
terminal cancellation proof. Required PR checks and merge-queue admission
remain unchanged. See [the release process](releasing.md).

Hosted matrix fanout uses the repository's Free runner profile by default;
`STATION_QUALIFICATION_RUNNER_PROFILE=expanded` selects the larger profile only
with explicitly configured hosted capacity. Unknown profiles fail admission.
All ordinary and process-heavy matrix legs still execute. These per-invocation
caps reserve no organization-wide capacity and do not change evidence or
promotion requirements. See [qualification runner profiles](releasing.md#runner-admission-and-native-delivery-recovery)
for the caps and their limits.

The `ci:fast` owner receipt requires a redacted, digest-addressed copy of the
changed-test diagnostic under `.kontourai/verification-output/`. If the stable
diagnostic is missing or unsafe to copy, the receipt fails closed as an
infrastructure error; joined and reused consumers inherit the owner's verified
artifact binding.

### Available escalation lanes

```bash
npm test                          # alias of test:prepush (pre-push floor); not an edit loop, not completion evidence
npm run test:prepush:repeat       # 20 attempts + local pass-rate/timing receipt
npm run test:windows:portable     # Windows portable floor; not full parity (#1420)
npm run test:load-reliability     # dry-only plan for the opt-in local stress lane
npm run test:full                 # resource-profiled complete Vitest corpus (needs install:playwright — see below)
npm run verify:local              # coordinated static + desktop Rust + mobile compile escalation
npm run verify:static             # lint, ratchets, and typecheck
npm run verify                    # broad diagnostic escalation when explicitly required
npm run test:focused -- <file...> # exact-file focused runs (never ad hoc `npx vitest` — it can resolve a sibling worktree's config; see AGENTS.md)
npm run test:focused -- <file> --test-name="suite case name" # one exact fully qualified case
npm run test:coverage             # with coverage report
npm run install:playwright        # install repo-local Chromium once (E2E specs AND test:full's NotificationContainer touch-target check)
npm run install:playwright:ci     # CI runners: Chromium into the ambient PLAYWRIGHT_BROWSERS_PATH, bounded retry, no root (station#1648)
npm run test:e2e:product          # promoted product Playwright suite via ./station temp-home instance
npm run test:e2e:starter-clean-install  # fresh-home Starter journey; inherited telemetry is disabled
npm run test:e2e:smoke-live       # live app smoke via ./station temp-home instance
npm run test:e2e:extended         # non-default extended Playwright bucket
npm run test:e2e:screenshot       # screenshot/visual artifact bucket
npm run test:e2e:screenshot -- --screens=home,agents  # targeted capture — only these SCREENS entries
npm run screenshot:baseline       # write tests/screenshots.baseline.json from a completed gallery run
npm run screenshot:diff           # compare a completed gallery run against the committed baseline
npm run verify:e2e:full           # public coordinated E2E escalation across all buckets plus Android
npm run sync:e2e:latest            # install newest compatible Tool: CI extended E2E projection locally
npm run test:e2e:product -- --spec=tests/new-chat-provider-managed.spec.ts  # focused spec with the canonical lifecycle
npm run test:e2e:product -- --spec=tests/new-chat-provider-managed.spec.ts --grep='Escape or Back'  # focused test name
npm run test:connected-agents         # focused connected-agents server suite
```

A browser spec in a suite is not yet a spec that runs. Every spec needs a
workflow that starts by itself; one started only by hand does not count.
`e2e-runner-callers.scan.test.ts` refuses any other spec unless
[`e2e-not-run-by-a-workflow.json`](../../tests/e2e-not-run-by-a-workflow.json)
lists it with a reason and an owner. Its `before` list holds the specs nothing
ran when the check was added and may only become shorter. The runner refuses an
argument it does not know, so `tests/new-chat-provider-managed.spec.ts` without
`--spec=` runs nothing.

**Tool: Focused tests** runs exact unit test files or one named type check
on a public branch of this repository. Start the workflow from main.

```sh
gh workflow run focused-tests.yml --ref main -f branch=feature/example -f files="scripts/__tests__/focused-tests-by-hand.test.ts"
gh workflow run focused-tests.yml --ref main -f branch=feature/example -f typecheck=typecheck:ui
```

Separate files with spaces or commas. The planner pins the branch commit
and accepts only regular test files in that tree. Never name a branch whose
contents must stay private. Each group lists the commit and a result per
file in the run summary. A failure leaves the group red, prints up to 200
lines of diagnostic output in the job log and lets the other files run.
No artifacts are uploaded. Focused tests share the ordinary Browser specs
queue and its three Ubuntu runners. Short browser runs can use one more
Ubuntu runner. Both tools give priority to required checks.
A passing manual run does not replace the required merge checks.

**Main: Browser journeys** checks public browser specs nightly on one main
commit. It uses the same selection as **Tool: Browser specs**. Files that
require accounts, cover private areas or pair Stations stay off public
runners. Gallery and Android have separate workflows. The public summary
counts exclusions without listing them.

Three Ubuntu groups run the product suite, two split the extended suite
by estimated duration, and one runs the remaining public suites. Each
extended group uses its own Station and one worker. At most three Ubuntu
groups run at once. Waiting pull requests and merge groups have priority.
The final macOS group checks font swaps with Arial and runs Task review
with installed Chrome and a private walkthrough output directory. This
does not qualify Windows fonts.

The smoke group runs the Brief autosave check and requires the reference
host mismatch receipt. The Windows benchmark belongs to **Tool: Interactive
workspace performance**. The live Claude reply requires a separate signed-in
run and remains unqualified. Both are outside the public case selection.
Each group has 45 minutes for tests. Missing results, blocked cases and
failed groups turn the run red. The public report omits test titles,
errors, traces and machine names. This workflow uploads only counts and
spec identifiers, so it skips Playwright trace recording. Use **Tool:
Browser specs** or a local run to retain a trace on failure.

To locate a failure, open the group's `counts.json` artifact. Each row's
`index` is the zero-based manifest position on the tested commit.
`failedCases` lists one-based positions in that file's Playwright plan
after selection, including skipped cases in the numbering. Match them to
the same commit and filters. Completion order and retries do not change
the positions. The issue summary still reports counts and known failures.

Set `BROWSER_HEALTH_ISSUE` to the number of the issue named
`Browser journeys: nightly runs`. Each run has one comment, updated on a
repeat. Main: Health tracks a red run separately and checks for a missed
schedule. The [known failures](../../scripts/browser-journeys.mjs) record
the case and observation date. Remove entries as fixes land. Known
failures stay red. New failures are marked separately.

Before Stable, require an empty known list and one green run covering every
public spec on the exact release commit. Check the separate private and
platform results as well. Start it from main with
`gh workflow run browser-journeys.yml --ref main -f commit=<full-main-sha>`.
Use a first-parent commit. Re-run all jobs together for a new result.
A partial retry cannot borrow another attempt's evidence. This workflow
neither checks pull requests nor authorizes publication.

**Tool: Browser specs** runs browser specs of a branch on GitHub's free machines,
started by hand. Use it before one of our own machines when the branch is on
GitHub and its specs may run there:

```sh
gh workflow run browser-specs.yml -f branch=<branch> -f specs="task-first-home settings"
```

Add `-f short=true` for a small selection that should run alongside a long
run. This queue runs one request at a time on one Ubuntu runner. Name the
specs explicitly. After exclusions, deduplication and splitting by suite and
size, the planner must have one or two parts. A larger plan stops before
any tests start. Use the ordinary queue for that selection.

- **Ordinary queue** runs up to three Linux parts at once. Omitting `specs`
  selects every eligible file and can take hours.
- **Priority** is checked after runner allocation, before planning and again
  before each part. Both queues give way when a pull request or merge group
  has waited more than a minute for Linux or, when all 20 places are taken,
  for any runner. The ordinary queue waits up to 20 minutes before planning
  and five minutes before a part.
- **Short queue** also gives way as soon as a merge group is queued or running,
  even before its jobs appear. It gives way if counting its runner would leave
  fewer than five of the 20 places free. In each case it exits without waiting.
  This check sees only this repository's current jobs. Coordinate starts
  with the CI owner. A running part cannot give its runner back early.
  A run that gives way is red and marked **Not run**.
- **Result:** one line for each file: passed, failed with the first failure, skipped,
  or did not finish. A part with a red file is red too, and the run's page names the
  red files. Pictures and traces of the failures are its artifacts for seven days.
  It informs; nothing waits for it.
- **Title:** the branch and whether you selected specs. The names appear once the
  plan has left out the private ones.
- **Left out and only counted**, because the log is public: specs about access,
  sign-in or devices, those that pair two Stations, and those that need an account.

Whoever started a run watches it. A part ends after 35 minutes at most; anybody
with write access may cancel a run that hangs, and the next one starts:

```sh
gh run list --workflow browser-specs.yml --limit 5
gh run cancel <run id>
```

[`browser-specs-by-hand.mjs`](../../scripts/browser-specs-by-hand.mjs) splits the
specs and writes the result.

The bounded [CI browser installer](../../scripts/install-playwright-browsers.mjs)
uses the installed Playwright package. Windows runs its advertised CLI binary
with Node; other platforms use `npx --no`. Neither path fetches a new Playwright
package. Browser downloads still use the ambient `PLAYWRIGHT_BROWSERS_PATH`.

New or materially changed test files state their measured wall cost in the
pull request (the `test:focused` duration line is the receipt). A file that
needs seconds must name the contract no cheaper layer proves; prefer splitting
by owner boundary over widening a slow file. Weighted capacity planning and
the resource manifest stay the scheduling authority — this disclosure is
review evidence, not a separate budget system.

### Source size ratchet

Run `npm run source-size:ratchet` from the repository root. The
pre-push static gate runs it for changes to either source tree or to the
gate itself. `gate:ui-contracts` also runs it as part of `verify:static`.

The ratchet counts physical lines in tracked JavaScript, TypeScript and
stylesheets under `src-ui/src` and `src-server`, excluding tests, fixtures and
generated sources. It uses the TypeScript syntax tree to measure declarations,
methods, and callbacks, including nested functions. The default ceilings are
1,000 lines per file and 700 per function. Larger sources have individual
ceilings in [`source-size-baseline.json`](../../scripts/source-size-baseline.json).

Only sources a branch changes since its common ancestor with `origin/main`
count. A file or function already over its ceiling that a pull request leaves
alone never fails that pull request; it counts again once a change touches
it. Without a common ancestor every source counts.

- **Advisory (`"enforced": false`).** Overages appear in the logs and the
  build continues, including for PRs already armed when the ratchet lands.
  `npm run source-size:ratchet -- --update` records current sizes, including
  increases.
- **Enforced (`"enforced": true`).** Overages fail the check. After shrinking
  a large file or function, run the same update command to lower its ceiling
  or drop its entry if it fits the default. If a necessary edit adds lines
  to a file at its ceiling, remove or extract at least as many lines. An
  extraction into newly written code still uses the default ceilings.
  The gate compares proposed ceilings with the common ancestor of the branch
  and `origin/main` once that ancestor has enforcement enabled. A branch
  must keep enforcement enabled and merge `origin/main` if it predates the
  switch. A `Baseline` row identifies the setting or ceiling to fix in
  the baseline JSON.
  If the log says the comparison was skipped, fetch `origin/main` and
  enough history to resolve the common ancestor.

Stage file renames and moved code so Git and the scanner can see their new
paths. A Git-detected rename carries the file ceiling over. When a recorded
function disappears from its original scope, a unique same-scope match above
700 lines can inherit its ceiling. A newly added file can use its largest
transferred function ceiling if that exceeds 1,000 lines. The whole file,
including imports and other code, must fit within that ceiling. The source
file gives up the transferred lines, down to the 1,000-line default. Run
the update command to record the new paths and measured sizes.

The owner switches enforcement on once the large pending merges are on main
(#6136): merge current `origin/main`, run the update command while still in
advisory mode, and set `"enforced": true` in the same change. Branches that
start after it lands inherit shrink-only ceilings for the files they change.

### Pre-push orchestration transfer gate

`.githooks/pre-push` runs `scripts/check-prepush-orchestration-transfer.mjs`
on every push. When the push range touches a measured transfer input
(`src-server/runtime/**`, `src-server/routes/orchestration/**`,
`src-server/providers/**`, `src-server/services/orchestration/**`,
`packages/contracts/src/**`, `packages/sdk/src/client/**`, `package.json`,
the lockfile, the gate scripts themselves, or the transfer fixtures) it runs
`npm run transfer:gate`, which captures the orchestration transfer matrix twice
on an exact baseline at the merge base of `origin/main` and the candidate, and
once on the candidate, and compares them against
`scripts/fixtures/orchestration-transfer/budget.json`. The gate is not
among the required CI checks, so a push that skips it with `--no-verify` lands
unverified on `main`. Do not skip it; use the knobs below.

A capture refused by a measured byte or frame budget retains a separate
`<capture-path>.failure.json`. It binds the target revision and tool digest to
the failed phase, its limit, and at most 128 checkpoint-relative frame
identities. Known routing names and numeric cursors remain readable; method,
thread and turn identities are hashes. Payloads and tool output are excluded.
The capture still exits nonzero, and this diagnostic cannot satisfy the
successful matrix or promotion receipt. Preserve it when diagnosing a red gate.

`frames` counts a phase's event frames only. The route flushes a trailing
`orchestration:activity` frame 100 ms after a coalesced event that carried no
activity binding. Station-native ends its heavy turn with one
(`session.state-changed`) and measured 45 frames instead of 44 when a slow host
closed the stream after the flush. The scenario now waits for that frame before
closing the live stream, so the phase always contains it and two baseline
captures compare equal in bytes as well as frames. The recorder counts these
frames apart (`activityFrames`; their bytes still count toward the wire and
decoded ceilings), and the scenario requires exactly
`ORCHESTRATION_TRANSFER_LIVE_ACTIVITY_FRAMES` per source (0 for the external
engine, 1 for station-native) and none in any other phase. The scenario's own
barriers use the same bound as the capture's (half of the configured timeout),
and the gate's `FAIL:` line names `STATION_TRANSFER_CAPTURE_TIMEOUT_MS` for any
`barrier timed out` message. A trailing activity frame that never arrives is
reported with the number of activity frames seen and as a possible regression in
the route's flush, not as load, and a live phase whose frame count is not one
heavy turn fails with the frame count, `activityFrames` and the frame
identities in the retained `.failure.json`. The gate repeats any scenario
refusal text on its `FAIL:` line.

After resolving the target revision and tool digest, capture also maintains
`<capture-path>.progress.json`. This bounded snapshot contains only those
digests, the baseline revision, a fixed phase name, and monotonic elapsed
milliseconds since snapshot creation, not since child spawn. It marks source validation, imports, runtime startup, both
measurements, report writing, and cleanup. A child killed by the liveness bound
can leave its last phase even when no measurement report exists. The snapshot
contains no payloads or error text. A diagnostic write failure emits a fixed
phase-only warning and does not interrupt measurement or cleanup. Neither
the snapshot nor its warning establishes success; the gate
still requires a completed capture and comparison. `cleanup-complete` means
cleanup settled, including after a measurement refusal. Failures before the
initial revision/digest resolution can still leave no snapshot.


**The gate finds its own baseline (#2925).** With
`STATION_TRANSFER_BASELINE_ROOT` unset, the gate resolves the merge base and
reuses any registered worktree that is detached at exactly that SHA, is clean,
passes `dependencies:verify`, and is named `…transfer-baseline-<sha>` with any
abbreviation of seven or more hex characters (`4294-transfer-baseline-<sha>`,
or a lane's own `<lane>-transfer-baseline-<sha>[-<date>]`). A worktree at any
other commit is never used, whatever its name claims. When none exists, the
refusal prints the one command that prepares and installs it; run it and push
again:

```bash
npm run transfer:gate -- --prepare-baseline --baseline-root "$BASELINE" --base "$MERGE_BASE" \
  && (cd "$BASELINE" && npm run dependencies:ci && npm run dependencies:verify)
git push -u origin <branch>                                                    # no variable needed
STATION_TRANSFER_BASELINE_ROOT="$BASELINE" git push -u origin <branch>       # explicit override
```

Both roots must be clean, at the exact SHAs, with dependencies matching their
lockfiles; the gate never installs anything. The suggested baseline is a
sibling of the primary checkout under `station-worktrees/`, never nested
inside a checkout. Because the baseline is the merge base, `origin/main`
moving does not invalidate it; merging `origin/main` into the candidate does,
unless the push is a pure merge of main (below).

To inspect dependency accumulation without deleting anything, run:

```bash
node scripts/worktree-hygiene.mjs
node scripts/worktree-hygiene.mjs --json
```

The ordinary report lists root `node_modules` directories even in kept lanes;
JSON exposes `dependencyDirectory` (`true`, `false`, or `null` when unreadable).
Symlinked dependency paths are not counted as directories. This is an inventory,
not a disk-size estimate or evidence that a lane is inactive. Before retiring
anything, check live processes, submission handoffs, recent use and local changes.
The report never removes dependencies or worktrees.

Prefer the preparation command's canonical `4294-transfer-baseline-<sha>` name.
Automatic baseline retention owns only that naming convention and preserves
in-use, recent and retained baselines; Windows skips pruning when it cannot
prove process inactivity. Legacy `<lane>-transfer-baseline-<sha>` names remain
usable for the explicit baseline selection above, but automatic retention does
not own them. When a detached legacy lane's HEAD matches its name, the inventory
calls out that retention gap without declaring it disposable. Repeatedly
clearing package caches leaves those installed dependency trees in place.

**A pure merge of main skips the expensive lanes (#3101).** When every pushed
ref only adds clean merges of `origin/main` on top of the tip the remote
already holds, `.githooks/pre-push` skips the push-range checks, documentation
freshness (which otherwise refuses only a clean checkout of the pushed commit,
with no untracked review-ledger file, on a branch that records reviews, and
warns in every other case), transfer gate, static gates and SDK barrel; the main-conflict warning,
biome, the governance proof and the commit-subject gate still run. `scripts/prepush-pure-merge.mjs` owns the rule:
the remote ref is the record of the last push the hook accepted, each merge's
second parent must be on `main` as the remote itself reports it (`git
ls-remote`, never a local ref such as `origin/main`), and each merge's tree
must equal the conflict-free automatic merge of its parents. Replace objects
and grafts are disabled for every Git read. A conflict resolution, an edit
amended into the merge, a new non-merge commit, a new branch, a tag, or any
Git or network failure runs every lane. The required CI checks still gate the combined head.

**A pass is recorded, so repeating a dropped push does not repeat its checks
([#6676](https://github.com/kontourai/station/issues/6676)).** Git opens the
connection to the remote before it runs `pre-push`, and that connection stays
idle until the hook exits. GitHub closes an SSH session left idle for about six
minutes (361 s measured on 2026-12-18). A push whose checks queued that long
for a [heavy-check slot](#host-heavy-check-slots) passes them, and git then
reports `Connection to github.com closed by remote host` and moves no ref. The
hook cannot keep a connection alive that was opened before it started, so its
last step records the pass and its first step lets the same push through
without running a check. `scripts/lib/prepush-pass-record.mjs` owns the rule.

- The record is `station-prepush-pass.json` in the worktree's own Git
  directory. It is reused only when all of these still hold: the remote name
  and address; the ref lines git hands the hook (each local ref and commit,
  each remote ref and the commit the remote holds); `HEAD`, with no uncommitted
  change and no untracked file; the commit behind the base ref
  (`STATION_BASE_REF`, default `origin/main`); the Node version, platform and
  architecture; and an age under one hour.
- Anything else runs every check, as before: no record, an unreadable or
  malformed one, a different commit or destination, a moved base, a changed
  working tree, or any Git failure while deciding. A refused push records
  nothing. A push that lands moves the remote ref, so its record never matches
  again.
- The hook's last line says whether the pass was recorded, and why not when it
  was not (a working tree with uncommitted or untracked files is the usual
  reason). After five minutes or more on an SSH remote it also says that the
  connection has probably been closed and that pushing again does not repeat
  the checks.
- `git push --dry-run origin <branch>` runs the same hook and records the same
  pass, so the push that follows it reuses the record and no check runs while
  its connection is open.
- A client keepalive prevents the hangup: idle sessions with
  `ServerAliveInterval` 20 and 30 were still open after 25 minutes on the same
  day. Station does not set one. The only repository-scoped place for it is a
  local `core.sshCommand`, which would replace your own ssh command and is a
  key Station's coding routes refuse to read a repository with. To set it for
  yourself, add `ServerAliveInterval 30` under `Host github.com` in
  `~/.ssh/config`.
- The record is a convenience for repeating one push. It is not a verification
  receipt, and writing one by hand is the same as `--no-verify`.

**Slow hardware raises `STATION_TRANSFER_CAPTURE_TIMEOUT_MS` (#1279).** Each
capture is bounded by a liveness timeout that defaults to 60 000 ms,
calibrated at just under 28 s on the reference Mac. It is a dead-child guard,
not a performance budget, so raising it weakens no measured claim; the value
must stay a finite positive integer so a hung capture still fails. One setting
covers the whole capture: the gate passes the bound to the capture child, and
each internal barrier (retained history persisted, heavy prefix persisted, and
so on) gets half of it, so a barrier that is genuinely stuck reports itself
before the outer kill. A barrier timeout names this variable in its `FAIL:`
line (#3058):

```bash
STATION_TRANSFER_CAPTURE_TIMEOUT_MS=180000 \
STATION_TRANSFER_BASELINE_ROOT="$BASELINE" git push -u origin <branch>
```

Why this is an environment variable rather than a local edit: the gate refuses
a dirty candidate root, and `scripts/orchestration-transfer-gate.mjs` is itself
a measured input, so a committed raise of the constant puts the gate in scope
and trips the gate it is trying to fix. On a machine the default locks out,
the override is the only way to run the gate at all.

The gate's failure text names both variables. A transfer budget regression
is a real finding: raise the fixture envelope only with a matching
`policy-attribution.json` record, never by editing the bound.

### Agent context budget

`src-server/runtime/agents/agent-context-budget.json` records, in UTF-8 bytes,
the context Station itself puts in front of every engine session: the
`tools/list` of each built-in MCP server (name, description and input schema)
and Station's injected text (orchestration instructions, workload budget,
chat-image line). `stationControlDefaultToolListJsonBytes` and
`stationInstructionsDefaultSetClaudeBytes` measure what a person's own chat is
given by default (#6067): the default orchestration tools, and Claude's
instructions for them. station-control is measured twice: `bound`, the listing
Claude's in-process delivery receives, and `delegated-custody`, the subset ACP
engines, and Codex without its bound channel, list. `codexBoundToolsJsonBytes`
measures the `dynamicTools` Codex's bound channel offers at thread start, the
browser tools plus the whole station-control catalog at `bound`, through the
mapping the adapter sends. `agent-context-budget.test.ts` beside it recomputes each
number from live source and fails when the file disagrees, so update the JSON
to the measured values in the same change. When text shrinks, lower the
number. `PR: Agent context budget` fails a pull request that raises any value
above its merge base's, so only the pull request's own change counts; a branch
that predates the file passes until it merges `main`. Cut the added text first; if the growth is worth it, a
maintainer adds the `agent-context-increase` label. The workflow counts a key
the merge base lacks as growth, so a pull request that adds a measurement also
needs that label: accepting new keys unlabeled would let a renamed key reset
its baseline. On a merge conflict in the
JSON, rerun the test and take its measured values.

### Latest E2E screenshot evidence

Every completed `verify:e2e:full` run atomically replaces the ignored latest E2E projection
at `.kontourai/e2e-latest/`. Start with
`.kontourai/e2e-latest/manifest.json` for its run ID, revision, per-bucket
PASS/FAIL/EMPTY verdicts, and bounded inventory; open
`.kontourai/e2e-latest/index.html` only to inspect an individual screenshot. A failure or empty
screenshot bucket replaces stale green evidence truthfully. CI artifacts cannot
modify a checkout themselves: run `npm run sync:e2e:latest` (or pass
`-- --run-id <id>` / `-- --status <conclusion>`) to download and validate the
latest compatible completed Tool: CI extended artifact. Never paste the directory's
image bytes or broad logs into agent context. For changes to rendered UI,
[attach the screenshots you inspected](#attach-pr-screenshots) to the PR body.

The Windows portable floor is deliberately not named or treated as
`test:full`. It combines the physically proven pre-push tier with the portable
OpenSSH argv, cleanup, and broken-pipe contracts, the file-memory
transcript durability suite, the Windows process identity probe run
against real processes, and the Windows owned-process registry suite. The
durability suite is here because torn-tail repair truncates through a
non-append descriptor, which Windows requires. The probe test is the one test
of that PowerShell probe that does not fake it (skipped off Windows). It also
compiles the archive's process-birth helper and proves the helper prints the
probe's birth (#2805). The PowerShell module suite starts Station's permission
program with the module path PowerShell 7 leaves and with broken modules, and
checks that a real failure is still refused. The registry suite kills a real owner and proves the
startup sweep reaps its orphaned engine and grandchild (#3873). The
supervisor's terminal workload tests run there too: the workload host with
real ConPTY shells, and a journey whose shell keeps its pid and journal across
a handoff of built supervisor and workload host bundles. The command-session
suite runs there as well: output caps, exits and ACP engine terminals without a
PTY (its PTY restart cases are POSIX-only). So do the terminal session,
real-socket and retention suites, typing into cmd.exe on ConPTY, their cases
built on POSIX job control POSIX-only; the history file privacy suite, which
reads the permissions Windows reports; the private database suite, which
opens a database in a folder that others may read and checks that Windows then
shuts them out; the saved history suite, which trims
while another program holds a history file open; and the agent-run and script-runner
suite with the launch builder's cases: package managers' batch shims run
through cmd.exe, and an approved command reaches cmd with its quotes as shown
(#3994). The floor also runs `release.yml`'s Windows Authenticode observation
step under real pwsh against an unsigned MSI, a PE signed at test time with a
throwaway untrusted certificate, that PE tampered, and a publisher-signed PE
(#3591; skipped off Windows). [`scripts/windows-portable-floor.mjs`](../../scripts/windows-portable-floor.mjs)
runs each terminal process suite in a Vitest invocation of its own after the
other files, so a forked worker that dies (the fault tracked in #4626) hides no
other suite's results; every invocation runs, and any failure fails the floor
without a retry. Its coordinator records fork PIDs, numeric and hexadecimal
exit codes, and signals in `.kontourai/verification-output/windows-workers-*.jsonl`;
the Windows verification artifact retains those records even when the floor
fails. The observer does not consume worker exceptions or change verdicts.
A failed invocation also leaves its crash evidence in
`.kontourai/verification-output/windows-portable-floor/`, which the job uploads:
how each Vitest worker ended and whether Vitest had asked it to stop, Node
fatal-error reports, and the Application log's crash entries since it started
(#4626). Only the Application log's exact `NoMatchingEventsFound` error becomes
an empty event list. An unavailable or refused log read remains an error in
the evidence; it does not establish that no crash events occurred. The focused
collector cases execute the generated PowerShell with a substituted event
provider, rather than reading the machine's Application log.
A second real process also keeps replacing the Station identity record while
Station reads it, because Windows can refuse either side of that.
The floor also starts the system's real keep-awake request and kills its owner,
so the hidden PowerShell that holds it must end too. The battery suite there
reads sample answers, not the machine's own battery.
The adapter suite also runs in the floor: its owned children cover
concurrent native exits/resizes, paused silent-reader retirement, and vendor
cancellation. Issue #4626 records the captured access violation, handle-table
reproduction, and dependency repair; retained source/binary receipts establish
each run's qualification. A ConPTY cannot change
parents, so Windows is where that design is load-bearing.
Full Windows Vitest parity
remains failing closed under issue #1420; do not add exclusions or
`continue-on-error` to relabel that gap green.

Every synthesized merge-queue candidate runs that bounded floor. On admitted ready
PRs, the base classifier can defer the duplicate Windows work for changes
confined to docs, changesets and TypeScript or CSS in UI components, views
and UI tests. This requires both a negative Windows classification and a
negative Rust classification. Unknown inputs run the floor. The stable job
still reports the
`Windows PR portable floor` check. Its workflow is read from the protected base
through `pull_request_target`, checks out the exact candidate repository and
SHA, and executes on an ephemeral hosted Windows runner with read-only
permissions and no persisted credentials. Forks run the same proof; they are
not silently converted into a skipped required check. Once a pull request enters
the queue, `merge_group` runs the same floor against GitHub's temporary commit,
which already contains current `main` and any earlier queued changes. The
physical Windows
workflow remains a separate post-merge hardware-reference diagnostic and does
not replace the PR gate.

The floor's desktop Rust compile (`cargo test --no-run`) runs only when the
candidate changes an input that crate reads: `src-desktop/`, any Cargo
manifest, lockfile or toolchain file, and the few outside files the crate
pulls in (listed as `desktop-rust` in `scripts/classify-ci-change.mjs`). The
classifier is taken from the base commit, and every failure to classify
compiles. A relevant compile also checks the Desktop test build's `webdriver`
feature, whose WebDriver plugin must use the same Windows crates as Tauri; a
mismatch compiles elsewhere and fails only on Windows (#3994). The job, and so
the required check, runs either way. TypeScript is
not re-checked on Windows; `ci:fast`'s typecheck aggregate owns that verdict.
After a relevant compile, the same job runs the real Credential Manager
recovery test. It creates uniquely named Station entries, verifies their raw
`account.service` targets are included in the history search, checks that
the credential-history observation reports those entries, and deletes only its own entries.

The floor also runs the [Windows resource-staging keeper](../../scripts/__tests__/windows-resource-staging.test.ts) before Cargo. It
executes the workflow's PowerShell staging body in a temporary directory and
checks the configured resource-source directories and private Node sidecar at
the Cargo boundary, including bundled examples. The fixture uses a cached,
digest-pinned test distribution to execute the production preparation script.
This proves staging, not Rust compilation or installed-app execution. The same focused step runs the
[Tauri context caller tests](../../scripts/__tests__/tauri-context.test.ts),
checking real installed npm/local Tauri versions and explicit missing
prerequisites on Windows. The report caller tests have an 80-second harness
bound (scaled only for local host liveness), covering the existing 60-second
report child, Windows fixture compilation and parent overhead. Production
probe deadlines remain 10/30 seconds. Per-call start/return evidence under
`.kontourai/verification-output/tauri-context-test-*` retains redacted probe traces before assertions, capped at 64 KiB with an
explicit truncation flag. A missing return records an interrupted child. These tooling checks do not establish native app
startup, packaging or device behavior. A repair to this base-controlled workflow must land
on `main` before a dependent PR's head can use it.

The hosted Windows floor always uploads its existing redacted verification
receipts and output, including failed runs. A cleanup record with one surviving
owned child is a boolean failure to prove settlement, not an enumerated live PID.
The structured settlement line identifies the last observed COMPLETE, guard
close, stdout/stderr EOF, drain, and acknowledgement barriers. Its
`stateMessagesObserved` count says how many launcher state messages the
coordinator folded in; at zero the drain flags stay `null` and the barrier
fields are coordinator defaults, not an observed snapshot. It contains only
validated exact coordinator, target, and guard PID/start identities; a wrapper
start that was not already known remains `null`. Environment, arguments, command
paths, and raw unredacted output are outside this diagnostic. The record locates
the missing proof barrier; it does not claim the underlying Windows failure is
fixed. The [owned-command runner](../../scripts/lib/owned-process.mjs) observes
wrapper exit even when Windows omits `close` or `disconnect`. It gives pending
IPC delivery a bounded window after exit and reports a command failure if the
launcher provides no result. Job settlement still requires proof from the
guard and output barriers or an explicit abort acknowledgement.

### Unified usability feedback

The fresh-home workflow combines its route walkthrough, core-loop receipts,
UI sweep result, and semantic image review into one report. The implementation
is `scripts/usability-feedback.mjs`; the workflow uploads `report.json` and
`report.md` and updates one rolling comment on the audit batch issue.

Run the existing walkthrough and core-loop commands first, then:

```bash
UI_AUDIT_REVISION=$(git rev-parse HEAD) node scripts/usability-feedback.mjs
```

Only `test-results/fresh-home-walkthrough/gallery/*.png` is sent for image
review. Use isolated test homes, not personal desktop captures. The reviewer
uses `OPENAI_API_KEY`, optional `OPENAI_BASE_URL`, and `UI_REVIEW_MODEL` (matching
the repository review model by default). The hosted workflow reuses the
repository's existing review credential. It sends four images per request,
records their SHA-256 hashes, and requires an acknowledgement of every image.
Missing credentials, missing artifacts, invalid output, incomplete responses,
and unexercised journeys are `NOT_VERIFIED`. Exit 0 means all reported checks
passed; 1 means a failure or candidate visual finding; 2 means incomplete
coverage. `DISABLED` is the one exception to exit 2 (next section): it is
listed, never counted as a pass, and does not move the exit code.

This suite does not run the interface tests again: main's full test run
(`main-qualification.yml`) runs every one of them. The report names its newest
finished run, with commit and age, from `main-full-runs.json` in the input
folder, which the workflow downloads. A run older than a day, or none, is
`NOT_VERIFIED`. The walkthrough switches on the previews that are part of the
coming release (`RELEASE_PREVIEWS` in `tests/live/helpers/station-instance.mjs`),
so it opens the pages people will get.

#### Engines installed on the computer that runs a suite

By default, every browser suite, including `smoke-live`, uses a temporary
home, separate configuration folders and a test user name. The runner gives
its Station and its tests a `PATH`
without those programs and turns off the lookup in the login shell and the usual
install folders. It also hides the ways to a real sign-in: the macOS Keychain,
which is looked up by user name, and variables such as `ANTHROPIC_API_KEY`. Then
it asks the Station to look: if it still finds an engine or a sign-in, or
cannot look, the run stops before any test. A spec that needs an engine brings
its own stub. A new built-in engine's program goes in `HOST_ENGINE_PROGRAMS` in
`scripts/lib/e2e-host-engines.mjs`; a test fails until it does.

#### Checks that require a signed-in account

CI runners hold no engine CLI login and no funded review credential. Until
#2318 lets CI use the owner's Station, a check that needs one is disabled in
CI, visibly, rather than left to fail or time out. The decision and rendering
live in `scripts/lib/account-requirement.mjs`; each check declares its
requirement where its own metadata lives:

- an E2E spec: `requiresAccount: '<the account>'` on its `tests/e2e-manifest.mjs`
  entry;
- a core-loop journey in `CORE_LOOP_ACCOUNT_JOURNEYS` in
  `scripts/lib/account-requirement.mjs`;
- the semantic image review in `scripts/usability-feedback.mjs`.

Accounts are absent when `STATION_CI_ACCOUNTS=absent`, or when it is unset and
`CI=true` or `GITHUB_ACTIONS=true`. The value `present` declares an available
account. It does not grant browser tests access. Other values are refused. The affected workflows set `absent`
explicitly. A declared check is then skipped before it starts (a spec is
dropped before any Station boots; a journey never begins; the image reviewer
makes no request), with the reason "requires a signed-in account; disabled in
CI until #2318". It appears under **Disabled in CI (requires account)** in the
step summary, the coverage coordinator's summary and the latest-E2E manifest
(`buckets[].disabled`), and the usability report, where its status is
`DISABLED`. It is not a pass, and it does not make the job exit non-zero;
`NOT_VERIFIED` from any other cause still exits 2.

A full browser suite leaves account specs out even on a signed-in host. To
authorize a single `smoke-live` account spec, name it with `--spec` and set
`STATION_E2E_HOST_SPEC` to its exact manifest path for that invocation only.
A spec marked `sendsRealTurns: true` also requires `STATION_CI_ACCOUNTS=present`.
A missing permission or a mixed selection stops the runner with exit 1 before
Station starts. Keep new stand-in specs in a suite such as `product`. Declare
an account requirement only if the check needs the login.

The CLI agent, Tauri shell, live walkthrough, terminal and journey runners
also start children in a private environment. The Tauri build can find the
installed Rust toolchain. Browser reporters receive their output paths.
A full core-loop run exercises pairing and lists the engine journeys as disabled.
For a real turn, name one account journey in `CORE_LOOP_JOURNEYS` and grant that
same ID through `STATION_E2E_HOST_SPEC` for this invocation. It requires
`STATION_CI_ACCOUNTS=present` as well. The engine requirement flags alone
cannot authorize a sign-in.

For a local review using the installed Muse CLI and its configured provider,
set `UI_REVIEW_BACKEND=muse`. This does not require the CI review API key.
Muse receives only the named screenshots and review prompt; shell, file writes,
web tools, personal context, and session logging are disabled for that run.
The same per-image accounting and completed-response validation still apply.
For gallery-only input, place `capture.json` and its PNGs under `<input>/gallery`:

```bash
UI_AUDIT_REVISION=<captured-commit-sha> UI_REVIEW_BACKEND=muse \
  node scripts/usability-feedback.mjs <input> <report-directory> --gallery-only
```

The default Responses API backend remains available through `OPENAI_API_KEY`,
`OPENAI_BASE_URL`, and `UI_REVIEW_MODEL`. Image capability and funded access
must both be available; missing credentials or partial responses remain
`NOT_VERIFIED`, while visible defect candidates retain `FAIL`.

Image findings are candidates requiring reproduction, not permission to edit
code or replace reference images. The exact pixel comparison remains a separate
check against the reviewed gallery baseline below. A screenshot audit cannot
establish model/cache continuity, device delivery, or the absence of a transient
error between frames. Exercise those journeys and retain their separate results.
For UI repairs, capture the failing state, add a meaningful behavior or browser
geometry regression, fix it, and repeat the same action sequence. Include narrow
regions inside wide windows, hover and keyboard focus, external sessions, and
reconnection; do not merely reload the default home screen.

### Targeted screenshot capture and the baseline diff loop (station#4464)

`tests/screenshots.spec.ts`'s `SCREENS` list can be captured as a named
subset instead of the full gallery: set `STATION_E2E_SCREENS` to a
comma-separated list of `SCREENS[].name` values, or pass `--screens=` through
the runner. **These are not interchangeable.** Through
`npm run test:e2e:screenshot`, only `--screens=` works —
`npm run test:e2e:screenshot -- --screens=home,agents`. `run-e2e-suite.mjs`
deliberately clears any ambient `STATION_E2E_SCREENS` on every spawned
Playwright process with an explicit `undefined` (not a conditional spread),
specifically so a stray env var left over in a shell can never silently
partial an unflagged full run — so
`STATION_E2E_SCREENS=home,agents npm run test:e2e:screenshot` is **not**
equivalent; it silently captures the full gallery. `STATION_E2E_SCREENS` is
honored only by a bare, direct `npx playwright test tests/screenshots.spec.ts`
invocation that bypasses the runner entirely (no `run-e2e-suite.mjs` process
in between to clear it) — e.g.
`STATION_E2E_SCREENS=home,agents npx playwright test tests/screenshots.spec.ts`.
An unknown screen name fails the run loudly rather than silently capturing
nothing. Every screen is photographed in the theme its name states (`-dark-` or
`-light-`), or in the configured dark default when it states none. All screens
share one browser page, so the capture sets that default before each screen and
refuses a photograph in another theme: a picture must not depend on which screens
ran before it. A scene that changes the theme or another page-wide setting must
still restore it. `gallery/capture.json` always records the requested subset under
`selection` (`null` for a full run), so a partial gallery can never be read
as full coverage downstream.

`scripts/screenshot-diff.mjs` is the comparator, exposed as two npm scripts.
Comparison is **exact**, not perceptual — no threshold, no hash-distance
tolerance. An earlier perceptual-hash design was rejected: re-run noise on
live-data screens reached far past any real regression signal, because two
always-visible chrome regions (the header connection chip, the sidebar build
stamp) and unmocked live data made even a pixel-identical rebuild read as
"changed". The fix belongs in the capture, not a threshold —
`tests/screenshots.spec.ts` freezes CSS animations, CSS-hides every region
whose content is genuinely environment/timing-dependent rather than a
property of the screen under test (see `hideVolatileChrome`'s doc comment
for the full, occasionally-surprising list — a hidden connection-status chip
still shifted its siblings until it was switched from `visibility: hidden`
to `display: none`), waits out shared loading skeletons, and mocks the
handful of live endpoints (resource posture, sessions, action-operations,
Connections-hub engine detection, and the server update check, routed by
path because its URL carries a query that a whole-URL glob misses) that
otherwise raced the fixed settle window — so that two captures of the identical build decode to identical
pixels and exact comparison is strictly simpler, and strictly more
trustworthy, than any threshold.

Profile captures hide only the completed "Updated ..." timestamp
line. Missing-time fallbacks, usage scope, failure notices, and the rebuild
control remain visible. These pixels do not establish accounting freshness.

The screenshot bucket runs under its own `playwright.config.ts` project
(`screenshot`, matched to `tests/screenshots.spec.ts` only — every other spec
still runs under the plain `chromium` project) with deterministic-rendering
Chromium launch flags (`--force-color-profile=srgb`,
`--force-device-scale-factor=1`, `--disable-lcd-text`,
`--font-render-hinting=none`, `--hide-scrollbars`, `--disable-partial-raster`,
`--disable-skia-runtime-opts`, `--use-gl=angle --use-angle=swiftshader`) — a
defensive pin against a future Chromium/host default change, since headless
Chromium on the measured host already rasterizes through software
SwiftShader/Vulkan by default. What had been diagnosed as residual
sub-pixel rasterization jitter (station#4464) turned out, on closer
inspection of the diff images, to be a genuine content race instead: the
Customize list's counts (`useIntegrationsQuery` /
`GET /integrations`, `useSkillsQuery` / `GET /api/system/skills`) and the
summaries on the landing, Providers and Knowledge screens
(`useGlobalKnowledgeStatusQuery` / `GET /api/knowledge/status`) can
still be mid-fetch when any of the Customize screens is shot, because TanStack Query's default
`staleTime: 0` re-fetches on every fresh mount rather than trusting an
earlier screen's cached value. `armConnectionsHubBadgeSettle` in
`tests/screenshots.spec.ts` arms a `page.waitForResponse` for those endpoints
before each of those screens' `page.goto` and awaits it before the
shot. A screen waits for the knowledge status only when it reads it (the landing,
Providers, Knowledge and the phone landing); Engines and Tools do not, and waiting for a
response a screen never makes would pay the whole 15s on every run. With both fixes in place, repeated full captures compared bit-for-bit
identical across every screen, including `motion-reduced-notification`
(previously the one hand-marked `volatile: true` exception) — its
`volatile` marker has been removed.

Before photographing, the gallery also waits up to 15 seconds for branded
identity tiles to contain their SVG, image element or explicit glyph. An empty
lazy-mark tile fails capture rather than becoming a reference. This checks
artwork presence, not whether an external image has decoded. The Settings
explanation capture records the main column's scroll metrics in `capture.json`
so a shifted frame can be diagnosed without resetting or hiding its state.
The Settings explanation capture also requires the application frame to stay
at scroll position zero with its toolbar in view. Phone Settings checks at
320px and 390px exercise real wheel scrolling in the nested content while the
outer frame stays bounded. These are Chromium checks; the older-WebView
fallback remains outside that execution proof.

Baseline artifacts (both committed):

- `tests/screenshots.baseline.json` — small, diffable manifest: per screen,
  its dimensions and the sha256 of its **decoded RGBA pixel buffer** (not
  the PNG bytes — immune to encoder/compression drift). This is the fast
  path: an unchanged screen never touches its reference image.
- `tests/screenshots.baseline/<name>.png` — the reference image itself,
  read only when a screen's hash disagrees, to compute and localize exactly
  which pixels moved. Committing the full companion PNG set costs about 14MB
  per regeneration at 166 screens (#4692) — accepted as the price of
  localizing a real regression to exact pixels instead of only knowing a
  screen's hash changed.

- `npm run screenshot:baseline` reads a completed `gallery/capture.json` +
  its PNGs and writes both baseline artifacts. It refuses to write from a
  partial or not-fully-successful capture unless `--allow-partial` is
  passed, in which case it merges in only the screens that were actually
  captured, leaving the rest of the manifest untouched. A genuinely full,
  all-ok run instead **replaces** the manifest outright (dropping any
  screen no longer captured) — except a screen hand-marked `volatile: true`
  (see below), which a replace run carries forward untouched rather than
  overwriting with a freshly computed hash. The manifest carries no
  timestamps or other non-deterministic content: identical pixels always
  produce a byte-identical file.
- `npm run screenshot:diff` recomputes the hash over a current gallery and
  compares each screen against the baseline. A dimension mismatch or a
  sha256 mismatch is `changed`, and localizes the regression: it decodes
  both images, counts the differing pixels, and writes a visual diff PNG
  (changed pixels in red, everything else dimmed for context) to
  `gallery/diffs/<name>.diff.png`, printing that path. `--screens=a,b`
  narrows the comparison to exactly those names — validity is membership in
  the **current capture** (not a union with the baseline: a name the
  baseline knows about but this run never captured is not a valid request),
  and an unknown name fails the run loudly rather than silently resolving
  to an exit-0 "missing" row. A `!ok` capture entry is a **failure**
  (`capture-failed`), never merely informational. An **unscoped** diff over
  a **partial** gallery (`capture.json`'s `selection` is non-null) is
  refused outright — it would otherwise silently compare only the captured
  subset while still printing "OK" as though the whole gallery had been
  checked; pass the matching `--screens=` explicitly instead. The final
  line never says OK unless every screen actually compared was unchanged;
  it prints exact comparison/changed/new/skipped-volatile/capture-failed/
  missing-from-gallery counts either way. Exit 0 only when nothing failed.
- A screen that resists determinism after real effort (mocking, CSS-hiding,
  settle waits) can be hand-marked `volatile: true` (with a `reason`) in
  the committed baseline — a last resort, not a first move. `screenshot:diff`
  then skips it **loudly** (named in the table as `skipped-volatile`),
  never silently folding it into "unchanged" and never failing the run over
  it. Such a screen gets no `<name>.png`: `screenshot:baseline` stores no
  image for it and `screenshot:diff` never reads one. If you want a reference
  purely for human eyeballing, hand-add it as
  `tests/screenshots.baseline/<name>.reference.png` — a name no capture
  writes, and the only one a full-run regeneration preserves (#1652). A file
  at `<name>.png` for a volatile entry is an unclaimed leftover and the next
  full-run regeneration deletes it; a partial run prunes nothing either way.

The repeatability and artifact-size observations above belong to the recorded
capture work; they are not a fresh cross-platform measurement. The current
screen inventory and renderer identity come from the capture and baseline files.

Typical loop: `npm run test:e2e:screenshot -- --screens=<touched screens>`,
then `npm run screenshot:diff -- --screens=<touched screens>` to see whether
the change moved any pixels, without paying for the full current screen inventory or
committing a new baseline until the change is intentional.

#### Where the gate runs, and which renderer the baseline is bound to

The gallery-wide system-status handler preserves the live status response and
replaces only the displayed names: the hostname with `Gallery host`, and the
Station's reported `stationName` with the seeded connection's name, `Station E2E`.
The Station chip, the Station page and the Connect dialog show the reported name
ahead of the label the browser saved, so leaving it alone would show the
container's hostname. This keeps a Docker container's random name out of
exact-pixel references without changing readiness or device locality. The runner's synthetic status leaves out `externalEngines`, so while the page is Home (`/`) the handler adds the rows a fresh Linux host publishes for Claude Code and Codex, with the product's own install recipes from `native-engine-installs.ts`, unless the status already carries engine rows. The Gallery also answers Home's remote-work read (`GET /api/environments/ssh/sessions`) with the authorized empty inventory and the two engine cards' setup reads (`GET /acp/registry/{claude,codex}/install-terminal` and `GET /acp/installation`) as an operator with nothing running. Both fixtures are GET-only, so the host's own refusal of those reads would otherwise be photographed as Home. The Home scenes assert that both Install buttons are enabled and that the remote-work read finished unrefused. The child chat scenes advertise `childWorkSteering` on their handshake and return one empty instruction page for their parent and child, because the SDK checks the capability before it asks for history. Screen-specific status fixtures retain their declared scenarios. The conversation
resync scenarios retain their route fixtures through the screenshot and recovery
checks, then release them in per-screen cleanup. Unregistering those routes in
`afterGoto` lets live polling replace the asserted state before it is photographed.

`.github/workflows/nightly-gallery.yml` runs the capture and the exact diff
daily, in a **digest-pinned Playwright container** on a hosted runner. That is
not an implementation detail: the comparator hashes a decoded RGBA buffer with
no threshold, so a baseline is only meaningful against the renderer that
produced it, and that renderer has to be reproducible. `--font-sans` resolves
to `"DM Sans"`, then two width-matched fallback faces that read a local Arial
and a local Roboto, then `system-ui, sans-serif`. The bundled woff2 subsets
cover latin + latin-ext only, so the glyphs the UI draws for `⌘`, `⋯`, `→`,
`●` and `✓` come from the **host's** fonts (the render container has neither
Arial nor Roboto, so fontconfig picks them) — pinning the image by digest pins
the rasterizer, fontconfig and that font set together. The job logs the Playwright
build and the resolved font families for exactly this reason. The image does not
pin the processor, and Chromium picks its drawing code by processor features, so
`capture.json` records each shard's processor under `shards`. When a runner change
moves many screens at once, compare that before reading the differences as product
changes. The image digest covers x64 and ARM; the runner label decides which one
renders.

One job could no longer finish the nightly: the run of 2026-12-21 was cancelled at
60 minutes, still photographing, and compared nothing. It now runs as three stages:

- **Plan the Gallery capture** splits every declared screen into shards.
- **Gallery capture shard N** photographs one shard, in parallel with the others.
- **Capture and diff screenshot gallery** combines the shards into one gallery and
  compares it.

[`scripts/gallery-shards.mjs`](../../scripts/gallery-shards.mjs) owns the split,
which depends only on the set of screens: one shard for each 400, so two today.
That is sized for GitHub's runners, where 628 screens took 51 to 58 minutes in
one job. All `project-*` screens share a shard because the capture compares those
photographs with each other and skips a pair it only half captured. The run also
keeps one capture's limit of five second captures across all its shards.

- **No verdict:** a shard that fails, times out or delivers an incomplete capture
  fails the comparison as `No verdict`, with nothing compared. So does any screen
  that is missing or captured twice. That is not a pixel change. `Main: Health`
  quotes that line in its tracker, and closes the tracker only when **Capture and
  diff screenshot gallery** succeeds.
- **Failed screens:** when every screen was attempted but one failed, the job fails
  as `Gallery capture failed`. The combined gallery is uploaded for inspection.
- **Product problems:** the job then reports the touch-target, overflow and
  accessibility problems below, even when a screen failed. See
  [what would make it fail](#nightly-product-report).
- **Artifact:** `nightly-gallery-<run>` has `capture.json` and the PNGs at its root,
  where the usability review reads them, and `screenshot:baseline` and
  `gallery-review-evidence.mjs` do once it is downloaded. Its `index.html` links
  each shard's index. Without a verdict it is absent; the
  `gallery-shard-<attempt>-<shard>` artifacts keep what was captured for seven days.
- **Re-runs:** **Re-run failed jobs** repeats only a shard that failed to deliver.
  When only the comparison failed, it compares the same photographs again and says
  so. **Re-run all jobs** photographs everything again.

**The render container's font set is part of the baseline.** A hash captured
under one font set is not a claim about the UI alone; it is a claim about the
UI as drawn by that container's fonts, and changing the image's fonts
invalidates every baseline exactly as a product change would.
`npm run ui-glyph-coverage:ratchet` (in `verify:static`) derives which
codepoints that applies to, by parsing the `unicode-range` declarations out of
`src-ui/src/fonts.css` and requiring every uncovered codepoint the UI ships to
be declared in `scripts/ui-glyph-coverage-allowlist.json` with a reason
(#1649). Read that allowlist as the list of glyphs the baseline is borrowing
from the container. It does not prove any of them renders — nothing in this
repository opens a font — only that the dependency is written down. Note that
DM Sans is published in latin and latin-ext only, so this cannot be closed by
re-subsetting; #1704 shrinks it by replacing the icon-shaped glyphs.

Both Gallery workflows and the weekly UI journeys install `build-essential`
and `python3` before `npm run dependencies:ci`. The Linux build of `node-pty`
uses `node-gyp`, which needs Python, make and a C++ compiler. When updating
Playwright, check that Gallery can load `node-pty` before reviewing pixels.

Gallery and Ubuntu zsh preflight callers use
[`install-ci-ubuntu-packages.sh`](../../scripts/install-ci-ubuntu-packages.sh).
It replaces the known Azure Ubuntu archive URI with the canonical HTTPS
archive in legacy lists, DEB822 sources, and the hosted runner mirror list.
The official Ubuntu security archive also uses HTTPS with the same host and
path. Suites, components, signing keys, and mirror priorities remain intact. APT
index retrieval must succeed before installing the required compiler or zsh
package; an unavailable index stops the bootstrap. The zsh preflight in
`fast-checks-shard` and full regression runs that bootstrap up to three times,
sleeping 10 then 20 seconds, because transient
`Temporary failure resolving 'archive.ubuntu.com'` errors failed every shard of
two merge groups; after the third failure the step exits with that attempt's
apt status and error. The Gallery renderer image
remains pinned by digest.
Each caller stages that helper from the immutable workflow-definition commit
into `RUNNER_TEMP`, independently of the application checkout. The zsh
preflight's download allows up to six retries for transient errors such as
HTTP 429 or 503, with a 120-second retry window; Gallery's allows two, with a
40-second window. Each attempt has a 20-second limit. If the download
still fails, the step exits before executing the helper. Older PR heads
therefore receive base-workflow bootstrap fixes without needing the new helper
in their tree. Full regression uses local reusable workflow references; those
resolve at the caller's workflow commit, while `inputs.source_sha` continues to
select only the application source being qualified.
A full-regression corpus job that stops before its tests start says "its tests
did not run" in the run summary, so a failed installation does not read as a
failed test.

`.github/workflows/gallery-pr-check.yml` runs the same capture and exact diff
on admitted ready pull requests, in the same container (#2428, #3342).
Four FIFO groups, assigned by PR number modulo four, limit PR captures
to four runners. Another PR in that group waits. Newer events on the same
PR still supersede obsolete work. Only the `full-checks` label captures all
screens here.
Nightly uses its own workflow. The PR job
captures the pinned PR head merged into the base tip the event fired against
(`github.sha` under `pull_request_target`; the event's `base.sha` is the head's
stale merge base, and `refs/pull/N/merge` moves after the event), so a PR that
breaks a screen only in combination with `main` learns it before landing; a
merge conflict fails the job and asks for `main` to be merged. Composition
reflects `main` as of the PR's last event only: in the week to 2026-11-14, 94 of
127 landed, captured PRs had gallery-relevant commits land after their last
capture (median 1.2 hours, p90 8.2 hours), and nothing re-captures them; a push
or a merge of `main` does. Re-running a job does not: a re-run keeps the original
event's `github.sha`, so it composes with `main` as it was then. When the
composed capture fails, the job captures the failing screens again on the bare
base, from a worktree of it, and judges both with the base's
`scripts/gallery-main-attribution.mjs` and findings judge. The job passes with a
warning naming that `main` commit only when the composed capture is complete
(every expected screen for a full run, or exactly the workflow's requested
screens in both the selection and the records for a targeted run), every failure also fails
on `main` the same way, and the screens that rendered still pass the
report-only comparison's integrity checks. "The same way" is the screen and
finding identity and, for a screen that did not render or whose audit threw,
its error text after removing only ANSI codes, the capture's appended last
`Browser errors: [...]` line, a Playwright call log's lines after its first
entry (the first entry names the target: `waiting for <locator>`,
`navigating to "<url>"`, or `Expect "<matcher>" <locator>`), loopback ports
and each checkout's own root at the start of a path, and masking a `Received`
value only when it is a plain number. That last rule covers equality matchers
too (`toBe`, `toHaveCount`, `Received length:`): `main` and the PR failing the
same assertion with different actual numbers compare equal. The assertion
message, matcher, every `Expected` value, locator, timeout bound, quoted or
mixed `Received` values, repo-relative paths with their line numbers, and URL
paths must match, and an error that is not text, or is empty once normalised,
never matches. Console text inside a message's own lines is compared, so such
a failure is never excused; a message whose own last line is
`Browser errors: [...]` could not be told from the appended one, and no
current message ends that way. An app error surface's identity (below) leads
the error and carries only the surfaces and the failed chunk paths with their
content hashes masked, so the same chunk failing compares equal between two
builds as long as it keeps its name. When every failure `main` does not have
is such an identity naming a failed chunk request (not `no failed chunk
request`), the comparison answers `infrastructure` instead of `pr`: the job
still fails, under the title `Gallery chunk load failure` and with each screen
and chunk listed as `CHUNK LOAD`, so a lost chunk is not reported as the pull
request's layout (#5028). It is not excused, because a pull request that breaks
a chunk's delivery fails the same way.
So a break already on `main` does not turn unrelated
PRs red, while breaking the same screen another way stays red. A crash or
test-level assertion with no failing screen, a failing screen `main` lacks, an
incomplete capture, or an attribution that cannot run also stays red; when a
tool failed or the capture is incomplete, the verdict says the failure was not
compared with `main` instead of naming the PR. Up to 100 failing screens are all
compared. Of more, the job compares 100, one for each different failure first. If
`main` lacks one of the compared failures, that is the PR's. If `main` has them
all, the job stays red under **Gallery fails on main too**: that shows no fault of
the PR and does not rule one out, because a shared style or loading change can
affect a screen that was not compared. Every answer about a sample lists the
failures it did not compare; review them and capture the relevant screens on both
revisions. A PR failure hidden behind an earlier failing
assertion in the same test is not seen until `main` is fixed, a different
console error on an otherwise identical failure is not distinguished, and the
excused screens get no pixel report. The base judge is authoritative for honest
PRs but is not a security boundary: the candidate's code has already run on the
runner and could subvert it (a `node` or `npm` shim through `GITHUB_PATH`, the
`npm` the step runs for the base capture and for `screenshot:diff` included,
`NODE_OPTIONS`, a leftover process, or hooks and config in the shared `.git`),
which gives a malicious PR nothing it could not already forge through its own
spec. The job checks out the base without replace refs or hooks, refuses a
base checkout that is not exactly the base commit and clean, and runs the
attribution with the `node` resolved before candidate code; that keeps honest
accidents out, nothing more. Nothing may trust the PR Gallery
conclusion, which is one reason it is not a required check. Merge-queue candidates run the allowlist ceiling and skip both capture and its
input classifier. GitHub still reports the Gallery job contexts for each candidate. Combined changes
are otherwise captured after landing by `Nightly: Gallery` once a day, which
checks capture integrity and reports pixel differences and the product problems
below. Pixel differences are advisory in both workflows: `--report-only` retains the
exact changed rows and diff PNGs, but exits successfully for visual changes.
The job summary includes the comparison table and the PR artifact link. An
unchanged capture has no `REVIEW` advisory. Capture failures, missing screens,
invalid PNGs, missing/corrupt baselines, partial unscoped captures and zero
actual comparisons still fail. The default local `screenshot:diff` command
remains strict; advisory mode is explicit and never rewrites references.
Irrelevant changes skip the capture job, producing GitHub's
successful skipped check without a browser run. The `classify` job reads `scripts/classify-ci-change.mjs` (with `--scope gallery`) from the
base commit and skips the capture only when every changed path is one the
capture never reads (docs, agent instructions, other workflows, desktop Rust,
test files). The scope is an exclusion list because the capture boots the
whole product through `./station start`, not just `src-ui/`. Review changed images in the run's `gallery-pr-<run>-<attempt>` artifact.
Rendered screens retain bounded browser errors in `capture.json` beside their
UI audit, so a valid PNG with a failing product assertion keeps its runtime
diagnostics. These errors do not change the capture or findings verdict.

The PR and Nightly Gallery workflows skip Playwright trace recording for the
screenshot project. Neither workflow publishes the trace. Local captures and
full Playwright coverage still retain it on failure. The accessibility check
keeps every violating node and requests less detail for other axe results.

When an intentional change should become the new reference, download that
hosted artifact and run `npm run screenshot:baseline -- --gallery=<download dir>`.
Commit reviewed baseline updates separately; they are optional for a green
Gallery check. Never refresh from a broken capture or a different renderer.
The baseline writer refuses a capture whose screen name is
not a slug or whose file resolves outside the gallery directory, because for a
fork PR the artifact is produced by the fork's code. A capture that did not
complete is reported separately and must not be re-baselined. On a composed PR, `scripts/gallery-pr-selection.mjs` selects the union
of screens loading the changed UI components, runtime TypeScript helpers and styles using the
`gate:for` import graph. Capture, comparison and product assertions share
the selection. A PR that also changes other Gallery inputs, such as contracts
or server code, captures only the screens its UI files load, and the job says
so; Nightly covers what the other inputs reach. A shell, unmapped or deleted UI
file, no changed UI file, or a selection over 500 screens captures nothing on
the PR; Nightly covers it. The job is green then, and its summary begins with
**Gallery: no pictures taken**: it proves nothing about the screens. When the
capture job runs, the `full-checks` label, a train (a combined PR on a `train/…`
branch of this repository), or a selector that fails uses all screens. A train
that changes no Gallery input, such as docs only, skips the job like any PR.
When none of the selected screens has a reference picture, the comparison passes
and names them for inspection; an empty baseline still fails.
Attribution requires the exact requested set of screens and their capture
records, including on a targeted run. Nightly captures all screens. A computed
import the graph cannot follow can leave an affected screen out until Nightly.

The check compares each composed PR against the composed baseline; landings that compose after a
PR's last event are first captured by the next day's `Nightly: Gallery` on
`main`. Exact pixels are advisory visual evidence, not a required exact-pixel merge gate;
the product assertions below fail the job. Read the live `main` ruleset: when Gallery is absent from required contexts,
a red Gallery job does not hold a PR on its own.
`Main: Health` tracks failed `Nightly: Gallery` capture/comparison integrity;
intentional pixel changes alone do not open a main incident. Skipping the
optional API image review does not hide the comparison report.

Two consequences worth stating plainly:

- **Regenerate a baseline from the CI renderer, not from a laptop**, and as its
  own commit that changes nothing else. A regeneration on a developer machine
  bakes in that machine's fonts along with whatever upstream drift has
  accumulated, under whoever happens to be holding the branch.
- **Bump the container in lockstep with `@playwright/test`** and review renderer
  differences separately. Baseline changes need a reviewed commit of their own.
  A rebuilt base image published under the same tag is a different renderer
  wearing the same name, which is why the pin is a digest rather than a
  `vX.Y.Z-noble` tag alone.

  What is enforced, and what is not: `ci-workflow-contract.test.ts` asserts the
  **version** in every Playwright image reference under `.github/workflows/`
  (both Gallery workflows and the weekly daily-driver workflow)
  equals the `@playwright/test` and `playwright-core` version resolved in
  `pnpm-lock.yaml` (the lockfile, not the caret range in
  `package.json`, so a resolved minor bump cannot slip past). A dependency bump
  that leaves an image behind fails that test, instead of failing every PR
  Gallery with `Executable doesn't exist at /ms-playwright/chromium_headless_shell-…`. The local test
  checks the **digest** syntax, not its registry contents. Before updating the
  pin, verify the published tag's OCI index and selected platform manifest and
  config against their content digests. That registry check is separate from
  an actual container/browser run and Gallery pixel review.

#### Combined-preview journey

The [weekly workflow](../../.github/workflows/daily-driver.yml) runs the
[UI journeys](../../scripts/ui-journeys.mjs) in Chromium and WebKit, with
touch enabled for the WebKit phone cases. After dependency setup and the Connect and SDK builds, run both
locally or select one with `-- --browser=webkit` or `-- --browser=chromium`.

```bash
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium webkit
npm run typecheck:e2e && npm run test:fixtures:check
npm run test:ui:journeys
```

Each invocation writes new JSON reports under
`.kontourai/browser-evidence/ui-journeys/`. Require a pass for each suite
and browser on the same revision. Missing, skipped, duplicated, retried or
expected-failing cases cannot qualify. Add a new critical outcome to the
journey list with its spec path and exact title. Use the full command to
verify selection and execution.

Every check of the weekly workflow runs even when an earlier one is red; any red
one still fails its job. The screenshots and traces of failed specs are kept for
14 days as `daily-driver-failures-*` and `ui-journeys-failures-*`. Those artifacts
are public, so [`e2e-public-failures.mjs`](../../scripts/e2e-public-failures.mjs)
leaves out specs about connections, sign-in, devices, approvals and similar areas
and says only that they are red.
A suite that stops before its first test is named there as red too.
[`e2e-public-log.mjs`](../../scripts/e2e-public-log.mjs) does the same for the job
log: a check that may include such a spec prints counts and names, not its output.
Reproduce such a failure locally and take it to
the area's owner, not to an issue.

To repeat the default text size check and the combined preview journey, run
`npm run test:e2e:product -- --spec=tests/settings.spec.ts --spec=tests/mobile-surface-sweep.spec.ts --grep='phone text size|combined previews'`.

The product runner gives these specs exclusive use of a temporary Station.
With defaults, the phone check selects 125% text at 320px. It measures
the four sizes in Settings and all five groups of choices in Appearance
against the row edges and the 44px touch minimum. The combined case
enables every offered Station preview and checks the server and UI. It
looks up each experimental device switch by its registry label and checks
it again after reload. It visits each registered route, opens a skill by
touch and keyboard, changes Text size, reloads and resets it. Cleanup
restores the Station switches. Device settings stay in the temporary browser.

The weekly search journey reads a historical message with Global find off
and on. It checks the highlighted excerpt, page navigation and focus, then
returns to the selected result after a desktop-to-phone resize. To run it
alone, use `npm run test:e2e:product -- --spec=tests/workspace-search-exact-message.spec.ts`.

Run the Settings spec with `--grep='desktop sign-in'` to check the other
entry point. A fresh desktop browser exchanges a one-time sign-in token,
opens four Settings destinations by command, changes Text size with the
keyboard and filters Chat settings. Once the service worker controls the
tab, the test reloads in place without granting notification permission.
The saved size must return under an active worker. The test also restores
cookies and local storage in a fresh desktop context and checks that a
direct link focuses the saved choice.

For a new feature, exercise its own entry, failure, retry, save and return
in both configurations. A green Settings check only covers that journey.
Keep an explicit assertion on what persisted and whether the action ran once.

#### Gallery product assertions

Every captured screen also runs product checks against the state it
photographed, recorded per screen as `uiAudit` in `gallery/capture.json`
(`tests/helpers/gallery-ui-audit.ts`):

- hit targets (`tests/helpers/hit-target-audit.ts`): controls a clip hides
  on screen (an `overflow` clip, or paint containment: an ancestor whose
  `contain` includes `paint`, `strict` or `content` cuts at its padding box
  on both axes whatever its overflow, even visible), overlapping targets
  that both centres can confirm (a pair with a pinned control, in a fixed
  or sticky layer, counts unless a covering sheet is on top: `aria-modal`,
  a modal `<dialog>`, or the expanded chat dock. Content behind, or partly
  under, a covering sheet, including the non-modal expanded chat dock, is
  cleared; a user can still tap the visible part of such content, which
  this check accepts. A control under an open list (`role="listbox"`) is
  cleared too, when only one of the two is in a list and the list takes the
  press across the whole visible overlap; one that shows through at an edge is
  reported. For the mobile New chat button over the Inbox list and the
  closed dock over the content view, the floating action must take the
  centre hit and the remaining scroll must let every control the list
  scrolls clear that action. Other bar overlaps still count.
  Controls the UA does not render, inside a closed `<details>`, are
  skipped; accepted limitation: the sheet test trusts markup, so a bar that
  carries `aria-modal="true"` or the `chat-dock` class is treated as a
  sheet), and, at the touch layout (600px wide or less), targets under 44px. Desktop is exempt from
  the 44px rule: about 1,370 of 1,672 desktop controls measured under 44px
  when it was introduced, so it would measure the desktop design, not defects;
- horizontal overflow: the document scrolling sideways, and elements that
  cross the viewport edge without an on-screen scroller or a narrower clip.
  A full-width clip still contains decorative overflow the user cannot
  reach (`aria-hidden` with `pointer-events: none`); interactive content
  cut off at the viewport edge remains a finding;
- blocking (serious/critical) axe violations, through
  `getBlockingAccessibilityViolations`.

The collapsed dock has a separate check for partially covered controls.
When a scroll area ends above the dock, Gallery checks whether the entire
control fits and enough scroll remains to reveal it. This applies at any
width. Fixed and sticky controls still count as covered if the dock blocks
them. The browser tests check both a row that scrolls clear and a last row
whose centre still hits the dock.

The same check reports any other fixed or sticky layer that covers a
control without holding a control of its own, as
`hit-target:occluded-by-bar`: a press at the control's on-screen centre
lands on a non-interactive part of the layer. A layer that holds a control
there is left to the overlap check. A press that lands in a modal
(`aria-modal`, a modal `<dialog>`), the expanded chat dock or an open popup
exempts a control outside that surface, but not one inside it: a surface's
own sticky header or footer over its own content is reported. A popup is
open when it is a shown popover or non-modal `<dialog>`, or when a trigger
outside it has `aria-expanded="true"` and names it (`aria-controls`,
`aria-owns`, `aria-describedby`) or, controlling nothing else on the page,
has the matching `aria-haspopup`. A listbox is also open while a text field
outside it points at one of its own options (`aria-activedescendant`), unless
the field has `aria-expanded="false"` or controls something else. A dialog, tooltip or
listbox role nobody opened is not exempt. Content outside an open modal, and content under a
full-viewport scrim while a dialog is shown, is exempt too. A row in a
scroll area that can bring it fully above the layer is credited as it is
for the dock. No other scroll position is credited.

At widths up to 600px, Gallery reports editable fields below 16px as
`field-text:small` findings. New findings fail the product check. The capture
keeps each computed size in `uiAudit.measured.smallFieldText`.
This covers text inputs, time inputs, textareas and single selects, including
controls below the fold. Disabled, read-only and unrendered fields are skipped.
Open disclosures in a focused test and check the longest selected value fits
beside the caret. A tall enough control can still clip its text or cause
Safari to zoom on focus. See the [notification settings test](../../src-ui/src/__tests__/notification-settings.browser.test.tsx).

Overlap findings may include version 1 diagnostics copied from the same audit
evaluation: painted boxes, control centres, intersection dimensions and centre,
and hit-presence booleans. The first 16 admitted overlap occurrences can retain
finite values with absolute magnitude at most 10 million CSS pixels, rounded
to 0.01 pixels. Invalid values and occurrences beyond that limit have separate
omission counts. Identical findings keep the first occurrence's geometry and
record the total occurrence count; a later duplicate does not fill in missing
diagnostics for the first. Diagnostics do not change finding identities,
allowlist matching or verdicts, and older captures without them remain valid.

Hit presence does not establish which control owns a press. These diagnostics
do not measure scroll reachability or guarantee an atomic match with screenshot
pixels.

`node scripts/gallery-ui-findings.mjs` judges
them against `tests/gallery-ui-findings.allowlist.json`, keyed by screen
name plus a finding identity. The identity names the element by its stable
anchor (`tests/helpers/stable-anchor.ts`): the nearest `data-testid`, else its
tag and first stable class, a form control's `type` and `name`, and its
accessible name (including an associated `<label>`) or role; an element left
with only its tag is scoped by its nearest classed ancestor. It is not axe's
shortest-unique selector, which moves when unrelated DOM is added, and digit
runs and React ids are masked, so no measurement, position, count or
generated id reaches it. Identical controls share one identity. An unlisted
finding, an audit that threw, or a missing audit fails. A listed finding that
no longer occurs never fails: it prints `RESOLVED`, and
`node scripts/gallery-ui-findings.mjs prune` removes it after a full capture.
Pass `--screens=` to judge a targeted capture.

Existing screens only shrink. The PR workflow's `allowlist-ceiling` job
fetches the base commit (from this repository, for forks too), fails when it
cannot resolve it, and runs that base commit's judge in `growth` mode. An
entry added for a screen the base already had fails: fix the finding instead
of listing it. Both screen maps are read as data
(`tests/gallery-screen-sources.json`), never executed. A screen in the head
map but not the base map is new coverage, and it may arrive with the findings
it inherits from shared components listed. A listed screen missing from the
head map fails, and a change that both removes a base screen and adds one
fails (`REMOVED SCREEN`): land a rename as a removal, then an addition. Each
accepted new screen is a `::warning::` annotation on the PR, and its listed
findings are printed in the run summary. Accepted gap: a rename that keeps a
stub of the old screen, or a removal and an addition landed as two PRs,
passes the ceiling; those annotations and the removal's own diff are what
make it visible to review.

An intended accessible-name change rekeys a name-bearing finding (for
example axe `label-content-name-mismatch`). The ceiling pairs it as
`REKEY old → new` when the screen already existed and the rule and anchor
match once each anchor's trailing name segment is set aside. Each added key
consumes one removed key of its shape, so a shape never ends with more keys
than the base had; that one-to-one pairing is the count guard. Each REKEY is a
`::warning::` annotation on the allowlist file and is counted in the run
summary's heading; `check` prints `LIKELY REKEY` for the pair. Accepted gap:
fixing one finding and adding an unrelated defect of the same shape pairs as
a REKEY, which the annotation puts in front of review. The allowlist may not
list a key twice. Replace
the key in the allowlist rather than reverting the copy. Names stay in keys
because, without them, 143 of 257 entries shared a key when this was measured.
To add
a screen: add it to `SCREENS` and the screen map, capture it, run
`node scripts/gallery-ui-findings.mjs adopt --screens=<name>`, and review the
listed findings in the PR.

<a id="nightly-product-report"></a>
**The nightly reports these; it does not fail on them yet.** A pull request that
leaves its Gallery to the nightly has nothing else judging its touch targets,
overflow and accessibility. `node scripts/gallery-ui-findings.mjs report` judges
the full capture by the same rules and allowlist. The run summary opens with the
number of problems, how many are new since the last nightly that has a gallery,
and how many are gone, then names every problem and its screens. A warning on the
run page repeats the count and the first ten new problems.

It fails in one case: a screen rendered but its checks did not run. A screen that
failed to render already fails the capture, and is listed as not checked. When no
earlier nightly can be read, the report says so and lists every problem.

**To make it a failing check**, replace `report` with `check` in
`nightly-gallery.yml` once every current problem is fixed, or listed with an
owner. The allowlist ceiling refuses new entries for existing screens, so listing
one needs a reviewed exception that names its owner; fixing it does not.

#### Padding and alignment

`scripts/spacing-measure.mjs` measures the Gallery's screens: the edges of
headings, cards and rows, opposite padding, icons beside their text, text that
touches or crosses an edge, text cut off beside unused width, buttons of
different heights side by side, controls closer than 8 px, a button or tag on
two lines, text over text, text squeezed to a word per line, and controls cut
off where nothing scrolls to them. Nothing runs it by itself: whoever changes a
shared component runs it before and after, and whoever prepares a release runs
it once. It is a tool for
a person, not a gate: some findings are wrong, so look at the picture beside
each one before you act on it. The rules without exceptions have tests of their
own (`PageSection.edges.chromium.test.tsx` and `page-row-link.chromium.test.tsx`).

1. Build and start a disposable Station from this checkout, with an
   environment that hides your own engines and sign-ins (`env -i`, another
   `USER` and `LOGNAME`, empty `HOME`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME`,
   and `STATION_DISABLE_LOGIN_PATH_RESOLVE=1`), plus
   `STATION_E2E_SYSTEM_STATUS_READY=1`,
   `STATION_E2E_SUPPRESS_NATIVE_ENGINE_ADOPTION=1` and
   `STATION_TELEMETRY_TIER=off`:

   ```sh
   ./station build --instance=e2e-spacing
   ./station start --instance=e2e-spacing --temp-home --port=26100 --ui-port=26110
   ```

2. Measure, then sum up. `--screens=home,agents` picks screens by their Gallery
   names, and `--resume` goes on where a stopped run ended:

   ```sh
   node scripts/spacing-measure.mjs --instance=e2e-spacing --out=<dir>
   node scripts/spacing-report.mjs <dir>
   ```

3. Stop the Station.

All 342 screens take about 20 minutes with four pages, because the Gallery
creates real projects and rooms for each one. A sample of 40 takes about two. Screens
that need an empty Station (first-use Home) fail when an earlier one left a
project behind: delete the projects and repeat them with `--resume --pages=1`.
Pictures can show the operator's initials and the host's name, so cover both
before you share one.

The part that can be checked without false alarms runs in every push:
`ui-css-slop:ratchet` counts padding that nearly matches, 1 to 6 px apart
between two sides of one rule or between a component's header and body.

#### Named lazy-surface readiness

The [lazy boundary](../../src-ui/src/components/LazyBoundary.tsx) keeps a
loader's original promise separate from the tracing promise React receives.
This lets a caller reuse its settled promise across mounts. A rejected import
can be retried through the boundary, which creates a fresh lazy attempt.

**A late file that does not arrive comes back by itself.** Three pieces share
the work:

- The build's import helper
  ([vite-station-parts.mjs](../../scripts/vite-station-parts.mjs)) preloads
  every script and stylesheet of a late part before the browser's module loader
  sees it, and asks up to four times. The loader keeps a failure in some
  browsers, a preload does not. Each file is asked for once when all goes well.
  Its errors carry a mark, read with `missingFile(error)`
  ([startup-wait.ts](../../src-ui/src/lib/startup-wait.ts)): `lost` did not
  arrive, `refused` was answered by somebody without the file, such as a
  sign-in page, `gone` no longer exists, `stuck` is here but the loader keeps
  refusing. The page's own stylesheets, which a browser asks for only once, go
  through the same helper
  ([startup-styles.ts](../../src-ui/src/lib/startup-styles.ts)). Code that arrived and threw has no mark, and is never retried.
- Everything on screen that is still missing shares one clock (`planRecovery`):
  5, 15, 30, then every 60 seconds, at once when the network or the Station is
  back, and not while the window is hidden. One pass asks for one part at a time
  ([recoverLazyBoundaries](../../src-ui/src/components/recoverLazyBoundaries.ts))
  and ends early while nothing answers. A page's own code
  ([routeLazy](../../src-ui/src/app-shell/route-lazy.ts)) recovers the same way.
- A start cannot go on without its first files, the shell, Home and Chat.
  `untilHere` waits for them with one sentence on the start screen. For a file
  that is `refused`, or when the reloads below are used up or somebody has used the
  page, the start screen offers **Reload Station** instead. `lookAgain` goes on behind it: after 5, 10,
  then every 30 seconds, not while the window is hidden, and it opens Station by
  itself. If not even
  the entry file arrives, a few lines in the page itself do that
  ([entry-file-watch.ts](../../packages/cli/src/commands/entry-file-watch.ts)).

A part that is a single file reaches the helper without its address. If it fails,
the helper asks whether the page's first script still exists; if not, the part
counts as `gone`.

Station reloads the page only where nothing else helps (`gone`, `stuck`). One
module decides about every such reload, for the app and for the few lines that
watch the entry file
([page-reload.ts](../../packages/shared/src/page-reload.ts)): only once the page
itself can be fetched, and three times in a run. After that it takes ten minutes,
or the network or the person coming back, for one more.

Station never reloads a page by itself once somebody has used it: pressed,
touched, typed, pasted, dropped or scrolled anything, or handed something over
from another app (`pageIsUsed` in
[startup-wait.ts](../../src-ui/src/lib/startup-wait.ts)). That lasts until the
page is left, so no part has to say what it holds. A running app nobody has used
is reloaded only for `stuck`. Everywhere else the message offers
**Reload Station**, which always asks first; a `stuck` part is still asked for
beside it. The first part
found `gone` also says so once for the whole page (`offerReload` in
[reload-station.ts](../../src-ui/src/lib/reload-station.ts)), because some parts
show nothing while they are missing. That notice lies behind an open
window, so a part whose failure stands in a window of its own uses
`MissingPart`. Reload a page for a missing part
with that file's `reloadStation`, never with `window.location.reload()`.

A place that writes its own message gets one finished `action` from
`LazyBoundary` (`unavailable`): **Retry**, or **Reload Station** where only that
helps. Use its `label` and `onClick` for the button. `again` asks for the file
without a word, and is only for a press on something else.

While Station cannot be reached, a part nobody answered for shows one quiet
line, "Comes back with Station.", instead of **Retry** and **Reload Station**,
which cannot help then. A part whose own words matter keeps them: a chat row
still says that a message may not have arrived, and only its **Check** waits.

A new late part uses `LazyBoundary`, or `latePart` when it stands inside
something people are using, such as a message box: the box and its text stay.
Each part says what stands there while its file is missing:

| The part | `LazyBoundary` | `latePart` | What people see |
| --- | --- | --- | --- |
| opens at a press | `opens` | `inItsWindow` | its own window, by its name: placeholder rows, then "Couldn't load this. Trying again." |
| fills a place | `surface` | `inItsPlace` | "Couldn't load Logs." with **Retry**, in that place |
| stands in a frame of its own | none | `missingNotice` | the same sentence, naming the part where no title does |
| was asked for by nobody | `quiet` | the default | nothing |

A part whose code arrived but failed is not asked for again by itself. It says
"Couldn't open this." and offers **Retry**.

The [lazy boundary ratchet](../../scripts/lazy-boundary-ratchet.mjs) refuses a
part that shows nothing while it loads and does not say this. It also counts
plain `lazy()` parts; that number may only fall.

The [reconnect spec](../../tests/connect-reconnect-banner.spec.ts) covers a
return with text half typed in another field, and the
[start spec](../../tests/home-placeholder.spec.ts) holds a first file back. That
spec also cuts a late file off, keeps it away, removes it and answers it with a
page. Run it once more with `STATION_UI_JOURNEY_BROWSER=webkit`: the two browsers
keep a failed file differently.

The live first-run journey observes **Chat actions** and **Chats** by their
stable `data-lazy-surface` IDs on visible failure rows. An unrelated failure
can appear, clear, or coexist without changing that observation. The displayed
message names the affected surface, and the shared row offers Retry and Reload.
Custom History chrome uses the same row.

A boundary failure identifies the UI that failed. Gallery uses its existing
request evidence to determine whether an app asset failed to load. The
[Chromium remount and Retry fixture](../../src-ui/src/__tests__/LazyBoundary.browser.test.tsx)
and the
[readiness adapter fixture](../../src-ui/src/__tests__/RouteViewReadiness.adapterScreens.test.tsx)
cover those contracts with controlled loaders and saved failure markup.

#### Gallery app error states and the after-photo control record

When a lazily loaded part of the product fails, it can show an error surface
until its file arrives. Photographed and audited, that state produced
hit-target findings that attribution, which re-captures only on `main`, blamed
on the pull request: 7 certain and 3 probable of 312 finished runs between
2026-11-13 and 2026-11-15. `tests/screenshots.spec.ts` therefore checks every
screen for the product's error surfaces immediately before the screenshot and
again after the audit, the second check catching a surface that appeared after
the photo. The loop over screens, the run's second-capture budget, the order of
the checks, the photo, the audit and the retry rule live in
`tests/helpers/gallery-screen-attempt.ts`, and the page listeners that record
failed requests in `observeGalleryRequests`
(`tests/helpers/gallery-document-tracker.ts`). The spec drives both with its
page operations; `scripts/__tests__/gallery-screen-attempt.test.ts` drives them
with fakes, and `scripts/__tests__/gallery-app-error-state.browser.test.ts`
wires them as the spec does against a small real page in Chromium. The helper
empties the failed-request log before every attempt, so one screen's failed
request cannot count for the next. That the two `*-conversation-resync`
screens declare `afterAudit` is seen only by reading the spec, like any
screen's own assertion.

The Gallery detects `LazyBoundary` errors in the default layout, sidebar
rows, and collapsed rail controls. It also detects the extension-registry
notification (a `toast-card` carrying `EXTENSIONS_UNAVAILABLE_LABEL`), the
route boundary's chunk failure (an `.error-state` titled with the catalog's
`route.chunk.title` or `route.chunk.offlineTitle`), and a route still suspended
after its loading window (`.route-pending-recovery`). A surface can appear
while a script request is still pending or after a render error. The Gallery
records failed requests independently. NOT detected, because none
has a shared hook: the `WorkspacePaneFrame` and `HomeRolePane` boundaries,
`RequiredSlotHost` rendering nothing, `MonitoringErrorBoundary`,
`DeferredCapabilityBoundary` in banner mode, and `LazyBoundary` callers with
their own `unavailable` slot that omits the shared row (several render nothing). The route boundary's
other error states, its authority failure (`route.authority.title`) and its
render failure (`route.generic.title`), are not detected either. The route
chunk failure is matched by its en-US titles. The stalled route is matched
by class in every locale. No screen shows a detected surface on purpose, checked by
grep; no full capture has been run since route-chunk detection was added. A
screen that starts to must be exempted by name in
`APP_ERROR_SURFACE_EXEMPT_SCREENS`.

A screen with a surface fails as `capture-failed`, and no layout findings are
judged for that state. A failed chunk request means a script request of the
live document for one of the app's own build files: the same origin as the
page under capture and a path under `/assets/`. A cross-origin script, or a
same-origin script elsewhere, is recorded in `appError` (with `appAsset:
false`) but is not a chunk. The first line of the error is its identity: the
surfaces and the failed chunk requests with hashes masked, for example `app-error-surface: lazy-boundary-row; failed chunk requests:
/assets/CoreUpdateLaunchCheck-<hash>.js`, or `no failed chunk request` when there
was none (a render error, or a chunk that downloaded but threw). It leaves out
what differs between two captures of one failure: requests of the document a
navigation was replacing, error text (one aborted chunk read `ERR_ABORTED` on one
attempt and `ERR_FAILED` on another), whether it surfaced before or after the
photo, counts, and a capture step's own error. All of that is in the screen's
`appError` in `capture.json`, with the console errors. The capture's log and
its final assertion name each failed screen; one that lost a chunk reads
`lazy chunk unavailable: <screen> (<path> <error>)` with the real request paths.
`scripts/__tests__/gallery-app-error-state.browser.test.ts` aborts a chunk on
both attempts of one screen whose error row sits in a hard clip, and checks that
reason and that the findings judge reports only `capture-failed`, though the
same row audited directly yields `hit-target:unreachable` for Retry and Reload.

A second capture needs both in the same attempt: a detected surface and a
failed chunk request. A failed chunk request alone is not evidence that the
screen lost a chunk it needed: in a full capture on 2026-11-16,
`task-capabilities-light-desktop` and `task-capabilities-light-mobile` each had
two app chunk requests aborted in the live document and rendered correctly. So
a render error that coincides with an aborted request is captured again too,
and its identity names that chunk. The second capture runs once, on the same
instance with a fresh navigation (`beforeGoto` and `cleanup` run again), and for
at most `MAX_SECOND_CAPTURES` (5) screens a run, after which further screens fail
without one and the log says so. That includes a capture step that threw while
such a surface was on the page, so an ordinary failure that coincides with a
download failure is captured again too; it passes only if the whole second
capture passes. A surface without that evidence, an ordinary assertion or audit
failure with no surface, and a screen failing a second time are not captured
again. A clean second capture passes the screen as a transient: a `::warning`
annotation, a `TRANSIENT <screen>: ...` line from
`node scripts/gallery-ui-findings.mjs` (which does not change its verdict), and
an entry under `secondCaptures` in `capture.json` with the first attempt's
identity and record; the first attempt's image (the full-page photo when one
was taken) is kept as `gallery/transients/<screen>.attempt-1.png`. A second
capture that fails, fails the screen as before, so a pull request that breaks a
chunk fails twice and attribution proceeds unchanged. A second capture that
throws fails that one screen with both errors and the capture goes on.
A screen whose fixture keeps state across `beforeGoto` calls can behave differently the second time. The flip side: a pull request that makes
chunk delivery fail intermittently, or only on a screen's first visit, passes
each such screen as a transient with a warning, and fails only once more than
five screens in one run need a second capture.

A screen can also come up without one of Station's own files (a script, a style or
a font) and show no error surface: on 2026-12-27 two screens of 612 had lost
`HeaderBreadcrumb` and passed with a page name cut to one letter. Lost means that
the showing document asked for the file and never got it; a request that was
cancelled while the same file arrived anyway does not count, and in that capture 28
screens had one. Such a screen is captured once more, within a limit of its own
(`MAX_LOST_FILE_CAPTURES`, 5 for each shard). If every file comes, it passes with a
`::warning` and a `LOST FILE <screen>: ...` line in the summary, so that one can see
how often it happens; `lostFileCaptures` in `capture.json` has the record and
`gallery/transients/` the first image. There is never a third capture, so a file that
the second one lacks is the finding `lost-file:<its name without the hash>`, also
when an app error surface was the reason for the second capture. The record keeps
both captures' files and compares their exact paths: `lost-again` means that one was
lost both times, `lost-other` that all were lost the second time alone. Past the
limit the first capture stands, and the line says so.

Each screen's page is replaced with an empty one before its `cleanup` runs, so a
cleanup puts back stored values, routes and server data and never uses the app.
A click, key press or wait there fails at once and names the screen
([`gallery-leave-page.ts`](../../tests/helpers/gallery-leave-page.ts)), and
`scripts/__tests__/gallery-cleanup-page-use.test.ts` finds one by reading the
scenes, through the helpers a cleanup calls. A cleanup
that fails, fails its own screen without a second capture. Its other steps still
run (`runCleanups`), the browser's stored values go back to what they were before
that screen, and the other screens keep their results. A screen still busy after
three minutes stops the capture with an error that names it and what it was doing.
A screen that fails without an error surface lists the app files its page did not
get as `lostFiles` in `capture.json` and in the log.

Not verified: none of the four hosted runs this was built from (43751068714,
43739274329, 43704347024, 43769487439) has been shown to have had a failed
chunk request of the live document, which is what earns a second capture. Their
asset diagnostics put screens 127 to 242 in one bucket and did not record which
document a request belonged to, so the first hosted runs after this landed are
the evidence that the rule catches the transient it was built for.

Each failed request is recorded with its wall-clock time, resource type and
whether it belonged to the document then showing (`current`) or to one a
navigation was replacing (`previous`, ordinary teardown). A new document is
counted when the main frame navigates after its navigation request has a
response; a history change (`pushState`, `replaceState`, a hash change),
including one the outgoing page makes while the next navigation is pending,
is not a new document. The capture's asset
diagnostics (`gallery/diagnostics/asset-network-v3.json`) give every declared
screen its own bucket; the capture refuses to start when the gallery outgrows
`GALLERY_ASSET_MAX_SCOPES` instead of sharing one. In the nightly's combined
gallery that file is `asset-network-v3.shard-<n>.json`, one per shard.

Report only, never failing a screen: the visible controls are read immediately
before the screenshot and again as soon as the audit ends. `controlsAfterPhoto`
lists names that appeared or disappeared, `controlMovement` counts same-name
controls that moved more than half a pixel, with the largest displacement in CSS
pixels and the control, and `windowMs` is how long the window actually was. The
capture prints the ten screens that changed most. A change that arrives after
the audit ends is not seen. Nor is: content that is not a control (a `button`,
`[role="button"]` or `input[type="submit"]`), anything outside the viewport, or
any control past the first 100 in document order. Controls are paired by name
and by order among controls of that name, so two same-named controls that swap
places read as two moves, and a renamed control reads as one removed and one
added, not as a move. To look for a screen that moves later, set
`STATION_E2E_GALLERY_SETTLE_WINDOW_MS` (an integer from 1 to 5000) on a local
capture: the second read then waits until at least that long after the photo,
the test timeout grows by that much per screen, and `capture.json` records
`settleWindowMs`. It is off by default because a 1 s pad cost about a second on
every screen (four minutes on a full capture) for report-only data. An earlier
version used Chromium's `layout-shift` observer instead; it read zero when an
80 px block was inserted right after the photo, so it was removed. Before
anything gates on this record, a full hosted capture has to show which screens
change by design and how stable the rest are run to run; there is no allowlist
for it.

To see all of this against the real app, a targeted local capture accepts
`STATION_E2E_GALLERY_FAULTS`, a JSON array: `chunk` fails every request for the
named chunk on the listed attempts (`mode` `abort`, `not-found`, or `poison`, a
module that throws when evaluated; `"when": "after-screenshot"` holds the
request until the photo is written), `fail-step` throws an ordinary error,
`fail-cleanup` throws from the screen's cleanup, and `move-after-photo` inserts
an 80 px block above `.app` `delayMs` after the photo. It is refused on GitHub
Actions and whenever the selection covers every declared screen, and is recorded
under `faultInjection` when used:

```bash
STATION_E2E_GALLERY_FAULTS='[{"screen":"run-setup-dark-412","kind":"chunk","chunk":"CoreUpdateLaunchCheck","attempts":[1]}]' \
  npm run test:e2e:screenshot -- --screens=run-setup-dark-412
```

`npm run gate:for` reports how many Gallery screens load each changed
`.tsx` or `.css` file under `src-ui/src` or `packages/*-pane/src`. For a subset,
run the printed `gallery_screens` assignment and the capture, diff and assertion
commands in the same POSIX shell. For standalone commands and the screen IDs
for each path, use `npm run gate:for -- --detail <paths...>`. The `--json`
plan always includes the expanded commands when screens match.

The [UI module graph](../../scripts/lib/ui-module-graph.mjs) follows imports
from each screen's entry modules in `tests/gallery-screen-sources.json`.
Every screen loads the shell's eager imports. A path no screen loads prints
"no gallery screen covers this path, add one". The capture refuses to start
when that map and `SCREENS` disagree. Loading a module does not prove it
renders on that screen.

### Attach PR screenshots

For changes to rendered UI, inspect the before and after PNGs and attach both
to the PR body. CI artifacts, logs, or local files alone do not establish a
visual claim. Keep screenshots out of Git because committed images stay in
every clone's history after the PR merges.

Prefer GitHub CLI. From the PR branch, run this command with your own filenames
and alt text to append both images while keeping the existing body.

```bash
gh pr edit --attach './before.png#Picker before the change' \
           --attach './after.png#Picker after the change'
```

To place images in a comparison table, pass the complete PR description with
`--body-file pr.md` and repeat `--attach` for each file. Put the PNGs beside
`pr.md` and reference them there as `![Picker before the change](./before.png)`
and `![Picker after the change](./after.png)`. Both `gh pr edit` and
`gh pr create` replace matching paths with GitHub attachment URLs and keep
the alt text in the Markdown.

If an upload fails, check the PR body before retrying. GitHub CLI can save
some images even when the command fails. Retry only the missing files.
If `gh pr edit --help` lacks `--attach`, upgrade `gh` or use the PR editor's
attachment control.

### Region grid parity (`scripts/region-grid-parity.mjs`)

The dock grid in `src-ui/src/index.css` keys its tracks on the shell's
`data-region` (#928). `scripts/region-grid-parity.mjs` renders
`scripts/fixtures/region-grid-skeleton.html` under a built entry stylesheet
in headless Chromium and records every rectangle and declared computed
property for 4 viewports × 3 placements × 3 states, so a CSS change to the
grid can be proven pixel-identical rather than argued. It is a hand-run
differential tool, not a gate: capture twice, diff once.

```bash
npm run build:ui                              # on each of the two trees
node scripts/region-grid-parity.mjs --css <base>/dist-ui/assets/index-*.css --out before.json [--legacy-parent]
node scripts/region-grid-parity.mjs --css dist-ui/assets/index-*.css --out after.json
node scripts/region-grid-parity.mjs --diff before.json after.json   # exit 1 on any difference
```

`--legacy-parent` reconstructs the pre-#928 `app__main--dock-*` parent
class and is only for capturing a tree that still carries it. A capture
whose fixture inventory drifts from the pinned `EXPECTED_ELEMENTS` list
fails instead of comparing less, and the inventory is part of the diff.

### Browser-test admission and maintenance

Playwright is reserved for claims that require a real browser, packaged
UI/runtime boundary, or end-to-end user journey. Put API-only contracts and
mock-response checks in route, service, SDK, or integration tests. Each browser
test must fail when its required target is absent: conditional green exits,
`expect(true)`, diagnostic-only specs, and silent optional locators are not
coverage. Prefer semantic locators, short surface-owned journeys, and bounded
action timeouts. A fixed sleep requires an explicit manifest exception and a
reason the state cannot be observed directly.

When a Playwright surface changes, classify its existing checks as **keep**,
**split**, **move down with replacement**, or **remove as vacuous**. Moving a
claim down is complete only after equivalent lower-layer coverage exists;
deleting a meaningful regression check merely to shorten the suite is not.
Every retained spec stays assigned to exactly one bucket in
`tests/e2e-manifest.mjs`.

Use `npm run verify:local` only when the selector or final native-risk surface
requires it. The
local-verification launcher resolves a Node 24 executable, reports its path
and version, and pins its child command. The public `verify:local` lane composes
static verification, desktop Rust and mobile Cargo compile checks; it is not
merely an alias for the static lane. Those native prerequisites make it an
escalation, not a routine docs-edit check. Set
`STATION_NODE=/absolute/path/to/node` as an explicit trust override when the
supported executable is installed outside the common mise, nvm, fnm, Volta,
Homebrew, and Windows manager locations.

`npm run verify:static` is self-bootstrapping after a fresh
`npm run dependencies:ci`. Once the
Node 24 runtime gate passes, it first compares every exact-pinned
`@kontourai/*` dependency with the version installed in `node_modules` and
fails before builds, lint, typechecks, or tests when they differ. It then cleans
and rebuilds the prerequisite outputs selected by
`scripts/prepare-verify-static.mjs`: Connect's `dist` declarations and the CLI
bundle. This is part of the static gate. A directly invoked typecheck lane can
still need its owning build prerequisites; a missing generated package is not
evidence of an application type regression.

Fresh linked worktrees get the pinned dependency set through
`npm run dependencies:ci`, so drift
should not occur there. The shared main checkout is the drift-prone surface:
pulling a package pin does not update its existing `node_modules`. Run
`npm run dependencies:ci` there after a pull when the dependency-drift gate or
`station doctor` reports a pinned-versus-installed mismatch.

#### Interrupted dependency installation

The dependency lifecycle runner holds an exclusive `.station-dependency-install/`
directory across pnpm, approved hooks, and final verification. A second
participating installer refuses that existing guard; a PID or elapsed time is
not permission to reclaim it. Stop other builds and dependency writers before
installation: this guard does not coordinate raw package-manager commands, older runners, or other
processes using the dependency tree.

Both modes reuse an established pnpm installation. Under the acquired guard,
a legacy npm tree, a hybrid tree with npm's hidden lock, or an unidentified
tree is retired and cleared before pnpm installs. This one-time conversion
prevents obsolete npm contents remaining beside the new graph without holding
two complete trees. Redirected or non-directory roots refuse before inspection.
`npm run dependencies:ci` requires the frozen lock; `npm run dependencies:install` permits
intentional resolution changes. pnpm clones or copies package contents from its
shared store, while the worktree keeps its own writable installation. The
cooperative guard spans installation, exact-hook checks, approved hooks, and
artifact verification; incremental reuse does not skip those checks.

Node and the exact pinned pnpm executable or JavaScript bootstrap driver are
selected and canonicalized before the guard. Drivers must remain outside the
worktree's `node_modules`; redirected root dependency directories still refuse.
The selected command is passed through the guarded operation, not rediscovered
mid-install.

An install/hook/verification failure leaves the guard and any partial new
dependencies in place. They are not automatically
restored, verified, or retried. Inspect the original install error and the exact
reported guard path; first establish that the owning installer and other
dependency consumers have stopped. Preserve the guard and partial tree in a
separate recovery location before an intentional fresh install. Do not blindly
delete a guard, infer ownership from a dead PID, or run gates against incomplete
dependencies. A command-not-found error after interrupted provisioning is not
an executed test failure.

Leave disk headroom for package extraction, staging, and cache work; this runner
does not reserve disk space. An ENOSPC or abrupt interruption can prevent a
phase-receipt update, so the last recorded phase is not proof that an installer
is still alive or that an install completed.

After successful verification, the exact owned receipt and any regular
`.DS_Store` metadata up to 64 KiB are moved individually into a private
`.station-dependency-record-*/` directory (the metadata uses a non-Finder
destination name). Their identities and the metadata
size are rechecked after each move; `rmdir` is the atomic final empty check. A
new, replaced, linked, or larger entry keeps the fixed guard pending and is not
deleted. The completed record is a small ignored generated worktree artifact,
not authority to perform recovery. Records are not reclaimed by PID or age;
normal completed-worktree cleanup removes them after relevant evidence has been
preserved, avoiding an unattended pruning policy.

If verification succeeds but guard finalization cannot finish, the runner reports
**verified dependencies / cleanup pending** and leaves the guard blocking the
next install until it is inspected. Unexpected guard children are never
recursively deleted. This is cooperative install coordination and a recovery
aid for generated dependencies, not a rollback transaction or user-data backup:
workspace-local dependency trees and lockfiles remain pnpm-owned, and no
hostile same-user/path-swap or power-loss archive guarantee is made.

`npm run dependencies:ci` does **not** provision Playwright browsers. The
runner applies Station's approved patch step explicitly; it does not trust a
root `postinstall` hook. `node_modules/playwright/package.json` declares no
install script of its own. `npm run test:full` and `npm run full:regression`'s
ordinary Vitest corpus include `NotificationContainer.touch-target.test.tsx`
(archive#3513), which launches a real repo-local Chromium to measure
cascade-resolved layout — not an E2E spec, so it is easy to assume it needs
nothing beyond `npm run dependencies:ci`. It does not silently skip when the browser is
missing (this repo's "no conditional green exits" browser-test doctrine
applies to it too): it fails loud, naming the missing precondition and the
fix. Run `npm run install:playwright` once per fresh worktree. For a direct
`test:focused` invocation of that fixture, set `PLAYWRIGHT_BROWSERS_PATH=0`
to select the repo-local browser; the suite runner sets this itself. The reusable
`.github/workflows/full-regression.yml` provides the browser
prerequisite for hosted completion; do not infer it from dependency installation.

On Linux, the canonical process-exclusive corpus binds its preview fixtures,
and the Browser pane's blank-tab evaluation test
(`browser-blank-tab-evaluate.real.test.ts`, whose survival case needs Chrome
158 and skips, naming the version, on an older browser), to the installed
Playwright revision when `PLAYWRIGHT_BROWSERS_PATH` is set.
The corpus runner supplies `STATION_VITEST_CORPUS_GROUP=process-exclusive`;
global setup then places a `google-chrome` link in the run-owned temporary
directory ahead of ambient browsers. Ordinary affected-test shards and
process-heavy installed-browser compatibility suites retain system-Chrome
discovery, which otherwise takes precedence over a `chromium` link. Missing pinned files fail the prerequisite. Teardown removes
the link with that run root and restores its PATH. This does not disable the
Chromium sandbox or qualify an unconfigured system browser.

`npm test` is the named focused pre-push test tier. Station's own
`.githooks/pre-push` has its separate check list; it does not invoke this alias. Its checked-in manifest covers repository guardrails, public contracts,
authentication/connection boundaries, orchestration state, and core
mobile/onboarding behavior while excluding real-process, installer,
wall-clock, browser, and dogfood-reconcile classes. It writes mode-0600 local
receipts to `.kontourai/test-reliability/prepush-latest.json`; the 20-run lane
uses `prepush-repeat-latest.json` so later single runs do not erase its evidence.
Receipts are atomically replaced with mode 0600 and bind the result to matching
pre/post Git HEAD, bounded dirty-workspace digest, manifest digest, exact file
list, runtime, and worker arguments; workspace drift or launch failure is
reported separately from test failures.
Use `npm run test:prepush:repeat` to measure 20 consecutive attempts. This tier
is diagnostic and does not replace the final `npm run full:regression` receipt.

### Host typecheck slots

On Linux, `ci:fast`, the full `typecheck` aggregate and managed dependency
installs refuse admission inside an unisolated live `station-<instance>.service`
cgroup. An unisolated Agent command shares the server's OOM failure domain and
can terminate Station and active conversations. Run these commands from an
external shell, hosted CI or an enforced workload scope. Managed Linux service
workloads use separate accounting and bounded scopes as described in
[Linux service workload budgets](development.md#linux-service-workload-budgets).
Focused tests and individual typecheck lanes remain available inside Station;
the admission guard itself does not impose resource limits on arbitrary commands.

Station uses the pinned native TypeScript 7 compiler for type checks and
package declaration builds. `typescript-api` is an alias for TypeScript 5.9.3,
retained only for policy scanners and tests using its JavaScript AST API;
TypeScript 7's package does not expose that API. Do not use the alias to compile
Station. Package build/watch scripts retain their standalone `tsc` entry point, backed
by TypeScript 7.

Every `typecheck:*` lane compiles through `scripts/tsc-slot.mjs`, which holds
one of N host-wide slots for the life of the compiler. The slots are lock files in
`/tmp/station-typecheck-slots-<uid>` on macOS and Linux (a fixed path independent
of `$TMPDIR`, private to the user and refused if another user owns it) and in the
per-user temp directory on Windows. A Linux `PrivateTmp` mount gives callers
separate pools even when the path has the same spelling. Callers in different
mount namespaces need an explicit shared `STATION_TYPECHECK_SLOT_DIR` to share
one pool.
Every caller must resolve the same directory: a second directory is a second
pool with its own N. N is one slot per 8 GiB of RAM, rounded, between 1 and 4
(2 on a ~15.6 GiB hosted runner, 4 on a 48 GB workstation); the `typecheck`
aggregate prints it once per run and never runs more lanes at once than there
are slots. `--watch`, `--help`, `--version` and similar non-compiling modes take
no slot. On macOS and Linux the runner replaces itself with the compiler, and
the next waiter reclaims its record after exit. On Windows an owned Job binds
the compiler to the runner and settles before releasing the slot; a killed
holder's record is reclaimed from its dead pid.

Overrides: `STATION_TYPECHECK_SLOTS` (count), `STATION_TYPECHECK_SLOT_WAIT_MS`
(bounded wait, default 45 minutes, then the lane fails naming the holders) and
`STATION_TYPECHECK_SLOT_DIR` (set it identically for every caller).

Every check starts from scratch, on every compiler. The runner used to keep
`--incremental` build info per project, and a run with it could pass although a
run without it reported an error in a file that had not changed itself. Do not
add `--incremental` to a check whose result you rely on, and delete an old
`node_modules/.cache/station-tsbuildinfo/` folder; nothing reads it any more.

#### Choosing the compiler

`scripts/tsc-slot.mjs` runs one of three compilers through the same slots:

| Name | Compiler | Notes |
| --- | --- | --- |
| `tsc` | TypeScript 7.0.2 | The reference compiler. |
| `tsc-ts` | [tsc-ts](https://github.com/vercel-labs/tsc-ts), an experimental TypeScript 7.0.2 port | Same flags as `tsc`, with faster checks. Diagnostics matched `tsc` on Station's projects but are not guaranteed to (for example, `--target es5` reports differently). |
| `bun` | Bun's checker | Cold project checks only; see below. |

The `DEFAULT_COMPILERS` constant in that file sets the default: currently
`tsc-ts` locally and `tsc` when `CI` is set, so hosted checks stay on the
reference compiler. Change it there to move the default. Override it for a
shell or a single run:

```sh
STATION_TYPECHECK_COMPILER=tsc npm run typecheck:ui
node scripts/tsc-slot.mjs --compiler=tsc-ts -p src-ui/tsconfig.json --noEmit
```

An explicit choice that cannot run fails. A default that cannot run here
(tsc-ts has no build for the platform or is not installed, or Bun does not
accept the arguments) quietly uses `tsc`. If `tsc-ts` and `tsc` disagree, treat `tsc` as
authoritative and report the difference upstream. A test fails when the
installed `tsc-ts` and `typescript` report different versions, so update them
together. The port stays at `tsc-ts` 0.0.10 while the reference compiler is
7.0.2: the 0.1 series identifies as 7.1.0-beta and is held in Dependabot. Remove
that hold only with a validated matching compiler pair; the version-parity and
diagnostic tests remain enforced.

#### Optional Bun diagnostics

For a cold check with a second implementation, install Bun **1.4.3** separately
and run an explicit project through the same host slot pool:

```sh
npm run diagnostic:typecheck:bun -- -p src-ui/tsconfig.json
npm run diagnostic:typecheck:bun -- -p tsconfig.tests.json
```

`STATION_BUN_EXECUTABLE` may name an absolute Bun executable when it is not on
`PATH`. The runner refuses other Bun versions or a checker other than TypeScript
7.0.2, requires an explicit project, and caps each Bun process at four threads
and its share of available CPUs across the host's compiler slots. It writes no
build metadata or declaration output. Run `npm run dist:freshness` first when
the selected project consumes package builds.

This command is diagnostic; `ci:fast` and required hosted checks use
TypeScript 7. Bun has no persistent incremental cache, and a single project
check does not replace the typecheck aggregate or the scripts coverage gate.
Do not add `@types/bun` to Station's Node/browser projects to make a check pass.
Compare diagnostics before treating a disagreement as a Station defect.


Required hosted `fast-checks-statics` owns Veritas readiness and the full
typecheck through `ci:fast`; the pre-push hook retains cheap and scoped checks. Locally, iterate
with `npm run gate:for` evidence and a single `typecheck:<lane>`; do not start
the full aggregate or `ci:fast` in the background and poll for its result.

### Host heavy-check slots

Typecheck slots bound compilers only. Several agents on one small host can
still run `docs:truth:gate`, Vitest selections and pre-push gates together and
starve everything else on it, Station included. These heavy checks therefore
queue for a second host-wide pool, `scripts/lib/heavy-check-slots.mjs`, which
uses the same lock-file protocol as the typecheck slots (atomic claims,
dead-holder reclaim, a bounded wait), in its own directory:
`/tmp/station-heavy-check-slots-<uid>` on macOS and Linux and the per-user
temp directory on Windows.

`node scripts/heavy-check-slot.mjs <label> <script.mjs> [arguments]` holds a
slot and then runs the script as the slot holder. These entry points use it:

| Entry point | Label |
| --- | --- |
| `npm run test:focused` | `test:focused` |
| `npm run test:changed` | `test:changed` |
| `npm run docs:truth:gate` (also a Veritas readiness evidence check) | `docs:truth:gate` |
| `npm run docs:learn:build`, `npm run docs:learn:check` | `docs:learn:build`, `docs:learn:check` |
| `npm run typecheck` (its lanes run under this slot) | `typecheck` |
| Each `scripts/tsc-slot.mjs` compile run on its own (`npm run typecheck:<lane>`) | `typecheck <tsconfig>`, taken before its typecheck slot |
| Pre-push transfer budgets, static gates, SDK barrel | `pre-push:transfer-budgets`, `pre-push:static-gates`, `pre-push:sdk-barrel` |
| A verification-coordinator lane that executes (`ci:fast`, `verify:static`, `test-changed`, …) | `verification:<lane>` |
| Each `full:regression` phase, requested or submitted | `verification:full-regression:<phase>` |
| `node scripts/code-health-gate.mjs` (also a `ci:fast` step), started any way | `code-health-gate` |
| `npm run veritas:fallow:advisory` (a Veritas readiness evidence check), `npm run audit:code-health` | `fallow audit`, `fallow audit --whole-tree` |
| `npm run fallow:baseline`, `npm run fallow:ceiling` (not with `--report`) | `fallow:baseline`, `fallow:ceiling` |
| `npm run fallow`, `npm run fallow:dead-code`, `npm run fallow:audit` | the script name |

The transfer, static and SDK pre-push scripts check their changed paths
before waiting for a slot. An unrelated gate skips even when the pool is
full. An unresolved base still requires the gate. A failed diff or a slot
timeout refuses the push. Direct invocations use the same admission rules.

The code-health gate and the fallow runners take the slot themselves, so a
direct `node scripts/<script>.mjs` queues like a package script. One `fallow
audit` reached 5.1 GiB, and two worktrees running the gate at once got a
Station engine OOM-killed ([#5080](https://github.com/kontourai/station/issues/5080)).
`npm run docs:review:record` takes no slot. It is single-threaded bookkeeping:
it snapshots the repository's review inputs, checks them, and writes the review
ledger (measured on 2026-11-16: 41 s, 1.1 cores, 1.1 GiB peak for
`--show-delta`). The slot is sized for checks that saturate about four cores
and hold several GiB, and with one slot, a ledger write would wait behind a
whole test run.

- N is the smaller of one slot per four logical CPUs (floored) and one per
  8 GiB of RAM (rounded), between 1 and 4. A 4-core, 15 GiB host gets 1.
  A 15-core Mac with 48 GiB gets 3.
- Before claiming a free slot on macOS, the waiter checks that one-minute
  load is below three times the available CPU count and macOS reports normal
  memory pressure. High load, elevated pressure or an unavailable reading
  leaves the ticket in place without taking a slot. The wait message names
  the reason. The same timeout applies throughout. Existing holders and
  their nested checks continue.
- On macOS the default pool and named siblings (the same path followed
  by a hyphen and a suffix) allow one new start every 20 seconds across
  all of them. Releasing a slot early does not reset the timer. The
  interval shares the existing wait deadline. A separate custom path
  outside that family still checks host pressure but has no shared timer.
  During rollout, `startGapMs: 20000` in a ticket or claim identifies a
  process using both checks. Updating files leaves old processes unchanged.
- Set `STATION_HEAVY_CHECK_MAX_LOAD` to a positive absolute load limit
  to override the Mac threshold or opt into the load check on Linux.
  For example, use `12` for a four-core Linux host. Windows does not
  report a usable load average. Hosted GitHub Actions still bypasses the pool.
- A queued check prints `[heavy-check-slots] waiting for a heavy-check slot
  for <label>: 1/1 held by pid <N> (<holder label>) in <worktree>`, repeated
  every minute.
- That message leaves the inherited stdout or stderr non-blocking, and the
  flag survives execve. Before a slot holder execs the slotted program on
  macOS or Linux, `scripts/lib/slot-holder-exec.mjs` (also used by
  `scripts/run-biome.mjs`) restores blocking stdio. Otherwise a native program
  such as Biome fails with `Resource temporarily unavailable` (EAGAIN) as soon
  as the process reading its output falls behind
  ([#5119](https://github.com/kontourai/station/issues/5119)).
- Waiters are admitted in arrival order. Each waiter writes a ticket under the
  pool's `queue/` directory, and only the earliest N live tickets may claim a
  slot. A ticket whose waiter died is removed by the next reader.
- A push keeps its place. The pre-push hook gives all its slotted checks one
  arrival, `STATION_HEAVY_CHECK_QUEUED_AT`, set ten minutes before the hook
  started. A push therefore goes ahead of checks that arrived in those minutes,
  and a check that has waited longer stays ahead of every new push. No slot is
  held between a push's checks.
- The wait is bounded. After `STATION_HEAVY_CHECK_SLOT_WAIT_MS` (default 30
  minutes) the slot runner exits with status 1 and names the holders. For a
  slotted pre-push step, the hook reports an infrastructure failure, prints
  the reproduction command, and refuses the push. A check that reaches a
  finding prints its own guidance and also refuses the push.
- A pre-push step that waits here does so while git holds its connection to
  the remote open. After about six minutes GitHub closes an SSH session, and
  the push fails although every check passed. The hook records the pass, so
  [the same push made again](#pre-push-orchestration-transfer-gate) skips the
  queue and the checks.
- A slotted check started inside another one (for example `test:focused`
  inside `docs:truth:gate`) runs under its ancestor's slot and prints one line
  naming it. `STATION_HEAVY_CHECK_SLOT_HELD` names the holder's exact claim
  (slot directory, index and nonce). A marker for a released, reclaimed or
  dead claim is ignored.
- Admission is always taken in one order: the verification coordinator, then
  a heavy-check slot, then typecheck or Biome.
  - A coordinator owner takes its slot only after the lane, or each
    full-regression phase, has been admitted and is about to execute. It
    releases the slot before the next phase queues.
  - A request that reuses a receipt or joins a running lane takes no slot.
  - The wait spends the lane's deadline, as coordinator queueing already
    does. A full-regression phase's own execution budget starts only once its
    slot is held. A wait cut short by the lane deadline makes the lane's
    receipt report a timeout. A cancel during the wait ends the lane as any
    other cancel would.
  - A refusal publishes an `infrastructure_error` receipt that names the
    holders. Only passing receipts are reused, so the next request retries.
- Do not call the coordinator (`ci:fast`, `verify:static`, `run-verification`)
  from inside a slotted check. None of the slotted entry points do. A request
  made there would join another owner's lane while its own ancestor held the
  slot that owner waits for. That would hold until one of the bounded waits
  failed.
- With one slot, a `ci:fast` requested during a long full-regression phase
  waits for that phase to finish. It fails at its own deadline if the phase
  outlasts it.
- If a lane is fenced because its child never settled after a timeout, the
  coordinator process keeps that lane's slot until it exits.
- On macOS and Linux the runner becomes the check, so the slot lasts as long
  as that process. A check that spawns children, such as Vitest under
  `test:focused`, releases its slot if it is killed without its children.
  An interrupt from the terminal reaches the whole process group. A targeted
  `kill` of only the holder leaves its children running outside the cap.
- Hosted CI (`GITHUB_ACTIONS=true`) takes no slot, because each runner is
  single-tenant, and prints one line saying so. `CI` alone does not exempt a
  run, because local tools set it too.
- A dead holder's slot is reclaimed by the next waiter.

Overrides: `STATION_HEAVY_CHECK_SLOTS` (count, 1–64),
`STATION_HEAVY_CHECK_SLOT_WAIT_MS`, and `STATION_HEAVY_CHECK_SLOT_DIR` (set it
identically for every caller).

### Host-pressure liveness scale (#3302)

A fixed liveness bound is a dead-child guard sized for an idle machine. On a
CPU-saturated shared host, an honest run can outlast it and report a timeout
that says nothing about the change. `scripts/lib/liveness-scale.mjs` and
`scripts/lib/liveness-scale-resolve.mjs` therefore derive one bounded factor
from the same portable sampler the verification coordinator uses
(`verification-host-pressure.mjs`, two `os.cpus()` snapshots; load average
stays telemetry only):

| Measured host CPU busy | Factor |
| --- | --- |
| 60% or less | 1 |
| 61% to 70% | 2 |
| 71% to 85% | 3 |
| above 85% | 4 (the sampled cap) |

The pre-push hook, `test:focused`, `scripts/run-verification.mjs`, the
product-law gate, the code-health gate, the fallow runner and the transfer gate
each resolve the factor once and publish it in `STATION_LIVENESS_SCALE` (with
`STATION_LIVENESS_SCALE_RESOLVED=1`), so children read it and never re-sample.
A scaled run prints one line, for example `host under CPU pressure (87% busy):
liveness bounds ×4`.

- Under `CI=true` or `GITHUB_ACTIONS=true` the sampled factor is always 1, so
  hosted behaviour is unchanged. An unavailable sample is also 1.
- Setting `STATION_LIVENESS_SCALE` yourself may only raise the factor, to at
  most 8. A value below 1, above 8 or malformed is refused with an error rather
  than clamped.
- Only liveness bounds are multiplied; every one stays finite, so a genuine hang
  still fails. No performance budget or assertion is scaled.
- Test workers start without the factor (`vitest.setup.ts`), so a test that
  asserts a default bound does not depend on host load.

| Bound | Base | Where |
| --- | --- | --- |
| Vitest `testTimeout` and `hookTimeout` | 30 s | `vitest.config.ts` |
| Testing Library `waitFor` and `findBy*` default in jsdom | 10 s scaled, leaving 1 s before the test deadline or half the timeout for tests shorter than 2 s | `vitest.setup.ts` |
| Product-law per-observation default | 30 s | `productLawObservationTimeoutMs` |
| Product-law total runtime ceiling | 150 s | `productLawRuntimeBudgetMs` |
| Fallow watchdog per command | 240 s | `runFallowAnalysis` |
| Windows Job guard compilation | 30 s | `buildWindowsOwnedGuard` |
| Transfer capture child default | 60 s | `transferCaptureLivenessTimeoutMs` |
| Transfer capture in-process barriers | half the capture bound (30 s), so they scale with it | `scripts/lib/transfer-capture-barrier.ts` |

An explicit `PRODUCT_LAW_OBSERVATION_TIMEOUT_MS` or
`STATION_TRANSFER_CAPTURE_TIMEOUT_MS` is the operator's chosen bound and is used
as given. The Veritas evidence-check default (600 s) lives in the external
`@kontourai/veritas` package and cannot be scaled from this repository;
`documentation-truth` already sets its own `timeoutMs` in `.veritas/repo-map.json`.

### Shared Vitest worker policy

Ordinary Vitest invocations use the checked-in four-worker ceiling; focused
runs use one worker with file parallelism disabled. `npm run test:full` discovers the complete corpus, validates exact and
disjoint ownership through `scripts/vitest-resource-manifest.mjs`, then runs
seven resource groups in order: ordinary isolated files at four workers,
independent process-heavy files at two isolated fork workers, host-global
process-exclusive files at one worker with file parallelism disabled,
the verification coordinator and credential-ledger DDL proof in their own
independently receipted exclusive groups,
shared-output files under the same serial constraint, and dogfood-reconcile
files under their historical serial constraint. Direct child-process use
requires a bounded process group, not global serialization: two workers keep
aggregate load below the ordinary pool while independent temp-dir and
dynamically allocated-port fixtures overlap. A test that owns host-global
leases, fencing, or coordinator capacity belongs in process-exclusive. The
1,026-part model-runtime outbox keeper also uses that group: it owns a fresh
one-worker lifecycle for its WAL/FULL transactions and one-at-a-time ACKs,
with a 120-second liveness guard and complete replay geometry. The keeper
asserts durable completion and readiness, not a 30-second performance target. New
direct child-process users fail the manifest gate until deliberately
classified. Tests that write shared repo paths belong in shared-output and
their paths must be declared by the enclosing verification lane.

The HTML preview process suite also runs in the exclusive group so other Vitest
files in that invocation do not compete with its disposable Chromium startup.
It retains the 15-second render deadline and 3-second effective-policy check.

The pinned Vitest runner 4.1.12 has a [managed timer patch](../../patches/vitest-runner-4.1.12.patch).
Its task-event throttle could lose a pending update when a timer fired exactly
at its 100 ms boundary, leaving a running body or hook reported as unknown
until another update arrived. The patch clears the expired timer handle before
retrying, so an early or boundary callback can schedule another attempt.
The corpus-runner test exercises the installed package's public `updateTask`
API with a controlled clock, including cancellation of a pending timer by an
immediate flush. Real-child lifecycle controls still require observed events
within their existing two-second test and hook limits; no worker count or
product deadline changes. Remove the patch when an upstream release passes
these controls through the managed dependency workflow.

Pre-push and coverage remain one-worker evidence lanes. Coverage merging has a
different correctness contract, and pre-push is already short while its
host-wide coordinator weight allows independent worktrees to make progress.
A raw Vitest worker override is not accepted by `test:focused`. It accepts exact
in-worktree file paths and optional repeatable `--test-name="suite case name"`
selectors. Names include every enclosing suite title separated by spaces and
are literal, not regular expressions. Duplicate, empty or whitespace-padded
names are rejected. With selectors, every requested name must pass exactly once
in the selected files; an unmatched, skipped or partially matched selection is
nonpass even if Vitest exits zero. The wrapper checks Vitest's JSON result and
prints the verified names. Without name selectors each requested file must
report at least one passing case. A file with only skipped or pending cases
makes the run incomplete (exit 2), even alongside a passing file. Use a host
that meets its prerequisites or report the missing evidence. A successful
run also requires a matching set of file results without duplicates, failures
or inconsistent pass totals. The temporary JSON report is removed on exit.

Name selection still loads the whole selected module and its setup and imports;
it does not waive dependency, native or fixture prerequisites. The active
worktree root, dependency provenance, one-worker limit and timeout policy are
unchanged. No other Vitest options are forwarded. Use the owning runner's resource policy;
do not bypass the manifest or increase an authoritative lane's concurrency.

The opt-in load-reliability lane below remains host-local evidence only. It
does not make the shared default a CI or hosted-CI authority, and it does not
permit weakening the one-worker delivery lanes.

### Fast feedback and canonical completion scheduling

<!-- station:verification-scheduling:start -->
This scheduling contract is rendered from `scripts/verification-lanes.mjs`; do not hand-maintain lane scope, phase weights, or commands here.

| Lane | Command | Trigger | Expected scope | Resource class | Evidence | Invalidated by |
| --- | --- | --- | --- | --- | --- | --- |
| `full-regression` | `npm run full:regression` | promotion / explicit diagnosis | repo-governance + sdk/app builds + static gates + full Vitest corpus | completion gate | completion (trust floor) | command only |
| `ci-fast` | `npm run ci:fast` | hosted feedback / explicit local diagnosis | base-pinned affected Vitest tests + fixed static invariants (configured timeout: 15m) | static / integration | diagnostic | test-impact manifest |
| `test-changed` | `npm run test:changed` | per-edit local feedback | Vitest related imports + dynamic-boundary edges | changed-scope selector | diagnostic | test-impact manifest |
| `prepush` | `npm run test:prepush` | pre-push / focused floor | prepare:verify-static + prepush test tier | focused floor | diagnostic | prepush test-group manifest |
| `test-full` | `npm run test:full` | diagnostic full corpus | resource-profiled Vitest corpus + dogfood-reconcile | static / integration | diagnostic | command only |
| `test-full-audit` | `npm run test:full:audit` | repository-wide diagnostic audit | complete Vitest corpus, retaining independent failures | static / integration | diagnostic | command only |
| `test-coverage` | `npm run test:coverage` | explicit coverage / risk | resource-profiled coverage slices, merged, thresholds on the merge | static / integration | diagnostic | command only |
| `verify-static` | `npm run verify:static` | diagnostic static gate | node-runtime, naming, UI-contract, platform, workflow ratchets, lint, typecheck | static / integration | diagnostic | command only |
| `verify-local` | `npm run verify:local` | diagnostic native / local | verify:static + desktop Rust + mobile Cargo compile | static / integration | diagnostic | command only |
| `verify-e2e-full` | `npm run verify:e2e:full` | diagnostic full E2E | product, first-run, starter-clean-install, smoke-live, extended, screenshot, Android buckets | full E2E | diagnostic | E2E spec→bucket assignment |

`ci:fast` is diagnostic bounded feedback: it runs the base-pinned affected Vitest selection followed only by fixed runtime, lockfile, workflow, documentation, verification-policy, **typecheck**, **lint**, and **governance** invariants—not the global static/build chain or the full corpus. The typecheck invariant runs every `typecheck:*` lane through `scripts/typecheck-aggregate.mjs` (station#4273), preceded by `build:connect` because `typecheck:ui` resolves `@kontourai/station-connect` through its `dist`. It was added because the lane was previously uncovered per-PR: a red `main` displayed green on every contributor's checks, twice in 24 hours. `lint:check`, `proof:repo-governance`, and `veritas:readiness` joined on 2026-09-14 for the same reason: each was composed only by the nightly full-regression gate or by a per-machine pre-push hook, so two governance violations reached `main` unobserved while that Nightly was itself red. Veritas readiness executes full-repository lint once through its required `style-standard` check. `conduit:conformance:check`, `examples:conformance`, `product-version:check`, two package import boundaries and `gate:test-import-existence` joined on 2026-11-13 for the same reason: each ran only in full qualification, and a stale generated conformance artifact kept main qualification red for about six days. Its 20-unit reservation overlaps each 80-unit ordinary shard phase so feedback can admit while completion work runs.

`full-regression` admits these cataloged phases independently; the outer receipt is completion evidence only after every phase succeeds:
- `browser-prerequisite` — 20-unit host reservation; 1-minute execution deadline.
- `repo-governance` — 20-unit host reservation; 5-minute execution deadline.
- `sdk-builds` — 50-unit host reservation; 10-minute execution deadline.
- `verify-static` — 60-unit host reservation; 15-minute execution deadline.
- `test-full-ordinary-1-of-8` — 80-unit host reservation; 20-minute execution deadline.
- `test-full-ordinary-2-of-8` — 80-unit host reservation; 20-minute execution deadline.
- `test-full-ordinary-3-of-8` — 80-unit host reservation; 20-minute execution deadline.
- `test-full-ordinary-4-of-8` — 80-unit host reservation; 20-minute execution deadline.
- `test-full-ordinary-5-of-8` — 80-unit host reservation; 20-minute execution deadline.
- `test-full-ordinary-6-of-8` — 80-unit host reservation; 20-minute execution deadline.
- `test-full-ordinary-7-of-8` — 80-unit host reservation; 20-minute execution deadline.
- `test-full-ordinary-8-of-8` — 80-unit host reservation; 20-minute execution deadline.
- `test-full-process-heavy` — 60-unit host reservation; 30-minute execution deadline.
- `test-full-process-exclusive` — 60-unit host reservation; 10-minute execution deadline.
- `test-full-coordinator-exclusive` — 60-unit host reservation; 4-minute execution deadline.
- `test-full-credential-ledger-exclusive` — 60-unit host reservation; 4-minute execution deadline.
- `test-full-shared-output` — 60-unit host reservation; 4-minute execution deadline.
- `test-full-dogfood-reconcile` — 60-unit host reservation; 5-minute execution deadline.
- `app-builds` — 60-unit host reservation; 10-minute execution deadline.

Checkpoint resume is deliberately narrow: rerun the same unchanged `npm run full:regression` request and retain `.kontourai/verification-phase-records/<request-key>/`. The coordinator reuses only a parseable request-and-phase-bound checkpoint with a completed zero-exit pass, explicit non-truncated/non-invalid-UTF-8 output, and successful or not-required cleanup with zero surviving owned children. Failed, timed-out, truncated, invalid-UTF-8, malformed, mismatched, or cleanup-bad checkpoints rerun; a changed request never resumes them.

`verification:policy:gate` remains a deterministic default readiness check, not required `repo-governance` evidence: it is already a bounded `ci:fast` invariant, while changing required-evidence routing is a separate human-governed `.veritas` decision. The existing repo-map contract test enforces that boundary.
<!-- station:verification-scheduling:end -->

A stopped phase reports itself as stopped. When a shard exceeds its execution
deadline the corpus runner prints `[vitest-corpus] <group>: CANCELLED` — never
`FAIL` — followed by an explicit note that no test results were produced and
that the captured bytes are a partial transcript. The receipt summary names the
step under `inFlightStep` instead of `failingStep`. If you see either, the
answer is budget or sharding, not a hunt for a failing test: the suite did not
finish, so no failing test name exists to find.

`node scripts/run-verification.mjs explain full-regression` reports the current
request identity and canonical receipt path without starting verification.
Its bounded output keeps those fields ahead of unrelated coordinator jobs:
the status summary reports omitted live jobs, while `status` provides their
bounded details. An explanation identifies a request; only a validated
completion receipt proves that its checks passed.

<!-- station:verification-policy:start -->
The "Invalidated by" column names only the lane-specific `manifestDigest`
content; every other field participates in reuse identity for every lane and
invalidates its receipt when any one changes. The full identity
set (defined in `scripts/lib/verification-receipt.mjs`): receipt
`schemaVersion`; and the request projection — `repositoryId`, `worktree`,
`headSha`, `workspaceDigest`, `environmentDigest`, `laneId`, `command`,
`manifestDigest`, `dependencyDigest`, `nodeVersion`, `toolchain`, `platform`,
`arch` (whose SHA-256 over their stable JSON is the derived request `key`).
See `docs/reference/verification-receipts.md` for the field-by-field table.

`ci:fast` is bounded diagnostic feedback, not completion evidence: it has a
fifteen-minute coordinator deadline, uses `STATION_CI_FAST_BASE` (default
`origin/main`) in its request identity, runs a cheap early ratchet
(state-primitives) before the affected selection, then a fixed bounded
static invariant set. A selector exit 3 is reported as a
diagnostic defer after those invariants, never completion evidence; the
separately phase-attested `full-regression` gate remains required. Its
20-unit scheduler reservation overlaps the 80-unit full test phase, so
completion work yields admission headroom for fast feedback. Broad static
verification and the full Vitest corpus must remain composed only by
`full-regression`, never by `ci:fast`.

When a lane fails, diagnose the failure rather than rerun-to-green: read the
redacted output under `.kontourai/verification-output/<request-key>/`, isolate
the failing test or gate, and fix the cause. A red lane is a
signal to diagnose, not a request to rerun until green; a flaky failure is
reproduced or triaged against an `origin/main` baseline and disclosed, never
hidden by repetition.

Heavy coordinated lanes share one host-wide weighted lease, so do not start a
redundant same-digest run of a lane already in flight: inspect
`node scripts/run-verification.mjs status` and join or reuse the existing lease
instead. The coordinator returns exit 0 for an executed, joined, or reused
lane, so reuse is the expected path, not a workaround.
<!-- station:verification-policy:end -->

Persistent self-hosted CI jobs deliberately omit `setup-node`'s remote
package cache. Repeated archive restoration was historical fleet overhead;
current dependency installation follows the managed pnpm lifecycle, not raw
`npm ci`. `npm run gate:workflows` enforces this for
self-hosted jobs while continuing to allow remote caches on ephemeral hosted
runners. Persistent jobs also skip automatic `pull_request` execution and run
only for protected `main` pushes or reviewed manual dispatches; the same gate
requires that boundary and `persist-credentials: false` on their checkouts.
Unreviewed PR code belongs on hosted or genuinely one-job ephemeral runners.

Hosted PR and merge-group Chromium setup can restore a cache keyed by runner
OS, architecture, and the lockfile. The admitted main Nightly source gate warms
that cache; untrusted jobs only restore it. A cache miss or cache-service failure
falls back to the required Playwright installation, which still runs on a hit.
Browser smoke and test failures remain required. Compare cache restore plus
installation time with uncached setup before treating the cache as a speedup.

The hosted `PR: CI` workflow shares the pinned actionlint 1.7.12 Linux archive
through the `actionlint-artifact` job instead of fetching it separately in
each shard. That job checks out nothing, reads no
secret and runs no candidate code. It downloads the fixed release URL with up
to four `curl` attempts (60 seconds each, inside a five-minute step bound),
checks the SHA-256 and uploads that exact archive as
`pinned-actionlint-<run_id>-<run_attempt>` with overwrite disabled. A later
step exposes the upload's artifact ID as the job output only when it is a
positive integer: the pinned `actions/download-artifact` downloads every
artifact of the run when `artifact-ids` is empty. `fast-checks-shard`,
`fast-checks-statics` and `fork-smoke` each require that job to have
succeeded, download that exact ID into a fresh `$RUNNER_TEMP` path, require a
regular file that is not a symbolic link, verify the SHA-256 again and only
then extract it with `tar` into a new directory. If the producer fails, its
consumers are skipped. On full runs, the aggregate fails if a required
consumer skips. When an unarmed push defers both shards and statics, the
producer skips too. No consumer falls back to fetching the archive itself. `scripts/actionlint-gate.mjs` pins the producer
job by digest and admits exactly one reviewed download step in the statics and
fork jobs.

The completion workflow still installs actionlint inline from the
release URL; that residual is unchanged. Artifacts expire after seven days:
re-running only the failed jobs after that cannot download the producer's
artifact, so rerun the whole workflow. The pinned actions' behavior (ID mode,
the current-run route, the one-file artifact layout) was checked against their
source, not a hosted run, so the first hosted run, including the fork route,
is the qualification.

The shell controls for this handoff are in
`scripts/__tests__/ci-fast-checks-job-graph.test.ts`. They run the workflow's
own Bash step text under GNU `bash`, GNU `sha256sum` and GNU `tar`, with only
`curl` and `sleep` replaced by recording stand-ins. Those are operating-system
tools of the Linux CI images. The managed JavaScript dependency setup does not
install them, and the tests fail instead of skipping when `sha256sum --version`
and `tar --version` do not report GNU. A host profile that puts GNU coreutils
and GNU tar ahead of the BSD tools on `PATH` can run the controls; the change
was checked on one such macOS profile. Other developer, Windows and macOS
profiles are unverified without those prerequisites. There is no automatic
installer, profile-wide bootstrap change, silent skip or portability claim.

Ordinary CI runs on GitHub's runners, with
[one setting to use a paid provider](private-runner-partition.md#choosing-who-runs-ci).
npm publishing, attestation and the secret scan stay on GitHub-hosted images. A
private native Windows host remains for the hardware-reference
performance lane, the Windows Vitest
diagnostic, container-smoke Playwright, and recovering a leaked
physical-host capacity lease. If a Linux job is reintroduced on that host, `ci:fast` alone
requests `fast-feedback` and every other leased Linux job requests
`heavy-host`. The fast listener must not carry `kontour-linux`, because GitHub
matches a job when the runner has a *superset* of its requested labels;
retaining that shared label would let an unrelated heavy job occupy the
feedback listener before its lease is admitted. The actionlint policy still
enforces that partition for any persistent Linux job. See
[the private-runner partition guide](private-runner-partition.md) before
changing fleet labels or adding a capacity-leased workflow.

### Merge integration (required)

The `PR: CI` workflow owns the legacy required context
`Merge-queue regression` for ruleset compatibility. It checks the combined
candidate diff (`git diff --check`), the repository source scans and the
incident-owner integration pause.
`ci:fast` runs the same whitespace check on a pull request through
[`diff-whitespace-gate.mjs`](../../scripts/diff-whitespace-gate.mjs), judging
only the lines the change adds since `STATION_CI_FAST_BASE`, so whitespace
already on the base cannot fail it. The separately required
`fast-checks` owns affected tests, fixed invariants, all typecheck lanes and
critical browser smoke; security and relevant platform checks remain required.

Most required Station checkout steps have a five-minute limit. The Windows
portable floor allows 30 minutes for full history within a 75-minute job.
[One successful Windows checkout](https://github.com/kontourai/station/actions/runs/52041594201/job/160911332236)
took 24 minutes and 30 seconds. On all these runners Git stops a transfer
that averages less than one byte per second for a minute so the checkout
action can retry. These settings apply only to the checkout step. The title
publisher and source reconciler have eight minutes each. They fetch one
revision and use sparse checkout for `.nvmrc`, the policy script and its
imports. The final merge queue job uses the same sparse source policy with
a four-minute checkout limit, leaving two of its six minutes for setup and
publication. Jobs that compare revisions still fetch full history.

On each merge-queue candidate, `fast-checks-plan` computes one affected-test
plan against the queue base. The decision consumes those same local bytes;
test shards consume that run's uploaded plan. There is no second planner or
full-corpus call on the merge queue's critical path.

[`merge-queue-regression-decision.mjs`](../../scripts/merge-queue-regression-decision.mjs)
validates the plan, exact candidate SHA and base, including its explicit
coverage deferrals. The required aggregate accepts only successful diff,
plan and `fast-checks` jobs plus an exact `integration-ready=true` output.
Missing, invalid, foreign, cancelled or unavailable evidence blocks integration.
If an owned related-discovery child reaches its timeout and settles cleanly,
the hosted plan runs the mapped exact suites plus bounded direct UI component
importers. The plan names the timeout and retains the `ci-fast` deferral.
Those shard results are diagnostic and the aggregate and queue decision block
admission. A refused launch or failed cleanup still stops planning. The required
`Source verification policy` status for the queue head is published from
inside the merge-group run once `fast-checks` settles; the post-run lifecycle
reconcile recomputes the same verdict from the same jobs and stays the
recovery publisher, so it no longer has to wait for a runner after the run.
Merge groups skip the `Exact full-diff classification` job, as pull requests
do: every queue job is admitted by its `merge_group` clause, so the
classifier's output was unread there and its runner hop delayed every later
job. Pushes and manual dispatches still classify. An old candidate without the
validation CLI must integrate current main before it can supply that evidence.

Hosted plans retain concrete mapped tests and related discovery from other
changed paths even when a global obligation remains deferred. Those tests run
through the existing resource groups and digest-bound shard receipts. Global
Vitest rerun triggers become explicit `test-full` obligations instead of
expanding every feedback run to the whole corpus. Unknown paths and consumer
coverage marked by the legacy `mergeQueueRegressionPaths` field remain deferred.
Passing bounded integration does not discharge those obligations, and an empty
deferred selection is not reported as a completed test corpus. The source
policy's provisional marker remains visible.

[Main: Qualification](../../.github/workflows/main-qualification.yml) runs the
exhaustive corpus every six hours (`17 */6 * * *`) or by manual dispatch
(including `Main: Qualify landed repair`). Scheduled and manual requests each
retain their own admission group, while `full-regression.yml` serializes
background compute without cancelling an in-flight corpus. Exact-source
successful reuse remains available. Release qualification uses its separate
class and still requires the full exact-source receipt.

Successful source qualification in `Main: Qualification` runs
`delivery-validation.yml`. Nightly retains its separate usability gate and
cadence. A real full-corpus failure remains red and updates the existing
bounded qualification repair episode; it does not become integration success or
a release receipt. See
[qualification and repair](releasing.md#one-repair-sweep-per-failure-episode).
The manual merge-integration workflow remains available for explicit corpus
diagnosis. Hosted scheduling, cost reductions and throughput require live
run evidence; this topology alone is not a measured improvement.

Never `gh pr update-branch` a bot-owned PR: let the bot regenerate its branch.
An opted-in `station-autoland` PR can be armed by deterministic landing automation
once PR CI succeeds; real conflicts remain with the owning session. Keep
arm/confirm/stop as the local handoff instead of polling the queue.

### Real-time waits in tests

A test that waits a fixed amount of real time and then asserts passes on an
idle machine and fails some of the time on a saturated CI runner. The merge
queue runs each test once, so such a test usually lands and reds Nightly
later. Four did on 2026-09-23: a 50ms sleep assumed an install had started, a
40ms real-time hold lapsed between a click's two events, a 90ms sleep ran past
a 120ms ceiling, and an eight-attempt 10ms retry gave up. Running tests
repeatedly under CPU pressure did not reproduce any of them; each was visible
in the line that added it.

`scripts/test-realtime-wait-gate.mjs` runs in `ci:fast` and reads only the
lines a change adds to test files. It flags three shapes: a promise settled by
a timer (`setTimeout(resolve, N)`, `setTimeout(() => resolve(x), N)`), a
`sleep`/`delay` helper call (`sleep(90)`, `delay(delayMs)`), and
`Atomics.wait(..., N)`. A literal `0` is a task yield and is not flagged, and
neither is a timer resolving with a string or UPPER_CASE sentinel, the
`Promise.race([op, timeout('TIMED_OUT')])` shape. That exemption is safe only
when the test expects the sentinel; `.not.toBe('TIMED_OUT')` asserts `op`
finished in time, which load can fail. Existing lines are never flagged.

It reports rather than blocks. In a one-off replay over the 150 main commits
before 2026-09-24, about 40% of what it flagged was the hazard (a sleep, then an assertion that something did
happen); the rest sleep before a negative assertion, which load can only make
pass, or sleep inside a loop that already polls. So each finding is an inline
warning on the pull request's added line and a step-summary entry, and the
check stays green. `--strict` exits 1 for a caller that wants to enforce it.

Prefer, in order:

1. Wait for the event itself: resolve a promise from the code under test, or
   use `expect.poll` / `vi.waitFor`.
2. Drive time: an injected clock (`now`), or `vi.useFakeTimers()` with
   `vi.advanceTimersByTimeAsync()`.
3. Bound a retry by a wall-clock deadline, never by an attempt count.

When a line genuinely needs real time (a negative assertion that something
does not happen within a window, or a test of a timeout itself), put a
`real-time: <reason>` comment on that line or the line above, which silences
the warning. The gate is a prompt, not a proof: it sees these textual shapes,
not every way to wait.

### Test quarantine

The historical `QUARANTINED_VITEST_FILES` list remains a diagnostic exclusion
mechanism for explicitly requested corpus runs. Hosted main/release full qualification never
exclude these files: a known flake remains visible and blocks promotion until resolved.

**When to quarantine.** Only a test that is flaky, not broken: the *same
commit* both passed and failed it. A test that fails every time is a defect to
fix or revert, never a quarantine entry. Diagnose first; quarantine is for the
window between a diagnosed flake and its fix, not for a red lane nobody has
read. Reproduce in the failing shard's file order first, then the file alone:
an order-only failure is shared-state leakage from an earlier file, not a
property of the failing test. `npm run test:prepush:repeat` supplies the
twenty-attempt pass-rate receipt for an isolation A/B, and on a shared host the
[shared-host flake triage](../strategy/multi-agent-delivery-protocol.md#4-shared-host-flake-triage-before-diagnosing-anything)
ladder comes before any diagnosis of the test itself.

**What it does.** Explicit diagnostic runs can pass `--exclude-quarantined`,
which drops the listed files from that corpus selection. Hosted qualification's
`full:regression` never passes that flag, so quarantined files still run every
night and Nightly stays exposed to the flake. A quarantined file keeps its
resource group; quarantine is an overlay on the partition, not a group of its
own.

**How to add an entry.** Open (or reuse) an issue in this repository labelled
`flaky` that records the diagnosis, then append to the list:

```js
export const QUARANTINED_VITEST_FILES = Object.freeze([
  {
    file: 'scripts/__tests__/example.test.ts',
    issue: 'https://github.com/kontourai/station/issues/<number>',
    expires: 'YYYY-MM-DD', // at most 14 days from today
    evidence:
      'commit <40-hex sha> passed in actions/runs/<id> and failed in actions/runs/<id>',
  },
]);
```

`verification:policy:gate` (part of `ci:fast`, so every pull request) checks each entry
offline, without calling GitHub: the file is a tracked Vitest test file; `issue`
is the full URL of a station issue (that it is open and labelled `flaky` is a
reviewer's check); `expires` is a real date no more than 14 days after the day
the gate runs; `evidence` names the commit SHA and two distinct run ids that
disagreed on it; and the list holds at most 5 entries.

**Expiry makes the gate red.** From the `expires` date onward the entry fails
`verification:policy:gate`, and with it every pull request. Remove the entry
when the fix lands, or renew it in a reviewed change with fresh same-commit
evidence. Renewal is a deliberate decision, never an automatic extension.

### Known qualification failures

Main qualification classifies a red run from **failure manifests** the test
runners write, never from job logs. In hosted qualification
(`STATION_QUALIFICATION_MANIFEST_DIR` set) the Vitest corpus runner, the
full-regression phase driver and the e2e suite runner each write a
manifest ([schema and rule](../../scripts/lib/qualification-failure-manifest.mjs))
listing every failed test identity, every failure the runner itself saw,
and whether the job's exit is fully explained by those tests. Failed jobs
upload it as `qualification-manifest-*`.

Only the job's top-level runner writes `job-manifest.json`. The phase
driver and the e2e suite runner read the manifest location once and remove
it from their own environment before spawning anything. The driver gives
each corpus phase a fresh directory of its own through
`STATION_QUALIFICATION_GROUP_MANIFEST_DIR`, and the corpus runner removes
that variable before it starts Vitest. The failure-identity reporter gets
its report path as a Vitest option (`--outputFile.stationFailures`), not
through the environment, and `vitest.setup.ts` deletes both variables in
every test worker, which also covers a direct Vitest run with them
exported. So the location is never handed to a test process, and a test
cannot write there by accident through an inherited variable (the case that
once cost a job its manifest).

That is a guard against honest mistakes, not a secret. The directory is
predictable from `RUNNER_TEMP`, and an ancestor process's starting
environment can be read, so a test that sets out to forge an entry can find
it. Such a test is out of scope: it could just as easily make itself pass.
The collector is what rejects a stray or mismatched entry. A phase accepts
only the groups its command runs, each once, each exactly the group schema
and naming itself. Anything else in its directory (an unreadable or
malformed file, another group, a missing group, any other file) becomes a
phase error, which leaves the phase unexplained. Each runner writes its
entry, and each top-level runner its job manifest, by renaming a new file
over the target, so a file left at that path, even a read-only one, is
replaced. The one forgery that still survives needs the test to make the
directory itself unwritable before the runner writes: the runner then
cannot replace the file, and a well-formed forged entry is accepted. A
manifest that cannot be built is still written, marked unexplained, with
each phase's exit status where it is known.

[`config/qualification-known-failures.json`](../../config/qualification-known-failures.json)
lists standing failures that already have an owner issue. The rules, plainly:

- **Nothing is skipped.** Every listed test still runs and still fails its
  run; the run stays red and release qualification stays blocked.
- **Exact test identities only.** An entry is one `file`, its full
  `titlePath`, an optional Playwright `project`, and the `issue`. Matching
  is exact: no file, pattern, phase or job entries, no suffix stripping, no
  case folding. The list holds at most 20 entries.
- **An entry counts only while its issue is open.** A closed, unreadable
  or pull-request number does not count, so a fixed test that regresses
  alerts again.
- **Anything not explicitly explained alerts.** A failed job needs a valid
  manifest for that exact run, attempt and source that the runner marked
  explained and that re-derives as explained: only named tests failed, the
  runner's own failure counts reconcile, no file failed to load, no
  unhandled or out-of-test error, no process left alive, no output limit,
  deadline or cancellation, no unreadable report. A failed build or static
  phase, a setup-step failure, a cancelled or timed-out job, a missing or
  foreign manifest, and an unreadable list or issue all alert.

Also unexplained: any file that failed other than through a named test (a
load error or a failing or timed-out hook), the same test identity reported
twice, and a failed job whose failed steps are anything but its one test
phase step (a later setup, install or upload step that also failed).
Flaky tests that pass on a retry are not failures, which matches the
runners' own verdict.

Two limits are inherent to identity matching. When two tests share a file
and full title path and one fails, the list cannot tell which. And a listed
test that starts failing for a new reason (its own `afterEach`, or under
Playwright a new `beforeAll` in its describe, which is reported as that
test failing) looks exactly like its known failure.

With the manifest gate on, Vitest's JSON reporter prints one extra line per
group, `JSON report written to <path>`; nothing that reads runner output
matches it. With the gate unset, the runners' arguments, output and exit
status are unchanged.

[`scripts/qualification-failure-signal.mjs`](../../scripts/qualification-failure-signal.mjs)
applies these rules for the repair tracker and the health watchdog.
It runs in **report mode** unless the repository variable
`STATION_QUALIFICATION_SIGNAL` is exactly `enforce` (no surrounding space,
lower case): the classification is
written into both trackers and the step summary, and no tracker decision
changes. No historical run has a manifest, so enforcement waits until the
classification has been compared with a human reading of real runs.

### Opt-in load reliability evidence

`npm run test:load-reliability` is deliberately dry by default. It prints the
resolved resource plan and starts no workers, authoritative suite attempts, or
receipt. It is safe to use as a preview. The only command that starts the
bounded, Node-owned CPU-pressure workers is:

```bash
npm run test:load-reliability -- --run --target-load=50 --workers=64
```

Run that command only in an exclusive local-host window: it can materially
reduce responsiveness and affect other processes or local verification. It
waits for observed one-minute load strictly greater than `target-load`, then
runs exactly three sequential `npm run verify:local` attempts. This is an
opt-in local evidence lane; it is not part of `npm test`, generic pre-push,
`verify:static`, CI, or hosted-CI authority.

The default overall deadline is 90 minutes. Sustained CPU pressure can make a
single full local verification materially slower than its unloaded baseline,
so the deadline covers all three sequential attempts plus cleanup without
turning an otherwise healthy loaded run into a guaranteed timeout.

The tunable limits are hard bounds, not suggestions: `--target-load=50..100`,
`--workers=1..128`, `--warmup-ms=1000..300000`,
`--sample-interval-ms=1000..60000`, and
`--deadline-ms=300000..7200000`; warm-up must be shorter than the overall
deadline. `--output=<path>` accepts only an untracked `.json` receipt strictly
beneath `.kontourai/test-reliability/`; traversal, symlink, directory, tracked,
and other repository targets are rejected before workers start. Do not raise
those bounds ad hoc to obtain a passing result.

The runner checkpoints a mode-0600, atomic receipt at
`.kontourai/test-reliability/load-reliability-latest.json` (or the bounded
`--output` path) throughout the run. Read its `requested` plan, observed
`load.samples` and summary, per-attempt status/duration/load samples,
aggregate `summary.passRate`, `provenance` before/after stability,
`interruption`, `error`, and `cleanup` worker outcomes together. Its final
publication keeps the receipt directory private (mode 0700 on POSIX), holds a
stable no-follow directory handle through the atomic rename, and revalidates
parent identity immediately before commit. Node has no portable directory-FD
relative rename API; the remaining trust boundary is the current OS account
(and Windows ACLs), which must control the repository and receipt parent.
classification is `passed`, `suite_failed`, `infrastructure_error`,
`provenance_drift`, `stress_not_achieved`, `interrupted`, or `cleanup_failed`;
the last preserves the earlier `primaryFailure` when cleanup also fails.
`SIGINT`, `SIGTERM`, failures, and deadlines still enter cleanup, and a partial
receipt is evidence rather than a result to discard.

On macOS, the one-minute `os.loadavg()` value is system-wide, not a measurement
of Station workers alone. It does not establish memory, disk, network, service,
or other contention behavior. A receipt is partial local evidence: retain its
provenance and use repeated, stable measurements to inform a later
evidence-driven gate-tightening decision. It does not automatically tighten a
gate or establish hosted-CI equivalence.

`test:e2e:product`, `test:e2e:smoke-live`, and
`test:e2e:starter-clean-install` allocate non-default ports, start a temporary
`./station` instance, set `PW_BASE_URL`/`STATION_PORT`, run Playwright with
repo-local browsers, and stop the instance in cleanup. The Starter clean-install
suite keeps its fresh home in the runner, disables product and OTLP telemetry
even when the invoking shell configured endpoints, does not seed an
established-user profile, and pins its resource observation healthy so
unrelated host load cannot replace the intended product journey with an honest
deferral. Resource-posture fault tests separately own degraded and critical
admission proof. The first-run, Starter clean-install and screenshot suites also
ignore coding engines installed on the host, so a fresh Station looks the same
on every machine. Use these scripts for verification claims instead of ad hoc
default-port runs.
For focused verification, pass one or more exact `--spec=tests/...spec.ts`
arguments and an optional `--grep=pattern` after `--`. The runner rejects specs
outside the selected manifest bucket, keeps manifest order, uses the same
temporary-instance startup and cleanup, and pins every child command to the
Node executable that validated the parent runner.
`./station start` always rebuilds before it is ready, and the runner bounds it
at two minutes. On a loaded host, set `STATION_E2E_STARTUP_DEADLINE_MS` to a
positive integer of milliseconds to allow a longer build; a malformed value
fails the run before Station starts. It is a liveness bound, not a
performance budget.

The [E2E coverage matrix](e2e-coverage-matrix.md) maps the primary app
surfaces to the specs that cover them, and the
[PR browser smoke contract](../testing/browser-smoke.md) explains which specs
`npm run test:e2e:pr-smoke` runs for source pull requests and merge-queue
candidates.

Playwright spec ownership is tracked in `tests/e2e-manifest.mjs`. Add every new
`tests/**/*.spec.ts` file to exactly one bucket when it is introduced. The
`npm run verify:static` lane validates manifest ownership without starting
Station. `npm run verify` and CI's Full Playwright Coverage job run
`npm run verify:e2e:full`; use that evidence for any no-shortcuts full-coverage
claim.

The full floor parallelizes at the bucket boundary, not inside Playwright.
Product, extended, Android, and Starter clean-install are startup-heavy resource
groups; first-run is lighter but still boots Station; smoke-live and screenshot
are light. The default weighted capacity allows a startup-heavy bucket to
overlap one light bucket while keeping startup-heavy Station builds apart. Every
bucket still uses one Playwright worker and its own
ports, temporary home, instance build roots, and `test-results/<instance>`
directory. `STATION_E2E_CAPACITY` is bounded and is for measured,
deliberately-provisioned hosts—not an edit-loop speed knob.

The first-run Chromium journey records `first-run-surface-timing` samples
in the suite log. The sample distinguishes the visible surface wait from
same-origin JavaScript resource timing. A negative resource start offset
means the browser started that resource before the timed interaction. A
zero transfer size does not establish a network fetch. A missing resource
entry is recorded separately from a slow surface.

Each receipt records the checkout revision and whether tracked files differ.
Only an observed timing entry contributes to a resource conclusion. An
unavailable observation names the stage and failure class. Keep the existing
20-second allowances until a slow-host sample establishes the tail.

A clean run at `cbfd9227ce19297fb1ba090e2463c579ff5e154d` with one-minute host
load 7.1–7.9 observed both setup launchers at 168–169 ms, the unconfigured
composer at 4 ms, the Connections Models action at 338 ms, the Station Agent
row at 1.08 s, and Chat actions at 812 ms. Inbox opened in 40–51 ms. The
browser returned resource durations of 5.0 ms for the Connections frame,
4.2 ms for the provider view, and 3.6 ms for the Chat actions sheet. Each
had a zero transfer size. The Agent picker row's recorded script request
preceded the timed picker interaction, and the Inbox recorded no new
same-origin script entries during those opens.

`tests/mobile-chat-composer.spec.ts` owns the mobile task-switcher journey:
at 320px and 390px it covers the header trigger, visual-viewport sheet
containment, dismissal/focus return, chat restore, and delegated Sessions
navigation without a connection or credential setup step.

### Model evals

A change to what a model sees (Station Control tool descriptions and
schemas, refusal copy, injected instructions) cannot be proven by a unit test.
[`scripts/evals/`](../../scripts/evals/README.md) runs a paid model against
the real text and grades its tool calls, for example
`npx tsx scripts/evals/station-control-tool-use/run.ts --out <dir>`. It needs
`ANTHROPIC_API_KEY` and is never run by CI or hooks; CI runs only the graders'
tests. Compare a change with a baseline run of `main` on the same model.

### Share one answer with an unpaired reader

```bash
npm run test:e2e:extended -- --spec=tests/answer-share-live.spec.ts
```

The [answer-sharing journey](../../tests/answer-share-live.spec.ts) starts
an isolated Station and a local model fixture. It sends a prompt from Home,
shares the reply from Chat and opens the link in a separate Chromium context.
It checks that copying again leaves one link in Settings. The reader gets
plain text and limited provenance without the prompt or agent instructions.
The reader cannot list or revoke shares. The operator revokes the link in
Settings and the reader reopens it in the original tab. A separate API link
to the same turn opens in that tab and expires while Settings remains open.
Check both the Expired row and the refused read without changing the clock.

This covers new reads on one host. Revocation cannot recall an answer already
delivered. The [service tests](../../src-server/services/share/__tests__/answer-share-service.test.ts)
cover tool payloads and restricted references that the local reply lacks.

### Task-first Home and root readiness

The `/` route is a deliberate Home surface. Its focused unit lane is:

```bash
npm run test:focused -- src-ui/src/__tests__/resolve-home-surface.test.ts src-ui/src/__tests__/AppHomeRoute.test.tsx src-ui/src/__tests__/HomeView.test.tsx src-ui/src/__tests__/ProjectSidebarNav.test.tsx src-ui/src/__tests__/app-routing.test.ts
```

`tests/root-route-restore.spec.ts` owns slow project/layout loading, failure,
retry, and stale persisted-project behavior without an automatic redirect.
`tests/task-first-home.spec.ts` owns the deterministic returning-task and empty
action hierarchy, concrete agent/model identity, Advanced disclosure, and the
Pixel 7 (`412x915`) off-canvas/overflow/touch-target journey.
The same spec owns cold Help chunk failure, visible Retry, recovered prompts
and Project-scoped launch at 1280 and 390 pixels in both themes. Those outage
cases block service workers so request interception reaches the chunk; they
do not qualify service-worker offline recovery. Their screenshots are capture
artifacts, not visual-baseline comparisons. Keep mocked
fixtures shaped like the real project and orchestration read models; do not
invent a resumable URL for an orchestration row that Station can only open via
Sessions.

`tests/home-placeholder.spec.ts` owns what the start of Home holds in place: the
start box at 1440, 390 and 320 pixels, the sidebar rows, the search pill and a
sidebar that snaps. It also holds back a first file and expects one sentence and
an opening without a press. The Search cases keep a draft in the box while
files are unavailable. They check that a different Station entry offers
**Reload Station**, that Cancel preserves the draft and that Search opens
after a confirmed reload. A pull request runs the spec when one of its
`whenChanged` inputs changes.

`tests/home-font-swap.spec.ts` owns delayed-font Home geometry and draft focus
at 360, 390 and 1440 pixels in both themes, using the same canonical fixture in
`tests/helpers/task-first-home.ts`. A seventh case holds the kit's Hanken
Grotesk and IBM Plex Mono on the Project page at 1440 pixels and checks that
text drawn in them keeps its height and its summed width (within 2.5%) when the
faces replace their fallbacks. It is extended coverage because the seven
cases require actual local Arial. A host without that font skips them; those
skips establish no font qualification. Windows qualification requires all seven
cases to execute without skips. Closed-sheet Home geometry, draft/focus,
mobile touch targets and model-picker opening/closing are checked before and
after the real DM Sans font loads; this does not establish model persistence,
physical-phone behavior, field CLS or input-to-paint latency.

### Lane-scoping greps must cover routes AND labels

When a change is judged safe to verify with a narrower Playwright bucket
(e.g. "product bucket only, no smoke-live/extended/screenshot spec
references any changed string"), the grep that backs that decision must
search for both kinds of drift a rename can introduce:

- **Label/copy strings** — the visible text a spec asserts with
  `getByText`/`getByLabel`/`getByRole(..., { name })`.
- **Route paths** — the strings a spec asserts with `toHaveURL`, matched
  against what `getPathForView`/`resolveViewFromPath`
  (`src-ui/src/app-shell/routing.ts`) actually produce, not just the path
  literals visible in the diff.

A grep over changed string literals alone misses a route rename: the old
inbound path can still resolve (kept as an alias in
`resolveViewFromPath`) while the app's own outbound navigation now emits the
new canonical path, so a spec elsewhere asserting the old outbound URL goes
stale silently. This is exactly what happened between #190 and #205: #190's
noun-unification pass renamed `/connections/agents` →
`/connections/agent-apps` and `/connections/providers` → `/connections/models`
plus a "cloud providers" → "cloud services" copy change, and judged the
product bucket clear because no product-bucket spec referenced the changed
strings — but `tests/onboarding-setup-banner.spec.ts` (extended bucket) and
`tests/settings.spec.ts` (extended bucket) both pinned the old routes/copy
and went stale until #205 closed the gap. Before narrowing an e2e
verification lane, grep every bucket for both the changed strings and the
changed route outputs, not just the bucket you are actively touching.

## Durable Verification Lanes

For roadmap work that changes product behavior, prefer adding or extending a named verification lane rather than relying on ad hoc manual checks.

Recommended lane types:

1. **Hermetic startup smoke**
   - prefer `./station start --temp-home` (or a temporary `STATION_HOME` when you need an explicit path)
   - scrub env vars in the child process instead of changing the developer's shell
   - prove first-run behavior without depending on the current machine state

2. **Adapter registration integration**
   - prove runtime/provider adapters register through the shared registry path
   - prefer temp fixtures or temp plugins

3. **Onboarding e2e**
   - prove the first-run Home (what Station found, or the engine choice when it found none), doctor guidance, and reaching a chat-capable path

4. **Cross-engine smoke**
   - Station-engine Agent path
   - external-engine Agent path
   - ACP connection path

5. **Platform-control smoke**
   - exercise at least one real `station-control` action end to end

6. **CLI parity integration**
   - prove route-backed product surfaces remain reachable through `station`
   - prefer HTTP-backed vitest command tests for breadth, then add targeted browser or live-app checks only where the CLI contract depends on full runtime behavior

The goal is persistent regression protection. If a test only proves something once and cannot be rerun meaningfully later, it is not enough on its own.

For CLI parity work, prefer:

- one shared HTTP command-contract suite covering multiple CLI families when the requests are mechanically similar
- dedicated route tests when a route family has unusual response shape or lifecycle behavior
- command reference updates in `docs/reference/cli.md` in the same change as the implementation

## Connected Agents Verification

Use these terms consistently when adding connected-agents coverage:

- `Contract test`: provider-native event/request mapping into canonical runtime events
- `Integration test`: Hono route or orchestration service boundary with real collaborators
- `E2E test`: browser-driven journey; state explicitly whether its backend/stream is intercepted or real
- `Smoke test`: real running app via `./station`

Focused automation:

The connected-agent macro runs the same provider/service/route coverage
through the existing focused runner, with one worker, no file parallelism,
and a 10-second limit per test. The high-cardinality EventStore projection runs
to completion in its own Vitest invocation before the other six files start.
Both phases report in-flight diagnostics. An ordinary test failure in either
phase makes the command exit nonzero after both phases run. EventStore is
process-exclusive in the resource manifest, so use the focused runner to retain
that constraint. The macro accepts no CLI overrides.

```bash
npm run test:connected-agents
PW_BASE_URL=http://localhost:5274 PLAYWRIGHT_BROWSERS_PATH=0 \
  npx playwright test \
  tests/orchestration-provider-picker.spec.ts \
  tests/orchestration-chat-flow.spec.ts \
  tests/orchestration-recovery.spec.ts
```

**Historical dependency-install diagnosis:** if `npm run test:connected-agents` fails with
`orchestration-service.test.ts` Flow-gated-session tests expecting a
rejection (`/Flow gate verdict: .../`) but the session completes instead,
compare the installed dependency with the current pin as one diagnostic,
without assuming that the same symptom has the same cause today. `@kontourai/flow`'s gate-expectation schema changed at the
1.3.0 migration (expectations are now `kind: 'trust.bundle'`); an older installed copy silently
rejects the migrated `kind: 'trust.bundle'` definitions as invalid, so the
session never binds to a Flow run and the completion gate fail-opens
exactly like a non-Flow workspace. Fix: `npm run dependencies:ci` (matches every CI workflow),
then rebuild local workspace packages
(`npm run build:sdk && npm run build:connect`) before re-running the suite.
Verify with `node -e "console.log(require('./node_modules/@kontourai/flow/package.json').version)"`
against the version pinned in `package.json`.

Live local gate:

```bash
./station start --instance=connected-agents-smoke --temp-home --clean --force --port=3242 --ui-port=5274
PW_BASE_URL=http://localhost:5274 PLAYWRIGHT_BROWSERS_PATH=0 \
  npx playwright test \
  tests/orchestration-provider-picker.spec.ts \
  tests/orchestration-chat-flow.spec.ts \
  tests/orchestration-recovery.spec.ts
./station stop --instance=connected-agents-smoke
```

Use `--temp-home` for routine local gates. Shared-build actions (`--clean`, `fresh`, `--build`, and self-update) will refuse while sibling instances from the same checkout are still live.

## Shared Test Utilities

`src-server/__test-utils__/` contains several shared fixtures and helpers,
including temporary-directory tracking, request/caller fixtures, runtime
barriers, synthetic producers and the two readers below. Use the existing
owner when it models your boundary; keep unmodeled collaborator calls visible
rather than returning a generic successful empty result.

### Typed JSON bodies (`src-server/__test-utils__/read-json.ts`)

Under strict fetch types `res.json()` returns `Promise<unknown>`, so `body.foo`
does not type-check. Route tests had accumulated 37 copy-pasted local `json()`
helpers before this was shared. Runtime behaviour is exactly `res.json()`; the
helper only supplies the caller's type.

```ts
import { readJson } from '../../../__test-utils__/read-json.js';

const res = await app.request('/api/runs');
const body = await readJson<{ runs: RunSummary[] }>(res);
expect(body.runs).toHaveLength(1);
```

### SSE streams (`src-server/__test-utils__/sse-helpers.ts`)

Collects events from a Hono `streamSSE` response until its count bound,
stream end or timeout. The current helper returns the collected prefix on
read error/timeout and returns an empty list when no body exists; it does not
itself throw to prove liveness or completeness. Assert the required marker,
count and payload so a partial/empty return cannot satisfy the claim.

```ts
import { collectSSE } from '../../../__test-utils__/sse-helpers.js';

const events = await collectSSE(res, { maxEvents: 5, timeoutMs: 2000 });
expect(events.map((e) => e.event)).toContain('run.updated');
```

## Patterns

### Service Test

A service test should exercise its real interface with typed collaborators and
observable outcomes. Mock a telemetry boundary only when that boundary is not
the claim. Vitest hoists `vi.mock`; static imports can use those mocks. A dynamic
import is useful when module-evaluation timing is itself under test, not a
universal requirement for every service.

Use an existing service suite as a starting point, such as the
[Session lifecycle tests](../../src-server/services/orchestration/__tests__/session-lifecycle-module.test.ts).
Preserve its current authority and state fixtures. Do not cast an incomplete
object to `never` or `any` merely to make a mocked constructor compile. Prove
both an accepted transition and the relevant refusal/failure at the boundary
that actually owns them.

### No-PTY (Degraded Terminal) Configuration

The terminal surface must stay covered in the configuration where `node-pty`
never loaded (#1244) — a Linux install without a C++ toolchain. No test may
uninstall or rebuild the real module; the degraded path is reached through
injected seams, so it runs identically on a machine whose `node-pty` works:

- `NodePtyAdapter` takes a loader in its constructor. Pass
  `() => Promise.reject(new Error('Failed to load native module: …'))` to
  exercise `probeCapability()` and the `PtyUnavailableError` spawn rejection
  (`src-server/adapters/__tests__/node-pty-adapter.test.ts`).
- The terminal socket must answer an `open` on a host without a PTY backend
  with the distinct `pty-unavailable` error carrying the server's reason
  (`src-server/services/terminal/__tests__/terminal-gateway-admission.test.ts`).
- `/api/system/status` takes `probeTerminalCapability` in its deps; assert
  the `capabilities.terminal` record and its `reason`
  (`src-server/routes/system/__tests__/system.routes.test.ts`), and the
  doctor takes `probeTerminalPty`
  (`packages/cli/src/__tests__/lifecycle-doctor-terminal.test.ts`).

A change to any of these seams must keep the degraded assertions passing —
the silent-dead-terminal regression is exactly what they exist to catch.

### Route Integration Test

Exercise a real Hono router with `app.request()`. For an authorization or
middleware claim, use the production composition or the audited route-test
helper; a standalone route with hand-set authority cannot establish the outer
authentication boundary. `readJson<T>()` supplies a compile-time type only—it
does not validate the response. Assert HTTP status, required body fields and
absence of forbidden effects.

Use [route-test-app](../../src-server/__test-utils__/route-test-app.ts) where its
seam matches the owner. Give mocks exact input/output contracts and reject
unexpected requests. Do not use a success-shaped empty list as the fallback
for an API the fixture forgot to implement.

### Hook Test (jsdom)

```ts
// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useMyHook } from '../useMyHook.js';

describe('useMyHook', () => {
  test('initial state', () => {
    const { result } = renderHook(() => useMyHook());
    expect(result.current.value).toBe(null);
  });
});
```

## New Feature Checklist

- [ ] The changed contract has a meaningful test at its lowest authoritative layer
- [ ] Route/transport and critical UI boundaries have separate tests where they prove a distinct claim
- [ ] User-facing behavior has a regression at the lowest authoritative layer
- [ ] A Playwright test exists only when the claim requires a real browser or packaged runtime
- [ ] Required coverage thresholds and changed-scope selection pass

## Regression Coverage Policy

Every substantive feature or bug fix must carry evidence for the behavior it
changes. More tests are not automatically better: put the claim at the lowest
layer that can fail for the right reason.

### Rules

1. **No unproved behavior change.** Services use unit tests, routes use `app.request()` integration tests, and UI components/hooks use focused component or hook tests. Add Playwright only for a real browser, packaged UI/runtime boundary, or end-to-end journey that lower layers cannot prove.

2. **Write tests first when possible.** For new services and routes, write the test file with expected behavior before implementing. For bug fixes, write a failing test that reproduces the bug, then fix it.

3. **Coverage is a floor, not a test-design metric.** Thresholds are set in `vitest.config.ts`. If `npm run test:coverage` fails, restore the missing behavioral coverage; do not add vacuous assertions merely to move a percentage.

4. **Use shared utilities.** Use `readJson()` from `__test-utils__/read-json.js` for typed response bodies and `collectSSE()` from `__test-utils__/sse-helpers.js` for SSE streams, rather than re-deriving either per file.

5. **Playwright for browser/runtime boundaries.** SSE and HTTP route contracts normally use server integration tests; component state uses Vitest/jsdom. Use Playwright when browser streaming behavior, focus/layout, navigation, or the live packaged boundary is itself the claim.

### Product contracts and test changes

Critical user actions are acceptance criteria, not incidental button counts or
component structure. Record their priority in the owning design document and
protect durable invariants through the product-law registry. Changes to those
invariants must state the product decision and replacement behavioral evidence
in the PR; changing an assertion solely to match an implementation is not that
justification.

The `fast-checks` check is an aggregator (#2709); the required `Source
verification policy` context reconciles it, and the ruleset lists required
contexts. `fast-checks-plan`
computes the affected-test selection once; `fast-checks-shard` runs it as one
to four deterministic round-robin slices, or up to sixteen for a plan above
1,600 files or with more than 140 process-heavy files (#5829, #6693, see
below). `FAST_CHECKS_FILES_PER_SHARD` in
`scripts/lib/fast-checks-shards.mjs` sets the threshold at 100 files:
1–100 use one job, 101–200 two, 201–300 three, and 301–1,600 four; above 1,600
files, or above 140 process-heavy files in a plan of more than 300, the
adaptive range of 5 to 16 slices applies. It was 40
until hosted runs showed medium plans over-split: a 145-file plan used four
runners for two to three minutes of tests each behind ~two minutes of setup. With
`STATION_FAST_CHECKS_SKIP_EMPTY_SHARDS=true`, an empty plan allocates no shard
runner. On full runs the aggregate independently validates that the exact-head
plan is empty and requires successful plan and statics jobs. It never
fabricates an execution receipt. Without that compatibility opt-in, empty plans retain the old shard path.
File counts determine the number of slices. Measured process-heavy durations
guide placement within those slices. The file-count threshold was first
justified by #3101's 2026-10-01 sample (1.4
minutes of setup for 0.2 minutes of tests per shard while the 20-job pool was
saturated) and raised from hosted runs of 2026-11-12/13, where shards of
70–100 files took 4.4–9 minutes, inside the merge-group statics job's
11.5–17. Plans of 301–1,600 files keep four shards unless their process-heavy
group needs more (below). Above 1,600 files each
shard takes at most 400 files, up to sixteen shards (#5829): a 2,758-file plan
on four shards (about 689 files each) overran the twenty-minute shard budget
five times with no failed test, while the 1,571-file plan on four shards
(about 393 each) peaked at 15.6 minutes. The 400-file target holds from 1,601
to 6,400 files; above that the sixteen-shard cap wins and slices grow past 400.
A plan above 300 files also gives each shard at most 35 process-heavy files
(#6693), up to the same cap. Round-robin already deals every resource group
evenly across shards, so only more shards lower that density. A 1,539-file and
a 1,545-file plan on four shards (about 386 files and 44 process-heavy files
each) overran the budget in a PR run and a merge group with no failed test.
The overrunning shard held the same process-heavy files both times, and that
group took 9 to 10 minutes there against 3 to 7 on the other shards. Of 923
hosted attempts on four or more shards between 2026-12-05 and 2026-12-19, all
six overruns had more than 40 process-heavy files a shard, and none of the 895
at 40 or fewer overran. That plan now takes six shards; on that sample the term
adds 92 legs to 4,153, where a 300-file large-plan target would add 584 and
still leave one overrunning plan at 49 process-heavy files a shard.

For a single Vitest project, hosted related discovery builds one reverse
index of Vite's static and dynamic imports and follows it from changed files
to their importing tests. Local discovery and multi-project configurations
use Vitest's native walk.

The planner places the slowest measured process-heavy files first in the
least loaded slices, keeping each slice's file count. The checked-in
[time estimates](../../scripts/lib/fast-checks-timings.json) affect only
the order in the plan. When no file has an estimate, the original order
stands. The receipt check still derives each slice from the uploaded plan.

On the Ubuntu shards, each process-heavy file logs a start when a worker
begins collection and an end with elapsed milliseconds when its tests finish.
After five minutes the runner names the file in a warning and lets it continue.
A start without an end locates unfinished work. Only the shard receipt records
the verdict. The existing twenty-minute budget still applies to the shard.

A run can execute up to four shards concurrently on `pull_request_target`
(`max-parallel: 4`) and up to ten on `merge_group`, `push`, and
`workflow_dispatch` (`max-parallel: 10`). All use the same adaptive plan of
up to sixteen slices. On [#6913](https://github.com/kontourai/station/actions/runs/53306483314/job/165090732589),
the former six-slice PR cap put 596 files, including 45 process-heavy files,
on a shard that exhausted its test budget. The same 3,578-file selection
now yields nine slices of at most 398 files and 30 process-heavy files.
Extra slices wait for a runner and each incurs its own setup cost.
An older base workflow that sets `STATION_FAST_CHECKS_MAX_SHARDS` still
imposes that ceiling. `fast-checks-shard.mjs slice` also
emits `requires-chromium=true|false` by checking whether any file in that
slice (or its relative test helpers) needs Playwright/Chromium; shard legs
with `requires-chromium=false` skip Chromium cache restore and installation.
With enough runners, sixteen slices take at least four waves on a PR and
two on a merge group. The
[shared slots](releasing.md) can delay PRs. Coordinate manual starts with
the CI owner. Run one full-width train at a time and queue nothing behind
it. When a merge queue run is imminent or active, defer pushes and PR arming
that would start another full PR run. While the train is in the merge queue,
use idle slots only for jobs that usually finish within about ten minutes,
need no Mac and do not run at full width. Keep at least five of the 20
GitHub runner slots free for the queue. If this extra work makes the queue
wait for a runner, stop filling slots and notify the coordinator.

Each shard still has a 75-minute job limit and a twenty-minute
test budget. Checkout, setup, waiting for runners and downstream aggregation
also count toward the merge queue's 120-minute response window. The matrix creates
only planned legs; omitted legs need no receipt and cannot keep the aggregate
pending. The workflow opts in with `STATION_FAST_CHECKS_ADAPTIVE_SHARDS=true`.
Without that handshake, a new planner retains four shards for the old base
workflow. Older candidates that emit no adaptive outputs also retain four shards.
Each allocated slice runs inside its twenty-minute completion budget and
writes a receipt (an empty slice passes explicitly with an `empty`
receipt). A failing test does not end the slice: the resource groups after it
still run, so one run names every failure. A killed or unstarted Vitest child
and the budget do end it. The receipt's `files` is the plan; `filesRun` counts
the files of groups with a complete result, and `groupsNotRun` and the summary
line name the others. (`npm run test:changed` on a developer's machine still
stops at the first failing group.) Meanwhile, `fast-checks-statics` runs
`ci:fast` with `STATION_CI_FAST_SCOPE=statics` and workspace performance smoke
in one job without Chromium. Separate `fast-checks-journeys` runs browser smoke
and enforces the entry CSS budget on the fresh browser startup build for
`merge_group`, `push: main`, `workflow_dispatch`, and PRs carrying
`full-checks`. The separate
[Cold Home first paint](development.md#cold-home-first-paint) job measures
pre-paint JavaScript on the exact merge-group pair. On heavy runs,
`fast-checks` requires the plan and `fast-checks-statics` to succeed, and
requires `fast-checks-journeys` to succeed whenever it runs (not skipped on
slim PR runs). A [deferred run](#heavy-checks-when-armed) skips plan, shards,
statics, and journeys completely (zero compute) and supplies no execution proof.
The `aggregate` command independently validates empty-plan omission or proves
that each allocated shard ran its exact slice. Each nonempty resource group also
compares Vitest’s reported file identities with its planned files; missing,
duplicate, unexpected, or outside-checkout identities cause a parser error even
when aggregate test counts pass. If a planned group runs zero tests, including
when every test is skipped or marked todo, the shard fails and records the
group and reason in its receipt. An unexpected skip, cancellation, missing
receipt, or receipt for another plan or head fails the check. A deferred
selection (the selector's exit 3) is reported and passes only when its executed
mapped tests pass; a real assertion or infrastructure failure is not converted
into deferral. The unresolved obligation remains for main/release full
qualification. This catches mapped caller failures before queue admission without
claiming that the PR completed global verification.
Local `npm run ci:fast` and fork-smoke still run the whole lane unsharded.

The `fast-checks` check, reconciled by the required `Source verification
policy` context, covers critical browser smoke before merge through
`fast-checks-journeys` on `merge_group`, `push: main`, `workflow_dispatch`, and
`full-checks` PR runs.
The required repository-governance evidence rejects moving that suite into an
optional/manual dependency or swallowing its result. Product-law observations
use named structured results: missing, skipped, or unavailable evidence is not
a pass, and changed areas are matched to their registered laws.

CI also emits a non-blocking contract-test review report for changed contract
policy, removed assertions/selectors, and added skips. It cannot infer semantic
weakening: moving a valid test can produce a signal. Review the diff and its
behavioral evidence rather than treating this advisory as a verdict. Promote
new review heuristics to blocking rules only after measured catch evidence.

### What counts as "tested"

| Change Type | Required Test |
|---|---|
| New service | Unit test covering public API |
| New route | Integration test via `app.request()` |
| New UI component/hook | Focused component/hook test; Playwright only for a browser-owned claim |
| Bug fix | Regression test that fails without the fix |
| Refactor | Existing tests still pass (no new tests needed) |

### Tests that must run on a specific host

A test that skips where its host is missing still passes, so a green run
can hide that it proved nothing. Where a test's claim needs a particular
host, pin its ids in `scripts/required-test-profiles.json` and check the run
with `scripts/check-required-tests-ran.mjs` (#4772):

```sh
npx vitest run --root . <test-file> --reporter=default --reporter=json \
  --outputFile.json=<report.json>
node scripts/check-required-tests-ran.mjs --profile-name <name> --report <report.json>
```

It reads the Vitest JSON report and matches each id exactly: the file
relative to the checkout plus the full describe and test title path. It
exits 0 only when every `mustPass` id is present once and passed, and every
`mayRuntimeSkip` id is present once and either passed or skipped after the
test started (`ctx.skip()` in its body or a `beforeEach` hook; the reporter
records a duration only for a test that started). Exit 1 names each id that
was absent, skipped, failed or duplicated. Exit 2, with one line, means an
input is unusable: the report or profile file is missing, unreadable, a
directory or another non-regular file such as a FIFO, empty or malformed, a
profile entry is invalid (a `mayRuntimeSkip` or `notRequired` entry needs a
nonempty `reason`), or the arguments are wrong, including a flag given more
than once. The check reads only the pinned ids, not the run's
overall result, so it complements the test step's own exit status and does
not replace it. `notRequired` entries only record a deliberate exclusion and
are not checked. Renaming a pinned test therefore
fails the check; `scripts/__tests__/check-required-tests-ran.test.ts` also
collects the real file, without running a test body, wherever the corpus
runs it, and fails unless the profile classifies exactly the tests the file
registers, so a new leg or a deleted profile entry fails too.

The `seatbelt-kernel` profile pins the kernel legs of
`src-server/security/confinement/__tests__/seatbelt.process.test.ts`:

- **Where they run:** a macOS host where `sandbox-exec` applies the production
  profile, meaning a developer Mac, or the
  [`Main: Seatbelt kernel legs`](../../.github/workflows/seatbelt-kernel.yml)
  workflow on a hosted macOS runner, which then runs the check. That workflow
  runs on pushes to `main` that touch the confinement code, the check, its
  profiles or the workflow, and on manual dispatch.
- **Where they do not:** every pull-request, merge-queue and corpus lane.
  Those run on Linux or Windows, where the whole suite skips and the skip
  passes. A regression in these legs therefore shows after merge, on the
  `main` push that introduced it, not on its pull request. Registration/profile
  alignment is checked separately before landing when either kernel test file
  changes; that audit collects test identities without running the bodies and
  is not kernel execution evidence.
- **Restricted network (#4769):** the nested `with a restricted network
  (#4769)` legs run real `sandbox-exec` children under the broker-only
  profile with an in-process egress broker and local listeners only; no
  leg reaches the internet.
- With direct networking, the sandbox must allow DNS service lookup and
  block access to the credential service and the data protection Keychain.
  This required test queries a random service name, so it works even when
  the runner has no saved login items.
- **Allowed to skip at runtime:** the app-launch and `security`-tool Keychain
  legs skip when the host cannot provide their positive control, and so do
  three restricted-network legs: the host's own non-loopback address (a host
  without one), IPv6 loopback (a host that cannot listen on `::1`) and the
  background `URLSession` upload (no Swift toolchain, or no delivery even
  unconfined). They must still be present and must not fail.
- **Not required:** the live Claude Code handshake, and the live Claude turn
  through the egress broker, run only where `claude` is on PATH, which a
  hosted runner does not have.

The `linux-bubblewrap-kernel` profile pins the kernel legs of
`src-server/security/confinement/__tests__/bubblewrap.process.test.ts`
(#4770):

- **Where they run:** a Linux host where `/usr/bin/bwrap` applies the
  production sandbox, which needs unprivileged user namespaces. That means a
  developer's Linux machine, a container started with
  `--security-opt seccomp=unconfined --security-opt apparmor=unconfined
  --security-opt systempaths=unconfined` (Docker's defaults refuse the
  namespaces and the new `/proc`), or the dispatch-only
  [`Tool: bubblewrap kernel legs`](../../.github/workflows/bubblewrap-kernel.yml)
  workflow. That workflow installs bubblewrap on a hosted Ubuntu runner,
  gives `/usr/bin/bwrap` an AppArmor profile allowing user namespaces when
  Ubuntu restricts them, and then runs the check. Run it in a container from
  a copy of the checkout with a Linux `node_modules` installed there, never
  the host's.
- **Where they do not:** macOS and Windows lanes skip the whole suite. A
  hosted Linux corpus lane runs the legs only if bubblewrap applies there;
  no corpus lane checks that they did not skip.
- **Allowed to skip at runtime:** the nested user namespace leg skips when
  `unshare --user` cannot create one even outside the sandbox, and the
  Docker socket leg skips when no Docker socket exists that the user can
  connect to outside it. To run the Docker leg in a container, serve a
  root-owned socket at `/run/docker.sock` for a `docker` group the test user
  belongs to. The DNS leg skips when the host cannot resolve a name outside
  the sandbox either. The suite's fixtures live under `/var/tmp`, outside the
  sandbox's private `/tmp`.
- **Required, unlike on macOS:** the live Claude Code handshake. It uses
  `claude` on PATH, or else the Agent SDK's own binary for the platform,
  which `npm run dependencies:ci` installs.

The local host trust evidence items S3, S4 and S7
([design](../design/local-host-trust.md#evidence-plan-for-the-implementing-slices),
#6019) each have a repeatable check. None uses the real home, a keychain or
a real credential; each fixture is a temporary directory.

- **S3, spawn-environment absence:**
  `npm run test:focused -- src-server/security/__tests__/spawn-environment-absence.process.test.ts`.
  It plants canaries under every reserved credential name and in a
  synthetic Station home ([fixture](../../src-server/__test-utils__/spawn-canaries.ts)),
  drives each covered spawn site so it starts a real child that records its
  environment and argv, and traces every other launch at runtime. Its first
  case is the positive control: an inheriting child carries the canaries and
  both checks report them. Covered: the child workload launcher with no
  environment, git, in-process PTY and command terminals, the vended bash
  tool, stdio MCP, the Claude and Codex engine spawns, a Project's Veritas
  CLI and the plugin draft build worker; `/api/coding/exec` has its own case
  in `coding-exec-grant.routes.test.ts`. Not covered here: Muse, ACP engines
  and sign-in, the OpenCode serve pool, supervisor-hosted terminals, the
  Strands loader, plugin workers, PowerShell and log or telemetry scans.
  The suite skips on Windows, where these sites are not verified.
- **S4, confined agents:**
  `npm run test:focused -- src-server/security/confinement/__tests__/host-trust-confinement.process.test.ts`.
  An in-process Station with the real pinned listener and enrollment routes
  serves a synthetic home; each case runs a real child under this host's
  production confinement and has an unconfined positive control. It runs
  under Seatbelt on a Mac whose `sandbox-exec` applies the profile, and
  under bubblewrap on Linux where the `bubblewrap.process.test.ts`
  prerequisites hold (run there in the same kind of container). It skips
  loudly elsewhere, and no CI profile pins its legs yet, so a skip there is
  not evidence. Codex's own sandbox, the keychain or Secret Service from
  inside, and the terminal, project library, plugin and browser deputies are
  not exercised by it.
- **S7, keychain custody on signed builds:** NOT_VERIFIED. It needs a
  signed and notarized macOS build, a signed Windows build (none exists) and
  a real GNOME or KDE session, and it reads and prompts on a real keychain,
  so it is a manual check on a disposable account, never a test run on a
  developer's own login. On macOS: `codesign --verify --deep --strict` and
  `spctl --assess --type execute` on the app; after enrollment,
  `security find-generic-password -s io.kontourai.station` from Terminal
  must prompt or be refused; install an update signed by the same identity
  and confirm the app still reads the item without a prompt. On Linux:
  `secret-tool search service io.kontourai.station` shows the item, and
  after `secret-tool lock --collection=login` the app reports
  `credential-store-unavailable`. Record each outcome with the build's
  version and signing identity.

### Connected Agents Checklist

- Adapter changes update the provider contract tests in `src-server/providers/__tests__/`
- Orchestration changes update service, event-store, and route coverage
- UI/state changes update the nearest component/hook regression and any existing browser journey whose claim changed
- Session recovery changes must prove both restore and fail-closed behavior
- Provider-specific prerequisite or option changes must be asserted end-to-end

### SSE Test Helper

For routes that use `streamSSE`, use the `collectSSE` helper:

```ts
import { collectSSE } from '../../__test-utils__/sse-helpers.js';

const res = await app.request('/events');
const events = await collectSSE(res, { maxEvents: 3, timeoutMs: 500 });
expect(events[0].parsed.type).toBe('connected');
```

## CLI / agent live lane (`npm run verify:cli-e2e`)

The UI is e2e-tested against a live server (Playwright), but the **CLI** and the
**managed-agent execution path** (tool install → load → forward-to-model → CLI
chat) had no live coverage — and that's exactly where a run of "green in unit
tests, broken against the real runtime" bugs hid (the builtin-tool schema enum,
the VoltAgent base-tool forwarding gate, the Strands boot crash and render
shape). `scripts/cli-agent-e2e.mjs` closes that gap:

- Boots a **real** server in an isolated temp home via `STATION_HOME` (the
  data-dir env var) — a wrong/missing value silently falls back to `~/.station`.
- Drives the flow against a local **Ollama** model (creds-free).
- Asserts **deterministically**: the builtin tool installs + loads into the
  agent, is **forwarded to the model** in the chat request (inspected directly,
  not dependent on whether a small model chooses to call it), and `station chat`
  connects/streams/exits 0.
- Currently reports **SKIP with exit 0** when Ollama/model or `dist-server` is
  absent. That is no execution evidence; inspect the explicit PASS/SKIP output,
  not just the process status. When prerequisites are present this is a real
  provider/runtime exercise, not a read-only inspection.

Use it only for an explicitly selected live-provider check with a built server
and `ollama serve` plus a tool-capable model. Do not start it merely to verify
this documentation or to replace a missing hermetic regression. It is intentionally a
local lane, not part of the quota-limited CI gate.

### Provider-boundary note

AWS SDK and other provider wrappers use route/service integration tests with an
injected or mocked provider boundary for deterministic contracts. Keep real
provider execution in an explicit opt-in live lane; a browser interception is
not evidence that the server-side SDK integration works.

### Review repeated Gallery evidence once

Gallery's comparator reports exact rendering differences, not product intent.
Keep capture failures, pixel/dimension changes, demonstrated product defects,
and screens without baseline coverage separate. Equal pixel counts establish
no image identity or common cause. Read the live main rules before landing:
when Gallery is absent from required contexts, its red result alone must not
hold an otherwise eligible PR. A demonstrated product defect still needs an
explicit owner disposition. PR-head checks, synthesized merge-candidate checks,
and exact-SHA promotion receipts establish different things.

For asset-load failures, inspect `gallery/diagnostics/asset-network-v3.json` (`asset-network-v3.shard-<n>.json` in a nightly artifact) and a failed screen's `appError` in `capture.json`. Each screen has its own scoped request summary; summaries are independent of the capped, sampled detail, which remains nonexhaustive. A sampled failed request carries `requestedAt`, `failedAt` (wall clock), `resourceType` and `document` (`current` or `previous`). Inspect summary, dictionary, pending, metadata-error and incomplete fields separately. Emitted-file hashes establish file identity; recognized literal references are a projection, not a complete import graph. `capture.json` reports retention and the post-write identity/budget check (2 MiB JSON, 4 MiB diagnostic folder); `RETAINED` does not mean complete diagnostics or a successful capture. These checks require a single writer and stable directory. Compare the bounded start/end checkout receipts with the hosted checkout record; `workflowEventSha` identifies the workflow event. Disk-cache use and UI-process lifecycle remain unknown. Preserve the original capture failure and avoid inferring its cause from a later passing run.

Use `scripts/gallery-review-evidence.mjs` to link repeated visual review without
reusing a verdict or skipping capture. Run it in the exact candidate checkout
against the downloaded artifact and that checkout's baseline:

```sh
node scripts/gallery-review-evidence.mjs --gallery=/path/to/artifact --context=/path/to/context.json --out=/path/to/review.json
# For a later run, add --previous=/path/to/previous-reviewed-report.json
```

The context JSON must supply `sourceSha` (full candidate SHA), `runUrl`,
`renderer` (verified pinned container/browser/font environment identity), and
`captureContract` (SHA-256 fingerprint of the executed capture/comparison
contract). Establish that fingerprint from the exact executed screenshot spec,
fixture helpers, comparator/report generator, workflow and lockfile bytes. If
those inputs or renderer provenance cannot be established, do not link reviews.
Renderer and contract provenance are caller-supplied verified inputs; the tool
does not establish them from a label. This is a visual-review fingerprint,
never a complete build-cache key.

After inspecting the actual images, retain the report with a `review` object
containing `owner`, `disposition`, and `evidenceUrl`. A later report links it only
when all image bytes, decoded pixels, dimensions, controls/capture diagnostics,
baseline entries/reference bytes, renderer and contract match. The tool checks
claimed primary and auxiliary PNG hashes against actual files. It refuses
outside-gallery paths and never links incomplete or failed captures. Changing
any signature input requires renewed review. Each report retains its own source
and run identity and comparator exit status; a linked review does not turn red
green or establish source correctness, determinism, merge or promotion proof.

Keep retained packets in durable scratch storage with their original negative
results. Agents should coalesce an identical signature into the original owner
review instead of downloading or visually inspecting it again. New controls,
routes, dimensions, missing/new screens or capture failures reopen the review.
Do not rebaseline, mask, add thresholds, rerun unchanged code, or promote Gallery
to a required gate as a way to dispose of repeated notifications.

An observed hosted sample, run `38767328336` (2026-10-15), spent 317 seconds in
its Gallery job: capture 186s, dependency installation 53s, container setup 34s,
comparison 2s, artifact upload 2s. Classification took another 19s; runner queue
wait is separate. These are one run's step timings, not averages or a speedup
claim. Capture dominates that sample. First remove repeated triage; keep PR and
merge-group captures intact until reuse has complete input fingerprints and
reliable invalidation. Exact comparison itself was a small part of this cost.

Two additional hosted samples (`38730257388`, `38737332985`) took 314s and
310s overall, capture 193s and 209s, install 36s and 35s, comparison 3s each.
Across these three observed jobs, capture remained the largest step. The sample
does not establish a workload-wide average or authorize capture reuse.

## Memory-bounded lint checks

Run repository lint through `npm run lint:check` or `npm run lint:fix`. Both
entry points use the same per-user slot across worktrees and cap Biome at two
worker threads, including checks started by hooks and Veritas. A second call
waits for the first; a failed or killed owner cannot leave its slot permanently
held. The runner forwards the checker exit status and does not interpret a
missing result as success. Explicit `BIOME_THREADS=1` lowers the worker count.
Use the same `STATION_BIOME_SLOT_DIR` across callers whose temporary-directory
namespaces differ. Raw Biome commands bypass this scheduling contract.
