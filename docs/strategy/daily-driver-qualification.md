# Daily-driver qualification

[Daily-driver baseline](../../.github/workflows/daily-driver.yml) runs weekly
on Tuesdays at 05:17 UTC. Run it manually in Actions to check one revision.
The workflow retains the three qualification reports, first-run measurement
and completed review screenshots for 30 days. It also checks a clean first
start, the
[combined-preview journey](../guides/testing.md#combined-preview-journey),
mobile navigation, the left panel, skill import, monitoring, automation saves,
plugin recovery, connection setup, browser pairing, access decisions, history, held messages,
Task restart and review. The capture step requires walkthrough player and
Timeline images at both widths in both themes. It runs independently of
release promotion. Missing observations or failed scenarios need investigation.
The browser scenarios exercise the second turn required by
[#419](https://github.com/kontourai/station/issues/419) with engine fixtures.

The [UI journeys](../guides/testing.md#combined-preview-journey) run in
separate Chromium and WebKit jobs. The workflow keeps each
browser's revision and test outcomes for 30 days. It checks Settings with
defaults and all offered previews, the registered phone routes, keyboard
and touch controls, pairing through revocation, and streamed replies
across two clients after a disconnect. Both engines also sign in from a
fresh desktop context and follow Settings shortcuts to their controls.
Dictation uses controlled permission and Web Speech events and checks
that a live Web Audio track stops before recognition. The chat fixture
serves the local model protocol over HTTP.

The macOS speech job downloads pinned tools into a disposable home and transcribes
short and ten-minute recordings made by macOS speech synthesis. It requires
the download and both transcription records, so a skipped test fails the job.
A separate [packaged WebView check](../guides/native-shell-verification.md#what-can-run-today)
also verifies that an install key survives restart and is removed afterward.
The hosted job creates an unlocked temporary Keychain for both launches.
It restores the runner's default and deletes the temporary Keychain on exit.
Running the test locally still requires an unlocked Keychain.

Started by hand with **Check only the packaged macOS app's start**, the workflow
runs none of these. It opens the
[packaged app's Home and late pages](../guides/native-shell-verification.md#the-packaged-apps-start)
instead.

For a billable OpenAI Realtime check, configure `STATION_REALTIME_SMOKE_KEY`
and select `live_voice` when running the workflow on main. Only that step
receives the key. It requires text, speech, interruption and stop to complete.
Scheduled runs use no paid provider. A missing key cannot qualify a live run.

The daily-driver qualification asks whether one person could use Station all
day with each supported engine profile. It answers as a matrix of
profile × scenario × surface rows. Each row is `PASS`, `FAIL`, `NOT_VERIFIED`
with a reason code, or `unavailable`.

For a serving-worker comparison on a populated home, use the
[busy server scenario](../guides/testing.md) (#6305). Compare the per-purpose
read counters around idle, overlapping HTTP reads and the same reads during
controlled text writes. Check the public handshake p99 and the observed stall
count with the duration of each phase. Keep failed setup receipts alongside
successful runs. This sample cannot qualify a live engine, an installed client
or a browser journey.

## What it measures

- **Profiles** (`scripts/daily-driver-profiles.mjs`): `codex-default` and
  `claude-default`, each with the engine's connection-default model. Scenario
  code reads these declarations and never branches on a profile id or engine
  name.
- **Scenarios**: exact confirmation, bounded self-change, liveness and
  settlement, transcript stability, conversation agreement, Agent/engine
  handoff, project isolation, image attachment, and performance under stress.
- **Surfaces**: the deterministic harness, the browser UI, the CLI, and the
  phone. The CLI and phone rows are always `NOT_VERIFIED`; nothing produces
  them yet.

Timing budgets are versioned as `daily-driver-v1`
(`DAILY_DRIVER_TIMING_BUDGETS` in `scripts/lib/daily-driver-qualification.mjs`):

| Measure | Scenario | Budget |
| --- | --- | --- |
| Transcript restore | `transcript-stability` | 750 ms per sample |
| Delta to paint while streaming | `performance-stress` | 100 ms per sample |
| Mounted transcript rows after a 10k-turn restore | `transcript-stability` | at most 200 (`MOUNTED_ROW_CAP` in the scenario spec) |

The report carries the sampled aggregates, never a figure for a measure it
did not sample.

## First reply on a fresh Station

Run `npm run test:e2e:first-run -- --spec=tests/first-run-live.spec.ts`.
The phone-width test prints `[first-run-journey]` with the source revision,
working-tree state and `firstReplyMs`. The interval starts just before the
first Home navigation. It includes creating a Project from a folder, setting
up a local provider and sending the request. It ends when the expected
streamed reply becomes visible. The test checks the request, model and
conversation before emitting the sample. Keep only successful runs on clean
revisions. Installation time, human reading time and real provider latency
remain unmeasured.

## Browser action timings

On a clean revision, record `git rev-parse HEAD` with the Playwright report
from this focused run (#6305).

```sh
PW_REPORTER=list PLAYWRIGHT_LIST_PRINT_STEPS=1 npm run test:e2e:product -- \
  --spec=tests/cross-runtime-chat-switching.spec.ts \
  --spec=tests/connect-reconnect-banner.spec.ts \
  --grep='switches managed|keeps deterministic Claude|deduplicates probes'
```

Save the console output with the revision. Read the durations beside the
`Daily ·` steps. The runner removes its temporary JSON report after successful
cleanup. Require all three tests and
five steps to pass. Keep failed or missing observations with the run.
Opening includes navigation through the visible chat. Project choice ends
when the draft shows its new Project. Send ends at the verified dispatch
for each engine fixture. Reconnection requires the new boot ID and the
original document. These durations include Playwright actions and assertion
polling. Scripted responses do not measure a live engine or a populated
server. Keep the corresponding reports separate.

## How to run it

Each browser command needs a clean checkout. It builds and launches that
checkout in isolation, binds every observation to `git rev-parse HEAD`, and
refuses a dirty tree or a revision that changes during the run.

```bash
# Deterministic harness only: no engine, browser, CLI or phone. Prints a
# summary; --json prints the schema-validated report.
npm run dogfood:daily-driver:deterministic -- --json

# Exact confirmation through the real browser path, produced by
# tests/cross-runtime-chat-switching.spec.ts (bounded at 3 minutes).
npm run dogfood:daily-driver:ui

# Liveness, conversation agreement, transcript stability and performance,
# plus the Continue-with handoff, produced by tests/daily-driver-scenarios.spec.ts
# and tests/daily-driver-switching.spec.ts (bounded at 15 minutes).
npm run dogfood:daily-driver:scenarios
```

The browser producers run in the product E2E suite. They attach their
observations to the Playwright result as well. The wrappers above are what
fold those observations into a report. Reports validate against
`schemas/daily-driver-qualification.schema.json`, and observations validate
against the two `schemas/daily-driver-*-observation.schema.json` files.

## What it proves

- The deterministic harness proves the exact-confirmation classifier: trimmed
  output is accepted, while malformed, empty, Markdown-wrapped, prefixed,
  suffixed and timed-out replies are rejected. On a deterministic run, every
  other row is `NOT_VERIFIED` with `REAL_LIFECYCLE_ROUTE_QUALIFICATION_REQUIRED`
  (conversation agreement), `SCENARIO_REQUIRES_BROWSER_SURFACE` (liveness and
  settlement, transcript stability, performance under stress),
  `SCENARIO_NOT_IMPLEMENTED_IN_HARNESS` or `PRODUCT_SURFACE_NOT_EXERCISED`.
- The browser rows prove the UI path (composer, orchestration dispatch, event
  stream, transcript) against a deterministic, engine-shaped backend. That
  backend follows the **two-layer rule**: its reply derives only from the
  per-conversation history it saw through the dispatch seam, so context
  carry-over passes only when the product really threads one conversation
  across turns.
- **Not proven:** no live engine, model, account or network is exercised, so
  `promotion.status` is always `NOT_VERIFIED` with
  `REQUIRED_LIVE_ROWS_NOT_VERIFIED`. A green harness is qualification
  machinery, not evidence that the live daily-driver outcome works.
