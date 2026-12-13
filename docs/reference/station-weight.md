# Idle weight and request overhead

`npm run perf:station-weight` measures how heavy one isolated Station is at
rest and how much Station adds to the Claude engine's first model request. It
compares the result with a recorded baseline. It exits non-zero when a budget
grows past its headroom, and also when a budget that should have been compared
was not: a gap is never a pass. Run it on a pull request that touches the
server, engine launch, or anything Station injects into a session.

The [runner](../../scripts/bench/station-weight.mjs) owns the lifecycle, the
[stub endpoint](../../scripts/bench/station-weight-stub.mjs) stands in for the
model, the [request analysis](../../scripts/bench/station-weight-request.mjs)
decomposes what reached it, and the
[budgets](../../scripts/bench/station-weight-budgets.mjs) compare against the
[baseline](../../scripts/bench/station-weight-baseline.json).

## Hosted evidence

[Station weight](../../.github/workflows/station-weight.yml) runs on selected
branch pushes in this repository that touch runtime, engine, workload,
supervisor, launcher, dependency or benchmark code. It also runs on `v*`
tags and when the Nightly source gate selects the event SHA for publication. Manual dispatch is available.
Nightly treats failures as advisory to keep delivery health separate.
Branch, tag and standalone manual runs fail on missing or over-budget evidence. Look for the latest measured commit on the
PR branch. Forks and subsequent unrelated pushes get no automatic run.

Open the Actions summary for startup, idle CPU, memory at rest and with five
sessions, Claude's share, and the extra text on three paired turns. The
[reporter](../../scripts/bench/station-weight-report.mjs) checks the four
first-request budgets, both instruction markers, complete samples and zero
bytes left after shutdown. It refuses a dirty or mismatched revision.
Hosted memory and CPU are diagnostic. Compare like workloads on like hosts
with the same fingerprint and memory basis. The local three-session baseline does not apply.

Only the numeric summary and measurement metadata are retained for 90 days.
Keep raw output private because it can contain prompts and local paths.
These are stubbed engine requests measured in bytes. A desktop benchmark
with live agents is needed for typing latency, token counts and an ADEMark score.

To reproduce from a clean checkout, use the Node version in `.nvmrc` with
`npx` alongside `node`. The isolated launcher drops other tool directories
from your shell's `PATH`. Choose an empty output directory.

```sh
out=".kontourai/weight/$(git rev-parse HEAD)"
npm run perf:station-weight -- --report-only --sessions=5 --multi-turn --out="$out"
node scripts/bench/station-weight-report.mjs "$out/result.json" "$out/summary.json" "$(git rev-parse HEAD)"
```

## What a run does

1. Requires a clean tree (`--allow-dirty` is diagnostic only and recorded).
2. Starts a loopback stub for the Anthropic Messages API, writes a fixture Git
   repository whose `CLAUDE.md` and `AGENTS.md` each carry a unique marker,
   and builds an allowlisted environment: scratch `HOME`, `TMPDIR`,
   `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, telemetry off, `ANTHROPIC_BASE_URL`
   pointing at the stub, and a `STATION_WEIGHT_RUN=<nonce>` tag (a random
   128-bit value, distinct from the run id). Nothing
   from the caller's agent session leaks in. The fixture commit runs git
   without any `GIT_*` variable, system config or global config, so a caller
   inside another checkout's hook cannot route it there.
3. Puts the Agent SDK's bundled Claude Code binary (pinned by the lockfile) on
   `PATH` as `claude`. Station reports the engine ready only when `claude` is on
   `PATH`, and this keeps Station and the control on one executable.
4. Runs `station build --instance=<name>`, then times
   `station start --instance=<name> --temp-home --force` on free ports clear
   of 3000 and 3141. `--ready-launches=<n>` takes the median of `n`
   launches, with a stop and an unmeasured build between them. `--clean` is not used: it
   rebuilds, so the timing would mostly measure the build. A start after a
   stop also rebuilds the UI (16–20 s against 5.5 s for the first start),
   hence the build before each relaunch. The build time is reported
   separately.
5. Samples the instance's process tree, sends `hi` to the Claude agent in the
   fixture repository, creates more idle sessions the same way, runs the
   optional [delegated run](#delegated-run-optional-report-only) when asked,
   runs the control request, then runs `station stop` and looks for
   survivors.

Every turn is answered by the stub (`ok`). No real model is called.

## Metrics

| Metric | How it is measured |
| --- | --- |
| `serverReadyMs` | Report only, never compared (see [Ready time](#ready-time)). Median over the launches of: launch of `station start` until the UI listener's `/api/system/readiness` answers `status: ready`. That is the route the launcher itself trusts. It confirms the server's boot identity and needs no credential. |
| `restMemoryBytes` | Summed memory of the instance's tree with no sessions, once two consecutive samples 5 s apart agree within 5% (after at least 30 s, at most 300 s). |
| `idleSessionsMemoryBytes` | The same, after three sessions each created by one stub-answered turn. Each Claude session keeps an engine process alive. |
| `idleCpuPercent` | CPU time the tree used over a 30 s window at rest, as a percentage of one core. The tree is sampled every 250 ms, and each process counts the CPU time it last showed, so a worker that exits inside the window still counts. See [Gaps](#gaps) for what sampling misses. |
| `idleWakeups` | macOS, report only. Libproc interrupt wakeups over the idle CPU window. The result also carries package-idle wakeups and the process counts at the endpoints. |
| `idleContextSwitches` | Linux only: voluntary plus involuntary context switches over the same window, from `/proc`. This is a proxy, not wakeups. |
| `leftoverAfterStopMemoryBytes` | Memory of every process still alive 5 s after `station stop` that belongs to the run: any process seen in the instance's tree during the run, and any process carrying the run's environment, however it detached. Only the kill-eligible ones are then killed; the rest are reported as left running (see [Ownership](#ownership-kill-eligible-and-report-only)). What it cannot find is written beside the value (`leftoverAfterStopMemoryBytes.gap`; see [Gaps](#gaps)). A read of the tree that failed while following it makes the value `NOT_MEASURED`. |
| `request.stationAddedTextBytes` | Text lines, blank lines included, in Station's first turn request that the control request lacks, sized from the text sent. |
| `request.stationAddedToolCount` | Tools Station's request carries beyond the control's, with schemas or named only (deferred). |
| `request.stationAddedToolDefinitionBytes` | JSON size of the added tool definitions, plus the byte growth of any tool both requests carry whose definition Station changed. Tools are compared by whole definition, not by name. |
| `request.sideCallCount` | Other Messages requests during the turn window, such as a title request. |
| `repoRules` | Whether the `CLAUDE.md` and `AGENTS.md` markers reached the first request: yes or no for each. Not a budget but a requirement: a marker that did not arrive, or a turn that was never measured, fails the gate, report-only runs included, and a baseline is not recorded from such a run. Station has Claude Code load `AGENTS.md` beside `CLAUDE.md` (see [Connections](../guides/connections.md#add-an-engine)), so the control request, which runs the engine without Station, lacks the `AGENTS.md` text, and `request.stationAddedTextBytes` counts it. |

**Process tree.** The tree is found three ways, and the union is measured:

- *Identity.* The supervisor and UI fingerprints from the instance record
  (pid plus birth token: pinned `lstart` on macOS, `/proc` start ticks plus
  boot id on Linux), plus every descendant by parent pid. A root whose pid
  now belongs to another process contributes nothing.
- *Identities seen.* The launcher writes the instance record right after it
  spawns the roots, before the instance is ready. The run reads the record
  every 250 ms while `station start` runs, and from the moment the record
  names the roots until after the stop grace it reads the tree by ancestry,
  nominally every 250 ms. Every pid plus birth token any read saw is counted
  as the run's from then on (`seenProcessCount`). This does not depend on
  the environment: a child that detaches, or overwrites its environment (a
  long `process.title` on macOS overwrites the area `ps` and the kernel
  read it from), is still found if it stayed in the tree for one read. The
  reads share the event loop with the run's synchronous reads (memory
  footprints, environment scans), so the real interval can be longer: the
  result records the reads, the longest interval observed between the
  starts of two of them (`follow.maxIntervalMs`), when each root was
  learned (`follow.roots[].learnedAt`, against the record's
  `follow.recordStartedAt`), and which roots the follower's own reads found
  (`follow.rootsFollowed`).
- *Environment.* Every process the instance starts inherits the run's
  `HOME`, `TMPDIR` and `STATION_WEIGHT_RUN` nonce, so a double-forked daemon
  or a child spawned during shutdown is found with no ancestry at all. Only
  whole environment entries count, never the arguments and never text
  inside another variable's value: exactly `STATION_WEIGHT_RUN=<nonce>`, or
  `HOME` or `TMPDIR` whose value lies inside the scratch root. Both sides of
  that path test are resolved first (links followed, `.` and `..`
  applied, a missing tail appended to its longest existing prefix), and
  containment is by whole path segment, so `HOME=<scratch>/../outside` and
  a link under the scratch root that points outside it do not count. On
  Linux the entries are the NUL-separated `/proc/<pid>/environ`, parsed as
  strictly as on macOS: at most 6 MiB (the most `execve` hands a process),
  and every entry, the last included, must end with a NUL. On macOS
  they are read with sysctl `KERN_PROCARGS2`, the kernel's NUL-separated
  copy of the process's arguments and environment, through a small
  `python3 -I` ctypes helper; `ps -E` joins the same entries with spaces, so
  `INNOCENT=before HOME=<scratch>/user` would look like a `HOME` entry. The
  helper reads each process's start time (microseconds) before and after
  the read and drops a process whose start changed or does not match its
  row. It parses the block strictly: its size must lie between 4 bytes and
  `kern.argmax`, `argc` must be 0 or more and no more than the block can
  hold, and the executable path, every argument and every environment entry
  must end with a NUL inside the returned size. A block that fails any of
  these, on either platform, is a read failure: the process is never
  tagged, and the run lists it
  (`environmentReadFailures` in the result, `ENVIRONMENT UNREADABLE` lines in
  the output). A process whose entries cannot be read is never tagged, and
  if the helper cannot run at all (no `python3`), the run fails rather than
  skipping the check. A process that names the nonce in its arguments is
  excluded, because the nonce is only ever passed through the environment.
  The process must also run as the same effective user and have started
  after the run did, with 2 s of slack for whole-second birth times. The
  control engine shares the environment but has its own
  `CLAUDE_CONFIG_DIR`, which excludes it from the measurement. A run
  records how each pre-stop process was found
  (`beforeStopOwnership`: by the nonce, only by a scratch path, only by
  ancestry).

On Linux each process is read from `/proc` alone: one `stat` read gives its
parent, CPU, birth and RSS, and `status` gives its uid and context switches.
`stat` is read again afterwards, and a process whose start ticks changed in
between is dropped, so a reused pid never pairs one process's birth with
another's parent. An environment read is likewise kept only if the pid still
has the row's start ticks after it. On macOS one `ps` call reads every field
of a process together.

A tree that is empty when sampled is `NOT_MEASURED`, never zero.

A process that leaves the tree before any read saw it there and whose
environment carries no run tag is not found (see [Gaps](#gaps)).

### Ownership: kill-eligible and report-only

Everything above counts toward the measurement. Signals are sent under
exactly three rules, and each is default-deny: a process or group is
signalled only when it is affirmatively shown to qualify.

- **A. A process carrying the run's nonce.** A process whose environment,
  read exactly as above, contains the entry `STATION_WEIGHT_RUN=<nonce>` is
  kill-eligible (SIGKILL after stop, and again when the run ends). The nonce
  is a random 128-bit value, so no process carries it by accident. Only a
  row marked `killEligible: true` is signalled; an omitted or other value
  means not eligible.
- **B. The launcher's own process group, on a timeout.** Each `station`
  command runs as the leader of a new process group (spawned detached, so
  in its own session, through
  [owned-process](../../scripts/lib/owned-process.mjs)). If the command
  outlives its timeout, the run sends SIGKILL to that group, untagged members
  included, but only while Node has not reaped the launcher. A session
  leader cannot change its group, and an unreaped pid cannot be reused, so
  until then the group id names the group this run created. Libuv can reap
  several children before Node receives their exit callbacks. The strict
  signal waits until the current batch of callbacks finishes and then
  checks the leader's status immediately before sending the signal. Once the
  launcher has been reaped, the group may have ended and its id been reused,
  and no POSIX call signals a group only if it is still a given one, so the
  group is not signalled: the command fails with that reason, and anything
  it left is found and reported by the leftover accounting. Other callers of
  owned-process keep its existing behavior, which signals the group id even
  after the leader is gone.
- **C. A child the run spawned, through its own handle.** The control
  engine processes the Agent SDK starts (see *Control request* below) are
  spawned by the run, which keeps each one's `ChildProcess`. They are
  signalled only through that handle's `kill`. The synchronous guard
  refuses once Node records `exitCode` or `signalCode` in the child's exit
  callback. This check assumes it is outside a sibling's exit callback
  from the same reaping batch, where the target's status may still be
  pending. Every path that ends them goes through that
  `kill`: the run's cleanup (SIGTERM, then SIGKILL after 5 s), the SDK's
  own close and escalation, its kill-all when the run's process exits, and
  the abort signal Node wires to `kill`. No environment is read for this:
  the handle, not a pid, is the identity.

Every other process the run counts is *report-only*: a recorded root
without the nonce, one found only by ancestry, only because a read saw it in
the tree, or only by a scratch `HOME` or `TMPDIR`. It counts toward
`leftoverAfterStopMemoryBytes`, so the budget still fails, and is never
signalled. The run lists what it left running with pid, birth and the first
1,000 characters of its command line (`leftRunning` in the result,
`LEFT RUNNING` lines in the output, and `reportOnly` beside the leftover
value). `beforeStopOwnership` records how each process alive before stop was
found, so a run shows whether all of them were kill-eligible under A.

Under A, a process is signalled only if its exact birth still holds when
read immediately before the signal: the microsecond start time
(`p_starttime`) on macOS, read by the same helper process that then calls
`kill`, and the `/proc` start ticks (1/`CLK_TCK` s) on Linux, read right
before `process.kill`. A pid that names another process when the recheck
runs is never signalled, even one born in the same second. The race that
remains: if the process exits after its birth is read and before `kill`
runs, and the kernel gives its pid to a new process in that interval, the
new process is signalled, whatever its birth. Nothing bounds the interval:
the two calls are consecutive and normally microseconds apart, but a
reader the scheduler pauses between them can wait arbitrarily long. POSIX
has no call that signals a pid only while it names one process.

The tests follow the same rules: children a test spawned are killed through
its own `ChildProcess` handles, which Node signals only until it has reaped
them, as under rule C; and the end-to-end test ends the daemon it leaks only
under rule A. Detached test daemons, which have no handle in the test, are
never signalled: each exits on its own when the test's lease file is
removed, when its owner (the test worker, passed in as pid plus birth) no
longer answers or has another birth, or at a deadline (60 s; 120 s for the
end-to-end daemon), so a killed test worker does not leak them.

**Attribution (report only).** Both memory metrics carry `byRole`: the
memory of each process role, largest first. The supervisor
(`station-supervisor.js`) and the server (`command-station.js`) are fixed
roles, and the UI listener, which runs a script from stdin, is named from the
instance record's fingerprint (pid plus birth). Any other process is named by
its first script argument, or by its executable (`claude`). `attribution.serverHeapAtRest` and
`attribution.serverHeapWithSessions` set the server's memory beside its V8
heap: `heapTotalBytes` and `heapUsedBytes` come from the server's own
`/api/system/resource-posture` (`process.memoryUsage()`, with no forced GC),
and `outsideHeapBytes` is the server's measured memory minus `heapTotalBytes`.
That remainder is native memory: malloc, worker isolates, code and stacks.
The output prints these as `REPORT` lines. Nothing in the attribution is
compared or recorded, and a read that fails is `not_measured` with its reason
without affecting the gate.

### Server memory at rest

On one 64 GB Mac (macOS 26), an idle server on a build without the source-map
leak had a footprint of 576–603 MB. Its V8 heap was 301 MB committed, but
only 146 MB was live after GC. 134 MB of the committed heap was young-generation space with 1 MB live:
V8 sizes the young generation from the host's memory and does not shrink it
at rest. The supervisor therefore forks each core with
`--max-semi-space-size=16`
([supervisor](../../packages/supervisor/src/supervisor.ts)), which bounds it
near 34 MB. The rest was native: 96–209 MB of `MALLOC_SMALL` (about 100 MB
live; the rest is freed memory the allocator keeps, and the amount varied
from run to run), and a worker isolate for room working state that started at
composition. That worker now starts on first use (see
[ProjectTaskRoom](../architecture/module-map.md#projecttaskroom)). The
Task and transcript search workers stay warm on purpose, so the first search
does not pay their startup. The desktop app launches its server sidecar
directly, not through the supervisor, and passes the same flag itself
([desktop build](../guides/desktop-build.md#startup-cost-and-linux-graphics)).

**Memory basis.** Memory is `phys_footprint` on macOS (from `footprint`,
compressed pages included) and RSS elsewhere. macOS compresses idle pages out
of RSS: on a busy host one process showed 4 MiB RSS and an 87 MiB footprint.
The basis is recorded with each value.

**Control request.** The control is the same executable driven directly
through the Agent SDK `query()`, with the same directory, environment and
model, and with no Station. Lines are compared as a multiset. Only one field
is normalized: the per-request suffix of the version stamp in the
`x-anthropic-billing-header` line (`cc_version=2.1.318.a25` against
`.da9` in recorded runs). Session and device ids travel in `metadata`, which
is not compared. Every other line and every tool definition is compared byte
for byte. If the two runs report different Claude Code versions, the diff is
not measured.

**Sizes.** Sizes are UTF-8 bytes and Unicode code points. No tokenizer is
applied, so the results contain no token counts or estimates.

### Paired multi-turn requests (optional, report-only)

`npm run perf:station-weight -- --multi-turn --report-only` adds a separate
three-turn conversation after the ordinary samples and first-turn comparison.
Without `--report-only`, the ordinary gate still compares its original metrics;
the added conversation is always diagnostic and never a budget. `--multi-turn`
cannot record a baseline. The default workload, metrics and baseline schema
are unchanged when the flag is absent.

The Station conversation uses `/api/orchestration/chat` with the same
conversation id for both follow-ups. The SDK control resumes its own session,
using the same bundled executable, fixture directory and model at ordinals
1, 2 and 3. Each prompt and canned reply carries a distinct run/ordinal marker.
There are no real provider API or plan calls, tool calls, discovery transitions, or
context edits in this workload. Required instructions and tools remain enabled.
The control must receive `CLAUDE.md`; Station must receive both `CLAUDE.md`
and `AGENTS.md` on every turn.

`requestConversation.turns` records each pair's cumulative request sizes,
history text, loaded and named deferred tools, request count, sidecalls and
other endpoint calls. `stationAdded` uses the same line-multiset and whole-tool
definition comparison as the first-turn metric. `text` and
`stationAdded.addedTextProgress` split cumulative lines into those repeated
from the preceding ordinal and those newly introduced; removed lines are
reported too. This is a multiset accounting of observed text, not a causal
classification. History deliberately repeated on follow-ups is not all new
overhead. Only the existing billing-header version suffix is normalized.
There are no token or cost estimates.

Every pair requires one unambiguous prompt-bearing request per caller window,
successful completion with that ordinal's exact reply, intact ordered prompt
and reply history, matching Claude versions/models, and fresh request and
accepted-turn identities. A missing/refused/replayed/ambiguous turn is
`not_measured` (`NOT_MEASURED` in the summary); later turns are explicitly
skipped, and the run fails even in report-only mode. The bounded workload has
three turns; dispatch and completion waits retain the existing 90 s and 120 s
bounds per Station turn, and each SDK query has a 120 s interruption deadline.

This diagnostic does not measure parking cost, memory or latency. In particular,
the released and warm follow-ups below have different history ordinals and
cannot establish a causal parking-cost difference. Codex/ACP parity and a
read-only discovery transition remain `NOT_VERIFIED`.

### Delegated run (optional, report-only)

`--delegated-run` adds one step after the idle-session sample. It writes a
`delegatedRun` section to `result.json`, which is never a budget and never
recorded in the baseline. The step runs three rounds. Each round delegates a
new stub-answered task as the operator (`POST /api/orchestration/delegations`),
the way an agent's delegation starts a child Session. It waits for that task's
engine to be [parked early](../architecture/module-map.md#conversationsessionlineage),
then sends the task two stub-answered follow-ups through
`POST /api/orchestration/delegations/:taskId/continue`. The first restarts the
released engine in place from its resume cursor; the second reaches it warm.
Each round needs a new task because the operator's follow-up is a person's
turn, which keeps that engine for the ordinary idle park afterwards.

- `engineProcessesBefore`: Claude engine processes in the tree, counted by
  executable name, before the first task.
- `engineProcessesAtFinish`, `engineReleasedAfterMs`: for the first task, the
  count when its turn completed, and how long after that the count fell back
  to what it was before the task. `null` when that did not happen within
  `--delegated-release-max-ms` (default 90 s).
- `finishedMemoryBytes`: the tree's memory after the first task's engine was
  released, settled as for the other memory metrics. Compare it with
  `idleSessionsMemoryBytes`.
- `releasedFollowUpMs`, `warmFollowUpMs`: the medians, over the rounds, of
  the first and second follow-up, each timed from the request to its reply,
  polled every 50 ms. A round whose engine was not released records no
  released follow-up.
- `rounds`: each round's `enginesAtFinish`, `releasedAfterMs`,
  `releasedFollowUpMs` (`null` when its engine was not released) and
  `warmFollowUpMs`.

A failed step is written as `delegatedRun.status: not_measured` with its
reason. It does not fail the run.

### Matched delegated follow-ups (optional, report-only)

`npm run perf:station-weight -- --report-only --delegated-pair` compares
the first operator follow-up in two separate Claude delegations. Both use
the same seed, canned reply and follow-up shape, with distinct markers
for each arm to keep delayed requests from being paired across sessions.
The first delegation is
eligible for Station's existing finished-session park policy. The harness
waits for its engine to exit before seeding the warm comparison. The
process observation establishes exit and replacement, without a separate
receipt for the cause of the exit. Use
`--delegated-pair=parked-first` to reverse the follow-up order.

The report requires the same model and Claude Code version. Each outgoing
follow-up must carry its own seed prompt and reply in order, the follow-up
prompt, and the repository instruction markers. It also requires the warm
engine to survive its follow-up and a new engine to appear on resume. The
recorded process identities use the benchmark's existing process table.
Follow-up latency is dispatch to the successful reply, observed by
polling every 50 ms. The memory value is the parked engine's observed
footprint before release, not a whole-app footprint delta. The result
does not establish live-model recall or an interactive idle timeout.

The flag runs without the other optional diagnostics. A missing or
ambiguous arm fails the diagnostic. A saved pair also requires
`--report-only` on evaluation and cannot record a baseline.

## Budgets and baseline

A budget fails only when `value > baseline × (1 + ratio) + floor`. Shrinking
always passes. `request.*` budgets use one host-independent baseline and are
compared on every host. The other budgets depend on the host and compare only
against a baseline recorded on a host with the same fingerprint: a hash of
the platform, architecture, hardware model, CPU model and count, memory in
GiB and OS major version. The committed baseline stores only that hash and a
coarse label such as `darwin-arm64`. Two Macs of one platform label do not
share a host baseline.

| Budget | Headroom |
| --- | --- |
| `restMemoryBytes`, `idleSessionsMemoryBytes`, `leftoverAfterStopMemoryBytes` | +25% |
| `idleCpuPercent` | ×2 plus 1 percentage point |
| `request.stationAddedTextBytes`, `request.stationAddedToolCount`, `request.stationAddedToolDefinitionBytes` | +10% |
| `request.sideCallCount` | none: a new side request is a discrete change |

### Exit status

The run exits non-zero when it did not complete, when any budget is over its
headroom, and when any budget is `NOT_MEASURED`: a metric that was not
measured (for example an engine that never became ready), a missing baseline
file, or a host with no baseline of its own. On a host without a baseline,
`--report-only` measures everything, compares nothing, prints
`REPORT_ONLY compared nothing`, and exits 0 only if every budgeted metric was
measured. `--evaluate=<result.json>` applies the baseline (and the same exit
status) to a saved result without measuring again.

### Recording

To record a baseline, run `npm run perf:station-weight -- --record-baseline`
on a clean tree and quiet host, and commit the file. Recording refuses a run
that did not complete, was dirty, or left any budgeted metric unmeasured, so a
gap never deletes a reference. It replaces the request values and this host's
entry, and keeps every other host.

### Ready time

`serverReadyMs` is reported with every run and never compared or recorded.
On one shared host, a median of several launches removes per-launch jitter
but not sustained load. Nine launches in one session (load average 21–24)
took 3.8–6.3 s each, and medians of three consecutive launches took
5.2–6.1 s. Twenty minutes later, at load 14–20 with a concurrent build
slowing the host, three launches took 9.4, 9.8 and 13.5 s, a median of 9.8 s.
A reviewer's single launches ranged 3.6–9.0 s. A +100% ceiling over a 5.2 s
median would fail a clean tree at 9.8 s, and one over 9.8 s would pass
anything under 19.6 s. Neither is a useful gate. Compare `serverReadyMs`
across several runs on a quiet host before claiming a change in launch time.

### Output

Each run writes `result.json` (metrics, per-process detail, request breakdown,
verdicts) and `requests.json` (every request the stub received) under
`.kontourai/station-weight/<sha>/<run-id>/`. Diff two results to compare
revisions. `--out=<dir>`, `--baseline=<file>`, `--settle-ms`,
`--settle-max-ms`, `--cpu-window-ms`, `--sessions`, `--stop-grace-ms`,
`--ready-launches` and `--delegated-release-max-ms` override the defaults.
`--delegated-run` adds the [delegated run](#delegated-run-optional-report-only).

## Gaps

- **Wakeups on macOS.** The [sampler](../../scripts/bench/station-weight-wakeups.mjs) counts only processes with matching kernel
  birth identities at both ends of the idle window. Processes present at only
  one endpoint are counted separately and omitted from the wakeup sum. An
  unreadable counter, mismatched birth, or decreasing count on a shared PID
  makes the result `NOT_MEASURED`. Processes that live entirely between the
  endpoints are missed. Wakeup counts do not measure energy consumption.
- **Windows.** The launcher is a bash script and the tree is read with POSIX
  `ps`, so the whole run reports `not_measured`.
- **Unready engine.** A memory sample that never settles, an engine that never
  reports ready, or a missing bundled binary makes the affected metrics
  `not_measured`, with the reason, and the run exits non-zero.
- **Idle CPU of short-lived processes.** The tree is read every 250 ms, but a
  slow read stretches that: on a loaded host reads were 376–377 ms apart. Not
  counted: the CPU a process uses after its last read before it exits, up to
  the longest span observed between the start of one read and the end of the
  next (`idleCpuPercent.maxReadSpanMs`), and any process that starts and exits
  between two reads. The window follows ancestry and the identities already
  seen, and rescans the environment only at its end, so a process that
  detaches before any read saw it and exits inside the window is missed
  too. The gap, with the observed span, is written beside every CPU
  value (`idleCpuPercent.gap`).
- **Context switches** (Linux) count only processes alive at both ends of
  the window.
- **A process that escapes between two reads without the run's
  environment.** A process that leaves the instance tree before any read saw
  it there, and whose environment carries no run tag as an exact entry, is
  not found after stop. That needs both: a double fork that completes
  between two reads of the tree, or before the run learned the roots from
  the instance record, and a child started with an environment that drops
  the tag, `HOME` and `TMPDIR` (for example `env: {}`), or one that
  overwrites its environment area before the next environment read. The
  reads are nominally 250 ms apart but share the event loop with the run's
  synchronous reads, so the interval is not bounded: each run records the
  longest it observed (`follow.maxIntervalMs`) and writes it into the gap
  text. macOS has no subreaper or cgroup to follow it. A process group or
  session can be left with `setsid`, and its id can be reused once the
  group is gone. The gap is written beside the value
  (`leftoverAfterStopMemoryBytes.gap`).
- **Report-only processes are left running.** A process the run counts but
  may not signal (see [Ownership](#ownership-kill-eligible-and-report-only)),
  an instance root without the nonce included, stays alive after the run. It
  is listed with pid, birth and command line; ending it is the operator's
  call. So is a process whose environment block was malformed: it is never
  kill-eligible, and is listed as unreadable.
- **A same-second pid reuse in the measurement.** A process remembered by
  identity is matched by its table birth token, whole-second `lstart` on
  macOS, so a pid freed and reused within the same second as a remembered
  process would be counted as the run's. It is never signalled on that
  basis.
- **macOS needs `python3`** with `ctypes` on `PATH` (the Command Line Tools
  provide it) to read environments exactly. Without it the run fails.

A gap that leaves a metric without a value makes it `NOT_MEASURED`, never
zero or a pass. Sampled idle CPU and the leftover memory are different: the
value is a lower bound that is still compared, so what the gaps above miss
can let a run pass.

## Limits

- One run is one sample on one host. Launch timing in particular swings with
  host load (`host.loadStart`/`loadEnd` are recorded). Compare several runs
  before claiming a change.
- Alongside the selected branch measurements, the end-to-end
  test, `scripts/__tests__/station-weight.end-to-end.process.test.ts`, is
  process-heavy, so the full-regression workflow runs it on `ubuntu-24.04`
  from main qualification (every push to `main` and every 6 hours). There it
  asserts the mechanics, compares the host-independent request budgets, and
  leaves the host budgets `NOT_MEASURED` because hosted runners have no
  baseline of their own.
- The control isolates what Station adds. It does not measure the engine's own
  prompt, which changes with the bundled Claude Code version.
- The end-to-end test runs the whole check with short windows, injects a
  daemon that detaches during shutdown and asserts it is found, kill-eligible
  under rule A and killed, asserts that following started from the instance record while
  `station start` ran and that the follower's own reads found every
  recorded root, and fails when Station's request additions exceed the
  committed request budgets. `scripts/__tests__/station-weight.process.test.ts` covers the
  process mechanics (identity, leftovers, CPU sampling, launcher capture,
  git isolation and the exit status) in seconds.
