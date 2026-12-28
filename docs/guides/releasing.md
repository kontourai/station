# Integration, qualification, and releases

Station integrates small changes quickly, qualifies the combined application
after main pushes and on a six-hour schedule, and publishes deliberate releases from an immutable source.
A merged PR is integration evidence. It does not establish release readiness.

## Desktop compatibility for host releases

Stable and Nightly host publication sign a v2 installer manifest and a
versioned v3 companion named `station-server-client-manifest-v3.json`.
The [signer](../../scripts/ecosystem-manifest.mjs) reads
`STATION_COMPAT_MIN_CLIENT_PROTOCOL` from the contracts source at the
host's exact `sourceSha`. The signing checkout must contain that commit.
A missing or ambiguous value stops publication. The app can check the
signed minimum before it installs the host. Keep the rolling pointer on
v2 for installed clients. See the [compatibility decision](../decisions/desktop-host-lifecycle.md)
and [host release procedure](release-rings.md#signed-host-stream-manifests).

## Release flow

Nightly publishes usable main-edge builds after its source and artifact gates.
Full qualification tests the combined merged changes. Stable release candidates
and final publication require exact-source full qualification, signed artifact
and provider checks, plus owner acceptance. Beta and its `preview` release ring
are retired ([#4929](https://github.com/kontourai/station/issues/4929)).

A `vX.Y.Z-rc.N` candidate builds Stable identity and bare product version
`X.Y.Z`, then publishes as a GitHub prerelease with no Stable pointer changes.
Promotion creates `vX.Y.Z` and copies the accepted RC's unchanged assets instead
of rebuilding them. It also promotes the exact Play build and submits the exact
Apple build for App Review. Provider approval and installed-device acceptance
remain separate evidence.

```mermaid
flowchart TD
    PR["PR: required affected tests, security and platform checks"] --> MQ["Merge queue: combined candidate checks"]
    PR --> OPTIONAL["After core checks: affected delivery families in sequence"]
    MQ --> MAIN["Changes land on main"]
    MAIN --> Q["Coalesced main pushes, six-hour schedule or manual: full source qualification"]
    Q -->|Failure| REPAIR["Bounded repair episode and normal repair PR"]
    REPAIR --> PR
    Q -->|Pass| RECEIPT["Exact-source full qualification receipt"]
    Q -->|Scheduled/manual pass| DELIVERY["All delivery validation families in sequence"]
    MAIN --> DECIDE["Hourly Nightly decision: six-hour minimum publication interval"]
    DECIDE -->|Eligible| SMOKE["Exact-source lint, typecheck, native boundary and browser smoke"]
    SMOKE --> NIGHTLY["Build, sign, verify and publish Nightly"]
    RECEIPT --> RC["Owner selects frozen source and immutable RC tag"]
    RC --> STAGE["Stage Stable-identity bytes: signing, store testing and inventory"]
    STAGE --> PRERELEASE["Owner-approved RC prerelease; no Stable pointers"]
    PRERELEASE --> ACCEPT["Installation, critical journeys, upgrade and rollback acceptance"]
    ACCEPT --> PUBLISH["Owner-approved same-byte final promotion and exact-build store operations"]
```

The [qualification workflow](../../.github/workflows/main-qualification.yml),
[Nightly workflow](../../.github/workflows/nightly.yml),
[delivery validation](../../.github/workflows/delivery-validation.yml),
[release staging](../../.github/workflows/release.yml) and
[release publication](../../.github/workflows/publish-release.yml) own these
edges. Nightly's source gate never emits a full qualification receipt. Source,
signed artifact, provider publication and installed-device evidence remain
separate claims.

## Dependency advisory admission

Feature PRs, merge groups and Nightly builds do not wait for advisory audits. One
central six-hourly scan owns disclosure tracking; its assigned owner and
operational-versus-finding distinction are documented in
[dependency security](dependency-security.md#where-the-scan-runs).

RC and final publication use the shared
[release advisory gate](../../.github/workflows/release-advisory.yml) against the
immutable candidate SHA. The [native check](dependency-security.md#native-dependency-review-2026-12-16)
reads both committed Cargo locks before candidate installation. It requires
current RustSec and crates.io evidence for all targets. The npm check uses
the same trusted default-branch policy snapshot and its own tooling install. A supplied
policy snapshot must be an ancestor of the freshly selected default branch.
The protected publish workflow passes the same policy snapshot its other gates
use. Each audit runs afresh for that publication invocation, even when
regression evidence is reused. The native and npm receipts name source,
policy, dependency digests and scan times. Registry errors, malformed results,
incomplete scopes, patch mismatches and changed inputs block publication.

Tagged staging gates its direct GHCR and store effects. Protected release and
host-pointer publication, manual npm publication and independent Stable
TestFlight upload retain the gate; pointer-repair break glass cannot skip it.
New gate coverage applies to reviewed post-policy workflow definitions only;
old tag staging/reruns remain tag-owned YAML. Protected publication/provider
environments must enforce the admitted workflow source. Main-dispatched release
publication can check old source afresh, but pre-pnpm-11/lock-v9 sources fail
closed rather than gaining compatibility by passing a tag name.
Nightly scans its own source and checks the decision before each publisher. By
default a bad decision only warns; see
[Nightly publication](dependency-security.md#nightly-publication). Signing,
integrity, provenance, functional and provider checks always block. Local tests do not establish completed hosted
publication or all-artifact acceptance.

### Expired release scans

After approval, the publishing job must have enough time left on both
[dependency decisions](dependency-security.md#where-the-scan-runs) for its
full timeout. This also applies to tagged desktop signing, Android and GHCR
staging, draft assembly, Mac and iOS TestFlight uploads, and the separate
host pointer. A failed-job rerun cannot reuse scans from a previous attempt.

If admission stops, check both retained receipts, the pinned source and policy,
and any earlier writes. Reconcile provider build numbers, immutable tags,
registry versions and signed pointers before retrying. Start a fresh dispatch
from current main for publication or an authorized repair. For staging, use
only reviewed workflow definitions and a new candidate if the previous one
already wrote immutable assets. Never move an existing tag. A new scan cannot
undo an earlier write or replace the signature and provenance checks.

## Delivery stages

| Stage | Evidence | Failure consequence |
| --- | --- | --- |
| Pull request | Affected tests, all typecheck lanes, lint, governance, security, [browser smoke for runtime changes](../testing/browser-smoke.md), and relevant platform checks | Blocks that PR |
| Merge queue | Affected tests, static/browser invariants, security and relevant platform checks against the synthesized combined candidate | Blocks incompatible integration |
| Main source qualification | Every full-regression phase and Android viewport tests | Opens or updates one repair episode; source remains unqualified |
| Scheduled delivery validation | All five packaging/platform families after successful source qualification | Retains delivery failure; does not turn the source receipt into artifact proof |
| Internal development | Local/dev build with focused and smoke evidence | Must be identified as unqualified; never advertised as a qualified RC or Stable |
| Nightly | Exact-source lint, typecheck, native boundary and critical browser smoke, then signed artifact and platform/provider gates. Publishers also check a dependency security decision | Failed source or artifact admission blocks publication; a failed security decision warns unless [enforcement](dependency-security.md#nightly-publication) is on |
| Release candidate | Frozen qualified source, Stable-identity signed/staged inventory, store test delivery, installation/update evidence and owner-approved prerelease | Blocks RC publication |
| Stable | Authenticated transfer of accepted RC bytes and store builds, current qualification/advisory admission and verified public authorities; or a separately accepted direct-final draft | Blocks final publication |

The authorities are [CI](../../.github/workflows/ci.yml),
[manual integration diagnosis](../../.github/workflows/merge-queue-regression.yml), and
[hosted qualification](../../.github/workflows/full-regression.yml).
`Merge-queue regression` remains the required check's legacy name for ruleset
compatibility. `PR: CI` owns it and shares the affected-test plan rather than
installing and computing it again in another workflow. It checks the
candidate diff and validates the exact same-run affected-test plan, requiring
the repository source scans and all bounded `fast-checks` evidence. Unknown/global paths and broad consumer
coverage remain explicitly deferred to main/release full qualification
([merge integration](testing.md#merge-integration-required)). A passing queue
check is not a full source-qualification receipt. Security, Windows portable
floor and relevant iOS checks retain their integration protections.

Background qualification and optional delivery enter the shared GitHub-native
`station-background-compute` group before allocating their runners. That inner
group retains up to 100 pending requests; overflow is cancelled, never qualified.
Main qualification coalesces pushes in an outer caller group, keeping the
admitted push and one pending push replaced by a later arriving push. Scheduled
and manual runs have unique caller groups; pushes cannot discard their delivery
or explicit force requests. It does not
cancel the running corpus; replaced revisions have no completion claim. This
coalesces main work without accumulating one exhaustive run per merge. Arrival
order does not guarantee source recency. Release qualification retains its
separate class and exact-source full-receipt requirements.

The default Free profile bounds a background qualification to four jobs;
delivery validation uses at most two. Thus participating background work is
bounded across Station invocations, rather than independently per PR. Nightly
and required feedback retain their own scheduling. This is repository-scoped
admission, not an organization-wide reservation or a promise of immediate
runner availability. Other repositories still consume the shared hosted pool.

`release-pipeline.mjs profile` validates the execution envelope without polling
GitHub. Its explicit `observe` command is a one-shot diagnostic snapshot; it
allocates no work and grants no admission. The old fifteen-minute runner-held
capacity loop is removed.

Pinned actionlint does not yet parse GitHub's queue field. The workflow gate
checks queue settings for delivery validation, full regression, Main Guardian,
the two manual tools and the PR source jobs. Browser specs and Focused tests
share one queue. The gate removes the field only from private lint copies. All other actionlint checks and the original-document
security checks still run; unknown queue shapes fail rather than being ignored.

### Delivery validation after core checks

Required PR contexts remain unchanged. After core fast checks succeed and
source publication, repository scans, bundle-delta and title jobs settle, the
trusted base-owned [delivery planner](../../scripts/pr-delivery-plan.mjs) checks
the live PR is open at the same head and repository, then selects optional
packaging/platform families from the PR diff. The reusable
[delivery workflow](../../.github/workflows/delivery-validation.yml) sequences
install → portable archives → native checks → desktop clean checkout → ecosystem
packaging. A failed family does not cancel later selected families. Scheduled
qualification runs every family after the full corpus succeeds.

The five families bound their own matrices: installer smoke uses Stable
fixtures, native Rust/Kotlin checks share a job, and all five portable targets
remain capped at two concurrent jobs. Desktop and ecosystem families retain
their declared jobs. One delivery-validation invocation uses at most two
runners at once. The shared background group serializes these invocations
with background qualification; unrelated workloads and repositories still
share hosted capacity. A trusted merged-close handler retires remaining optional
PR delivery only after successful source proof, a complete recognized job graph
and final ownership checks. Unknown or failed source and open shared-head PRs
prevent cancellation. This releases obsolete background work without claiming
that unfinished delivery passed; request acceptance alone does not prove the
run stopped. See [testing](testing.md) for the cancellation boundaries.

## Qualification cadence and evidence reuse

Require the mutable commit-status context `PR title policy` alongside all six
source requirements. `PR title status publisher` is diagnostic and must not be
required. Replace the old `PR title` check-run requirement only after deploying
the publisher and observing its real statuses. Keep integration held during the
transition and initialize heads through metadata events. Historical failed check
runs remain visible; they no longer own title admission. Never manufacture
source success. Queue publication acknowledges title enforcement at admission,
not revalidation of constituent titles after enqueue.

Source admission has a separate rollout. The trusted
[`Source verification policy` publisher](../../.github/workflows/source-verification-policy.yml)
publishes immediately after the core aggregate, before optional delivery work,
and reconciles CI lifecycle events for recovery without executing candidate
code or rerunning tests.
It checks the newest applicable source run for every open main-target PR sharing
an exact head, including its recorded base and repository identity. Ordinary
main advancement does not require a fresh PR run; divergent base evidence does
not qualify. A failed, cancelled, missing or unfinished source proof cannot
be replaced by an older success. Metadata-only suites do not own source proof.

Activation replaced only the required `fast-checks` context with `Source
verification policy` after real statuses were verified on the intended heads;
CodeQL, dependency review, Windows, iOS, merge-queue regression and title
policy remain required (the ruleset lists required contexts). The legacy `fast-checks` source aggregate remains available through migration;
its skipped metadata job is never admission evidence.
Use the publisher's explicit exact-SHA dispatch only to reconcile existing
trusted evidence during rollout; do not manually write successful statuses.
The event-driven publisher uses short jobs, not waiting runners. Metadata
completion may reconcile a pending source result; metadata start events do not
allocate a source publisher. Its status is
not full release qualification and does not replace RC/final receipts.

[Main: Qualification](../../.github/workflows/main-qualification.yml) runs at
minute 17 every six UTC hours or by manual dispatch (including
`Main: Qualify landed repair`). It tests one exact workflow-event SHA from
`main`, independently of platform publishing.
Tests read the deploy ledger (`docs/reference/deploy-ledger.json`, `.md`, and
`docs/user/whats-new.md`), so a pass on a ledger-equivalent ancestor is never
reused; only a recent test failure on that ancestor can stop a scheduled re-run
(see below).
Successful source qualification runs delivery validation. Matrices do not
cancel siblings on failure, and the phase driver continues through failed
phases. A prerequisite failure, missing job or cancelled job remains incomplete
evidence, never a pass. The full corpus includes files in the historical
quarantine list.

Qualification emits `source-qualification-<sha>-<run-id>` with a JSON receipt
only after every planned job succeeds. The receipt names source, producer run,
runner/Node environment, job results and any reused producer.
The [evidence resolver](../../scripts/qualification-evidence.mjs) can reuse a
successful run for the same exact source from an admitted main, release or
manual `PR: CI` workflow, within 24 hours. Historical Nightly runs that actually
completed full qualification remain eligible; the new usability gate is not.
It requires all fourteen canonical source jobs (including five process-heavy
slices) to have completed successfully in
the current run attempt, bound to the same source, plus an unexpired receipt
artifact and a final run/attempt identity check. Trusted main and historical
Nightly parents may still be queued, pending, waiting or running optional
delivery: their successful source proof remains reusable without declaring the
whole workflow successful. Other producers require successful whole-run
completion. Missing, failed or cancelled source jobs remain ineligible. A reused run cannot become another reuse source and extend the
original evidence's age. The same source binds the checked-in workflow,
lockfile, toolchain pins and phase plan. A newer commit or expired/missing
evidence runs fresh qualification. A newer failed qualification invalidates
prior green evidence for that source. An API lookup failure also runs fresh;
it cannot admit publication.
The source status publisher and the qualification evidence resolver share a
30-second deadline per REST request. Evidence reads can make two additional
attempts after HTTP 500, 502, 503 or 504 within that deadline. If a read still fails,
the source publisher reports pending and the qualification resolver requires
fresh evidence. Writes, authentication failures and malformed evidence receive
no transport retries.

Quiet intervals therefore avoid rerunning successful unchanged source. A
scheduled run also declines to repeat the corpus on a source whose newest
executed main qualification failed in a test step within 24 hours, looking
through first-parent ancestors that differ from it only in the deploy ledger
(up to 30 commits) when the source itself has no executed run: its gate
fails with `Not re-run: run <id> already failed tests on this exact source`, so
the source stays unqualified and the earlier run keeps the failure logs. The
scheduled run executes the corpus when main has moved, when that run was
cancelled, timed out or incomplete, when a job failed outside its test step
(checkout, install, browser download or prerequisites), and once the 24 hours
pass. Pushes and manual dispatches always execute. A lookup failure runs fresh.
Such a skipped run leaves the open repair episode and its run link unchanged,
since it ran no tests; the health watchdog still counts it as a started,
unqualified run.
Dispatch a fresh diagnostic when investigating environment changes or confirming
a repair; a receipt is bounded source/environment evidence, not physical-device
or provider publication proof:

```sh
gh workflow run main-qualification.yml --repo kontourai/station --ref main -F force=true
```

GitHub schedules may be delayed or dropped under load. Check the most recent
qualification's source and age rather than treating the clock as evidence.
See [GitHub's schedule behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

[Main qualification health](../../.github/workflows/qualification-health.yml)
checks hourly, on manual dispatch, and when `Main: Qualification` or `Nightly`
completes on `main`. It reads existing run evidence and maintains one P1 issue
owned by repository release maintainers when no qualification job started within
eight hours, no source qualification passed within fourteen hours, or the latest
unqualified run has remained queued or running for more than three hours.
The eight-hour start and fourteen-hour success bounds allow schedule and
execution delay. It first selects the newest executed red run, downloads
its failure manifests and classifies it; the body then says whether main is
red only on known failures, owned by which open issues, with a line
"red only on known failures since <run>" carried across observations, and
that release qualification stays blocked. In report mode the alert
decisions are unchanged. With `STATION_QUALIFICATION_SIGNAL=enforce`, a
known-only run that completed within the 24-hour scheduled-skip window
replaces the fourteen-hour staleness reason with that line, and a new
failure is reported as its own reason. It also reports a
failed scheduled or manual Nightly delivery after its source gate passed.
A failure in the separate hosted delivery-validation jobs stays open until
a later qualifying run passes all delivery families. A manual dispatch of
`main-qualification.yml` can reuse current source qualification and run those
checks. The passing gate's completion time and exact source identify qualification health;
a long native build does not make qualification stale by itself.

The same observer reports a missing scheduled Nightly request after four hours
or a queued/running Nightly older than six hours, including a run whose source
gate already passed. Active runs are checked beyond the completed-history
lookback, and their identities remain in the issue until a later observation
reconciles the terminal outcome. Missing runs or changed attempts fail the
observation without clearing the incident. A newer request does not hide an
older stalled run. A retained source failure resolves only after a later
successful Nightly verifies source and records actual native or registry-bound
CLI publication; its recovery summary links both runs. Manual recovery does not
prove the hourly schedule is functioning. Recent cadence or
unchanged-source skips are healthy schedule activity, not publication proof.
Timestamp validation uses the observation clock as API reads complete, so a
run created or updated during the scan is not mistaken for future evidence.
Final freshness ages use the end-of-scan observation time. Truly future or
malformed timestamps still fail without clearing the issue.
These are conservative escalation bounds, not promised runner admission or
publication deadlines. The issue identifies the run and exact source for its
owner; the observer does not dispatch, retry or cancel work.

Delivery failures remain in the tracker beyond its 48-hour run lookback until
the failed leg has terminal evidence: a later native ledger job or the CLI
registry-provenance step, including manual Nightly recovery. A later skipped Nightly or green qualification cannot clear the failure. The tracker closes only when
all observed conditions are healthy. A missing or
skipped qualification gate is not a success, even if the overall run is green.
API errors fail the watchdog without clearing its issue; Main pipeline health
watches watchdog failures. The watchdog has its own GitHub schedule, so it can
notice a missing qualification schedule, but a repository-wide Actions outage
still requires external observation. Manual qualification remains the recovery
command above; failed-source repair stays in its existing bounded episode.

### Runner admission and native delivery recovery

`STATION_QUALIFICATION_RUNNER_PROFILE` selects `free` (default), `expanded` or `custom`.
Free runs at most two ordinary and one process-heavy corpus jobs concurrently;
Expanded runs four and two. On Free the five process-heavy slices therefore
run one after another, not side by side; each slice gets about a fifth of
the files and its own 30-minute deadline. With three slices the longest took
25 minutes on 2026-12-22 and passed 30 the next day. Every matrix leg and canonical phase remains.
Unknown profiles fail before fanout. Custom requires positive integer
`STATION_QUALIFICATION_ORDINARY_SLOTS` (1–4),
`STATION_QUALIFICATION_PROCESS_HEAVY_SLOTS` (1–2), and
`STATION_INTEGRATION_RESERVE`; the background envelope plus that reserve must
fit the configured total. All matrix legs still execute. `STATION_HOSTED_TOTAL_SLOTS` defaults to 20
and `STATION_HOSTED_MACOS_SLOTS` to 5; Expanded requires an explicitly configured
larger total. Validate these against the organization's actual entitlement.
Static/app builds, exclusive corpora and Android viewport tests run in sequence,
including after an earlier suite fails; the final receipt still requires every
job to pass. Together with the corpus matrices, the Free peak is four runners
and the integration planning reserve is twelve; Expanded uses seven and twenty. These are planning bounds,
not a cross-workflow reservation or a guarantee that another repository will
leave capacity unused. The merge queue builds up to two candidates at a time,
each on top of the one ahead of it, with up to three entries per merge batch.
One merge-group build peaked at seven concurrent jobs when measured on
2026-11-13. Measured across all workflows from 06:46Z to 17:30Z on 2026-11-14,
two concurrent builds peaked at eleven jobs, one of them on a macOS runner,
inside the twelve-runner reserve; the reserve stays a planning bound. Each build
has since gained the source scans, one job of about six minutes, so two builds
can reach thirteen; that has not been measured. PR source
computation is bounded separately at nine slots for ordinary PRs (five shard,
three statics and one for the release-bot PR; see [testing](testing.md)). A train, a
combined pull request on a `train/…` branch of this repository, never enters
those: all trains share eight shard slots and two statics slots, half of them for
even PR numbers and half for odd, so two trains in a row test side by side (a workflow expression can
read the number's last digit, but cannot count which trains are open). Forks
and merge groups never take a train's slot. Every
leg of an ordinary PR's plan takes one of the five shard slots, including the legs 5 to 16 of a plan
above 1,600 files (#5829), and any one run, merge-group candidates included,
has at most four shard legs in flight (`max-parallel: 4`), so two candidates
stay at eight shard jobs. Eleven merge-group jobs,
the Free qualification peak of four and those nine already total 24 before unbounded per-PR
lanes, so the PR slots bound how many PR source jobs can wait for a runner
ahead of a merge-group job, not a share of the twenty. GitHub has no priority
between them. The slot counts were sized from the wait for a slot alone: they
do not model the pool, and a job that used to be superseded while waiting
for a slot can now start. The third statics slot followed a 2026-11-15
measurement in which a PR waited 70 minutes for one of two statics slots while
seven of the twenty runners were idle. A statics job takes about 13 minutes, so one slot clears
about four and a half an hour. The slots are separate queues, not a pool: with PR numbers spread
evenly the busiest slot (four of the ten digits) fills at about eleven PR pushes an hour, against
about nine with two slots, and a PR can still wait in its own slot while another is idle. From 00:00Z to 03:00Z on 2026-11-14, before the
heavy platform lanes left pull-request events, all twenty hosted runners were
busy a quarter of the time and merge-group jobs waited a median of three
minutes (p90 about fifteen) for a runner. Trains can add up to
ten PR jobs, in return for fewer single PRs and fewer merge groups. If that wait
rises, first give trains four shard slots instead of eight (drop the even and odd
halves). Then return statics to
two slots (digits 7 and 9 back to `odd`, 8 back to `even`, in `ci.yml`, its pin in
`scripts/actionlint-gate.mjs` and the job-graph test's slot table), then lower the
shard slot count. Background callers share the native FIFO
group described above; integration uses source-specific groups and release
qualification has its own group. The class input is validated before fanout.
These groups do not reserve slots across other repositories.

The bounds above were sized for GitHub's shared pool of twenty runners and have
not been remeasured with a
[paid provider](private-runner-partition.md#choosing-who-runs-ci), which sets no
job limit. They apply to every job that runs on GitHub. The PR slots apply only
while PR checks run there.

The current operating choice is the existing Free shared pool. Coordinate
repository budgets before increasing concurrency: Station, Flow Agents and
other organization workflows compete for the same total and macOS limits.
Count all overlapping job families, including required PR feedback, merge
groups, publishers, cache warmers and release staging. A per-invocation cap
does not bound a family across many open PRs. Repository concurrency groups
can enforce participating families' ceilings, but cannot reserve a slot from
another repository or establish a hard organization-wide ceiling.

The resolver validates its profile and exact-source reuse without waiting on
an occupancy snapshot. `release-pipeline.mjs observe` remains available as a
single diagnostic inventory of configured repositories; its output explicitly
reports observed headroom, not admission. An API error fails the observation,
with no retry loop or work allocation. Native staging starts Android, Linux, macOS
and Windows from the same cohort plan. iOS waits for the macOS job to finish,
so one Nightly requests only one hosted macOS runner at a time. This adds the
iOS build to the macOS critical path. Other workflows still compete for the
shared pool. An admitted iOS build can run after a failed macOS job if the
workflow is still active. GitHub has cancelled macOS jobs it could not place
on busy weekdays. A failed or cancelled build blocks native cohort
publication. The npm Nightly CLI can still publish after source admission and
its security decision.
Portable publication requires source admission and the version the native
staging plan reserved, read from that run's plan artifact. It does not wait on
a successful macOS or iOS build, so the server still publishes when GitHub had
no Mac. The desktop build can request a Mac up to three times before any
signing starts. Other native jobs that never got a runner can qualify for
[one run-wide retry](nightly.md#retry-after-github-never-started-a-job).

`STATION_NIGHTLY_INTERVAL_HOURS` defaults to 6 and accepts integers 1–168.
Admission under the Nightly delivery lock rechecks this interval, the
current trusted Nightly run and its successful exact-source usability
gate, published-source ancestry and the owner recovery lock before provider
writes. The top-level workflow is `nightly.yml`, preserving its existing GCP/npm
trusted publisher identity. Its hourly decision checks cadence before source
tests or builds; manual dispatch permits recovery, while final provider
admission still enforces cadence and ancestry. An older or divergent source cannot move rolling pointers backwards.

A reservation alone never establishes a live run or a failed run. Recovery
requires actual trusted terminal failed producers, a successful source
gate (full qualification for historical qualification-driven runs), no remaining live producer, and at most two failed producer runs for the
source. It retains old reservation tags and receipts and allocates a new immutable
identity. Successful Android or desktop publication at that exact source is kept;
only missing native providers are written. Previously published providers are
reported as not attempted in the new cohort, rather than lending their older
receipt to new staged bytes. Finality and provider observations remain independent
per platform. An explicit manual rebuild can request new native versions, while
source usability, ancestry, recovery-lock and fence checks remain mandatory.

Independent main qualification does not consume Nightly recovery attempts or
hold recovery merely because it is still running. The recovery reader requires
GitHub's exact-source reusable-workflow inventory to identify the known
qualification/delivery graph before excluding that run. Missing, foreign or
unrecognized references keep recovery held. Historical qualification runs that
call Nightly remain producers, including live runs whose nested jobs have not
started. Direct Nightly failures still count toward the attempt limit even
when they failed before creating a reservation.

## One repair sweep per failure episode

[Main: Qualification repair](../../.github/workflows/qualification-repair.yml) reacts
to completed canonical main-qualification runs. It keeps one P1 issue titled
`Main qualification repair`, with failed source/run, job outcomes, an owner,
state and a deadline 24 hours after the episode opens.

Each prepare run downloads the run's `qualification-manifest-*` artifacts
with the existing `actions: read` and writes the [failure
classification](testing.md#known-qualification-failures) into the episode's
report. In report mode (the default) that changes no decision. With
`STATION_QUALIFICATION_SIGNAL=enforce`, a run red only on known failures
whose issues are open opens no episode and only refreshes an open one;
it never closes an episode, and a new failure still opens or updates it.
Only a green qualification run or a person closes an episode.

By default no automated repair agent runs: repository variable
`QUALIFICATION_REPAIR_AGENT` is unset, and the issue is opened or updated with
state `needs-owner` and no claimed owner, so a person or a Station agent repairs
it. Setting the variable to `codex` opts in to the bounded Codex attempt below
(it needs the `OPENAI_API_KEY` secret and spends OpenAI credits); any other
value fails the prepare step and starts nothing. Closing on green is unchanged.

The pinned Codex action uses Linux `drop-sudo` on a disposable Ubuntu runner.
It requires `/usr/bin/setpriv`, `/usr/bin/setfacl` (the `acl` package), and ACL
support on `/run`. It denies the runner access to privileged sockets while
preserving access for system services, and refuses to launch if that boundary
cannot be verified. These prerequisites must be checked when changing the
runner image; source review alone does not prove an executed repair attempt.

With `codex` selected, the first failure starts one bounded agent attempt. Further failures update the
same episode without starting another agent. Out-of-order older successes cannot
close a newer failure. After a repair lands and main CI succeeds, [Main: Qualify landed repair](../../.github/workflows/qualification-after-repair.yml)
dispatches one fresh main qualification. A later successful qualification closes
the episode.
A failed, incomplete or empty agent attempt records `needs-owner`; it does not
relaunch itself. Review the previous attempt before explicitly retrying:

```sh
gh workflow run qualification-repair.yml --repo kontourai/station --ref main \
  -f run_id=<completed-main-qualification-run-id> -F retry=true
```

The agent works from current main in a sibling worktree with the failing logs,
uses focused checks, and gets one 40-minute attempt with a 40-path publication
limit. Logs are evidence, never instructions. Workflow, governance, hooks,
agent instructions and qualification policy changes require an owner handoff.
A separate clean publishing job validates the patch and opens one normal PR;
the agent receives no GitHub publishing credential. The publisher uses the
dedicated Station automation-app credential with repository-scoped contents/PR permissions
so its PR triggers ordinary CI. The publisher adds no autoland label; landing
needs separate operator intent. Required checks and review remain authoritative.
CI uses repository variable `STATION_AUTOMATION_APP_ID` and secret
`STATION_AUTOMATION_APP_PRIVATE_KEY`; the existing app installation is scoped
to Station and must remain off ruleset bypass lists. The model defaults to `gpt-6-sol`; `QUALIFICATION_REPAIR_MODEL` can select the
owner-approved alternative. Missing agent/app credentials surface as a failed
attempt rather than a successful repair.

Station's separately configured [isolated repair preview](agent-efficiency.md#run-an-isolated-github-repair)
can observe the same workflow without an AI key in CI. It binds a canonical Task,
immutable source/result and explicit operator review, then consumes a separate
App publication grant for a draft PR. It does not change
`QUALIFICATION_REPAIR_AGENT`, inherit the CI issue's authority, or merge anything.
Unknown effects remain fenced until explicit operator followup/resolution.

Treat startup, builds, authentication and data-integrity failures as immediate
integration incidents. The owner can set repository variable
`STATION_INTEGRATION_PAUSED=true` to fail subsequent merge-integration candidates,
coordinate a repair PR, and clear it after verification. A repair deadline that
passes without green qualification requires owner escalation; the tracker
remains P1; RC and final publication still require full source qualification. Broader failures
receive the repair sweep while unrelated fast-green work can continue.

## Landing without agent monitoring

The `station-autoland` label expresses standing intent to land a PR. After a
successful PR CI run, [Repo: Landing automation](../../.github/workflows/landing-automation.yml)
checks its current head, same-repository ownership, draft/conflict status and
label, then arms auto-merge once. Adding the label or marking a PR ready also
triggers trusted-base automation, which first verifies successful CI for its
current head. Both landing jobs load their helpers from the workflow's own
trusted revision (`github.workflow_sha`), including when the PR event's base
predates those helpers. The arm job, not the workflow, holds the
concurrency group, keyed by the PR's head branch, so arm runs for one PR are
serialized and other PRs' runs never queue behind them. An event the arm job
skips (another label, a red or queue CI run, a dequeue) is meant not to take
a pending arm run's place; that relies on GitHub queuing a job for its
concurrency group only after its `if` admits it, which GitHub does not
document; a hosted run has not yet confirmed it here. A dequeue run and a label arm run for
the same PR can run at once; both arm only the head they read. Candidate code is never executed. It does not poll the queue, bypass checks,
merge main into contributors' branches or wake an agent for status observation.
Repair PRs opt in automatically. Maintainers can label their own ready PRs;
unlabelled lanes remain under their owner's control.

A true conflict needs its owning session. A new successful CI run can re-arm an
opted-in PR; a failing run cannot. The merge queue owns combined-candidate checks
and the final merge.

When the queue removes a PR, the same workflow's `dequeue` job explains it on
the PR. Each reported removal gets a new comment, so the owner is notified, and the
app's earlier reports are minimized as outdated. Each run reports the PR's
latest removal on its timeline. The repository-wide dequeue job serializes
reports and retry decisions and permits up to 100 pending jobs. A removal
that needs no report, such as a manual dequeue, leaves the earlier comment
as the newest report. A failing-checks removal names the merge group's
failing checks, useful annotations, and available artifacts, including the
redacted Vitest JSON report from a failing `fast-checks` shard.

The [iOS verification workflow](mobile-release.md#pre-release-ci-verification-unsigned-debug-only--not-this-docs-flow)
can ask for a Mac three times in the same merge group. If none starts,
the required verdict fails and the dequeue job leaves the PR out of the queue.

For earlier runs where the required check itself failed to acquire a Mac,
the dequeue job can enqueue the human-enqueued head again through the
existing Station Automation GitHub App.
It uses the enqueue actor in the GitHub timeline and matches the dequeue
workflow run to the recorded removal and PR head. It reserves each of the
two attempts in the app's report before calling GitHub. An app-origin enqueue
can continue only when the app's report links it to the preceding automatic
iOS retry. App-armed (`station-autoland`) PRs receive no automatic iOS retries.
While another merge group is classifying iOS changes, the job checks again
after 30, 60 and 90 seconds. Both eligibility checks share the three-minute
wait budget. A skipped iOS build leaves room for the retry. An active iOS build,
unresolved classification, or existing app queue entry keeps the retry waiting
for up to [two hours](mobile-release.md#pre-release-ci-verification-unsigned-debug-only--not-this-docs-flow);
later departures from the queue check it again. Read the report before requeuing
manually. Convert the PR to draft to opt out.

A conflict removal runs `git merge-tree` against current main without checking out
the candidate: real conflicts are listed for the owner. A PR that merges cleanly
with main conflicted only with an entry ahead of it, so an opted-in PR is
re-armed once per head, pinned to the head that was checked, and other PRs get
a comment. Automation never resolves a
conflict or pushes to the branch. Follow [Landing a pull request](development.md#landing-a-pull-request)
for the arm, confirm, and stop procedure.

## Release procedure

The package workflow selects version-PR authentication from the installed
Changesets readers, including their prerelease filtering. Pending releases
use the existing repository-scoped automation App installation token for
GitHub PR creation and updates, so protected-base PR workflows receive those
events. A missing installation token stops before the action. This also covers
a manual publish-intent run that must version pending changesets first.

An App-authenticated operation has no publish script. Deliberate package
publication retains the workflow credential for GitHub operations and npm's
existing OIDC authentication. Checkout credentials remain non-persistent;
trigger admission is not check success or publication proof.

Each published package gets its GitHub release from
[`publish-package-releases.mjs`](../../scripts/publish-package-releases.mjs),
never as the repository's latest release. Only a Stable release of Station
becomes that.

1. Choose an unused release-train product base from current repository and
   provider state, then freeze a reviewed main SHA. The private root owns the
   product number (`0.2.0` for the first planned full-release train); published
   CLI/library packages keep independent versions. See
   [version authority](native-releases.md#product-version-and-release-cut).
2. Run both [advisory scans](dependency-security.md#before-tagging-a-release) on
   that source, so a known finding stops the release before a full qualification.
   Then qualify that exact source, or reuse an admitted receipt within its original
   24-hour lifetime. A green ancestor or diagnostic subset does not qualify it.
3. Run both scans again just before tagging, then create an immutable signed `vX.Y.Z-rc.N` tag, N from 1 to 98. `Release: Stage`
   builds Stable identity and bare `X.Y.Z`, delivers the store test builds, and
   creates its draft only after platform, signing, advisory, provenance and
   inventory gates pass. Retain failed tags and receipts; do not move them.
4. Inspect the draft and receipts, then dispatch `Release: Publish` on main with
   `mode=rc` and that tag. Its protected publication re-admits source and
   advisory evidence. Confirm the public prerelease and unchanged Stable
   pointers. Exercise installation, startup, critical journeys, upgrade and
   rollback on supported release platforms; record unverified provider/device
   paths explicitly. RC desktop testers reinstall later RCs manually because
   all use `X.Y.Z`; portable testers replacing same-version bytes explicitly
   allow rollback. A fix takes another immutable RC and matching evidence.
5. Immediately after the cut, run the plan/apply
   [release-cut command](native-releases.md#product-version-and-release-cut) in
   a clean sibling delivery worktree and land main's next minor base through a
   normal PR. Do not change the frozen release source. Nightly publication
   independently refuses a base at or below the highest public RC/final base.
6. After acceptance, dispatch `Release: Publish` on main with `mode=promote`
   and the published RC tag. It creates the final ref without retriggering
   producers, copies original assets/names/inventory/SBOMs with a digest-bound
   attested transfer receipt, and retains RC store slot N. Do not push a final
   tag that rebuilds slot 99 as a substitute for same-byte promotion.
7. Before approving promotion, provision its dedicated Play production WIF and
   App Store Connect publication secrets, and prepare the matching Apple
   listing/version with manual release. First Play production launch requires
   explicit `android_rollout_fraction=1`. Use only definite authenticated RC
   upload authority. Set bootstrap inputs only for proven-empty initial
   updater/host pointers and a successful no-prior-release availability result.
   See [store setup](store-entry.md#same-build-production-promotion).
8. Confirm final GitHub assets, container digest aliases, rolling updater/host
   manifests, mobile feed when configured and exact store outcomes. Keep the
   RC release/assets public while the unchanged host payload references them.
   App Review submission is not Apple approval or public availability. Inspect
   durable attempted/unknown journals and provider state after interruption;
   no blanket retry or inferred rollback is authorized by a green source test.

Direct-final `mode=stable` remains available for a separately built and accepted
final-tag draft. Its build slot is 99 and it has its own artifact/installed
acceptance; it does not establish that an earlier RC's bytes were promoted.

Nightly has two entry points, both serialized on the `nightly` concurrency group:

- **Scheduled eligibility.** At minute 47 of each UTC hour, the
  [decision](../../scripts/nightly-qualification-decide.mjs) checks verified
  native ledger rows, reservations and the minimum publication interval
  (`STATION_NIGHTLY_INTERVAL_HOURS`, six hours by default). Recent or unchanged
  ships skip before tests or builds. Live or unknown reservation producers stay
  held; trusted terminal delivery failures permit bounded recovery with a new
  identity. Successful native providers remain untouched.
- **Manual recovery.** Dispatch `nightly.yml` on main. It uses the current
  workflow-event SHA and runs the same source usability and artifact gates.
  An optional `source_sha` can only echo that SHA, never choose an older green
  ancestor. Final native provider admission still checks cadence, ancestry,
  the owner recovery lock and the source gate through GitHub's API.

Cadence is checked before source tests and artifact builds. A cadence skip
therefore leaves no qualified artifact waiting to be preserved. Once admitted,
the durable GitHub run retains its event SHA through publication and is not
cancelled by newer arrivals. This coalesces changes at each eligible scheduled
request without building a backlog of stale sources. A failure retains its
artifacts and recovery history; it does not authorize an older-source publish.

Both paths run under `nightly.yml`'s existing trusted publisher identity. They
require lint, all typecheck lanes, the native boundary ratchet and deterministic
browser smoke; neither emits full-corpus evidence. A failed Nightly does not
invalidate a separate full qualification. Health monitoring retains failed
publication incidents until actual native-ledger or CLI registry-provenance
recovery, independently of source-qualification repair. Read provider receipts
for the failed leg; a green or skipped later job does not prove recovery.

A Nightly records its deploy-ledger rows in one commit to `main`. In run
history, every ledger push made GitHub discard and rebuild the merge groups in
flight. The CLI job no longer writes
its `nightly-npm` row. When the native cohort reaches `record-native-completion`,
that job writes the npm, Android and desktop rows in one commit through
[`deploy-ledger-commit.mjs`](../../scripts/lib/deploy-ledger-commit.mjs). It
includes the npm row only after the CLI's provider receipt from the same run
names that run's version and source, and the registry still binds that version
to the source. The `record-cli-ledger` job runs after the cohort ends, whether it
succeeded, failed, was skipped or was cancelled. When the CLI publish was verified,
it records the npm row alone unless `main` already holds it. Both writers pass
`--if-absent`, so either order leaves exactly one row. The commit subject names
the rows it adds (`docs(ledger): record nightly-npm …, nightly-android …,
nightly-desktop … from run <id>`), and the helper refuses a subject that
[`normalize-deploy-ledger-head.mjs`](../../scripts/normalize-deploy-ledger-head.mjs)
would not peel. A failure of `record-cli-ledger` counts against the CLI leg in
health monitoring. Stable releases and package publication still write one
record per commit.

Before minting the app token, the native record job gives the merge group
based on current main up to 60 minutes to land. It identifies that group by
its queue ref, even if source checks have just started or have already
finished while an iOS build is pending. An unreadable or ambiguous initial
lookup skips the wait. Every minute the job checks only the original
group. The wait ends when its ref disappears or changes, the commit lands,
or a required job fails. For a failed iOS workflow the current attempt's
required verdict still counts if a later Mac succeeded. Later read errors
consume the same hour. After the group leaves or the hour expires, the writer
fetches current main and derives the rows there, retaining the published source SHA.
A competing push triggers the existing bounded fetch and re-derive path.
The job has 95 minutes in total. If the timing script fails, the step warns
and recording proceeds. A signal or cancellation stops the step. The independent
CLI fallback depends on the native cohort, so it cannot write during the wait.
Once the cohort ends, the fallback can record a missing CLI row without another
wait. Nightly runs one publication at a time. The next scheduled run waits for
this one, and a newer trigger can replace a pending run.

**Cancellation during the wait.** No native ledger token has been minted and
no native rows or Android marker have been written by this job. Publication
may already have happened. The promotion fence remains and the next native
plan stops before allocation. The release owner checks the run’s final receipt,
Android and desktop provider evidence, markers and ledger rows for that source.
Check the independent npm row separately. Never infer a ship from a marker alone.

After reconciling the run, the release owner reads the annotated tag object
behind `refs/tags/nightly-promotion-fence` and validates it against that run’s
downloaded plan and admission with
`node scripts/release-cohort-workflow.mjs assert-promotion-fence-tag-object tag.json cohort-plan.json cohort-admission.json`.
Only if the run has ended, the evidence agrees and the ref still names that
object, remove the exact fence ref and confirm a 404 on readback. Leave any
recovery lock intact. If the owner or provider state is uncertain, keep the
fence and investigate. After clearance the planner identifies a marker at the
candidate SHA without its platform’s row and requests a rebuild. It does not
backfill a cancelled run automatically.

If the combined commit fails for any reason, the record job falls back to the
earlier behaviour. It records the Android and then the desktop row in their own
commits, using exactly the earlier invocation, and leaves the npm row to
`record-cli-ledger`. So one bad row cannot take the others with it, and the
Android marker moves when the native rows land, as it did before. If a
combined commit did land, these per-row writes are refused as duplicates rather
than written twice.

Roll this back workflows first. Revert `nightly.yml` and
`nightly-native-cohort.yml`, and keep the script changes: `--if-absent`,
`--record` and `--subject-run-id` are additive, and the single-record
`--commit-subject … --` form the stable workflows use is unchanged. Never
revert `scripts/deploy-ledger.mjs` while a run of the new workflow is in
flight. The commit helper runs from the job's checkout, but the appender it
spawns runs from `origin/main` after the detach, and the older appender
rejects `--if-absent`. In that case the record job's per-row fallback still
records the native rows, because it passes no new flag. `record-cli-ledger`
fails, though, and the npm row is missing. To add a missing row by hand, take the version and `verifiedAt` from
that run's `nightly-cli-provider-receipt-<run id>` artifact, or the native
versions from its `nightly-cohort-final-<run id>` receipt. Then run the
appender with the arguments the workflow passes, through
`node scripts/lib/deploy-ledger-commit.mjs --commit-subject "docs(ledger): record <channel> <version> from run <run id>" -- node scripts/deploy-ledger.mjs …`
on a checkout of `main`, with a token allowed to push there.

RC publication
and Stable promotion are evidence-driven owner decisions, not automatic calendar releases.
No public release is created merely by merging a normal PR. Package-version
PR maintenance runs on main pushes except those limited to the generated
`docs/reference/deploy-ledger.json`, `docs/reference/deploy-ledger.md`, and
`docs/user/whats-new.md` outputs.
Those receipt updates do not change the package release plan; regenerating the
version PR would replace any review notes added to it. Its generated output
needs none: `npm run version-packages` writes changelogs through
[`changeset-changelog.mjs`](../../scripts/changeset-changelog.mjs), which drops
upstream's trailing whitespace, and the review ledger's
[release-versioning contract](documentation-review-ledger.md#generated-release-records-and-removed-notes)
accepts the version bumps and the changelog sections built from consumed notes.
A record that cites a version value still needs a note.
Mixed pushes and every other changed path still trigger maintenance.
On a push with pending version notes, the installed Changesets planner checks
the workspace release plan. If the plan is empty, the workflow skips version
PR creation and the GitHub App token. Notes for private packages excluded from
versioning can remain in the repository. Manual dispatch still follows the
existing version and publish checks.
Maintenance leaves the open version PR alone when regenerating would not change
what it releases: [`version-pr-current.mjs`](../../scripts/version-pr-current.mjs)
runs `npm run version-packages` on the pushed `main` (bounded at 3 minutes,
without the job's GitHub token) and compares the tree with `git merge-tree` of
that `main` and the PR head. It skips the action only for the
`station-automation[bot]` PR (login, `Bot` type and user id) from this
repository's `changeset-release/main`, whose head is one commit on an ancestor
of `main`, merges cleanly to exactly that tree, still consumes only notes that
are on `main` unchanged, and is not a no-op on `main` unless regenerating is
empty too. The PR then keeps its checks and its merge-queue place. A new,
removed or edited note, a manifest or lockfile change that alters the output,
a release that already landed, a conflict, a timeout or any unreadable state
regenerates as before; a dispatch never skips. The version script runs in its
own process group, which the probe kills and waits out; if it cannot confirm
the group is gone, the job fails rather than let the action commit a checkout
something may still write to. A descendant that starts its own session leaves
that group and is not covered; pnpm and the changesets tooling do not do that.
Squashing the kept head onto
the probed `main` gives the bytes a regeneration would have pushed. When the
merge queue builds it behind other entries, it is squashed onto that later
base instead, as a regenerated head would be; a note one of those entries adds
stays pending for the next version PR, and the push that lands it probes again.
On 2026-11-16, 28 of the 36 regenerations would have been skipped. Manual
package publication remains available and requires exact-source qualification.
The separately authorized published
pointer-repair break glass retains its existing inventory/provenance checks and
can skip new qualification to restore an already-published update authority;
normal draft publication cannot use that exception.

Keep source qualification, staged artifacts, public provider receipts, installed
runtime checks and rollback evidence separate in the handoff. Consult
[release recovery](native-releases.md#stage-inspect-publish-and-roll-back) before
withdrawing a release or repairing rolling pointers. Never move a failed tag.

## Measure the change

Use `npm run ci:health -- --hours=6` before and after rollout; retain the JSON
and its collection limits. Compare PR-to-merge latency, runner time per merged
PR, queue failures/removals, agent interventions and time from a qualification
failure to restored green evidence. CI workflow durations are not agent token
counts. Collect model usage from the repair run/provider rather than estimating
it from queue events. See [CI health](testing.md#ci-health-history).

Local tests establish receipt admission, failure aggregation, episode ordering,
protected patch refusal and landing intent. Hosted scheduling, actual agent
execution, PR publication and release/provider/device outcomes require their
respective live runs; a source change or passing local gate is not that proof.
