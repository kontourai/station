import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stationTempRoot } from '@kontourai/station-shared/temp-dir';
import { installNodeHttpCompatibility } from './packages/shared/src/node-http-compat.mjs';
import {
  preserveJobEventEnvironment,
  scrubEventScopedEnvironment,
} from './scripts/lib/ci-event-environment.mjs';
import { scaleLivenessMs } from './scripts/lib/liveness-scale.mjs';
import {
  GROUP_MANIFEST_DIR_ENV,
  MANIFEST_DIR_ENV,
} from './scripts/lib/qualification-failure-manifest.mjs';
import { refuseRunningStation } from './src-server/__test-utils__/no-running-station.js';
import { enableFixtureSqliteSynchronousOffForTest } from './src-server/utils/sqlite-fixture-durability.js';

/**
 * First, before any test module is imported: a test must see the same
 * environment in a pull request, in the merge queue and locally, so the
 * triggering event's variables (`GITHUB_EVENT_NAME`, `GITHUB_REF`, the base
 * SHAs the workflows derive from it) never reach a test worker (#2922). A
 * test that needs an event sets it explicitly.
 */
// The real-ledger freshness checks read the job's own event through
// `JOB_ENV` (scripts/__tests__/helpers/freshness-env.ts); keep it for them.
preserveJobEventEnvironment(process.env);
scrubEventScopedEnvironment(process.env);

// Use the same host-pressure factor as Vitest (#3302) before clearing it.
// Tests of the scaling helpers must see their defaults on any host.
const domWaitMs = scaleLivenessMs(10_000);
delete process.env.STATION_LIVENESS_SCALE;
delete process.env.STATION_LIVENESS_SCALE_RESOLVED;

// The qualification manifest location belongs to the job's runners, never a
// test: a producer a test spawns must not write into a real job's manifest.
// The runners already withhold it from test processes; this also covers a
// test run started with it set (docs/guides/testing.md, "Known qualification
// failures").
delete process.env[MANIFEST_DIR_ENV];
delete process.env[GROUP_MANIFEST_DIR_ENV];

// A runtime built by a test must not download the public agent registry; its
// tests construct the source with an injected fetch instead.
process.env.STATION_PUBLIC_AGENT_REGISTRY = 'off';

// Tests assert on individual warnings, often the same one from many cases in
// one file, so the logger's repeat limit (#4995) is off here. Its own tests
// turn it on with `configureLogRepeatLimit`.
process.env.STATION_LOG_REPEAT_LIMIT = '0';

installNodeHttpCompatibility();

refuseRunningStation();

// Only jsdom suites need Testing Library. A short per-test timeout can
// override the scaled Vitest default. Leave time for waitFor and findBy*
// to report the missing element before Vitest ends the test.
if (typeof document !== 'undefined') {
  const { configure, getConfig } = await import('@testing-library/dom');
  const { beforeEach } = await import('vitest');
  configure({ asyncUtilTimeout: domWaitMs });
  beforeEach(({ task }) => {
    if (task.timeout <= 0) return;
    const { asyncUtilTimeout } = getConfig();
    // Reserve one second for diagnostics, at most half of a short test.
    const margin = Math.min(1_000, task.timeout / 2);
    const limit = Math.floor(task.timeout - margin);
    if (asyncUtilTimeout <= limit) return;
    configure({ asyncUtilTimeout: limit });
    return () => configure({ asyncUtilTimeout });
  });
}

/**
 * Give every test file an isolated Station root and runtime home.
 *
 * `setupFiles` runs once per test file inside a pooled worker, so a
 * `process.on('exit')` cleanup only ever fires when that worker finally exits —
 * and vitest routinely tears workers down with a signal instead. The result was
 * one leaked directory per test file, forever: this machine had accumulated
 * 220,022 of them.
 *
 * The homes now live under a single run-scoped root that `globalSetup`'s
 * teardown removes wholesale from the main vitest process, which does exit
 * cleanly. The per-worker handler stays as best-effort cleanup for the common
 * case.
 *
 * That root must be this run's own, never a path shared with another vitest
 * process — a shared root means a sibling run's teardown deletes these homes
 * mid-test. `globalSetup` supplies a per-process root; the fallback below only
 * applies when this file is loaded without it, and is made unique for the same
 * reason.
 */
const suppliedRunRoot = process.env.STATION_VITEST_RUN_ROOT;
const runRoot =
  suppliedRunRoot ?? join(stationTempRoot(), `vitest-orphan-${process.pid}`);
mkdirSync(runRoot, { recursive: true });

/**
 * Point the OS temp dir itself at the run root (#2534).
 *
 * #2538 moved 13 leak-prone suites to `trackTempDirs()` (which removes in an
 * after-hook) and froze everything else with a per-file ratchet
 * (`scripts/test-temp-dir-ratchet.mjs`) — frozen, not fixed: ~1,982 raw
 * `mkdtemp`/`mkdtempSync` calls remain across ~760 files, and an aliased
 * import or a `promisify(mkdtemp)` adds calls the ratchet cannot even see.
 * Every one of those resolves its base directory through `os.tmpdir()`,
 * which reads `TMPDIR` (`TEMP`/`TMP` on Windows) fresh on every call. Setting
 * those here, before any test file's own code runs, routes every raw call
 * into the run root without migrating a single one: nothing the ratchet
 * counts changes, but nothing it counts can reach the shared per-user temp
 * dir either. `globalSetup`'s teardown removes the run root wholesale (or
 * the day-old sweep reclaims it if teardown loses the race), so anything a
 * raw call drops inside is cleaned up the same way a tracked directory is.
 *
 * This runs inside the worker itself — a `setupFiles` mutation of its own
 * `process.env`, not a value vitest has to propagate across the fork/thread
 * boundary from `globalSetup` — so it applies regardless of pool.
 * (Empirically checked: `os.tmpdir()` read from inside a test body equals
 * this `runRoot` under the default `forks` pool.)
 *
 * Capture the real ambient temp dir FIRST, and only if nothing has already
 * (a pooled worker reuses this file across every test file it runs, so on
 * the second file `tmpdir()` would otherwise read back the redirected value
 * from the first). A couple of suites build a real AF_UNIX socket path under
 * `tmpdir()` and cannot use this run root at all: a macOS `sockaddr_un` caps
 * the whole path at 104 bytes, and `<run root>/<their own mkdtemp
 * prefix+suffix>/<socket file>` already overruns that on its own, before the
 * run root's `station/vitest-XXXXXX` nesting is even added. Those suites
 * (`task-room-acceptance-control.test.ts`,
 * `plugin-special-files-lifecycle.test.ts`) opt out via
 * `STATION_VITEST_HOST_TMPDIR` and build their socket path under the real
 * temp dir instead, same as before this change — they already register their
 * own cleanup, so nothing leaks there either.
 */
if (!process.env.STATION_VITEST_HOST_TMPDIR) {
  process.env.STATION_VITEST_HOST_TMPDIR = tmpdir();
}
process.env.TMPDIR = runRoot;
process.env.TEMP = runRoot;
process.env.TMP = runRoot;

// setupFiles runs for every test file. Always allocate a client root even
// when an individual suite deliberately supplies STATION_HOME: the latter is
// a runtime override and must never route a test to the owner's profiles.
const testRootDir = mkdtempSync(join(runRoot, 'root-'));
process.env.STATION_ROOT = testRootDir;
// Fixture stores in this worker skip per-commit fsync (see
// src-server/utils/sqlite-fixture-durability.ts, applied by sqlite-wal.ts).
// An in-process flag, not an environment variable: child processes a test
// spawns keep production durability.
enableFixtureSqliteSynchronousOffForTest();

if (!process.env.STATION_HOME) {
  const testHomeDir = join(testRootDir, 'instances', 'test');
  mkdirSync(testHomeDir, { recursive: true });
  process.env.STATION_HOME = testHomeDir;

  process.on('exit', () => {
    // With `globalSetup` there is a run-level teardown that owns the root, so
    // clean up only this home. Without one (the two example configs reuse this
    // file alone) nothing else will ever remove the root this worker invented,
    // so take the root too. Best-effort either way — as the note above says,
    // vitest often kills workers before this handler runs. What guarantees
    // reclaim is that each root is now a top-level entry under the Station
    // temp root, so the day-old sweep ages it out; the old shared `vitest`
    // directory had its mtime refreshed by every run and never aged out at
    // all, which let anything leaked inside it accumulate indefinitely.
    rmSync(suppliedRunRoot ? testRootDir : runRoot, {
      recursive: true,
      force: true,
    });
  });
}
