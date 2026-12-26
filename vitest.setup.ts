import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stationTempRoot } from '@kontourai/station-shared/temp-dir';
import { installNodeHttpCompatibility } from './packages/shared/src/node-http-compat.mjs';
import {
  preserveJobEventEnvironment,
  scrubEventScopedEnvironment,
} from './scripts/lib/ci-event-environment.mjs';
import {
  GROUP_MANIFEST_DIR_ENV,
  MANIFEST_DIR_ENV,
} from './scripts/lib/qualification-failure-manifest.mjs';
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

// The host-pressure liveness factor (#3302) scaled the timeouts this worker
// was started with; it must not also change what a test observes. Tests that
// assert a default bound would otherwise pass on an idle host and fail on a
// busy one. A test that needs a factor sets it explicitly.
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

/**
 * Testing Library's `waitFor` / `findBy*` give up after 1,000 ms by default.
 * That figure is a latency assertion nobody wrote, in the same class as the
 * inherited 5 s `testTimeout` the config below replaced (#1531): a jsdom suite
 * that mounts a real provider tree and awaits a lazy chunk can exceed one
 * second on a loaded runner while being entirely correct, and the corpus has
 * 261 files that wait this way. The wait now scales with the test budget --
 * a genuine hang still fails inside `testTimeout`, just not in the time it
 * takes a busy machine to do real work.
 *
 * Only under jsdom: the DOM package is not loaded for node-environment
 * suites, and importing it there would drag a DOM into every server worker.
 * Negative waits (`expect(findBy…).rejects`) pass their own shorter timeout
 * already; the ones that did not would become slower, not wrong, and the
 * corpus has none (grep'd at the time of writing).
 */
const patchedMatchMedia = new WeakSet<object>();
const pointerCaptureByElement = new WeakMap<Element, Set<number>>();

// Vitest deletes every window key it copied, in strict mode. A test that
// defines `matchMedia` without `configurable: true` leaves a property that
// delete cannot remove, and the worker exits after the tests have passed.
installDeletableMatchMediaDefines();

if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/dom');
  configure({ asyncUtilTimeout: 10_000 });
  installJsdom31TestDefaults();
}

/**
 * jsdom 31.1 added `matchMedia` and pointer capture. The suite was written
 * against 31.0, where neither existed:
 *
 * - The device stated no color-scheme preference, so System rendered dark
 *   (`systemPrefersLight` is false when the light query does not match).
 *   jsdom now answers `(prefers-color-scheme: light)` with `matches: true`.
 *   That default lives on the window prototype so a test can replace
 *   `window.matchMedia` and a later `delete` restores dark, not light.
 * - `setPointerCapture` throws `NotFoundError` for every pointer id except
 *   the mouse (1). Pinch and drag handlers call it for touch ids and used
 *   to no-op. Capture is recorded here so `hasPointerCapture` agrees with
 *   the call; jsdom still does not retarget events.
 * - `(prefers-reduced-motion: reduce)` now answers `matches: false`. The
 *   transcript jump treated a missing answer as instant while
 *   `prefersReducedMotion()` stayed false. A list with `media: 'not all'`
 *   and `matches: false` keeps both.
 */
function installJsdom31TestDefaults(): void {
  installDarkColorSchemeDefault();
  installBestEffortPointerCapture();
  installFakeTimerFrameBridge();
}

function jsdomWindow(): Window | undefined {
  const holder = globalThis as { jsdom?: { window?: Window } };
  return holder.jsdom?.window;
}

/**
 * jsdom 31 drives animation frames from one `setTimeout`. `vi.useFakeTimers`
 * replaces that timer, and restoring real timers drops it while the scheduler
 * still believes a frame is queued, so later frames never run. Tests also fake
 * `setTimeout` and then await a real frame. Drive frames from the timers
 * captured here, which fake timers do not replace.
 */
function installFakeTimerFrameBridge(): void {
  const win = jsdomWindow() as
    | (Window & {
        _document?: {
          _getInclusiveDescendantDocuments?: () => RenderingDocument[];
        };
        _renderingScheduler?: unknown;
      })
    | undefined;
  const root = win?._document;
  if (!win || !root) return;

  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingFrame = false;
  let stylePending = false;

  const documents = (): RenderingDocument[] =>
    root._getInclusiveDescendantDocuments?.() ?? [root as RenderingDocument];

  const update = () => {
    timer = null;
    const now = performance.now();
    const docs = documents();
    if (stylePending) {
      stylePending = false;
      for (const doc of docs) doc._runResizeSteps?.();
      for (const doc of docs) doc._evaluateMediaQueriesAndReportChanges?.();
    }
    if (pendingFrame) {
      pendingFrame = false;
      for (const doc of docs) doc._defaultView?._finishRenderingUpdate?.(now);
    }
  };

  const schedule = () => {
    if (timer === null) timer = nativeSetTimeout(update, 1000 / 60);
  };

  win._renderingScheduler = {
    requestFrame() {
      pendingFrame = true;
      schedule();
    },
    cancelFrame() {
      pendingFrame = false;
      if (!stylePending && timer !== null) {
        nativeClearTimeout(timer);
        timer = null;
      }
    },
    requestStyleUpdate() {
      stylePending = true;
      schedule();
    },
  };
}

type RenderingDocument = {
  _defaultView?: { _finishRenderingUpdate?: (now: number) => void };
  _runResizeSteps?: () => void;
  _evaluateMediaQueriesAndReportChanges?: () => void;
};

/**
 * Vitest's jsdom environment copies `matchMedia` onto the worker global and
 * deletes that copy during teardown. Tests replace it with
 * `Object.defineProperty`, whose descriptor defaults to non-configurable, and
 * the teardown `delete` then throws. Keep every later definition deletable.
 */
function installDeletableMatchMediaDefines(): void {
  const nativeDefine = Object.defineProperty;
  Object.defineProperty = (target, property, descriptor) => {
    if (
      property === 'matchMedia' &&
      descriptor &&
      typeof descriptor === 'object' &&
      descriptor.configurable !== true
    ) {
      descriptor = { ...descriptor, configurable: true };
    }
    return nativeDefine(target, property, descriptor);
  };
}

function installDarkColorSchemeDefault(): void {
  const owner = jsdomWindow() ?? window;
  const native = owner.matchMedia;
  if (typeof native !== 'function' || patchedMatchMedia.has(native)) return;

  function matchMedia(this: Window, query: string): MediaQueryList {
    const normalized = String(query).toLowerCase().replace(/\s+/g, '');
    if (
      normalized === '(prefers-color-scheme:light)' ||
      normalized === 'prefers-color-scheme:light'
    ) {
      return staticMediaQueryList(query, false);
    }
    if (
      normalized === '(prefers-color-scheme:dark)' ||
      normalized === 'prefers-color-scheme:dark'
    ) {
      return staticMediaQueryList(query, true);
    }
    if (
      normalized === '(prefers-reduced-motion:reduce)' ||
      normalized === 'prefers-reduced-motion:reduce'
    ) {
      return staticMediaQueryList('not all', false);
    }
    // `this` is Vitest's worker global, not the jsdom Window. jsdom rejects
    // the call unless it receives its own window.
    return native.call(jsdomWindow() ?? this, query);
  }

  patchedMatchMedia.add(matchMedia);
  Reflect.deleteProperty(window, 'matchMedia');
  const prototype = Object.getPrototypeOf(window);
  Object.defineProperty(
    prototype && prototype !== Object.prototype ? prototype : window,
    'matchMedia',
    {
      configurable: true,
      writable: true,
      value: matchMedia,
    },
  );
}

function staticMediaQueryList(media: string, matches: boolean): MediaQueryList {
  return {
    media,
    matches,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  } as MediaQueryList;
}

function installBestEffortPointerCapture(): void {
  const proto = globalThis.Element?.prototype;
  if (!proto?.setPointerCapture) return;
  if (pointerCaptureByElement.has(proto)) return;
  pointerCaptureByElement.set(proto, new Set());

  const nativeSet = proto.setPointerCapture;
  const nativeRelease = proto.releasePointerCapture;

  proto.setPointerCapture = function setPointerCapture(pointerId: number) {
    try {
      nativeSet.call(this, pointerId);
    } catch (error) {
      if (!isMissingPointer(error)) throw error;
    }
    pointersFor(this).add(pointerId);
  };

  proto.releasePointerCapture = function releasePointerCapture(
    pointerId: number,
  ) {
    pointersFor(this).delete(pointerId);
    try {
      nativeRelease.call(this, pointerId);
    } catch (error) {
      if (!isMissingPointer(error)) throw error;
    }
  };

  proto.hasPointerCapture = function hasPointerCapture(pointerId: number) {
    return pointersFor(this).has(pointerId);
  };
}

function pointersFor(element: Element): Set<number> {
  let ids = pointerCaptureByElement.get(element);
  if (!ids) {
    ids = new Set();
    pointerCaptureByElement.set(element, ids);
  }
  return ids;
}

function isMissingPointer(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotFoundError';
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
