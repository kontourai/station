import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { rmDirSyncRetrying } from '../packages/shared/src/fs-windows-compat.ts';
import { installNodeHttpCompatibility } from '../packages/shared/src/node-http-compat.mjs';
import { lookupProcessBirthFingerprint } from '../packages/shared/src/process-identity.mjs';
import {
  e2eManifest,
  getProductE2EExecutionPhases,
  getPrSmokeSpecs,
  getSpecsForSuite,
  PR_BROWSER_SMOKE_CONTRACT,
  validateE2EManifest,
} from '../tests/e2e-manifest.mjs';
import { changedPathsForGitRange } from './classify-ci-change.mjs';
import {
  accountsAbsent,
  appendStepSummary,
  formatE2EDisabledLine,
  partitionAccountDependentSpecs,
  renderAccountDisabledMarkdown,
} from './lib/account-requirement.mjs';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from './lib/bounded-capture.mjs';
import {
  assertNoHostEngines,
  assertNoHostSignIn,
  hiddenHostEnginesEnv,
} from './lib/e2e-host-engines.mjs';
import { copyBoundedE2EEvidence } from './lib/e2e-latest-evidence.mjs';
import {
  resolveE2ERunnerSelection,
  withValidatedNodePath,
} from './lib/e2e-runner-options.mjs';
import {
  findPreferredPortBlock,
  findPreferredPortOutside,
} from './lib/free-ports.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  executeOwnedProcess,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from './lib/owned-process.mjs';
import { playwrightGroup } from './lib/playwright-failure-manifest.mjs';
import {
  buildJobManifest,
  clipText,
  JOB_LABEL_ENV,
  JOB_MANIFEST_FILE,
  replaceManifestFile,
  takeManifestDirectory,
} from './lib/qualification-failure-manifest.mjs';

installNodeHttpCompatibility();

const SUPPORTED_SUITES = [
  'pr-smoke',
  'product',
  'first-run',
  'starter-clean-install',
  'smoke-live',
  'extended',
  'screenshot',
  'android',
];

export const E2E_SUITE_PORTS = Object.freeze({
  'pr-smoke': { server: 3232, ui: 5264 },
  product: { server: 3242, ui: 5274 },
  'first-run': { server: 3302, ui: 5334 },
  'starter-clean-install': { server: 3342, ui: 5374 },
  'smoke-live': { server: 3252, ui: 5284 },
  extended: { server: 3262, ui: 5294 },
  screenshot: { server: 3282, ui: 5314 },
  android: { server: 3292, ui: 5324 },
});

export function playwrightBrowsersDirectory(
  rootDir,
  configuredPath = process.env.PLAYWRIGHT_BROWSERS_PATH,
) {
  if (configuredPath && configuredPath !== '0')
    return resolve(rootDir, configuredPath);
  return join(rootDir, 'node_modules', 'playwright-core', '.local-browsers');
}

function assertPlaywrightBrowsersInstalled(rootDir) {
  const browsersDir = playwrightBrowsersDirectory(rootDir);
  const installed = existsSync(browsersDir)
    ? readdirSync(browsersDir).filter((entry) =>
        existsSync(join(browsersDir, entry, 'INSTALLATION_COMPLETE')),
      )
    : [];
  const hasChromium = installed.some((entry) => /^chromium-\d/.test(entry));
  const hasHeadlessShell = installed.some((entry) =>
    /^chromium_headless_shell-\d/.test(entry),
  );
  if (!hasChromium || !hasHeadlessShell) {
    throw new Error(
      `Playwright browsers are missing or incomplete in ${browsersDir} ` +
        `(found: ${installed.join(', ') || 'none'}). ` +
        'Install Chromium at the configured PLAYWRIGHT_BROWSERS_PATH before running E2E suites — ' +
        'failing fast here instead of letting every spec die on browserType.launch.',
    );
  }
}

function parseSuite(argv) {
  const suiteArg = argv.find((arg) => arg.startsWith('--suite='));
  const suite = suiteArg?.split('=')[1] ?? 'product';
  if (!SUPPORTED_SUITES.includes(suite)) {
    throw new Error(
      `Unknown E2E suite '${suite}'. Use ${SUPPORTED_SUITES.join(', ')}.`,
    );
  }
  return suite;
}

function shouldListSpecs(argv) {
  return argv.includes('--list') || argv.includes('--dry-run');
}

export function e2eTestResultsRoot(root, instance) {
  return join(root, 'test-results', instance);
}

/** Preserve a failing bucket's managed Playwright artifacts for the full-run pointer. */
export function retainE2EBucketFailureEvidence({
  testResultsRoot,
  evidenceRoot,
  suite,
}) {
  if (!evidenceRoot) return false;
  copyBoundedE2EEvidence(
    testResultsRoot,
    join(evidenceRoot, 'buckets', suite),
    { allowMissing: true, ignoredBasenames: ['.last-run.json', '.DS_Store'] },
  );
  return true;
}

/**
 * Settle a run whose Playwright phases started. A failed run retains its bucket
 * evidence before cleanup can reclaim the instance directory; a failed cleanup
 * retains it again, because the lease and outputs stay behind. Retention is
 * best-effort and never masks the failure it documents. Returns the cleanup
 * failure, or null when cleanup settled.
 */
export async function settleStartedE2ERun({
  runFailure,
  suite,
  retainEvidence,
  cleanUp,
}) {
  const retain = (label) => {
    try {
      retainEvidence();
    } catch (error) {
      console.error(
        `[e2e] could not retain ${suite} ${label} evidence: ${error.message}`,
      );
    }
  };
  if (runFailure) retain('failure');
  const errors = await cleanUp();
  if (errors.length === 0) return null;
  retain('cleanup-failure');
  return new Error(
    `E2E cleanup failed; retained lease and outputs: ${errors.join('; ')}`,
  );
}

const MAX_RETAINED_E2E_RESULT_ROOTS = 12;

function validE2EInstance(instance) {
  return typeof instance === 'string' && /^e2e-[a-z0-9-]+$/.test(instance);
}

export function removeE2ETestResults(root, instance) {
  if (!validE2EInstance(instance))
    throw new Error('unsafe E2E result instance');
  const parent = resolve(root, 'test-results');
  const target = resolve(e2eTestResultsRoot(root, instance));
  if (!target.startsWith(`${parent}/`))
    throw new Error('unsafe E2E result path');
  const parentInfo = lstatSync(parent, { throwIfNoEntry: false });
  if (parentInfo?.isSymbolicLink())
    throw new Error('refusing symlinked E2E result parent');
  const info = lstatSync(target, { throwIfNoEntry: false });
  if (info?.isSymbolicLink()) throw new Error('refusing symlinked E2E result');
  rmSync(target, { recursive: true, force: true });
}

/** Retain only the newest completed failure roots; active leases are fenced. */
export function sweepRetainedE2ETestResults(
  root,
  { maxRetained = MAX_RETAINED_E2E_RESULT_ROOTS } = {},
) {
  if (!Number.isSafeInteger(maxRetained) || maxRetained < 0)
    throw new Error('invalid E2E result retention bound');
  const parent = resolve(root, 'test-results');
  const parentInfo = lstatSync(parent, { throwIfNoEntry: false });
  if (!parentInfo) return 0;
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink())
    throw new Error('unsafe E2E result parent');
  const completed = readdirSync(parent, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        validE2EInstance(entry.name) &&
        !existsSync(e2eLeasePath(root, entry.name)),
    )
    .flatMap((entry) => {
      const info = lstatSync(join(parent, entry.name), {
        throwIfNoEntry: false,
      });
      return info?.isDirectory() && !info.isSymbolicLink()
        ? [{ instance: entry.name, mtimeMs: info.mtimeMs }]
        : [];
    })
    .sort(
      (left, right) =>
        right.mtimeMs - left.mtimeMs ||
        left.instance.localeCompare(right.instance),
    );
  for (const { instance } of completed.slice(maxRetained))
    removeE2ETestResults(root, instance);
  return Math.max(0, completed.length - maxRetained);
}

export function assertSupportedE2EPlatform(platform = process.platform) {
  if (platform === 'win32') {
    throw new Error(
      'Station E2E requires a POSIX host with process-group settlement; Windows needs a separately owned host lane.',
    );
  }
}

const E2E_SETTLEMENT_MS = 5_000;
export const E2E_STARTUP_DEADLINE_MS = 120_000;
export const E2E_STARTUP_DEADLINE_ENV = 'STATION_E2E_STARTUP_DEADLINE_MS';
// The CLI can spend 5s on each of two tracked process groups, then 15s on
// managed shutdown convergence. Leave bounded time for CLI startup and I/O.
const E2E_STOP_DEADLINE_MS = 45_000;
const E2E_STOP_SETTLEMENT_MS = 7_500;
const E2E_LEASE_DIRECTORY = '.kontourai/e2e-runs';
const E2E_STARTUP_CAPTURE_BYTES = 16 * 1024;
const E2E_STARTUP_FAILURE_TAIL_BYTES = 4 * 1024;

/**
 * The bound on `./station start`, with a per-host override (#3225). Start
 * always rebuilds (basis generation, server and UI bundles), so on a loaded
 * host the build alone can outrun the default and surface as a startup
 * failure. The override is a liveness bound, not a performance budget: it must
 * stay a finite positive integer of milliseconds, so a hung start still fails,
 * and a malformed value fails the run before anything launches rather than
 * silently restoring the default.
 */
export function e2eStartupDeadlineMs(env = process.env) {
  const raw = env[E2E_STARTUP_DEADLINE_ENV];
  if (raw === undefined || raw.trim() === '') return E2E_STARTUP_DEADLINE_MS;
  const value = Number(raw.trim());
  if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(value) || value <= 0)
    throw new Error(
      `${E2E_STARTUP_DEADLINE_ENV} must be a positive integer of milliseconds; got ${JSON.stringify(raw)}.`,
    );
  return value;
}

/**
 * A successful launcher exit alone is not settlement: it may have left an
 * exact descendant holding this run's temp/output paths.  Keep that fence
 * until the shared owned-process primitive can prove the group is gone.
 */
export async function settleE2EExecution(
  execution,
  processLabel,
  {
    terminate = terminateSuiteExecution,
    waitForSettlement = waitForSuiteSettlement,
  } = {},
) {
  const result = await execution.completion;
  if (!execution.isAlive()) return result;
  const cleanup = await terminate(execution, {
    processLabel,
    waitForSuiteSettlement: waitForSettlement,
    terminationGraceMs: E2E_SETTLEMENT_MS,
    terminationForceMs: E2E_SETTLEMENT_MS,
  });
  if (!cleanup.settled || cleanup.errors?.length) {
    throw new Error(
      `${processLabel} left an owned process group alive; retaining its run lease`,
    );
  }
  return result;
}

/**
 * Bounds one already-owned command without ever falling back to process-name
 * matching. A deadline still allows the shared lifecycle to send SIGTERM,
 * wait, and escalate to SIGKILL for that exact process group.
 */
export async function awaitOwnedCommandDeadline(
  execution,
  processLabel,
  {
    deadlineMs,
    terminationGraceMs = E2E_SETTLEMENT_MS,
    terminationForceMs = E2E_SETTLEMENT_MS,
    terminate = terminateSuiteExecution,
    waitForSettlement = waitForSuiteSettlement,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = {},
) {
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1)
    throw new Error('owned command deadline must be a positive integer');
  let timer;
  try {
    const outcome = await Promise.race([
      execution.completion.then((result) => ({ kind: 'completed', result })),
      new Promise((resolve) => {
        timer = setTimer(() => resolve({ kind: 'timed_out' }), deadlineMs);
        timer?.unref?.();
      }),
    ]);
    if (outcome.kind === 'completed' && !execution.isAlive())
      return outcome.result;

    const cleanup = await terminate(execution, {
      processLabel,
      waitForSuiteSettlement: waitForSettlement,
      terminationGraceMs,
      terminationForceMs,
    });
    if (!cleanup.settled || cleanup.errors?.length)
      throw new Error(
        `${processLabel}${outcome.kind === 'timed_out' ? ` timed out after ${deadlineMs}ms` : ' exited'}; exact process group did not settle, retaining diagnostics and lease`,
      );
    if (outcome.kind === 'timed_out')
      throw new Error(
        `${processLabel} timed out after ${deadlineMs}ms; exact process group settled after ${cleanup.escalated ? 'SIGTERM and SIGKILL' : 'SIGTERM'}`,
      );
    return outcome.result;
  } finally {
    if (timer !== undefined) clearTimer(timer);
  }
}

function startOwned(command, args, options = {}, processLabel = command) {
  const { env = process.env, ...spawnOverrides } = options;
  const execution = executeOwnedProcess(command, args, spawn, processLabel, {
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
    ...spawnOverrides,
    // For isolated runs the validated Node directory was already filtered.
    env:
      env.STATION_DISABLE_LOGIN_PATH_RESOLVE === '1'
        ? env
        : withValidatedNodePath(env),
  });
  // Children run in their own process groups so a crash-recovery owner can
  // target exactly one run. Register both terminal signals immediately: a
  // signal delivered while `station start` or Playwright is in flight must
  // settle that group before this runner releases its named temp/output paths.
  const onSignal = () => {
    void terminateSuiteExecution(execution, {
      processLabel,
      waitForSuiteSettlement,
      terminationGraceMs: E2E_SETTLEMENT_MS,
      terminationForceMs: E2E_SETTLEMENT_MS,
    });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  void execution.completion.finally(() => {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  });
  return execution;
}

async function run(command, args, options = {}) {
  const execution = startOwned(command, args, options, command);
  const result = await settleE2EExecution(execution, command);
  if (result.status === 0) return;
  const error = new Error(
    `${command} ${args.join(' ')} exited with ${result.status}`,
  );
  error.exitStatus = result.status;
  throw error;
}

/**
 * Each Playwright phase's report, read as soon as the phase ends: cleanup
 * removes the test-results directory before the suite returns.
 */
const e2eManifestPhases = [];

function recordE2EManifestPhase(name, reportPath, runError) {
  let report;
  let reportError;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (error) {
    reportError = error instanceof Error ? error.message : String(error);
  }
  e2eManifestPhases.push({
    name,
    report,
    reportError,
    runError,
    exitStatus: runError
      ? Number.isSafeInteger(runError.exitStatus)
        ? runError.exitStatus
        : null
      : 0,
  });
}

/**
 * The e2e job's failure manifest. The suite's own thrown error is explained
 * only when it is exactly the recorded Playwright failures; a startup,
 * cleanup or lease failure is listed as a runner phase, which never
 * explains anything.
 */
export function e2eJobManifest(
  phases,
  thrown,
  { identity, cwd = process.cwd() },
) {
  const recorded = new Set(
    phases.map((phase) => phase.runError).filter(Boolean),
  );
  const explainedThrow =
    !thrown ||
    recorded.has(thrown) ||
    (thrown instanceof AggregateError &&
      thrown.errors.length > 0 &&
      thrown.errors.every((error) => recorded.has(error)));
  return buildJobManifest({
    producer: 'e2e-suite',
    identity,
    complete: true,
    phases: [
      ...phases.map((phase) => ({
        phase: `e2e-${phase.name}`,
        exitStatus: phase.exitStatus,
        error: null,
        corpus: true,
        groups: [
          playwrightGroup(phase.report, {
            group: phase.name,
            exitStatus: phase.exitStatus,
            reportError: phase.reportError,
            cwd,
          }),
        ],
      })),
      ...(explainedThrow && phases.length > 0
        ? []
        : [
            {
              phase: 'e2e-runner',
              exitStatus: null,
              error: clipText(
                thrown
                  ? thrown instanceof Error
                    ? thrown.message
                    : String(thrown)
                  : 'the suite ran no Playwright phase',
              ),
              corpus: false,
              groups: [],
            },
          ]),
    ],
  });
}

function writeE2EManifest(directory, thrown) {
  if (!directory) return;
  try {
    let sourceSha = '';
    try {
      sourceSha = spawnSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
        windowsHide: true,
      }).stdout.trim();
    } catch {}
    const manifest = e2eJobManifest(e2eManifestPhases, thrown, {
      identity: {
        jobLabel: process.env[JOB_LABEL_ENV] ?? '',
        sourceSha,
        runId: String(process.env.GITHUB_RUN_ID ?? ''),
        runAttempt: String(process.env.GITHUB_RUN_ATTEMPT ?? ''),
      },
    });
    mkdirSync(directory, { recursive: true });
    replaceManifestFile(
      join(directory, JOB_MANIFEST_FILE),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
  } catch (error) {
    console.error(
      `[e2e] could not write the failure manifest: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function runE2EExecutionPhases(phases, execute) {
  const failures = [];
  for (const phase of phases) {
    try {
      await execute(phase);
    } catch (error) {
      failures.push({ phase: phase.name, error });
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map(({ error }) => error),
      failures
        .map(
          ({ phase, error }) =>
            `${phase}: ${error instanceof Error ? error.message : String(error)}`,
        )
        .join('; '),
    );
  }
}

function readLifecycleEvidence(path, instance, expected) {
  let descriptor;
  const events = [];
  let binding = { bytes: null, sha256: null };
  const gap = (reason) => ({
    ...binding,
    events,
    started: null,
    matched: false,
    gap: reason,
  });
  try {
    descriptor = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    if (!fstatSync(descriptor).isFile()) return gap('journal-not-regular');
    const buffer = Buffer.alloc(128 * 1024 + 1);
    const bytes = readSync(descriptor, buffer, 0, buffer.length, 0);
    if (bytes === buffer.length) return gap('journal-too-large');
    const raw = buffer.subarray(0, bytes);
    binding = {
      bytes,
      sha256: createHash('sha256').update(raw).digest('hex'),
    };
    const id = (value) =>
      typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    for (const line of raw.toString('utf8').split('\n').filter(Boolean)) {
      const event = JSON.parse(line);
      if (
        event.type !== 'started' &&
        event.type !== 'stop_intent' &&
        event.type !== 'stop_result'
      )
        continue;
      if (
        event.instanceId !== instance ||
        !id(event.bootId) ||
        !Number.isSafeInteger(event.pid) ||
        event.pid < 1 ||
        typeof event.sha !== 'string' ||
        !/^[a-f0-9]{40,64}$/.test(event.sha) ||
        (event.type !== 'started' && !id(event.operationId)) ||
        (event.type === 'stop_result' &&
          !['completed', 'already_absent', 'failed'].includes(event.result))
      )
        return gap('journal-identity-mismatch');
      if (events.length === 64) return gap('too-many-lifecycle-events');
      events.push({
        type: event.type,
        instanceId: instance,
        bootId: event.bootId,
        pid: event.pid,
        sha: event.sha,
        ...(event.type !== 'started' ? { operationId: event.operationId } : {}),
        ...(event.type === 'stop_result' ? { result: event.result } : {}),
      });
    }
    const sameIdentity = (left, right) =>
      left.instanceId === right.instanceId &&
      left.pid === right.pid &&
      left.bootId === right.bootId &&
      left.sha === right.sha;
    const starts = events.filter((event) => event.type === 'started');
    if (starts.length === 0) return gap('startup-identity-missing');
    if (
      starts.some((event, index) =>
        starts.slice(0, index).some((prior) => sameIdentity(event, prior)),
      )
    )
      return gap('duplicate-start-or-restart');
    const bootBuilds = new Set(
      events.map((event) => `${event.bootId}:${event.sha}`),
    );
    if (bootBuilds.size !== 1) return gap('conflicting-boot-or-build');
    if (
      !expected?.server ||
      !id(expected.bootId) ||
      typeof expected.sha !== 'string'
    )
      return gap('expected-server-identity-missing');
    if (
      starts.some(
        (event) =>
          event.bootId !== expected.bootId ||
          event.sha !== expected.sha ||
          (event.pid !== expected.server.pid &&
            event.pid !== expected.generation?.pid),
      )
    )
      return gap('unrecorded-start-identity');
    const intents = events.filter((event) => event.type === 'stop_intent');
    const results = events.filter((event) => event.type === 'stop_result');
    if (results.some((event) => event.result === 'failed'))
      return gap('failed-stop');
    if (intents.length === 0 && results.length === 0)
      return gap('matching-stop-pair-missing');
    if (intents.length !== 1 || results.length !== 1)
      return gap('ambiguous-or-orphan-stop');
    const [intent] = intents;
    const [result] = results;
    if (
      !intent ||
      !result ||
      !sameIdentity(intent, result) ||
      intent.operationId !== result.operationId
    )
      return gap('conflicting-stop-operation');
    const candidates = starts.filter((event) => sameIdentity(event, intent));
    const [started] = candidates;
    if (candidates.length !== 1 || !started)
      return gap('stop-identity-not-unique');
    if (
      events.indexOf(started) >= events.indexOf(intent) ||
      events.indexOf(intent) >= events.indexOf(result) ||
      starts.some((event) => events.indexOf(event) >= events.indexOf(intent))
    )
      return gap('stop-events-out-of-order');
    if (
      started.pid !== expected.server.pid ||
      started.bootId !== expected.bootId ||
      started.sha !== expected.sha
    )
      return gap('stop-does-not-match-lease-server');
    return { ...binding, events, started, matched: true, gap: null };
  } catch {
    return gap('journal-unreadable');
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function lifecycleProcessIdentity(identity) {
  if (
    !Number.isSafeInteger(identity?.pid) ||
    !Number.isSafeInteger(identity?.pgid) ||
    typeof identity?.processStart !== 'string' ||
    !/^[\x20-\x7e]{1,128}$/.test(identity.processStart)
  )
    return null;
  return {
    pid: identity.pid,
    pgid: identity.pgid,
    processStart: identity.processStart,
  };
}

function nativeCommandOutcome(value) {
  if (
    !value ||
    (value.code !== null && !Number.isInteger(value.code)) ||
    (value.signal !== null &&
      (typeof value.signal !== 'string' ||
        !/^SIG[A-Z0-9]+$/.test(value.signal))) ||
    typeof value.error !== 'boolean' ||
    (value.timedOut !== null && typeof value.timedOut !== 'boolean')
  )
    return null;
  return {
    code: value.code,
    signal: value.signal,
    error: value.error,
    timedOut: value.timedOut,
  };
}

function emitSuiteLifecycleEvidence(
  instance,
  journal,
  lease,
  start,
  stop,
  cleanup,
  attempts,
) {
  try {
    const evidence = readLifecycleEvidence(journal, instance, {
      server: lease?.daemon?.server,
      generation: lease?.daemon?.generation,
      bootId: lease?.daemon?.bootId,
      sha: start?.sha,
    });
    console.log(
      `[e2e-lifecycle] ${JSON.stringify({
        owner: 'suite',
        instance,
        roots: 'runner-owned-temp-home-and-results',
        serverPort: lease?.start?.serverPort ?? start?.serverPort ?? null,
        uiPort: lease?.start?.uiPort ?? start?.uiPort ?? null,
        runner: lifecycleProcessIdentity(lease?.runner),
        launcher: lifecycleProcessIdentity(start?.launcher),
        starterGroup: (start?.groupMembers ?? [])
          .slice(0, 64)
          .map(lifecycleProcessIdentity),
        daemon: {
          server: lifecycleProcessIdentity(lease?.daemon?.server),
          ui: lifecycleProcessIdentity(lease?.daemon?.ui),
          generation: lifecycleProcessIdentity(lease?.daemon?.generation),
        },
        start: start?.outcome ?? null,
        stop,
        attempts: attempts.map((attempt) => ({
          ordinal: attempt.ordinal,
          serverPort: attempt.serverPort,
          uiPort: attempt.uiPort,
          start: {
            state: attempt.start.state,
            code: attempt.start.code,
            nativeOutcome: nativeCommandOutcome(attempt.start.nativeOutcome),
          },
          retryKind: attempt.retryKind,
          recoveryStop: attempt.recoveryStop
            ? {
                state: attempt.recoveryStop.state,
                nativeOutcome: nativeCommandOutcome(
                  attempt.recoveryStop.nativeOutcome,
                ),
              }
            : null,
        })),
        cleanup: {
          settled: cleanup.settled,
          errorsPresent: cleanup.errors.length > 0,
        },
        identityGap:
          !lifecycleProcessIdentity(lease?.daemon?.server) ||
          !lifecycleProcessIdentity(lease?.daemon?.ui)
            ? 'daemon-identity-missing'
            : null,
        journal: evidence,
        journalDaemonMatch: Boolean(
          evidence.matched &&
            evidence.started &&
            evidence.started.pid === lease?.daemon?.server?.pid &&
            evidence.started.bootId === lease?.daemon?.bootId &&
            evidence.started.sha === start?.sha &&
            start?.outcome?.code === 0 &&
            start.outcome.signal === null &&
            !start.outcome.error &&
            start.outcome.timedOut === false &&
            stop?.code === 0 &&
            stop.signal === null &&
            !stop.error &&
            stop.timedOut === false &&
            cleanup.settled &&
            cleanup.errors.length === 0,
        ),
      })}`,
    );
  } catch {
    try {
      console.log('[e2e-lifecycle] {"owner":"suite","gap":"capture-failed"}');
    } catch {
      // Evidence output must not replace the original command outcome.
    }
  }
}

async function runWithinOwnedDeadline(
  command,
  args,
  { deadlineMs, terminationGraceMs, terminationForceMs, onOutcome, ...options },
) {
  const execution = startOwned(command, args, options, command);
  let result;
  try {
    result = await awaitOwnedCommandDeadline(execution, command, {
      deadlineMs,
      terminationGraceMs,
      terminationForceMs,
    });
  } catch (error) {
    onOutcome?.({ code: null, signal: null, error: true, timedOut: null });
    throw error;
  }
  onOutcome?.({
    code: result.status,
    signal: result.signal ?? null,
    error: Boolean(result.error),
    timedOut: false,
  });
  if (result.status === 0) return result;
  throw new Error(`${command} ${args.join(' ')} exited with ${result.status}`);
}

async function stopE2EInstance(instance, onOutcome, env) {
  // Recovery has no live suite environment to borrow.
  const recovery = env ? null : hiddenHostEnginesEnv(withValidatedNodePath());
  try {
    return await runWithinOwnedDeadline(
      './station',
      ['stop', `--instance=${instance}`],
      {
        env: env ?? recovery.env,
        deadlineMs: E2E_STOP_DEADLINE_MS,
        terminationGraceMs: E2E_STOP_SETTLEMENT_MS,
        terminationForceMs: E2E_STOP_SETTLEMENT_MS,
        onOutcome,
      },
    );
  } finally {
    if (recovery) rmSync(recovery.remove, { recursive: true, force: true });
  }
}

export function appendE2EStartupOutputTail(
  current,
  chunk,
  maxBytes = E2E_STARTUP_CAPTURE_BYTES,
) {
  const combined = `${current}${chunk.toString()}`;
  if (Buffer.byteLength(combined) <= maxBytes) return combined;
  const points = Array.from(combined);
  let tail = '';
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const next = `${points[index]}${tail}`;
    if (Buffer.byteLength(next) > maxBytes) break;
    tail = next;
  }
  return tail;
}

export function renderE2EStartupFailureTail(
  output,
  logPath,
  maxBytes = E2E_STARTUP_FAILURE_TAIL_BYTES,
) {
  const tail = appendE2EStartupOutputTail('', output, maxBytes);
  return tail
    ? ` Startup output tail:\n${tail}${logPath ? `\nServer log: ${logPath}` : ''}`
    : logPath
      ? ` Server log: ${logPath}`
      : '';
}

// Like run(), but retains only a bounded startup tail. `./station start` can
// print an entire Vite/build transcript (~19k+ bytes) before it is ready; a
// successful run needs one concise handoff, while failures still need enough
// text to classify an instance-registry collision. The owned process and
// settlement protocol is identical to run(); only presentation is different.
export async function runCapturing(
  command,
  args,
  options = {},
  deadlineMs = E2E_STARTUP_DEADLINE_MS,
) {
  const execution = startOwned(
    command,
    args,
    { ...options, stdio: ['inherit', 'pipe', 'pipe'] },
    command,
  );
  const { child } = execution;
  let output = '';
  let observedBytes = 0;
  let outputTruncated = false;
  const capture = (stream) => {
    stream.on('data', (chunk) => {
      observedBytes += Buffer.byteLength(chunk);
      const next = appendE2EStartupOutputTail(output, chunk);
      outputTruncated ||= next.length < output.length + chunk.toString().length;
      output = next;
    });
  };
  capture(child.stdout);
  capture(child.stderr);
  let result;
  try {
    result = await awaitOwnedCommandDeadline(execution, command, {
      deadlineMs,
    });
  } catch (error) {
    result = { status: 1, error };
  }
  return {
    code: result.status ?? 1,
    nativeOutcome: {
      code: result.error ? null : (result.status ?? null),
      signal: result.signal ?? null,
      error: Boolean(result.error),
      timedOut: result.error ? null : false,
    },
    output: result.error ? `${output}${String(result.error)}` : output,
    observedBytes,
    outputTruncated,
  };
}

function e2eLeasePath(root, instance) {
  return join(root, E2E_LEASE_DIRECTORY, `${instance}.json`);
}

function e2eRecoveryClaimPath(root, instance) {
  return join(root, E2E_LEASE_DIRECTORY, `.${instance}.recovery.json`);
}

function e2eLeaseLockPath(root, instance) {
  return join(root, E2E_LEASE_DIRECTORY, `.${instance}.lock`);
}

function assertLeaseDirectory(root) {
  const rootPath = resolve(root);
  // Resolve the existing root once to ensure the containment root exists;
  // `/var` -> `/private/var` aliases on macOS are legitimate, so compare
  // containment lexically from the caller's resolved worktree path below.
  realpathSync(rootPath);
  const kontourai = join(rootPath, '.kontourai');
  if (existsSync(kontourai) && lstatSync(kontourai).isSymbolicLink())
    throw new Error(`unsafe E2E lease ancestry: ${kontourai}`);
  const directory = join(root, E2E_LEASE_DIRECTORY);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error(`unsafe E2E lease directory: ${directory}`);
  try {
    chmodSync(directory, 0o700);
  } catch {
    // Windows does not provide POSIX modes.
  }
  return directory;
}

function validLease(root, leasePath, lease) {
  try {
    assertLeaseDirectory(root);
    const rootPath = resolve(root);
    if (
      !lease ||
      lease.root !== rootPath ||
      typeof lease.instance !== 'string' ||
      leasePath !== e2eLeasePath(rootPath, lease.instance)
    )
      return false;
    const expected = [
      `dist-server-${lease.instance}`,
      `dist-ui-${lease.instance}`,
    ].sort();
    if (
      !Array.isArray(lease.outputDirs) ||
      lease.outputDirs.length !== 2 ||
      [...lease.outputDirs].sort().join('\n') !== expected.join('\n')
    )
      return false;
    return true;
  } catch {
    return false;
  }
}

export function writeE2ERunLease(
  root,
  instance,
  outputDirs,
  daemon = null,
  start = null,
) {
  const directory = assertLeaseDirectory(root);
  const path = e2eLeasePath(root, instance);
  const lock = acquireE2ELeaseLock(root, instance, 'writer');
  if (!lock) throw new Error(`E2E run is locked: ${instance}`);
  try {
    const recoveryClaim = e2eRecoveryClaimPath(root, instance);
    if (existsSync(recoveryClaim))
      throw new Error(`E2E run is being recovered: ${instance}`);
    const temporary = join(directory, `.${instance}.${process.pid}.tmp`);
    writeFileSync(
      temporary,
      `${JSON.stringify({
        version: 2,
        root: resolve(root),
        instance,
        outputDirs,
        state: daemon ? 'running' : 'starting',
        runner: processIdentity(process.pid),
        daemon,
        start,
      })}\n`,
      { encoding: 'utf8', flag: 'wx', mode: 0o600 },
    );
    try {
      chmodSync(temporary, 0o600);
    } catch {
      // Windows does not provide POSIX modes.
    }
    if (!lockIsHeld(lock))
      throw new Error(`E2E run lock changed before publication: ${instance}`);
    renameSync(temporary, path);
    return path;
  } finally {
    releaseE2ELeaseLock(lock);
  }
}

function readE2ELease(root, instance) {
  return readLeaseAt(e2eLeasePath(root, instance));
}

function readLeaseAt(path) {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * On Linux, `processStart` is the `/proc` birth (field 22 + boot id), not
 * `ps -o lstart=`: under WSL2 the same live process's lstart walks backwards
 * as the guest clock is stepped (5s in 85s measured on the self-hosted
 * fleet host), which made a live daemon read as a different — or absent —
 * process. The birth is read on both sides of the `ps` snapshot so a pid
 * reused in between fails closed.
 */
export function processIdentity(
  pid,
  runPs = spawnSync,
  {
    platform = process.platform,
    birth = (target) =>
      lookupProcessBirthFingerprint(target, { platform: 'linux' }),
  } = {},
) {
  if (!Number.isInteger(pid) || pid < 1 || platform === 'win32') return null;
  const linuxBirth = platform === 'linux' ? birth(pid) : undefined;
  if (linuxBirth === null) return null;
  const observed = runPs(
    'ps',
    ['-o', 'lstart=,pgid=,stat=', '-p', String(pid)],
    {
      encoding: 'utf8',
      // lstart is locale- and TZ-shaped; pin so identity is env-independent
      // (#3049).
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
      windowsHide: true,
    },
  );
  if (observed.status !== 0) return null;
  const identity = /^(.*?)\s+(\d+)\s+(\S+)$/.exec(observed.stdout.trim());
  // A defunct process cannot own a live daemon, even before its parent reaps
  // the PID. Read birth, group and state together rather than mixing probes.
  if (!identity || identity[3].startsWith('Z')) return null;
  const pgid = Number(identity[2]);
  if (!Number.isInteger(pgid) || pgid <= 0) return null;
  if (linuxBirth !== undefined && birth(pid) !== linuxBirth) return null;
  return {
    pid,
    processStart: linuxBirth ?? identity[1].trim(),
    pgid,
  };
}

const E2E_OPERATOR_CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const E2E_UI_BOOTSTRAP_PATH = '/.well-known/station/v1/pairing/ui-bootstrap';

function isValidE2EOperatorCredential(credential) {
  return (
    typeof credential === 'string' &&
    E2E_OPERATOR_CREDENTIAL_PATTERN.test(credential) &&
    Buffer.from(credential, 'base64url').byteLength === 32
  );
}

function e2eOperatorAuthorizationHeaders(credential) {
  if (!isValidE2EOperatorCredential(credential)) {
    throw new Error('E2E operator credential is missing or malformed');
  }
  return { Authorization: `Bearer ${credential}` };
}

export function extractE2EUiBootstrapToken(output) {
  const matches = [
    ...String(output).matchAll(
      /#station-ui-bootstrap=([A-Za-z0-9_-]{43})(?:\s|$)/g,
    ),
  ];
  if (matches.length !== 1) {
    throw new Error(
      'Station startup output did not publish exactly one UI bootstrap token',
    );
  }
  return matches[0][1];
}

/**
 * Exchanges the launcher capability for the browser's session cookie, over
 * exactly the URL `station start` printed.
 *
 * The exchange goes through the UI PORT (station#3876). That is the whole
 * point of it: the printed
 * `http://127.0.0.1:<uiPort>/#station-ui-bootstrap=…` is how an operator
 * reaches their own Station, so it is the journey the `host` half of
 * `devicePresentation` has to be earned on. `POST /pairing/ui-bootstrap`
 * stamps `locality: 'home-possession'` when the caller is a browser on this
 * machine — direct, or behind Station's own UI proxy attesting a loopback
 * client and a loopback browser `Host` (`isSameMachineBrowserCaller` in
 * `src-server/runtime/routes/runtime-routes.ts`). It previously stamped only
 * the direct-socket exchange, which is why this dialled the server port and
 * why no spec was driving the real journey. A regression in that attestation
 * now reddens the host fixture's own premise assertion, on the URL a user
 * types.
 *
 * WHAT THIS DOES NOT DO, measured on a live instance rather than assumed: it
 * does not change the device class any EXISTING spec sees. `playwright.config`
 * also seeds the operator credential into Connect's vault, the SDK sends it as
 * a bearer, and the bearer is the principal the boundary binds — cookie plus
 * operator bearer reads `paired`, exactly as operator bearer alone does. So
 * the suite-wide default context is a paired device either way; what changes
 * here is only that the credential this function PUBLISHES is one a spec can
 * present ALONE to be the host.
 *
 * WHY IT CANNOT LIVE IN A SPEC. The launcher capability is single-use and a
 * fresh mint replaces the "Station local UI" device record, revoking the
 * session every concurrently running spec is holding. The runner is therefore
 * the only place a home-possession credential can be obtained; WHICH class a
 * context adopts is chosen in `tests/helpers/device-class-context.ts`, per
 * spec.
 *
 * `Origin` stays the UI origin because that is where the browser will present
 * the cookie. The dialled authority is `127.0.0.1:<uiPort>` — a loopback
 * `Host`, which is the fact the proxy attests upstream.
 */
export async function issueE2EBrowserSession({
  uiPort,
  token,
  fetchImpl = globalThis.fetch,
}) {
  if (!Number.isInteger(uiPort) || uiPort < 1 || uiPort > 65_535) {
    throw new Error('E2E UI port is invalid');
  }
  if (!isValidE2EOperatorCredential(token)) {
    throw new Error('E2E UI bootstrap token is missing or malformed');
  }
  const origin = `http://localhost:${uiPort}`;
  const response = await fetchImpl(
    `http://127.0.0.1:${uiPort}${E2E_UI_BOOTSTRAP_PATH}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
      },
      body: JSON.stringify({ token }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `E2E UI bootstrap exchange failed with HTTP ${response.status}`,
    );
  }
  const setCookie = response.headers.get('set-cookie');
  const match =
    /^station-device(?:-[a-f0-9]{16})?=([A-Za-z0-9_-]{43})(?:;|$)/.exec(
      setCookie ?? '',
    );
  if (!match || !isValidE2EOperatorCredential(match[1])) {
    throw new Error('E2E UI bootstrap response omitted a valid session cookie');
  }
  return match[1];
}

/**
 * Reads the operator credential persisted by the exact disposable Station
 * instance this run just started. The harness uses it only for protected host
 * operations, including daemon identity discovery and pairing approval.
 *
 * Throws rather than returning undefined so a missing or malformed record
 * aborts setup before any unauthenticated protected request is attempted.
 */
function readE2EOperatorCredential(root, instance, knownRegistry) {
  const registryPath = join(root, '.station', 'instances', `${instance}.json`);
  const registry =
    knownRegistry ?? JSON.parse(readFileSync(registryPath, 'utf8'));
  const home = registry?.baseDir;
  if (typeof home !== 'string' || !home) {
    throw new Error(
      `Station instance registry ${registryPath} did not publish a home directory`,
    );
  }
  let record;
  try {
    record = JSON.parse(
      readFileSync(join(home, 'security', 'environment.json'), 'utf8'),
    );
  } catch (error) {
    throw new Error(
      `Station security record under ${home} did not publish a valid operator credential`,
      { cause: error },
    );
  }
  if (!isValidE2EOperatorCredential(record?.credential)) {
    throw new Error(
      `Station security record under ${home} did not publish a valid operator credential`,
    );
  }
  return record.credential;
}

function readE2EBootstrapAuthority(root, instance) {
  const registryPath = join(root, '.station', 'instances', `${instance}.json`);
  const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
  return {
    registry,
    operatorCredential: readE2EOperatorCredential(root, instance, registry),
  };
}

/**
 * What the supervisor of a supervised E2E instance reports through its
 * control channel (`station supervisor status --json`).
 */
function readE2ESupervisorStatus(instance, run = spawnSyncBounded) {
  const result = run(
    './station',
    ['supervisor', 'status', `--instance=${instance}`, '--json'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
      windowsHide: true,
    },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `station supervisor status failed: ${String(result.error ?? result.stderr).trim()}`,
    );
  }
  return JSON.parse(result.stdout);
}

export async function discoverE2EDaemon({
  root,
  instance,
  serverPort,
  uiPort,
  bootstrapAuthority,
  fetchImpl = globalThis.fetch,
  readRegistry = (path) => JSON.parse(readFileSync(path, 'utf8')),
  readOperatorCredential = readE2EOperatorCredential,
  processIdentityFn = processIdentity,
  readSupervisorStatus = readE2ESupervisorStatus,
} = {}) {
  if (process.platform === 'win32')
    throw new Error('cannot prove exact E2E daemon identity on Windows');
  const registry =
    bootstrapAuthority?.registry ??
    readRegistry(join(root, '.station', 'instances', `${instance}.json`));
  if (
    !Number.isInteger(registry?.serverPid) ||
    !Number.isInteger(registry?.uiPid) ||
    typeof registry?.bootId !== 'string' ||
    registry?.serverFingerprint?.pid !== registry.serverPid ||
    typeof registry?.serverFingerprint?.startToken !== 'string' ||
    registry?.uiFingerprint?.pid !== registry.uiPid ||
    typeof registry?.uiFingerprint?.startToken !== 'string'
  ) {
    throw new Error(
      'Station registry did not publish daemon pid and boot identity',
    );
  }
  const credential =
    bootstrapAuthority?.operatorCredential ??
    readOperatorCredential(root, instance, registry);
  const response = await fetchImpl(
    `http://localhost:${serverPort}/api/system/identity`,
    { headers: e2eOperatorAuthorizationHeaders(credential) },
  );
  if (!response.ok)
    throw new Error('Station daemon identity endpoint is unavailable');
  const identity = await response.json();
  const uiResponse = await fetchImpl(
    `http://localhost:${uiPort}/__station/identity`,
  );
  if (!uiResponse.ok)
    throw new Error('Station UI identity endpoint is unavailable');
  const uiIdentity = await uiResponse.json();
  if (
    identity?.instanceId !== instance ||
    identity?.bootId !== registry.bootId ||
    uiIdentity?.instanceId !== instance ||
    uiIdentity?.bootId !== registry.bootId
  )
    throw new Error('Station registry and daemon boot identity differ');
  const server = processIdentityFn(registry.serverPid);
  const ui = processIdentityFn(registry.uiPid);
  if (!server?.processStart || !server.pgid || !ui?.processStart || !ui.pgid)
    throw new Error('cannot prove exact E2E daemon process identities');
  // A supervised instance records its supervisor; the core it serves through
  // is a generation in its own process group. Name both, so teardown proves
  // the generation is gone too, not only the supervisor.
  let generation = null;
  if (registry.supervised === true) {
    const status = readSupervisorStatus(instance);
    if (
      status?.supervisor?.pid !== registry.serverPid ||
      status?.supervisor?.instance !== instance ||
      status?.state !== 'serving' ||
      !Number.isInteger(status?.active?.pid)
    )
      throw new Error('Station supervisor identity differs from the registry');
    generation = processIdentityFn(status.active.pid);
    if (!generation?.processStart || !generation.pgid)
      throw new Error('cannot prove the E2E core generation identity');
  }
  return {
    server: { ...server, fingerprint: registry.serverFingerprint },
    ui: { ...ui, fingerprint: registry.uiFingerprint },
    ...(generation ? { generation } : {}),
    instanceId: instance,
    bootId: registry.bootId,
  };
}

/**
 * `platform` is injectable (like `processIdentity`'s own `platform` option)
 * so tests can exercise the Linux migration branch below from any host.
 */
export function daemonIsLive(
  daemon,
  processIdentityFn = processIdentity,
  { platform = process.platform } = {},
) {
  if (platform === 'win32' || !daemon?.server || !daemon?.ui) return true;
  return [daemon.server, daemon.ui, daemon.generation]
    .filter(Boolean)
    .some((expected) => {
      const actual = processIdentityFn(expected.pid);
      if (sameProcessIdentity(expected, actual)) return true;
      // A lease written by a pre-#2325 runner recorded an lstart-shaped
      // processStart. On Linux, `processIdentityFn` now always reports the
      // /proc birth token for a live pid, which can never equal that legacy
      // string — reading the mismatch as "dead" let the output sweep remove a
      // live daemon's dist-*-e2e-* outputs during an upgrade window (#2332
      // item 3). Re-probe once through the lstart-only lens the legacy lease
      // was written with (forcing a non-linux platform skips the birth read
      // entirely in `processIdentity`); never persisted, only used to confirm
      // liveness.
      if (
        platform === 'linux' &&
        typeof expected?.processStart === 'string' &&
        !expected.processStart.startsWith('linux:')
      ) {
        const legacy = processIdentityFn(expected.pid, undefined, {
          platform: 'darwin',
        });
        if (sameProcessIdentity(expected, legacy)) return true;
      }
      return false;
    });
}

export function canReclaimE2ELease(
  lease,
  processIdentityFn = processIdentity,
  options,
) {
  return Boolean(
    process.platform !== 'win32' &&
      Array.isArray(lease.outputDirs) &&
      lease?.daemon &&
      !daemonIsLive(lease.daemon, processIdentityFn, options),
  );
}

function sameProcessIdentity(expected, actual) {
  return Boolean(
    expected &&
      actual &&
      expected.pid === actual.pid &&
      expected.processStart === actual.processStart &&
      expected.pgid === actual.pgid,
  );
}

function readE2ELeaseLock(path) {
  try {
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink()) return null;
    return JSON.parse(readFileSync(join(path, 'owner.json'), 'utf8'));
  } catch {
    return null;
  }
}

function acquireE2ELeaseLock(root, instance, kind) {
  const path = e2eLeaseLockPath(root, instance);
  const owner = {
    version: 1,
    kind,
    token: `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    process: processIdentity(process.pid),
  };
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch {
    // Run instance ids are unique, so a lock that outlives its owner is safe
    // evidence to retain for explicit maintenance. Never transfer or delete
    // an existing lock: that would require an unsupported compare-and-rename
    // primitive and could move a live successor's lock (ABA).
    return null;
  }
  try {
    writeFileSync(join(path, 'owner.json'), `${JSON.stringify(owner)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    return { path, owner };
  } catch {
    // Only the owner whose token was just published may release this lock.
    // If publication itself failed, no contender can acquire `path` until we
    // remove this still-empty directory.
    if (!readE2ELeaseLock(path)) rmSync(path, { recursive: true, force: true });
    return null;
  }
}

function lockIsHeld(lock) {
  const owner = readE2ELeaseLock(lock.path);
  return Boolean(owner && owner.token === lock.owner.token);
}

function releaseE2ELeaseLock(lock) {
  if (!lockIsHeld(lock)) return false;
  const retiredPath = `${lock.path}.released-${lock.owner.token}`;
  try {
    // Move only the directory carrying our exact token, then delete the
    // private tombstone. A new writer can only acquire the canonical path
    // after this rename and is never a target of the deletion below.
    renameSync(lock.path, retiredPath);
    rmSync(retiredPath, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Startup writes a lease before `station start` so an interrupted runner can
 * never leave unowned build output behind. A fatal build failure can therefore
 * happen before there is a daemon identity to settle. Only that still-live
 * runner may release its own `starting` lease after it has stopped the named
 * instance; crash recovery deliberately remains daemon-only.
 */
export function canCleanStartingE2ELease(lease, runnerIdentity) {
  return Boolean(
    process.platform !== 'win32' &&
      lease?.state === 'starting' &&
      !lease.daemon &&
      sameProcessIdentity(lease.runner, runnerIdentity),
  );
}

function sameLease(expected, actual) {
  return Boolean(
    expected &&
      actual &&
      expected.root === actual.root &&
      expected.instance === actual.instance &&
      expected.state === actual.state &&
      expected.version === actual.version &&
      expected.outputDirs?.join('\n') === actual.outputDirs?.join('\n') &&
      JSON.stringify(expected.runner) === JSON.stringify(actual.runner) &&
      JSON.stringify(expected.daemon) === JSON.stringify(actual.daemon) &&
      JSON.stringify(expected.start) === JSON.stringify(actual.start),
  );
}

function removeExactLeaseAndOutputs(
  root,
  leasePath,
  lease,
  removeOutputs = true,
) {
  if (!validLease(root, leasePath, lease))
    throw new Error('unsafe E2E lease binding');
  if (!sameLease(lease, readE2ELease(root, lease.instance)))
    throw new Error('E2E lease changed before cleanup');
  const absoluteRoot = resolve(root);
  if (removeOutputs) {
    for (const output of lease.outputDirs) {
      if (typeof output !== 'string' || !/^dist-(server|ui)-e2e-/.test(output))
        throw new Error('unsafe E2E lease output path');
      const target = resolve(absoluteRoot, output);
      if (!target.startsWith(`${absoluteRoot}/`))
        throw new Error('unsafe E2E output');
      const info = lstatSync(target, { throwIfNoEntry: false });
      if (info?.isSymbolicLink())
        throw new Error(`refusing symlink output: ${target}`);
      rmDirSyncRetrying(target, { maxRetries: 3, retryDelay: 100 });
    }
  }
  const leaseInfo = lstatSync(leasePath, { throwIfNoEntry: false });
  if (!leaseInfo?.isFile() || leaseInfo.isSymbolicLink())
    throw new Error('unsafe E2E lease replacement');
  if (!sameLease(lease, readE2ELease(root, lease.instance)))
    throw new Error('E2E lease changed during cleanup');
  rmSync(leasePath, { force: true });
}

export async function cleanupE2ERun({
  root,
  leasePath,
  lease,
  stopInstance,
  processIdentityFn = processIdentity,
  runnerIdentity = processIdentityFn(process.pid),
} = {}) {
  if (!lease?.instance)
    return {
      settled: false,
      errors: [
        'E2E lease has no instance identity; retaining lease and outputs',
      ],
    };
  const lock = acquireE2ELeaseLock(
    root,
    lease.instance,
    'cleanup',
    processIdentityFn,
  );
  if (!lock)
    return {
      settled: false,
      errors: ['E2E lease is locked; retaining lease and outputs'],
    };
  const errors = [];
  try {
    if (
      !lockIsHeld(lock) ||
      !validLease(root, leasePath, lease) ||
      !sameLease(lease, readE2ELease(root, lease.instance))
    ) {
      return {
        settled: false,
        errors: [
          'E2E lease changed before cleanup; retaining lease and outputs',
        ],
      };
    }
    try {
      await stopInstance();
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    if (
      !canReclaimE2ELease(lease, processIdentityFn) &&
      !canCleanStartingE2ELease(lease, runnerIdentity)
    ) {
      errors.push(
        'E2E daemon did not prove settled; retaining lease and outputs',
      );
    }
    if (errors.length > 0) return { settled: false, errors };
    if (!lockIsHeld(lock))
      return {
        settled: false,
        errors: ['E2E lease lock changed; retaining lease and outputs'],
      };
    removeExactLeaseAndOutputs(root, leasePath, lease);
    return { settled: true, errors: [] };
  } finally {
    releaseE2ELeaseLock(lock);
  }
}

function validPort(port) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

function validStartAttempt(start) {
  return Boolean(
    start &&
      validPort(start.serverPort) &&
      validPort(start.serverPort + 2) &&
      validPort(start.serverPort + 3) &&
      validPort(start.uiPort) &&
      start.serverPort !== start.uiPort &&
      Array.isArray(start.groupMembers) &&
      start.groupMembers.every(
        (member) =>
          Number.isInteger(member?.pid) &&
          typeof member?.processStart === 'string' &&
          Number.isInteger(member?.pgid) &&
          member.pgid === start.launcher?.pgid,
      ) &&
      (start.launcher === null ||
        (Number.isInteger(start.launcher?.pid) &&
          typeof start.launcher?.processStart === 'string' &&
          Number.isInteger(start.launcher?.pgid))),
  );
}

function exactProcessIsLive(identity, processIdentityFn) {
  return Boolean(
    identity && sameProcessIdentity(identity, processIdentityFn(identity.pid)),
  );
}

function exactStarterMemberIsLive(start, processIdentityFn) {
  return Boolean(
    start?.groupMembers?.some((member) =>
      exactProcessIsLive(member, processIdentityFn),
    ),
  );
}

function knownExactProcessGroupMembers(identity, runPs = spawnSync) {
  if (!Number.isInteger(identity?.pgid) || identity.pgid < 1) return [];
  const listed = runPs('ps', ['-o', 'pid=', '-g', String(identity.pgid)], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (listed.status !== 0) return [identity];
  const members = listed.stdout
    .split(/\s+/)
    .map((value) => Number.parseInt(value, 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0)
    .map((pid) => processIdentity(pid, runPs))
    .filter((member) => member?.pgid === identity.pgid);
  return members.some((member) => sameProcessIdentity(member, identity))
    ? members
    : [identity];
}

function portIsAvailable(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function startAttemptPortsAreAvailable(
  start,
  portAvailable = portIsAvailable,
) {
  return (
    validStartAttempt(start) &&
    (
      await Promise.all([
        portAvailable(start.serverPort),
        portAvailable(start.serverPort + 2),
        portAvailable(start.serverPort + 3),
        portAvailable(start.uiPort),
      ])
    ).every(Boolean)
  );
}

export async function terminateExactStarter(
  start,
  processIdentityFn = processIdentity,
  kill = process.kill,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  const identity = start?.launcher;
  if (!identity || !exactStarterMemberIsLive(start, processIdentityFn))
    return false;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    // Once no exact recorded member remains, the numeric PGID no longer
    // authorizes any observation or another signal: it could belong to a
    // foreign reused group. The recovered ports are checked separately.
    if (!exactStarterMemberIsLive(start, processIdentityFn)) return true;
    try {
      kill(-identity.pgid, signal);
    } catch {
      return false;
    }
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(25);
      if (!exactStarterMemberIsLive(start, processIdentityFn)) return true;
    }
  }
  return false;
}

function claimRecoveryLease(root, leasePath, lease) {
  const claimPath = e2eRecoveryClaimPath(root, lease.instance);
  if (existsSync(claimPath) || !sameLease(lease, readLeaseAt(leasePath)))
    return null;
  try {
    renameSync(leasePath, claimPath);
  } catch {
    return null;
  }
  if (sameLease(lease, readLeaseAt(claimPath))) return claimPath;
  // An unrecognized claim is evidence of a concurrent or corrupt mutation.
  // Retain it rather than using a replace-capable restoration rename.
  return null;
}

function recoveryClaimIsHeld(leasePath, claimPath, lease) {
  return !existsSync(leasePath) && sameLease(lease, readLeaseAt(claimPath));
}

function releaseRecoveryClaim(leasePath, claimPath, lease) {
  if (!recoveryClaimIsHeld(leasePath, claimPath, lease)) return false;
  try {
    // link(2) fails if a canonical successor exists. Unlike rename, it can
    // never replace that successor during release.
    linkSync(claimPath, leasePath);
    rmSync(claimPath, { force: true });
    return true;
  } catch {
    return false;
  }
}

function removeClaimedLeaseAndOutputs(
  root,
  leasePath,
  claimPath,
  lease,
  removeOutputs = true,
) {
  if (!recoveryClaimIsHeld(leasePath, claimPath, lease))
    throw new Error('E2E recovery lease changed before cleanup');
  const absoluteRoot = resolve(root);
  if (removeOutputs) {
    for (const output of lease.outputDirs) {
      const target = resolve(absoluteRoot, output);
      if (!target.startsWith(`${absoluteRoot}/`))
        throw new Error('unsafe E2E output');
      const info = lstatSync(target, { throwIfNoEntry: false });
      if (info?.isSymbolicLink())
        throw new Error(`refusing symlink output: ${target}`);
      rmSync(target, { recursive: true, force: true });
    }
  }
  if (!recoveryClaimIsHeld(leasePath, claimPath, lease))
    throw new Error('E2E recovery lease changed during cleanup');
  rmSync(claimPath, { force: true });
}

/**
 * Recover a runner that died while its `station start` child was still in the
 * build/boot window. A planned-port lease is reclaimable only after the
 * original runner is gone, any recorded starter group is exactly settled, and
 * all ports that the named instance could have exposed are bindable again.
 *
 * Legacy pre-attempt leases have no port/child proof. They can only lose their
 * lease when both of their recorded outputs are already absent; this repairs
 * orphaned metadata without claiming an unknown live directory.
 */
export async function recoverInterruptedE2ELease({
  root,
  leasePath,
  lease,
  stopInstance,
  processIdentityFn = processIdentity,
  portAvailable = portIsAvailable,
  terminateStarter = terminateExactStarter,
} = {}) {
  if (
    process.platform === 'win32' ||
    !validLease(root, leasePath, lease) ||
    lease?.state !== 'starting' ||
    lease.daemon ||
    exactProcessIsLive(lease.runner, processIdentityFn)
  )
    return { reclaimed: false, removedOutputs: false };

  if (lease.start && !validStartAttempt(lease.start))
    return { reclaimed: false, removedOutputs: false };

  // A launcher-less planned attempt may have died in the spawn-to-publication
  // window while an unrecorded build child was still starting. Ports are not
  // proof during that window, so leave its lease and outputs untouched.
  if (lease.start?.launcher === null)
    return { reclaimed: false, removedOutputs: false };

  const lock = acquireE2ELeaseLock(
    root,
    lease.instance,
    'recovery',
    processIdentityFn,
  );
  if (!lock) return { reclaimed: false, removedOutputs: false };

  try {
    const claimPath = claimRecoveryLease(root, leasePath, lease);
    if (!claimPath) return { reclaimed: false, removedOutputs: false };

    if (!lease.start) {
      if (lease.outputDirs.every((output) => !existsSync(join(root, output)))) {
        removeClaimedLeaseAndOutputs(root, leasePath, claimPath, lease, false);
        return { reclaimed: true, removedOutputs: false };
      }
      releaseRecoveryClaim(leasePath, claimPath, lease);
      return { reclaimed: false, removedOutputs: false };
    }

    if (!exactStarterMemberIsLive(lease.start, processIdentityFn)) {
      if (!(await startAttemptPortsAreAvailable(lease.start, portAvailable))) {
        if (!lockIsHeld(lock))
          return { reclaimed: false, removedOutputs: false };
        releaseRecoveryClaim(leasePath, claimPath, lease);
        return { reclaimed: false, removedOutputs: false };
      }
      if (
        !lockIsHeld(lock) ||
        !recoveryClaimIsHeld(leasePath, claimPath, lease)
      )
        return { reclaimed: false, removedOutputs: false };
      removeClaimedLeaseAndOutputs(root, leasePath, claimPath, lease);
      return { reclaimed: true, removedOutputs: true };
    }

    // The shared lock fences every cooperating writer before named stop,
    // group signaling, and output deletion. The recovery claim remains a
    // durable crash record while those actions are in flight.
    if (!lockIsHeld(lock) || !recoveryClaimIsHeld(leasePath, claimPath, lease))
      return { reclaimed: false, removedOutputs: false };
    try {
      await stopInstance(lease.instance);
    } catch {
      return { reclaimed: false, removedOutputs: false };
    }
    if (!lockIsHeld(lock) || !recoveryClaimIsHeld(leasePath, claimPath, lease))
      return { reclaimed: false, removedOutputs: false };

    // A named stop is preferred, but it does not necessarily own an orphaned
    // build descendant. A process-group signal is allowed only while one of
    // the persisted member identities still matches exactly.
    if (exactStarterMemberIsLive(lease.start, processIdentityFn)) {
      if (!(await terminateStarter(lease.start, processIdentityFn)))
        return { reclaimed: false, removedOutputs: false };
    }
    if (!lockIsHeld(lock) || !recoveryClaimIsHeld(leasePath, claimPath, lease))
      return { reclaimed: false, removedOutputs: false };
    if (exactStarterMemberIsLive(lease.start, processIdentityFn))
      return { reclaimed: false, removedOutputs: false };

    if (!(await startAttemptPortsAreAvailable(lease.start, portAvailable)))
      return { reclaimed: false, removedOutputs: false };
    if (!lockIsHeld(lock) || !recoveryClaimIsHeld(leasePath, claimPath, lease))
      return { reclaimed: false, removedOutputs: false };

    removeClaimedLeaseAndOutputs(root, leasePath, claimPath, lease);
    return { reclaimed: true, removedOutputs: true };
  } finally {
    releaseE2ELeaseLock(lock);
  }
}

export async function recoverInterruptedE2ERuns({
  root = process.cwd(),
  stopInstance = stopE2EInstance,
  ...options
} = {}) {
  let entries;
  try {
    entries = readdirSync(assertLeaseDirectory(root));
  } catch {
    return 0;
  }
  let reclaimed = 0;
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const instance = entry.slice(0, -'.json'.length);
    const leasePath = e2eLeasePath(root, instance);
    const lease = readE2ELease(root, instance);
    if (!lease || lease.instance !== instance) continue;
    const result = await recoverInterruptedE2ELease({
      root,
      leasePath,
      lease,
      stopInstance,
      ...options,
    });
    if (result.reclaimed) reclaimed += 1;
  }
  return reclaimed;
}

/**
 * station#1177: classify a failed `./station start` for the retry loop.
 * - 'port-overlap': the CLI's own registry check rejected the block.
 * - 'boot-race': start proceeded but the boot-identity wait lost a port
 *   race — either another instance answered the identity poll ('managed
 *   boot identity mismatch': a concurrent session's runner bound the port
 *   between our free-port check and our bind), nothing answered at all
 *   ('fetch failed'), or the runtime reports that this exact selected server
 *   port became unavailable. These mean THIS block is contested, not that
 *   the build/config is broken — retry on the next block, exactly like an
 *   overlap rejection.
 * - 'fatal': anything else (a genuinely broken boot must abort loudly).
 */
export function classifyStartFailure(output, expectedServerPort) {
  if (/requested ports overlap another live Station instance/i.test(output)) {
    return 'port-overlap';
  }
  if (
    validPort(expectedServerPort) &&
    output.includes(
      `Port ${expectedServerPort} is already in use or unavailable.`,
    )
  ) {
    return 'boot-race';
  }
  if (
    /Timed out waiting for .*(\/api\/system\/identity|\/__station\/identity) \((managed boot identity mismatch|fetch failed)\)/i.test(
      output,
    )
  ) {
    return 'boot-race';
  }
  // The same waits, ended early because the child exited (#2805): a child
  // that lost its bind race exits, so these stay retryable as the
  // full-deadline forms above always were — unanswered, or answered by
  // another instance.
  if (
    /Station process exited before .*(\/api\/system\/identity|\/__station\/identity) answered \(fetch failed\)/i.test(
      output,
    ) ||
    /Station process exited; .*(\/api\/system\/identity|\/__station\/identity) answered as a different instance \(managed boot identity mismatch\)/i.test(
      output,
    )
  ) {
    return 'boot-race';
  }
  return 'fatal';
}

/**
 * station#1177: the start-with-retry loop, extracted for behavior tests.
 * Picks a port block near the (already jittered) preferred bias, attempts
 * `./station start`, and on a collision-classified failure (registry
 * overlap or a lost boot race) cleans up and retries on the next +30
 * block. A fatal classification aborts immediately with the CLI's own
 * message; exhaustion reports the LAST classified failure (review MED: a
 * deterministic crash misclassified as a race must not be reported as
 * "could not find a free port block" with no cause).
 */
export async function startWithPortRetry({
  label,
  logPath,
  preferredPorts,
  maxAttempts,
  pickServerPort,
  pickUiPort,
  startInstance,
  stopInstance,
  warn,
  onStarted = () => {},
  attempts = [],
}) {
  if (!Array.isArray(attempts) || attempts.length !== 0)
    throw new Error('E2E attempt records must start as an empty array');
  let lastFailure = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const serverBias = preferredPorts.server + attempt * 30;
    const uiBias = preferredPorts.ui + attempt * 30;
    const serverPort = await pickServerPort(serverBias);
    const uiPort = await pickUiPort(uiBias, serverPort);

    // The daemon writes bind errors to its own log, not necessarily CLI stdout.
    // Snapshot each attempt so a previous attempt cannot authorize a retry.
    let priorLog;
    try {
      priorLog = statSync(logPath);
    } catch {
      // A first start commonly has no log yet.
    }
    const record = {
      ordinal: attempt + 1,
      serverPort,
      uiPort,
      start: { state: 'pending', code: null, nativeOutcome: null },
      retryKind: null,
      recoveryStop: null,
    };
    attempts.push(record);
    let result;
    try {
      result = await startInstance(serverPort, uiPort);
    } catch (error) {
      record.start.state = 'threw';
      throw error;
    }
    record.start = {
      state: 'returned',
      code: Number.isInteger(result?.code) ? result.code : null,
      nativeOutcome: nativeCommandOutcome(result?.nativeOutcome),
    };
    if (result.code === 0) {
      onStarted({
        label,
        serverPort,
        uiPort,
        observedBytes: result.observedBytes ?? 0,
        outputTruncated: result.outputTruncated === true,
      });
      return { serverPort, uiPort, attempts };
    }

    let output = result.output;
    let descriptor;
    try {
      const current = statSync(logPath);
      const start =
        priorLog &&
        priorLog.ino === current.ino &&
        priorLog.dev === current.dev &&
        current.size >= priorLog.size
          ? priorLog.size
          : 0;
      const offset = Math.max(start, current.size - 16_384);
      const bytes = Buffer.alloc(current.size - offset);
      descriptor = openSync(logPath, 'r');
      const count = readSync(descriptor, bytes, 0, bytes.length, offset);
      const freshLog = bytes.subarray(0, count).toString('utf8');
      // Only the selected port's explicit bind failure is sufficient here.
      // Generic daemon errors remain fatal; the CLI classifier owns its other
      // documented retry signals.
      if (
        freshLog.includes(
          `Port ${serverPort} is already in use or unavailable.`,
        )
      ) {
        output += `\n${freshLog}`;
      }
    } catch {
      // Missing/unreadable daemon evidence cannot authorize a retry.
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
    const failureKind = classifyStartFailure(output, serverPort);
    record.retryKind = failureKind;
    if (failureKind === 'fatal') {
      throw new Error(
        `./station start failed for ${label} (exit ${result.code}) — not a port collision; aborting.` +
          renderE2EStartupFailureTail(result.output, logPath),
      );
    }
    lastFailure = { kind: failureKind, output };
    warn(
      failureKind === 'port-overlap'
        ? `[e2e] ports ${serverPort}/${uiPort} overlap a live Station instance — ` +
            `retrying on the next port block (attempt ${attempt + 1}/${maxAttempts}).`
        : `[e2e] boot lost a port race on ${serverPort}/${uiPort} (station#1177: ` +
            `a concurrent session's instance answered or claimed the port) — ` +
            `retrying on the next port block (attempt ${attempt + 1}/${maxAttempts}).`,
    );
    // A partial start may have detached the daemon already. A failed stop is
    // not best effort: continuing would reuse contested ports and outputs.
    record.recoveryStop = { state: 'pending', nativeOutcome: null };
    const retainStopOutcome = (outcome) => {
      record.recoveryStop.nativeOutcome = nativeCommandOutcome(outcome);
    };
    try {
      const outcome = await stopInstance(retainStopOutcome);
      if (record.recoveryStop.nativeOutcome === null)
        retainStopOutcome(outcome);
      record.recoveryStop.state = 'returned';
    } catch (error) {
      record.recoveryStop.state = 'threw';
      throw error;
    }
  }
  throw new Error(
    `./station start for ${label} did not survive ${maxAttempts} port-block attempts; ` +
      `last failure was '${lastFailure?.kind ?? 'unknown'}'. If this repeats ` +
      `with 'boot-race' on a quiet host, the boot itself is likely crashing` +
      (logPath ? '.' : '') +
      renderE2EStartupFailureTail(lastFailure?.output ?? '', logPath),
  );
}

/**
 * station#1177: a per-invocation jitter (whole port-block steps of 30, same
 * stepping the retry loop uses) added to the suite's preferred port bias so
 * concurrent sessions don't all herd onto the same starting block. Seedable
 * for tests; bounded so direct attempt biases stay roughly within server
 * 3232-3992 / UI 5264-6024 — bands may overlap other suites', which is safe
 * because the OS free-port check and the CLI's registry rejection both stand
 * in front of any actual bind.
 */
export function portBiasJitter(random = Math.random, suite = '') {
  // The gallery renders its host address. Prefer a stable address on its
  // isolated CI renderer; free-port allocation and overlap retries still run.
  if (suite === 'screenshot') return 0;
  const MAX_JITTER_BLOCKS = 16;
  return Math.floor(random() * (MAX_JITTER_BLOCKS + 1)) * 30;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttpOk(url, label, requestInit, fetchImpl) {
  const deadline = Date.now() + 30_000;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const response =
        requestInit === undefined
          ? await fetchImpl(url)
          : await fetchImpl(url, requestInit);
      if (response.ok) {
        return;
      }
      lastError = new Error(`${label} returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }

    await sleep(250);
  }

  throw new Error(
    `${label} did not become ready at ${url}: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

export async function waitForE2EBootstrapReady({
  serverPort,
  uiPort,
  operatorCredential,
  fetchImpl = globalThis.fetch,
} = {}) {
  const protectedRequest = {
    headers: e2eOperatorAuthorizationHeaders(operatorCredential),
  };
  await Promise.all([
    waitForHttpOk(
      `http://localhost:${serverPort}/api/system/status`,
      'API',
      protectedRequest,
      fetchImpl,
    ),
    waitForHttpOk(
      `http://localhost:${serverPort}/config/app`,
      'app config',
      protectedRequest,
      fetchImpl,
    ),
    waitForHttpOk(`http://localhost:${uiPort}/`, 'UI', undefined, fetchImpl),
  ]);
}

export async function seedE2EEngineChoice(
  baseUrl,
  operatorCredential,
  fetchImpl = globalThis.fetch,
) {
  const response = await fetchImpl(`${baseUrl}/config/app`, {
    method: 'PUT',
    headers: {
      ...e2eOperatorAuthorizationHeaders(operatorCredential),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ builtinAgentEngineConnectionId: null }),
  });
  if (!response.ok) {
    throw new Error(
      `Could not seed the ordinary-suite engine choice: HTTP ${response.status}`,
    );
  }
  const result = await response.json();
  if (result?.success !== true) {
    throw new Error(
      `Could not seed the ordinary-suite engine choice: ${result?.error ?? 'invalid response'}`,
    );
  }
}

/**
 * Record the home's first-run decision as made, for every suite but its own.
 *
 * `config-loader-app.ts` writes `firstRun.status: "pending"` exactly once, when
 * a home is CREATED, and every ordinary suite runs against a throwaway home it
 * just created. Home no longer opens anything for a `pending` home (the wizard
 * is gone) and nothing else reads the record. An ordinary suite still
 * exercises an ESTABLISHED Station, so it records the decision, the same seed
 * as `seedE2EEngineChoice` and for the same reason.
 *
 * It is recorded through `POST /config/first-run`, the one route allowed to
 * write the fact, so the server stamps its own observation and the transition
 * rule in `describeFirstRunTransitionViolation` still arbitrates it. The
 * dedicated Clean-install buckets never call this and keep the real `pending`
 * home, which is where their own first-run behaviour is proven.
 *
 * It fails loudly. A suite that could not establish this precondition would
 * otherwise fail one bucket later with a prerequisite error.
 */
export async function seedE2EFirstRunDecision(
  baseUrl,
  operatorCredential,
  fetchImpl = globalThis.fetch,
) {
  const response = await fetchImpl(`${baseUrl}/config/first-run`, {
    method: 'POST',
    headers: {
      ...e2eOperatorAuthorizationHeaders(operatorCredential),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ status: 'completed' }),
  });
  if (!response.ok) {
    throw new Error(
      `Could not settle the ordinary-suite first-run decision: HTTP ${response.status}`,
    );
  }
  const result = await response.json();
  if (result?.success !== true) {
    throw new Error(
      `Could not settle the ordinary-suite first-run decision: ${result?.error ?? 'invalid response'}`,
    );
  }
}

/**
 * Acknowledge the usage-telemetry disclosure, for every suite but its own.
 *
 * An unacknowledged disclosure is offered on Home and on every route, so an
 * ordinary suite that lands on a fresh home would otherwise meet it over the
 * surface it measures. `STATION_E2E_SYSTEM_STATUS_READY=1` keeps the setup
 * guidance away, which is the other condition the disclosure waits on.
 *
 * Acknowledged through the product's own route so the service records it the
 * way the modal's "I understand" does, rather than by writing the home. The
 * Clean-install buckets never call this: there the disclosure is part of the
 * first run, and proving it is their job.
 */
export async function seedE2EUsageTelemetryDisclosure(
  baseUrl,
  operatorCredential,
  fetchImpl = globalThis.fetch,
) {
  const disclosureResponse = await fetchImpl(
    `${baseUrl}/api/usage-telemetry/disclosure`,
    { headers: e2eOperatorAuthorizationHeaders(operatorCredential) },
  );
  if (!disclosureResponse.ok)
    throw new Error(
      `Could not read the ordinary-suite usage-telemetry disclosure: HTTP ${disclosureResponse.status}`,
    );
  const disclosure = await disclosureResponse.json();
  if (
    disclosure?.success !== true ||
    disclosure?.data?.acknowledgementProtocol !== 2 ||
    typeof disclosure?.data?.inventoryRevision !== 'string' ||
    !disclosure.data.inventoryRevision
  )
    throw new Error(
      'Could not read a supported ordinary-suite usage-telemetry disclosure',
    );
  const response = await fetchImpl(
    `${baseUrl}/api/usage-telemetry/disclosure/acknowledgements`,
    {
      method: 'POST',
      headers: {
        ...e2eOperatorAuthorizationHeaders(operatorCredential),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        acknowledgementProtocol: 2,
        inventoryRevision: disclosure.data.inventoryRevision,
      }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Could not acknowledge the ordinary-suite usage-telemetry disclosure: HTTP ${response.status}`,
    );
  }
  const result = await response.json();
  if (
    result?.success !== true ||
    result?.data?.acknowledged !== true ||
    result?.data?.inventoryRevision !== disclosure.data.inventoryRevision
  ) {
    throw new Error(
      'Could not acknowledge the ordinary-suite usage-telemetry disclosure: the service did not report it acknowledged',
    );
  }
}

export function isCleanInstallE2ESuite(suite) {
  return suite === 'first-run' || suite === 'starter-clean-install';
}

function isHumanOnlyTaskRecoverySelection(suite, selectedSpecs) {
  return (
    suite === 'smoke-live' &&
    selectedSpecs?.length === 1 &&
    selectedSpecs[0] === 'tests/task-room-reload-recovery.spec.ts'
  );
}

/**
 * Keep clean-install proof independent from any telemetry configuration in the
 * invoking shell. Empty endpoints prevent both direct product telemetry and
 * OTLP exports; the explicit enablement flag also proves the product's own
 * disabled path rather than merely relying on absent configuration.
 */
export function suiteStationE2EEnv(suite, selectedSpecs = undefined) {
  // station#4464 arbiter rule, same shape as `STATION_E2E_SCREENS` below: an
  // EXPLICIT key in every branch, never a conditional spread. Both consumers
  // spread this after `...process.env`, so a stray `STATION_E2E_MUSE_PROVIDER`
  // already sitting in the runner's own environment would otherwise survive
  // into a suite that never asked for it. `undefined` is not stringified —
  // Node's `spawn` omits any key whose value is `undefined` — so the
  // non-smoke-live suites hand the child no such variable at all.
  const humanOnly = isHumanOnlyTaskRecoverySelection(suite, selectedSpecs);
  const museProvider =
    suite === 'smoke-live' && !humanOnly ? SMOKE_LIVE_MUSE_PROVIDER : undefined;
  // #875: explicit in every branch for the same inherited-environment reason
  // as the Muse override. Only the screenshot and clean-install servers
  // request suppression, so engines installed on the host never reach them;
  // the server still requires its temp-home + matching e2e instance
  // conjunction before honoring this value.
  const suppressNativeEngineAdoption =
    suite === 'screenshot' || isCleanInstallE2ESuite(suite) ? '1' : undefined;
  if (suite === 'starter-clean-install') {
    return {
      STATION_E2E_FIRST_RUN: '1',
      STATION_TELEMETRY_ENABLED: 'false',
      STATION_TELEMETRY_ENDPOINT: '',
      STATION_USAGE_TELEMETRY_KEY: '',
      OTEL_EXPORTER_OTLP_ENDPOINT: '',
      STATION_TELEMETRY_API_KEY: '',
      STATION_E2E_MUSE_PROVIDER: museProvider,
      STATION_E2E_SUPPRESS_NATIVE_ENGINE_ADOPTION: suppressNativeEngineAdoption,
    };
  }
  if (suite === 'first-run')
    return {
      STATION_E2E_FIRST_RUN: '1',
      STATION_E2E_MUSE_PROVIDER: museProvider,
      STATION_E2E_SUPPRESS_NATIVE_ENGINE_ADOPTION: suppressNativeEngineAdoption,
    };
  // #5702: an established user has already answered usage sharing. Lite sends
  // nothing until a choice is confirmed, so without one the prompt stays
  // outstanding over every screen. An explicit environment tier is a
  // confirmed choice; first-run suites keep the prompt to prove onboarding.
  return {
    STATION_E2E_SYSTEM_STATUS_READY: humanOnly ? undefined : '1',
    STATION_E2E_MUSE_PROVIDER: museProvider,
    STATION_E2E_SUPPRESS_NATIVE_ENGINE_ADOPTION: suppressNativeEngineAdoption,
    STATION_TELEMETRY_TIER: 'off',
  };
}

/**
 * #550 — what makes `agents-new-muse-echo-turn.spec.ts` runnable.
 *
 * Station has never passed `--provider` to `muse exec`, so muse's own default
 * (`meta`) always applied and a muse turn cost a live Meta key plus a network
 * round trip — which is why muse was the one engine family whose create-an-
 * agent-and-run-a-turn journey was covered by nothing. `echo` is muse's OWN
 * provider for this: same event envelope, answered from the prompt alone.
 *
 * Scoped to `smoke-live` because that is the only bucket whose server runs a
 * muse turn; no other spec in it touches the muse engine, so nothing else in
 * the bucket changes behavior.
 *
 * Naming it here does not by itself authorize it. The server honors this only
 * on a runtime it can attest is disposable — a `--temp-home` under a
 * runner-owned instance id — so the same variable on a persistent home is
 * inert (`museProviderOverrideContained` in
 * `src-server/providers/adapters/muse-adapter.ts`).
 */
export const SMOKE_LIVE_MUSE_PROVIDER = 'echo';

// The portable receiver starts its own two Stations. Give only its Playwright
// phase the selected Muse path. The suite server needs no host engine.
export function portableReceiverPlaywrightEnv(specs, env = process.env) {
  return {
    STATION_TEST_MUSE_BINARY: specs.includes(
      'tests/portable-receiver-live-proof.spec.ts',
    )
      ? env.STATION_TEST_MUSE_BINARY
      : undefined,
  };
}

export function establishedUserPlaywrightEnv(suite) {
  return isCleanInstallE2ESuite(suite)
    ? {}
    : { STATION_E2E_ESTABLISHED_USER: '1' };
}

// Only the named fixture, evidence and Playwright settings are inherited.
const BROWSER_VARIABLES = [
  'PLAYWRIGHT_BROWSERS_PATH',
  'STATION_E2E_GALLERY_DIR',
  'STATION_E2E_OUTPUT_DIR',
  'STATION_E2E_RUN_ID',
  'STATION_E2E_UI_DIR',
  'STATION_E2E_SEED_REGRESSION',
  'STATION_E2E_SPACING_DIR',
  'STATION_E2E_SPACING_WIDTHS',
  'STATION_REQUIRE_CHROMIUM',
  'STATION_UI_JOURNEY_BROWSER',
  'STATION_UI_JOURNEY_RESULTS',
  'BROWSER_SPECS_RESULTS',
  'STATION_CRITICAL_BROWSER_REPORT',
  'STATION_CRITICAL_BROWSER_SPECS',
  'STATION_REQUIRED_SOURCE_SHA',
  'STATION_JOURNEY_BUILD_PROVENANCE',
  'STATION_JOURNEY_MOTION',
  'STATION_JOURNEY_PROFILE_DIR',
  'STATION_DAILY_DRIVER_UI_OBSERVATION_PATH',
  'STATION_DAILY_DRIVER_UI_OBSERVATION_WRAPPER',
  'STATION_DAILY_DRIVER_UI_SOURCE_REVISION',
  'STATION_DAILY_DRIVER_SCENARIO_OBSERVATION_DIR',
  'STATION_DAILY_DRIVER_SCENARIO_OBSERVATION_WRAPPER',
  'STATION_DAILY_DRIVER_SCENARIO_SOURCE_REVISION',
  'STATION_BOOT_FILMSTRIP',
  'STATION_BOOT_SLOW',
  'STATION_BOOT_SURVEY',
  'STATION_GUEST_AGENT_PILOT_MODEL',
  'STATION_MUSE_LAUNCH_LOG',
  'STATION_PERFORMANCE_BRIEF_FUNCTIONAL',
  'STATION_PERFORMANCE_ONE_HOUR_REFERENCE',
  'STATION_PERFORMANCE_REPORT_OUTPUT',
  'STATION_PERFORMANCE_WORK_BOARD_REFERENCE',
  'MACHINE_HANDOFF_SHOT_DIR',
  'PORTABLE_PROOF_ARTIFACT_DIR',
  'STATION_AGENT_EDITOR_EVIDENCE_DIR',
  'STATION_CLIENT_AUTHORITY_EVIDENCE_DIR',
  'STATION_COMPOSER_EVIDENCE_DIR',
  'STATION_GUEST_ACCEPTANCE_EVIDENCE_DIR',
  'STATION_GUIDED_SETUP_CAPTURE_DIR',
  'STATION_INBOX_SCREENSHOT_DIR',
  'STATION_NOTIFICATION_DEEP_LINK_EVIDENCE_DIR',
  'STATION_NOTIFICATION_EVIDENCE_DIR',
  'STATION_REPLAY_EVIDENCE_DIR',
  'STATION_REVIEW_SHOTS_DIR',
  'STATION_ROOM_MEMBER_SHOTS_DIR',
  'STATION_S4_SHOT_DIR',
  'STATION_TASK_CODE_REVIEW_SHOTS',
  'STATION_UI_EVIDENCE_DIR',
  'STATION_UI_REVIEW_SCREENSHOT_DIR',
];

/** History always uses fixture roots, including on an authorized live server. */
export function e2eProviderConfigEnv(roots, host = undefined) {
  return {
    STATION_EXTERNAL_CLAUDE_SOURCE_ROOT: roots.claude,
    STATION_EXTERNAL_CODEX_SOURCE_ROOT: roots.codex,
    STATION_EXTERNAL_OPENCODE_SOURCE_ROOT: roots.opencode,
    STATION_EXTERNAL_GROK_SOURCE_ROOT: roots.grok,
    CLAUDE_CONFIG_DIR: host ? host.CLAUDE_CONFIG_DIR : roots.claude,
    CODEX_HOME: host ? host.CODEX_HOME : roots.codex,
    // #3467: the Grok session source prefers STATION_EXTERNAL_GROK_SOURCE_ROOT,
    // but GROK_HOME is isolated too so nothing falls back to the real home.
    GROK_HOME: host ? host.GROK_HOME : roots.grok,
  };
}

/**
 * Reclaim build output left behind by interrupted runs.
 *
 * A suite run builds into `dist-server-<instance>` / `dist-ui-<instance>`, named
 * for a per-run instance id, and removes them in its `finally`. That works when
 * the run finishes — but a run killed by Ctrl-C, a CI timeout, or a `pkill`
 * never reaches `finally`, and its two builds stay forever. 116 of them holding
 * 1.4 GB had accumulated in one checkout.
 *
 * The cost is not disk. That much churn keeps FSEvents and Spotlight saturated —
 * observed at 135% CPU with eight mdworker processes on a 15-core machine — and
 * Playwright's actionability check waits for an element to stop moving between
 * frames. On a machine in that state it times out, so specs fail with
 * `locator.click`/`locator.fill` timeouts that look exactly like flakiness and
 * are not.
 *
 * Cleanup in `finally` cannot fix this, because the case that produces the
 * debris is the one where `finally` does not run. Sweeping at startup is the
 * shape that self-heals — the same reason vitest's temp-home root is swept in
 * `globalSetup` rather than trusted to a per-worker exit handler.
 *
 * Age-based, so a concurrently running sibling suite is never touched: its
 * directories were created seconds ago, far inside the threshold.
 */
export function sweepInterruptedBuildDirs(
  root = process.cwd(),
  maxAgeMs = 6 * 60 * 60 * 1000,
  now = Date.now(),
) {
  let reclaimed = 0;
  let entries;
  try {
    entries = readdirSync(root);
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!/^dist-(server|ui)-e2e-/.test(entry)) continue;
    const path = join(root, entry);
    let info;
    try {
      info = statSync(path);
    } catch {
      continue;
    }
    if (now - info.mtimeMs < maxAgeMs) continue;
    // Legacy age-only sweeping could reclaim a directory belonging to a
    // paused sibling process (or another worktree copied into this root).
    // New runs publish an exact owner identity before `station start`; only
    // a dead, root-bound lease authorizes recovery of its named outputs.
    const instance = entry.replace(/^dist-(?:server|ui)-/, '');
    const lock = acquireE2ELeaseLock(root, instance, 'sweep');
    if (!lock) continue;
    try {
      const leasePath = e2eLeasePath(root, instance);
      const lease = readE2ELease(root, instance);
      if (
        !lockIsHeld(lock) ||
        !lease ||
        !validLease(root, leasePath, lease) ||
        !sameLease(lease, readE2ELease(root, instance)) ||
        !lease.outputDirs.includes(entry) ||
        !canReclaimE2ELease(lease)
      )
        continue;
      rmSync(path, { recursive: true, force: true });
      reclaimed += 1;
      if (
        lease.outputDirs.every((output) => !existsSync(join(root, output))) &&
        lockIsHeld(lock) &&
        sameLease(lease, readE2ELease(root, instance))
      ) {
        const leaseInfo = lstatSync(leasePath, { throwIfNoEntry: false });
        if (leaseInfo?.isFile() && !leaseInfo.isSymbolicLink())
          rmSync(leasePath);
      }
    } finally {
      releaseE2ELeaseLock(lock);
    }
  }
  return reclaimed;
}

class AccountSelectionError extends Error {}

/**
 * Drop specs that declare `requiresAccount` when this host has no account
 * (CI, until #2318), or that would send real turns nobody asked for, BEFORE
 * any Station boots, and say so where a reader of
 * the run will look: the log, a machine line the coverage coordinator folds
 * into its report, and the job's step summary.
 */
export function selectAccountRunnableSpecs(
  suite,
  specs,
  {
    env = process.env,
    log = console.log,
    manifest = e2eManifest,
    explicit = false,
  } = {},
) {
  const account =
    explicit &&
    manifest.find(
      (entry) => entry.requiresAccount && specs.includes(entry.path),
    );
  if (account) {
    if (suite !== 'smoke-live' || specs.length !== 1)
      throw new AccountSelectionError(
        'Run the account spec alone in smoke-live.',
      );
    if (env.STATION_E2E_HOST_SPEC !== account.path)
      throw new AccountSelectionError(
        `Host sign-in requires STATION_E2E_HOST_SPEC=${account.path} for this spec.`,
      );
    if (
      accountsAbsent(env) ||
      (account.sendsRealTurns && env.STATION_CI_ACCOUNTS !== 'present')
    )
      throw new AccountSelectionError(
        'This spec needs a signed-in account and STATION_CI_ACCOUNTS=present.',
      );
  }
  const useHostEngines = Boolean(account);
  const { runnable, disabled } = partitionAccountDependentSpecs(
    specs,
    manifest,
    env,
    useHostEngines
      ? undefined
      : 'host sign-in requires one named account spec and its separate opt-in',
  );
  if (disabled.length > 0) {
    log(
      `[e2e] ${suite}: ${disabled.length} spec(s) not run — ${disabled[0].reason}:`,
    );
    for (const entry of disabled) {
      log(`[e2e]   DISABLED ${entry.path} (requires ${entry.requires})`);
      log(formatE2EDisabledLine(suite, entry));
    }
    appendStepSummary(
      renderAccountDisabledMarkdown(
        disabled.map((entry) => ({
          name: `${suite}: ${entry.path}`,
          requires: entry.requires,
        })),
        disabled[0].reason,
      ),
      env,
    );
  }
  return { runnable, disabled, useHostEngines };
}

/**
 * The smoke for the change since `STATION_PR_SMOKE_BASE`. Without a base (a
 * local or Nightly run) it is the standing journeys; a base that cannot be
 * compared runs everything.
 */
export function prSmokeSpecsForRun({
  base = process.env.STATION_PR_SMOKE_BASE,
  cwd = process.cwd(),
} = {}) {
  if (!base) return getSpecsForSuite('pr-smoke');
  let changed = null;
  try {
    const after = execFileSyncBounded('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    changed = changedPathsForGitRange({
      before: base,
      after,
      mode: 'candidate',
      cwd,
    });
  } catch (error) {
    console.error(
      `[e2e] pr-smoke: cannot compare with ${base}, so every journey runs: ${error instanceof Error ? error.message : error}`,
    );
  }
  return getPrSmokeSpecs(changed);
}

async function main() {
  const argv = process.argv.slice(2);
  const suite = parseSuite(argv);
  const manifestResult = validateE2EManifest({
    rootDir: process.cwd(),
    readFile: (filePath) => readFileSync(filePath, 'utf8'),
  });
  if (!manifestResult.valid) {
    throw new Error(
      `E2E manifest is invalid:\n${manifestResult.errors.join('\n')}`,
    );
  }
  const suiteSpecs =
    suite === 'pr-smoke' ? prSmokeSpecsForRun() : getSpecsForSuite(suite);
  const {
    specs: selectedSpecs,
    grep,
    screens,
  } = resolveE2ERunnerSelection(argv, suite, suiteSpecs);
  if (selectedSpecs.length === 0) {
    throw new Error(`E2E suite '${suite}' has no specs.`);
  }
  if (shouldListSpecs(argv)) {
    console.log(
      JSON.stringify(
        { suite, specs: selectedSpecs, ...(grep ? { grep } : {}) },
        null,
        2,
      ),
    );
    return;
  }
  const { runnable: specs, useHostEngines } = selectAccountRunnableSpecs(
    suite,
    selectedSpecs,
    {
      explicit: argv.some((arg) => arg.startsWith('--spec=')),
    },
  );
  if (specs.length === 0) {
    console.log(
      `[e2e] ${suite}: every selected spec requires an account; nothing to run.`,
    );
    return;
  }
  const humanOnly = isHumanOnlyTaskRecoverySelection(suite, specs);
  const stationE2EEnv = suiteStationE2EEnv(suite, specs);
  assertSupportedE2EPlatform();
  const startupDeadlineMs = e2eStartupDeadlineMs();
  assertPlaywrightBrowsersInstalled(process.cwd());
  if (!humanOnly) {
    const prunedResults = sweepRetainedE2ETestResults(process.cwd());
    if (prunedResults > 0)
      console.log(
        `[e2e] pruned ${prunedResults} retained Playwright result root(s)`,
      );
    const recovered = await recoverInterruptedE2ERuns();
    const reclaimed = sweepInterruptedBuildDirs();
    const recoveredCount = recovered + reclaimed;
    if (recoveredCount > 0) {
      console.log(
        `[e2e] reclaimed ${recoveredCount} interrupted E2E run${recoveredCount === 1 ? '' : 's'}`,
      );
    }
  }
  // CROSS-FILE COUPLE — three server-side containment gates transcribe this
  // exact `e2e-${suite}-${Date.now()}-${base36}` shape as a regex and treat a
  // match as evidence of a disposable runner-owned runtime; change them
  // together with any change here:
  //   - `src-server/providers/adapters/muse-adapter.ts`'s
  //     MUSE_E2E_SMOKE_LIVE_INSTANCE (#550)
  //   - `src-server/services/infra/resource-posture.ts`'s
  //     STARTER_CLEAN_INSTALL_INSTANCE
  //   - `src-server/runtime/bootstrap/native-engine-adoption.ts`'s
  //     SCREENSHOT_E2E_INSTANCE (#875)
  // Nothing fails if they drift; the affected suite simply stops getting the
  // behavior it asks for, which is safe but reads as a mystery.
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const instance = `e2e-${suite}-${suffix}`;
  const outputDirs = [`dist-server-${instance}`, `dist-ui-${instance}`];
  // Keep Playwright's managed artifacts and explicit testInfo.outputPath()
  // screenshots inside this exact runner instance. The shared test-results/
  // parent remains the coordinator's owned artifact root, while concurrent
  // product/extended/light buckets never write the same child directory.
  const testResultsRoot = e2eTestResultsRoot(process.cwd(), instance);
  mkdirSync(testResultsRoot, { recursive: true, mode: 0o700 });
  chmodSync(testResultsRoot, 0o700);
  let runLease = writeE2ERunLease(process.cwd(), instance, outputDirs);
  let lease = readE2ELease(process.cwd(), instance);
  let daemon = null;
  let operatorCredential = null;
  let browserSessionCredential = null;
  let stationHome = null;
  // The Station CLI rejects a shared/root-owned log directory such as `/tmp`.
  // Keep startup diagnostics in the instance-owned Playwright artifact root so
  // hosted CI is secure and failures remain uploadable.
  const serverLog = join(testResultsRoot, 'station.log');
  const lifecycleJournal = join(testResultsRoot, 'lifecycle.ndjson');
  let lifecycleStart = null;
  let lifecycleStop = null;
  const lifecycleAttempts = [];
  const stopWithEvidence = async (onOutcome) => {
    lifecycleStop = null;
    await stopE2EInstance(
      instance,
      (outcome) => {
        lifecycleStop = nativeCommandOutcome(outcome);
        onOutcome?.(lifecycleStop);
      },
      childEnv,
    );
    return lifecycleStop;
  };
  // Fixture writers and external-session readers share isolated history roots.
  // The live server can retain CLI authentication without importing host history.
  const claudeConfigDir = mkdtempSync(join(tmpdir(), `${instance}-claude-`));
  const codexConfigDir = mkdtempSync(join(tmpdir(), `${instance}-codex-`));
  const openCodeDataDir = mkdtempSync(join(tmpdir(), `${instance}-opencode-`));
  const grokHomeDir = mkdtempSync(join(tmpdir(), `${instance}-grok-`));
  const hiddenEngines = useHostEngines
    ? null
    : hiddenHostEnginesEnv(
        withValidatedNodePath(),
        undefined,
        BROWSER_VARIABLES,
      );
  const childEnv = hiddenEngines?.env ?? {
    ...process.env,
    STATION_E2E_HOST_SPEC: undefined,
  };
  const roots = {
    claude: claudeConfigDir,
    codex: codexConfigDir,
    opencode: openCodeDataDir,
    grok: grokHomeDir,
  };
  const suitePorts = E2E_SUITE_PORTS[suite];
  // station#1177: de-herd concurrent sessions off the shared preferred block.
  const jitter = portBiasJitter(Math.random, suite);
  const preferredPorts = {
    server: suitePorts.server + jitter,
    ui: suitePorts.ui + jitter,
  };

  // Start with retry-on-overlap: pick an OS-free port block, try to start, and
  // if `./station start` rejects because the block overlaps a live sibling's
  // registry reservation, bump the preferred start and pick a fresh block.
  // This lets the full contract run even when a sibling instance (e.g.
  // agent-smoke on the default 3242/5274 product-bucket ports) is live.
  const MAX_START_ATTEMPTS = 8;
  let started;
  let runFailure = null;
  let cleanupFailure = null;
  try {
    // The Actions container mounts the checkout under another UID. Its
    // original HOME trusts that mount, but the suite must not inherit the
    // host's Git config or credentials. Reset any system-wide exceptions.
    if (hiddenEngines && process.env.GITHUB_ACTIONS === 'true') {
      const checkout = realpathSync(process.cwd());
      if (
        process.env.GITHUB_WORKSPACE === checkout &&
        !checkout.endsWith('/*')
      ) {
        writeFileSync(
          join(childEnv.HOME, '.gitconfig'),
          `[safe]\n\tdirectory =\n\tdirectory = ${JSON.stringify(checkout)}\n`,
          { flag: 'wx', mode: 0o600 },
        );
      }
    }
    started = await startWithPortRetry({
      label: instance,
      logPath: serverLog,
      preferredPorts,
      maxAttempts: MAX_START_ATTEMPTS,
      attempts: lifecycleAttempts,
      pickServerPort: (bias) => findPreferredPortBlock(bias, 3),
      pickUiPort: (bias, chosenServerPort) =>
        findPreferredPortOutside(bias, chosenServerPort, 3),
      startInstance: async (chosenServerPort, chosenUiPort) => {
        const start = {
          serverPort: chosenServerPort,
          uiPort: chosenUiPort,
          launcher: null,
          groupMembers: [],
        };
        runLease = writeE2ERunLease(
          process.cwd(),
          instance,
          outputDirs,
          null,
          start,
        );
        lease = readE2ELease(process.cwd(), instance);
        let groupSampler;
        let groupSamplingFailure = null;
        lifecycleStart = { ...start, outcome: null };
        try {
          const result = await runCapturing(
            './station',
            [
              'start',
              `--instance=${instance}`,
              '--temp-home',
              '--clean',
              '--force',
              `--port=${chosenServerPort}`,
              `--ui-port=${chosenUiPort}`,
              `--log=${serverLog}`,
              `--lifecycle-journal=${lifecycleJournal}`,
            ],
            {
              // The selected status mode must reach the SERVER, not just
              // Playwright: ordinary suites bypass setup, while the dedicated
              // first-run suite intentionally boots with no host-discovered
              // provider.
              env: {
                ...childEnv,
                // Scrubbed, not merely assumed absent (#2091).
                // `tests/device-pane.spec.ts` asserts that an UNCONFIGURED
                // Station renders its setup card through the real route and
                // the real `LocalMobileDeviceHost`, which only answers
                // `not-configured` while this variable is unset. Nothing was
                // unsetting it: a developer or a runner that exports it (the
                // setup guide tells you to) turned that assertion into a
                // product-shaped failure for an environmental reason.
                // `undefined` is the erasure -- Node's `spawn` omits any key
                // whose value is `undefined`, the same mechanism the
                // STATION_E2E_SCREENS key below relies on -- and it sits
                // BEFORE the two spreads so a suite that ever does want a
                // device helper can still name one explicitly.
                STATION_MOBILE_DEVICE_HUB_URL: undefined,
                // A cloud CI host can lend its own identity to any process
                // that asks the metadata service. Station then lists that
                // account's models, is refused, and answers 500.
                AWS_EC2_METADATA_DISABLED: 'true',
                ...stationE2EEnv,
                ...e2eProviderConfigEnv(
                  roots,
                  useHostEngines ? process.env : undefined,
                ),
              },
              onSpawn: (child) => {
                const launcher = processIdentity(child.pid);
                if (!launcher)
                  throw new Error('cannot prove exact E2E starter identity');
                const persistGroupMembers = () => {
                  try {
                    runLease = writeE2ERunLease(
                      process.cwd(),
                      instance,
                      outputDirs,
                      null,
                      {
                        ...start,
                        launcher,
                        groupMembers: knownExactProcessGroupMembers(launcher),
                      },
                    );
                    lease = readE2ELease(process.cwd(), instance);
                  } catch (error) {
                    groupSamplingFailure = error;
                  }
                };
                persistGroupMembers();
                if (groupSamplingFailure) throw groupSamplingFailure;
                groupSampler = setInterval(persistGroupMembers, 25);
                groupSampler.unref?.();
              },
            },
            startupDeadlineMs,
          );
          const activeAttempt = lifecycleAttempts.at(-1);
          if (activeAttempt) {
            activeAttempt.start.nativeOutcome = nativeCommandOutcome(
              result.nativeOutcome,
            );
          }
          lifecycleStart = { ...lease?.start, outcome: result.nativeOutcome };
          if (groupSamplingFailure) throw groupSamplingFailure;
          if (result.code !== 0) return result;
          const bootstrapAuthority = readE2EBootstrapAuthority(
            process.cwd(),
            instance,
          );
          operatorCredential = bootstrapAuthority.operatorCredential;
          stationHome = bootstrapAuthority.registry.baseDir;
          lifecycleStart.sha = bootstrapAuthority.registry.build?.sha ?? null;
          daemon = await discoverE2EDaemon({
            root: process.cwd(),
            instance,
            serverPort: chosenServerPort,
            uiPort: chosenUiPort,
            bootstrapAuthority,
          });
          browserSessionCredential = await issueE2EBrowserSession({
            uiPort: chosenUiPort,
            token: extractE2EUiBootstrapToken(result.output),
          });
          runLease = writeE2ERunLease(
            process.cwd(),
            instance,
            outputDirs,
            daemon,
          );
          lease = readE2ELease(process.cwd(), instance);
          return result;
        } finally {
          if (groupSampler) clearInterval(groupSampler);
        }
      },
      stopInstance: stopWithEvidence,
      warn: (message) => console.warn(message),
      onStarted: ({ serverPort, uiPort, observedBytes, outputTruncated }) => {
        console.log(
          `[e2e] ${instance} started on ${serverPort}/${uiPort}; ` +
            `startup output suppressed (${observedBytes} byte(s) observed${outputTruncated ? ', bounded tail retained' : ''}).`,
        );
      },
    });
    if (!daemon)
      throw new Error('E2E starter returned without daemon identity');
  } catch (error) {
    const cleanup = await cleanupE2ERun({
      root: process.cwd(),
      leasePath: runLease,
      lease,
      stopInstance: stopWithEvidence,
    });
    emitSuiteLifecycleEvidence(
      instance,
      lifecycleJournal,
      lease,
      lifecycleStart,
      lifecycleStop,
      cleanup,
      lifecycleAttempts,
    );
    if (cleanup.errors.length) {
      throw new Error(
        `E2E startup failed and cleanup was not proven: ${cleanup.errors.join('; ')}`,
        { cause: error },
      );
    }
    runFailure = error;
  }
  if (runFailure) {
    rmSync(claudeConfigDir, { recursive: true, force: true });
    rmSync(codexConfigDir, { recursive: true, force: true });
    rmSync(openCodeDataDir, { recursive: true, force: true });
    rmSync(grokHomeDir, { recursive: true, force: true });
    if (hiddenEngines)
      rmSync(hiddenEngines.remove, { recursive: true, force: true });
    // The coordinator supplies a unique root only for the full coverage run.
    // Retain each failed bucket's screenshots, traces, and bounded logs before
    // its runner-local cleanup can reclaim the instance directory.
    if (
      (runFailure || cleanupFailure) &&
      process.env.STATION_E2E_EVIDENCE_ROOT
    ) {
      try {
        retainE2EBucketFailureEvidence({
          testResultsRoot,
          evidenceRoot: process.env.STATION_E2E_EVIDENCE_ROOT,
          suite,
        });
      } catch (error) {
        console.error(
          `[e2e] could not retain ${suite} failure evidence: ${error.message}`,
        );
      }
    }
    if (existsSync(serverLog))
      console.error(`[e2e] retained Station startup log: ${serverLog}`);
    throw runFailure;
  }
  const { serverPort, uiPort } = started;

  try {
    await waitForE2EBootstrapReady({
      serverPort,
      uiPort,
      operatorCredential,
    });
    if (hiddenEngines) {
      const station = `http://localhost:${serverPort}`;
      const headers = e2eOperatorAuthorizationHeaders(operatorCredential);
      // The sign-in first: its stand-ins are gone again when engines are sought.
      await assertNoHostSignIn(station, headers, hiddenEngines.probe);
      await assertNoHostEngines(station, headers);
    }
    // Ordinary suites exercise an established, ready Station. Persist the
    // explicit Station-engine choice in their throwaway home. Playwright also
    // receives an established-user browser profile below because many product
    // specs intentionally mock /config/app and therefore cannot observe this
    // real-server seed. Dedicated clean-install buckets keep both absent.
    if (!isCleanInstallE2ESuite(suite)) {
      await seedE2EEngineChoice(
        `http://localhost:${serverPort}`,
        operatorCredential,
      );
      await seedE2EFirstRunDecision(
        `http://localhost:${serverPort}`,
        operatorCredential,
      );
      await seedE2EUsageTelemetryDisclosure(
        `http://localhost:${serverPort}`,
        operatorCredential,
      );
    }

    const retries =
      suite === 'pr-smoke' ? PR_BROWSER_SMOKE_CONTRACT.retries : 0;
    const criticalSmoke =
      suite === 'pr-smoke' &&
      !grep &&
      PR_BROWSER_SMOKE_CONTRACT.journeys.every(({ path }) =>
        specs.includes(path),
      );
    const reporter = [
      ...new Set([
        ...(process.env.PW_REPORTER || 'line').split(','),
        'json',
        ...(criticalSmoke ? ['./scripts/critical-browser-reporter.mjs'] : []),
      ]),
    ].join(',');
    const phases =
      suite === 'product'
        ? getProductE2EExecutionPhases(specs)
        : [
            {
              name: suite,
              workers:
                suite === 'pr-smoke' ? PR_BROWSER_SMOKE_CONTRACT.workers : 1,
              specs,
            },
          ];
    await runE2EExecutionPhases(phases, async (phase) => {
      // Playwright clears outputDir before running. Keep the live Station log
      // in its parent so startup does not unlink the daemon's open log file.
      const outputRoot = join(testResultsRoot, phase.name);
      console.log(
        `[e2e] ${suite} phase ${phase.name}: ${phase.specs.length} spec(s), ${phase.workers} worker(s)`,
      );
      let runError = null;
      try {
        await run(
          'npx',
          [
            'playwright',
            'test',
            `--workers=${phase.workers}`,
            `--retries=${retries}`,
            `--reporter=${reporter}`,
            ...(grep ? [`--grep=${grep}`] : []),
            ...phase.specs,
          ],
          {
            env: {
              ...childEnv,
              PLAYWRIGHT_JSON_OUTPUT_FILE: join(outputRoot, 'report.json'),
              PLAYWRIGHT_BROWSERS_PATH:
                process.env.PLAYWRIGHT_BROWSERS_PATH ?? '0',
              PW_BASE_URL: `http://localhost:${uiPort}`,
              PW_API_BASE_URL: `http://localhost:${serverPort}`,
              STATION_PORT: String(serverPort),
              STATION_E2E_RUNNER: '1',
              STATION_E2E_HOST_CREDENTIAL: operatorCredential,
              STATION_E2E_BROWSER_SESSION_CREDENTIAL: browserSessionCredential,
              // Test-process-only authority for filesystem-backed clean-home
              // journeys. The runner owns and removes this exact temporary home.
              STATION_E2E_HOME: stationHome,
              // station#4464 arbiter fix: an explicit key (not a conditional
              // spread) so a stray `STATION_E2E_SCREENS` sitting in the
              // runner's own `process.env` (already inherited above via
              // `...process.env`) can never silently partial an unflagged run
              // — including a coordinated full-coverage evidence run.
              // `undefined` here is not stringified: Node's `spawn` env
              // omits any key whose value is `undefined`, so no `--screens`
              // flag means the child never sees the var at all.
              STATION_E2E_SCREENS: screens ? screens.join(',') : undefined,
              ...stationE2EEnv,
              ...establishedUserPlaywrightEnv(suite),
              ...portableReceiverPlaywrightEnv(phase.specs),
              CLAUDE_CONFIG_DIR: claudeConfigDir,
              CODEX_HOME: codexConfigDir,
              GROK_HOME: grokHomeDir,
              ...(humanOnly ? e2eProviderConfigEnv(roots) : {}),
              STATION_E2E_UI_DIR: join(process.cwd(), `dist-ui-${instance}`),
              STATION_CRITICAL_BROWSER_SPECS: criticalSmoke
                ? specs.join(',')
                : undefined,
              STATION_CRITICAL_BROWSER_REPORT: criticalSmoke
                ? join(
                    process.cwd(),
                    '.kontourai/browser-evidence',
                    `${instance}.json`,
                  )
                : undefined,
              STATION_E2E_OUTPUT_DIR: outputRoot,
            },
          },
        );
      } catch (error) {
        runError = error;
        throw error;
      } finally {
        recordE2EManifestPhase(
          phase.name,
          join(outputRoot, 'report.json'),
          runError,
        );
      }
    });
  } catch (error) {
    if (existsSync(serverLog)) {
      const contents = readFileSync(serverLog, 'utf8');
      console.error(
        `\n[e2e] Station server failure${renderE2EStartupFailureTail(
          contents,
          serverLog,
          E2E_STARTUP_CAPTURE_BYTES,
        )}`,
      );
    }
    runFailure = error;
  } finally {
    cleanupFailure = await settleStartedE2ERun({
      runFailure,
      suite,
      retainEvidence: () =>
        retainE2EBucketFailureEvidence({
          testResultsRoot,
          evidenceRoot: process.env.STATION_E2E_EVIDENCE_ROOT,
          suite,
        }),
      cleanUp: async () => {
        const cleanup = await cleanupE2ERun({
          root: process.cwd(),
          leasePath: runLease,
          lease,
          stopInstance: stopWithEvidence,
        });
        emitSuiteLifecycleEvidence(
          instance,
          lifecycleJournal,
          lease,
          lifecycleStart,
          lifecycleStop,
          cleanup,
          lifecycleAttempts,
        );
        if (runFailure) {
          if (existsSync(serverLog))
            console.error(`[e2e] retained Station server log: ${serverLog}`);
        } else {
          rmSync(serverLog, { force: true });
        }
        rmSync(claudeConfigDir, { recursive: true, force: true });
        rmSync(codexConfigDir, { recursive: true, force: true });
        rmSync(openCodeDataDir, { recursive: true, force: true });
        rmSync(grokHomeDir, { recursive: true, force: true });
        if (hiddenEngines)
          rmSync(hiddenEngines.remove, { recursive: true, force: true });
        if (!runFailure && cleanup.errors.length === 0) {
          try {
            removeE2ETestResults(process.cwd(), instance);
          } catch (error) {
            cleanup.errors.push(
              error instanceof Error ? error.message : String(error),
            );
          }
        }
        if (cleanup.errors.length === 0 && !humanOnly) {
          const pruned = sweepRetainedE2ETestResults(process.cwd());
          if (pruned > 0) {
            console.log(
              `[e2e] pruned ${pruned} retained Playwright result root(s) after settlement`,
            );
          }
        }
        return cleanup.errors;
      },
    });
  }
  if (cleanupFailure) throw cleanupFailure;
  if (runFailure) throw runFailure;
}

// Only run the suite when this file is the process entrypoint. Unit tests
// import `sweepInterruptedBuildDirs` from here; without this guard that import
// launched the whole e2e runner inside Vitest, and its process.exit(1) surfaced
// as an unhandled rejection that failed verify:static with every test passing.
if (invokedDirectly(import.meta.url)) {
  // Read once and removed from this process's environment before anything
  // is spawned: the Station server, Playwright and every test process (and
  // whatever a test spawns) inherit it, and none of them may write the job's
  // manifest.
  const manifestDirectory = takeManifestDirectory(process.env);
  main()
    .then(() => writeE2EManifest(manifestDirectory, null))
    .catch((error) => {
      writeE2EManifest(manifestDirectory, error);
      console.error(
        error instanceof AccountSelectionError ? error.message : error,
      );
      process.exit(1);
    });
}
