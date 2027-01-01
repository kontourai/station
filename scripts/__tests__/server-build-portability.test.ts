import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import * as esbuild from 'esbuild';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { EventStore } from '../../src-server/services/orchestration/event-store.js';
import * as sigstore from '../../src-server/services/plugins/plugin-sigstore-verifier.js';
import { stageBundledRegistry } from '../lib/bundled-registry.mjs';
import { withDesktopRuntimeListenerLease } from '../lib/desktop-runtime-port-lease.mjs';
import {
  DESKTOP_SERVER_RUNTIME_BUDGET,
  DESKTOP_SERVER_RUNTIME_PACKAGES,
  finalizeWindowsDesktopResourcePaths,
  inspectDesktopServerRuntime,
  NON_RUNTIME_ARTIFACT,
  RUNTIME_DEPENDENCY_EXCLUSIONS,
  RUNTIME_PACKAGE_PRUNE_RULES,
  stageDesktopServerBundle,
  stageDesktopServerRuntime,
  WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR,
  WINDOWS_DESKTOP_RUNTIME_TAURI_CONFIG,
} from '../lib/desktop-server-runtime.mjs';
import { stageOptionalPluginPackages } from '../lib/optional-plugin-packages.mjs';
import {
  captureOwnedProcessOutput,
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../lib/owned-process.mjs';
import { STATION_SERVER_EXTERNALS } from '../lib/server-build-config.mjs';
import { stageWindowsRuntimeInstaller } from '../lib/windows-runtime-installer.mjs';
import { mergeJsonPatch } from '../tauri-context.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporaryRoots: string[] = [];
const desktopPreparations = new Map<
  string,
  { controller: AbortController; completion: Promise<string> }
>();
const unsettledDesktopRoots = new Set<string>();
const makeTempDir = trackTempDirs();
const execFileAsync = promisify(execFile);
const DESKTOP_SERVER_BUILD_TIMEOUT_MS = 75_000;
const DESKTOP_SERVER_READINESS_TIMEOUT_MS = 60_000;
const DESKTOP_SERVER_READINESS_POLL_INTERVAL_MS = 250;
const DESKTOP_SERVER_OUTPUT_TAIL_BYTES = 4_096;
const DESKTOP_SERVER_DIAGNOSTIC_BYTES = 32 * 1024;

function desktopFixturePhaseReporter(fixture: string) {
  const startedAt = performance.now();
  return (phase: string) => {
    console.info(
      '[packaged-runtime fixture]',
      JSON.stringify({
        fixture,
        phase,
        elapsedMs: Math.round(performance.now() - startedAt),
      }),
    );
  };
}

class DesktopProbeTransportError extends Error {}

interface DesktopIdentityProbeOptions {
  fetchImpl?: typeof fetch;
  readCredentialRecord?: () => string;
}

interface StagedServerBuildStamp {
  sha: string;
}

type DesktopReleaseConfig = {
  jobs: {
    'desktop-macos': {
      strategy: {
        matrix: {
          include: Array<{
            runner: string;
            target: string;
            artifact: string;
          }>;
        };
      };
    };
    'desktop-windows': unknown;
    'desktop-linux': unknown;
  };
};

type ChildExitState = Pick<ReturnType<typeof spawn>, 'exitCode' | 'signalCode'>;

function loadDesktopReleaseConfig() {
  const tauriConfig = JSON.parse(
    readFileSync(join(repoRoot, 'src-desktop', 'tauri.conf.json'), 'utf8'),
  );
  const desktopTauriConfigs = ['macos', 'windows', 'linux'].map((platform) =>
    JSON.parse(
      readFileSync(
        join(repoRoot, 'src-desktop', `tauri.${platform}.conf.json`),
        'utf8',
      ),
    ),
  );
  const packageConfig = JSON.parse(
    readFileSync(join(repoRoot, 'package.json'), 'utf8'),
  );
  const appImageTauriConfig = JSON.parse(
    readFileSync(
      join(repoRoot, 'src-desktop', 'tauri.linux-appimage.conf.json'),
      'utf8',
    ),
  );
  const releaseWorkflow = load(
    readFileSync(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'),
  ) as DesktopReleaseConfig;
  return {
    appImageTauriConfig,
    desktopTauriConfigs,
    packageConfig,
    releaseWorkflow,
    tauriConfig,
  };
}

function stagedRuntimeFiles(release: string): string[] {
  const found: string[] = [];
  const pending = [join(release, 'node_modules')];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || !existsSync(current)) continue;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const entryPath = join(current, entry.name);
      if (entry.isDirectory()) pending.push(entryPath);
      else found.push(entryPath);
    }
  }
  return found;
}

async function runDesktopFixtureCommand(
  root: string,
  signal: AbortSignal,
  label: string,
  args: string[],
  options: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
    timeout: number;
    expectedStatus?: number;
  },
) {
  await yieldToEventLoop(undefined, { signal });
  const startedAt = performance.now();
  const execution = executeOwnedCommand(process.execPath, args, spawn, label, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const setupElapsedMs = performance.now() - startedAt;
  const capture = captureOwnedProcessOutput(execution, {
    maxBytes: 1024 * 1024,
  });
  let timedOut = setupElapsedMs >= options.timeout;
  let aborted = signal.aborted;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abortCommand: () => void;
  const interrupted = new Promise<undefined>((resolve) => {
    abortCommand = () => {
      aborted = true;
      resolve(undefined);
    };
    signal.addEventListener('abort', abortCommand, { once: true });
    if (signal.aborted) abortCommand();
    if (timedOut) resolve(undefined);
  });
  let outcome = await Promise.race([
    execution.completion,
    interrupted,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(
        () => {
          timedOut = true;
          resolve(undefined);
        },
        Math.max(0, options.timeout - (performance.now() - startedAt)),
      );
    }),
  ])
    .catch((error: unknown) => ({ status: null, signal: null, error }))
    .finally(() => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abortCommand);
    });
  const [settlement] = await Promise.allSettled([
    terminateSuiteExecution(execution, {
      waitForSuiteSettlement,
      terminationGraceMs: 5_000,
      terminationForceMs: 5_000,
      processLabel: label,
    }),
  ]);
  const settled =
    settlement.status === 'fulfilled' &&
    settlement.value.settled &&
    settlement.value.errors.length === 0;
  if (!settled) unsettledDesktopRoots.add(root);
  if (settled && !outcome) {
    outcome = await execution.completion.catch((error: unknown) => ({
      status: null,
      signal: null,
      error,
    }));
  }
  const output = capture.finish();
  if (
    timedOut ||
    aborted ||
    signal.aborted ||
    !settled ||
    !outcome ||
    outcome.status !== (options.expectedStatus ?? 0) ||
    outcome.error ||
    output.truncated ||
    output.invalidUtf8
  ) {
    const diagnostic = {
      fixture: root,
      phase: label,
      elapsedMs: Math.round(performance.now() - startedAt),
      setupElapsedMs: Math.round(setupElapsedMs),
      timeoutMs: options.timeout,
      timedOut,
      aborted: aborted || signal.aborted,
      abortReason: signal.aborted ? String(signal.reason) : null,
      status: outcome?.status ?? null,
      signal: outcome?.signal ?? null,
      ownership:
        'settlementEvidence' in execution
          ? execution.settlementEvidence()
          : null,
      error:
        outcome?.error instanceof Error
          ? outcome.error.message
          : String(outcome?.error ?? ''),
      settlement:
        settlement.status === 'fulfilled'
          ? settlement.value
          : { settled: false, error: String(settlement.reason) },
      stdout: {
        ...output.stdout,
        text: output.stdout.text.slice(-DESKTOP_SERVER_OUTPUT_TAIL_BYTES),
      },
      stderr: {
        ...output.stderr,
        text: output.stderr.text.slice(-DESKTOP_SERVER_OUTPUT_TAIL_BYTES),
      },
    };
    console.error(
      '[packaged-runtime command failed]',
      JSON.stringify(diagnostic),
    );
    throw new Error(
      `Packaged fixture command failed: ${JSON.stringify(diagnostic)}`,
    );
  }
  if ((options.env ?? process.env).STATION_DESKTOP_BUILD_DIAGNOSTICS === '1') {
    const diagnosticLines: string[] = [];
    let diagnosticBytes = 0;
    let diagnosticTruncated = false;
    for (const stream of [output.stdout, output.stderr]) {
      for (const line of stream.text.split(/\r?\n/)) {
        if (!line.startsWith('[desktop-server build] ')) continue;
        const bytes = Buffer.byteLength(line, 'utf8') + 1;
        if (diagnosticBytes + bytes > DESKTOP_SERVER_DIAGNOSTIC_BYTES) {
          diagnosticTruncated = true;
          break;
        }
        diagnosticLines.push(line);
        diagnosticBytes += bytes;
      }
      if (diagnosticTruncated) break;
    }
    console.info(
      '[packaged-runtime command succeeded]',
      JSON.stringify({
        fixture: root,
        phase: label,
        elapsedMs: Math.round(performance.now() - startedAt),
        setupElapsedMs: Math.round(setupElapsedMs),
        status: outcome.status,
        signal: outcome.signal,
        settled,
        ownership:
          'settlementEvidence' in execution
            ? execution.settlementEvidence()
            : null,
        diagnosticLines,
        diagnosticBytes,
        diagnosticTruncated,
      }),
    );
  }
  return { stdout: output.stdout.text, stderr: output.stderr.text };
}

function buildDesktopResourceFixture(root: string, signal: AbortSignal) {
  const controller = new AbortController();
  const completion = prepareDesktopResourceFixture(
    root,
    AbortSignal.any([signal, controller.signal]),
  );
  desktopPreparations.set(root, { controller, completion });
  return completion;
}

async function prepareDesktopResourceFixture(
  root: string,
  signal: AbortSignal,
) {
  await yieldToEventLoop(undefined, { signal });
  const phase = desktopFixturePhaseReporter(root);
  const release = join(root, 'resources');
  const serverOutput = join(release, 'dist-server');
  phase('runtime staging');
  stageDesktopServerRuntime({ projectRoot: repoRoot, outputRoot: release });
  phase('runtime inspection');
  await yieldToEventLoop(undefined, { signal });
  const footprint = inspectDesktopServerRuntime(release);
  expect(footprint.bytes).toBeLessThanOrEqual(
    DESKTOP_SERVER_RUNTIME_BUDGET.maxBytes,
  );
  expect(footprint.files).toBeLessThanOrEqual(
    DESKTOP_SERVER_RUNTIME_BUDGET.maxFiles,
  );
  // station#2424: a single MSI CAB holds at most 65,535 files, and WiX
  // reports overflow only as `failed to run light.exe`. The staged tree must
  // therefore be pruned of artifacts no runtime reads — and the budget that
  // guards it has to sit below the ceiling, which it did not when Windows
  // packaging broke.
  expect(DESKTOP_SERVER_RUNTIME_BUDGET.maxFiles).toBeLessThan(65_535);
  const staged = stagedRuntimeFiles(release);
  expect(staged.filter((path) => NON_RUNTIME_ARTIFACT.test(path))).toEqual([]);
  // The prune is an allow-everything-else deny-list, so what it must NOT take
  // needs its own assertion: flow-agents ships its canonical skills AS
  // `SKILL.md`, and `resolveCanonicalSkillSources` drops a source whose
  // SKILL.md is absent — fail-open and unlogged, so losing these removes the
  // flow-agents-contributed skills from the packaged app while dev runs stay
  // correct. An earlier revision of this prune did exactly that.
  //
  // This pins the files' presence in the staged tree, which is where the
  // regression happened; it does not drive the packaged server to list
  // skills end to end, so resolution itself remains covered only by that
  // service's own unit tests.
  expect(
    staged.filter((path) => path.endsWith(`${sep}SKILL.md`)).length,
  ).toBeGreaterThan(0);
  expect(staged.some((path) => /LICEN[CS]E/i.test(path))).toBe(true);
  assertRealRuntimePrune(release);
  phase('server build');
  await runDesktopFixtureCommand(
    root,
    signal,
    'server build',
    ['esbuild.config.mjs'],
    {
      cwd: repoRoot,
      env: { ...process.env, STATION_BUILD_SERVER_DIR: serverOutput },
      timeout: DESKTOP_SERVER_BUILD_TIMEOUT_MS,
    },
  );
  expect(
    existsSync(join(serverOutput, 'project-task-room-working-state-worker.js')),
  ).toBe(true);
  // Epic #2323 S3: plugin draft builds fork this entry, resolved beside the
  // server bundle by import.meta.url like the workers above.
  expect(existsSync(join(serverOutput, 'plugin-draft-build-child.js'))).toBe(
    true,
  );
  // #3406: attached-session discovery spawns this entry the same way.
  expect(existsSync(join(serverOutput, 'attached-session-path-child.js'))).toBe(
    true,
  );
  // Start the shipped entry from an unrelated client directory. An unpaired
  // profile must be refused by the real binding code before any keyring read.
  phase('desktop MCP probe');
  const otherRoot = join(root, 'other-client-root');
  mkdirSync(join(otherRoot, 'config'), { recursive: true });
  writeFileSync(join(otherRoot, 'config', 'profiles.json'), 'invalid store');
  const mcp = await runDesktopFixtureCommand(
    root,
    signal,
    'desktop MCP probe',
    [
      join(serverOutput, 'station-mcp.js'),
      'serve',
      'http://127.0.0.1:47820',
      join(root, 'MCP profiles'),
      '--station=unpaired',
      '--access=read-only',
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        STATION_ROOT: otherRoot,
        STATION_HOME: join(root, 'mcp-home'),
      },
      expectedStatus: 1,
      timeout: 30_000,
    },
  );
  expect(mcp.stdout).toBe('');
  expect(mcp.stderr).toContain('Pair a separate device first.');
  phase('checkpoint worker probe');
  const checkpointProbe = await runDesktopFixtureCommand(
    root,
    signal,
    'checkpoint worker probe',
    [
      '--input-type=module',
      '-e',
      `
      import { DatabaseSync } from 'node:sqlite';
      import { statSync } from 'node:fs';
      import { Worker } from 'node:worker_threads';
      import { pathToFileURL } from 'node:url';
      const path = ${JSON.stringify(join(root, 'checkpoint.sqlite'))};
      const db = new DatabaseSync(path);
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0; CREATE TABLE payload(bytes BLOB); INSERT INTO payload VALUES(zeroblob(6291456))');
      try {
        const {dev,ino} = statSync(path);
        const worker = new Worker(pathToFileURL(${JSON.stringify(join(serverOutput, 'durable-agent-checkpoint-worker.js'))}), {workerData:{path,dev,ino},execArgv:[]});
        let reply;
        worker.once('message', value => {reply=value});
        await new Promise((resolve,reject) => {worker.once('error',reject);worker.once('exit', code => code===0 && reply===null ? resolve() : reject(new Error('checkpoint worker did not acknowledge')))});
        process.stdout.write(JSON.stringify({wal:statSync(path+'-wal').size,rows:db.prepare('SELECT count(*) AS n FROM payload').get().n}));
      } finally {db.close()}
    `,
    ],
    { cwd: tmpdir(), timeout: 30_000 },
  );
  expect(JSON.parse(checkpointProbe.stdout)).toEqual({ wal: 0, rows: 1 });
  // Execute the shipped Task worker from an unrelated cwd with the real
  // staged runtime dependencies. Presence alone would not prove resolution.
  phase('task reader build and probe');
  const taskReaderProbe = join(serverOutput, 'task-search-reader-probe.mjs');
  await esbuild.build({
    stdin: {
      contents: `export { createIsolatedTaskSearch } from ${JSON.stringify(join(repoRoot, 'src-server/services/search/isolated-task-search.ts'))}; export { sessionReadAuthorityFromRequest } from ${JSON.stringify(join(repoRoot, 'packages/contracts/src/tenancy.ts'))};`,
      resolveDir: repoRoot,
    },
    outfile: taskReaderProbe,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
  });
  const taskProbe = await runDesktopFixtureCommand(
    root,
    signal,
    'task reader probe',
    [
      '--input-type=module',
      '-e',
      `
    import { pathToFileURL } from 'node:url';
    const { createIsolatedTaskSearch, sessionReadAuthorityFromRequest } = await import(pathToFileURL(${JSON.stringify(taskReaderProbe)}));
    const reader = createIsolatedTaskSearch({
      storePath: ${JSON.stringify(join(root, 'uncreated-task-home', 'task-graph.json'))}, stationId:'packaged-station'
    });
    try {
      const reply = await reader.provider.search({version:'station.unified-search/v1',query:'parser',limit:8},new AbortController().signal);
      const opened = await reader.open({taskId:'missing',projectId:'project',authority:sessionReadAuthorityFromRequest('user',undefined,undefined),current:()=>true});
      process.stdout.write(JSON.stringify({reply,opened}));
    } finally { await reader.close(); }
  `,
    ],
    { cwd: root, timeout: 15_000 },
  );
  expect(JSON.parse(taskProbe.stdout)).toEqual({
    reply: {
      version: 'station.unified-search/v1',
      state: 'available',
      results: [],
    },
    opened: { state: 'not-found' },
  });
  phase('transcript reader build and probe');
  const transcriptPath = join(root, 'canonical-transcript.sqlite');
  const transcriptStore = new EventStore(transcriptPath);
  try {
    transcriptStore.appendEvent({
      eventId: 'packaged-start',
      provider: 'claude',
      threadId: 'packaged-thread',
      createdAt: '2026-09-03T00:00:00.000Z',
      method: 'session.started',
      sessionId: 'packaged-thread',
      metadata: { userId: 'packaged-user' },
    });
    transcriptStore.appendEvent({
      eventId: 'packaged-turn',
      provider: 'claude',
      threadId: 'packaged-thread',
      turnId: 'packaged-turn-id',
      createdAt: '2026-09-03T00:00:01.000Z',
      method: 'turn.started',
      prompt: 'packaged cobalt transcript',
    });
  } finally {
    transcriptStore.close();
  }
  const transcriptReaderProbe = join(
    serverOutput,
    'transcript-reader-probe.mjs',
  );
  await esbuild.build({
    entryPoints: [
      join(
        repoRoot,
        'src-server/services/search/isolated-transcript-search.ts',
      ),
    ],
    outfile: transcriptReaderProbe,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
  });
  const transcriptProbe = await runDesktopFixtureCommand(
    root,
    signal,
    'transcript reader probe',
    [
      '--input-type=module',
      '-e',
      `
    import { pathToFileURL } from 'node:url';
    const { createIsolatedTranscriptReads } = await import(pathToFileURL(${JSON.stringify(transcriptReaderProbe)}));
    const reader = createIsolatedTranscriptReads(${JSON.stringify(transcriptPath)});
    try {
      const rows = await reader.search({query:'cobalt',ownerUserId:'packaged-user',limit:20});
      const owner = await reader.readOwner('packaged-thread');
      const opened = await reader.readMessage({threadId:'packaged-thread',matchedEventId:'packaged-turn',ownerUserId:'packaged-user'});
      const session = await reader.readSession({threadId:'packaged-thread',ownerUserId:'packaged-user'});
      process.stdout.write(JSON.stringify({rows,owner,opened,session}));
    } finally { await reader.close(); }
  `,
    ],
    { cwd: root, timeout: 15_000 },
  );
  expect(JSON.parse(transcriptProbe.stdout)).toMatchObject({
    owner: 'packaged-user',
    opened: {
      conversationId: 'packaged-thread',
      matchedEventId: 'packaged-turn',
      messageId: 'packaged-turn:user',
    },
    session: { conversationId: 'packaged-thread' },
    rows: [
      {
        conversationId: 'packaged-thread',
        messageId: 'packaged-turn:user',
        role: 'user',
        excerpt: 'packaged cobalt transcript',
      },
    ],
  });
  // jsonc-parser's CommonJS UMD `main` entry loads these files with dynamic
  // relative requires. A single-file dist-server cannot carry those sibling
  // modules, so rejecting the emitted shape here makes this packaging failure
  // fail before the real staged-runtime listener smoke below.
  const serverBundle = readFileSync(
    join(serverOutput, 'command-station.js'),
    'utf8',
  );
  expect(serverBundle).not.toMatch(
    /require\d*\("\.\/impl\/(?:format|edit|scanner|parser)"\)/,
  );
  // seed/ was removed in #1586: the desktop bundle no longer ships it and
  // the server bootstraps fresh homes itself, so the staged release must
  // prove portability without it.
  cpSync(join(repoRoot, 'schemas'), join(release, 'schemas'), {
    recursive: true,
  });
  phase('resources ready');
  return release;
}

/**
 * The bundled server sets this global in esbuild's banner. Read the staged
 * bytes rather than recomputing from this checkout: the portability contract
 * is that a packaged release reports the identity it was built with, even
 * when its launch environment contains a conflicting checkout SHA.
 */
function readStagedServerBuildStamp(release: string): StagedServerBuildStamp {
  const source = readFileSync(
    join(release, 'dist-server', 'command-station.js'),
    'utf8',
  );
  const match = source.match(
    /globalThis\.__STATION_SERVER_BUILD__ = (\{[^\n]+\});/,
  );
  if (!match?.[1]) {
    throw new Error('Staged desktop server is missing its build stamp');
  }
  const parsed = JSON.parse(match[1]) as { sha?: unknown };
  if (typeof parsed.sha !== 'string' || !/^[0-9a-f]{40}$/i.test(parsed.sha)) {
    throw new Error('Staged desktop server has an invalid build stamp SHA');
  }
  return { sha: parsed.sha };
}

function assertRuntimeContainment(release: string, temporaryRoot: string) {
  for (const packageName of DESKTOP_SERVER_RUNTIME_PACKAGES.filter(
    (name) => name !== 'fsevents',
  )) {
    const installed = join(release, 'node_modules', packageName);
    expect(lstatSync(installed).isSymbolicLink()).toBe(false);
    expect(
      realpathSync(installed).startsWith(realpathSync(temporaryRoot)),
    ).toBe(true);
  }
}

function launchDesktopServer(
  release: string,
  root: string,
  instanceId: string,
) {
  const homeDir = join(root, `home-${instanceId}`);
  const stagedBuild = readStagedServerBuildStamp(release);
  // A supervisor/check-out SHA is intentionally present but must not rewrite
  // the immutable identity of the staged resource bytes.
  const conflictingCheckoutSha = '1234567890abcdef1234567890abcdef12345678';
  const expectedIdentity = {
    instanceId,
    sha: stagedBuild.sha,
    shaSource: 'build-stamp' as const,
    bootId: randomUUID(),
    // A bare bearer authenticates the probe without proving host-local presence.
    devicePresentation: {
      deviceClass: 'paired',
      hostName: hostname().split('.')[0],
      // The fixture's home saves no Station name, so the one every device
      // shows is the computer's own (`resolveDevicePresentation`).
      stationName: hostname().split('.')[0],
    },
  };
  const child = spawn(process.execPath, ['dist-server/command-station.js'], {
    cwd: release,
    env: {
      ...process.env,
      PORT: '0',
      STATION_STDOUT_HANDSHAKE: '1',
      STATION_E2E_FIRST_RUN: '1',
      STATION_HOME: homeDir,
      STATION_HOST: '127.0.0.1',
      STATION_BUILD_SHA: conflictingCheckoutSha,
      STATION_BUILD_BRANCH: 'desktop-smoke',
      STATION_BUILD_BUILT_AT: new Date().toISOString(),
      STATION_INSTANCE_ID: expectedIdentity.instanceId,
      STATION_BOOT_ID: expectedIdentity.bootId,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    output = Buffer.concat([output, Buffer.from(chunk)]).subarray(
      -DESKTOP_SERVER_OUTPUT_TAIL_BYTES,
    );
  });
  child.stderr.on('data', (chunk) => {
    output = Buffer.concat([output, Buffer.from(chunk)]).subarray(
      -DESKTOP_SERVER_OUTPUT_TAIL_BYTES,
    );
  });
  return {
    child,
    conflictingCheckoutSha,
    expectedIdentity,
    homeDir,
    output: () => output.toString('utf8'),
  };
}

function childExitDiagnostic(child: ChildExitState) {
  if (child.exitCode === null && child.signalCode === null) return null;
  return `code ${child.exitCode ?? 'none'}, signal ${child.signalCode ?? 'none'}`;
}

async function probeDesktopIdentityOnce(
  port: number,
  homeDir: string,
  options: DesktopIdentityProbeOptions = {},
) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const livenessUrl = `http://127.0.0.1:${port}/api/system/liveness`;
  let liveness: Response;
  try {
    liveness = await fetchImpl(livenessUrl, {
      signal: AbortSignal.timeout(DESKTOP_SERVER_READINESS_POLL_INTERVAL_MS),
    });
  } catch (error) {
    throw new DesktopProbeTransportError('Liveness transport failed', {
      cause: error,
    });
  }
  if (!liveness.ok) {
    throw new Error(
      `Packaged desktop liveness probe at ${livenessUrl} failed with ${liveness.status}`,
    );
  }
  expect(await liveness.json()).toEqual({ live: true });
  const securityRecord = JSON.parse(
    options.readCredentialRecord?.() ??
      readFileSync(join(homeDir, 'security', 'environment.json'), 'utf8'),
  ) as { credential?: unknown };
  if (typeof securityRecord.credential !== 'string') {
    throw new Error(
      'Packaged desktop server did not persist its operator credential',
    );
  }
  let identity: Response;
  try {
    identity = await fetchImpl(`http://127.0.0.1:${port}/api/system/identity`, {
      headers: { Authorization: `Bearer ${securityRecord.credential}` },
      signal: AbortSignal.timeout(DESKTOP_SERVER_READINESS_POLL_INTERVAL_MS),
    });
  } catch (error) {
    throw new DesktopProbeTransportError('Identity transport failed', {
      cause: error,
    });
  }
  if (!identity.ok) {
    throw new Error(
      `Packaged desktop identity probe at http://127.0.0.1:${port}/api/system/identity failed with ${identity.status}`,
    );
  }
  return identity.json();
}

async function waitForDesktopIdentity(
  launched: ReturnType<typeof launchDesktopServer>,
) {
  const deadline = Date.now() + DESKTOP_SERVER_READINESS_TIMEOUT_MS;
  let port: number | undefined;
  while (Date.now() < deadline) {
    const exitDiagnostic = childExitDiagnostic(launched.child);
    if (exitDiagnostic) {
      throw new Error(
        `Packaged desktop server exited (${exitDiagnostic}): ${launched.output()}`,
      );
    }
    port ??= readinessPort(launched.output());
    try {
      if (port === undefined)
        throw new DesktopProbeTransportError('Readiness handshake pending');
      return await probeDesktopIdentityOnce(port, launched.homeDir);
    } catch (error) {
      if (!(error instanceof DesktopProbeTransportError)) throw error;
      // The resource-shaped server is still starting.
    }
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.min(
          DESKTOP_SERVER_READINESS_POLL_INTERVAL_MS,
          deadline - Date.now(),
        ),
      ),
    );
  }
  const exitDiagnostic = childExitDiagnostic(launched.child);
  if (exitDiagnostic) {
    throw new Error(
      `Packaged desktop server exited (${exitDiagnostic}): ${launched.output()}`,
    );
  }
  throw new Error(
    `Packaged desktop server did not become ready at ${port === undefined ? 'an unreported listener' : `http://127.0.0.1:${port}`} within ${DESKTOP_SERVER_READINESS_TIMEOUT_MS}ms. Output tail:\n${launched.output()}`,
  );
}

function readinessPort(output: string): number | undefined {
  for (const line of output.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line) as { event?: unknown; port?: unknown };
      if (event.event === 'listening' && Number.isInteger(event.port)) {
        return event.port as number;
      }
    } catch {
      // Startup logs share stdout; only the structured handshake owns port
      // selection. A normal log line is not readiness evidence.
    }
  }
  return undefined;
}

async function startPackagedRuntimeUnderLease(
  release: string,
  root: string,
  instanceId: string,
) {
  const phase = desktopFixturePhaseReporter(`${root}:${instanceId}`);
  phase('listener lease wait');
  return withDesktopRuntimeListenerLease(
    async () => {
      phase('runtime launch and readiness');
      const launched = launchDesktopServer(release, root, instanceId);
      try {
        const identity = await waitForDesktopIdentity(launched);
        const port = readinessPort(launched.output());
        if (!Number.isInteger(port)) {
          throw new Error(
            `Station ${instanceId} identity succeeded without its readiness port`,
          );
        }
        phase('identity verified');
        return { identity, launched, port };
      } catch (error) {
        phase('readiness failed; cleanup');
        const port = readinessPort(launched.output());
        const detail = error instanceof Error ? error.message : String(error);
        const diagnostic = new Error(
          `Packaged Station startup failed: pid=${launched.child.pid ?? 'unknown'}, expectedBootId=${launched.expectedIdentity.bootId}, listenerBlock=${port === undefined ? 'unreported' : `${port}-${port + 3}`}, destination=${port === undefined ? 'unreported' : `http://127.0.0.1:${port}/api/system/liveness`}; ${detail}; output tail:\n${launched.output()}`,
        );
        await terminateDesktopServer(launched.child);
        phase('cleanup complete');
        throw diagnostic;
      }
    },
    { waitMs: DESKTOP_SERVER_READINESS_TIMEOUT_MS },
  );
}

async function terminateDesktopServer(
  child: ReturnType<typeof spawn>,
): Promise<void> {
  if (childExitDiagnostic(child)) return;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    if (childExitDiagnostic(child)) return resolve();
    const timeout = setTimeout(() => {
      if (!childExitDiagnostic(child)) child.kill('SIGKILL');
    }, 2_000);
    child.once('exit', () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

async function runPortLeaseChild(
  lockPath: string,
  moduleUrl: string,
  id: string,
) {
  const source = [
    "import { open, unlink } from 'node:fs/promises';",
    'const { withDesktopRuntimeListenerLease } = await import(process.argv[2]);',
    'await withDesktopRuntimeListenerLease(async () => {',
    "  const marker = await open(process.argv[4], 'wx');",
    "  process.stdout.write('enter-' + process.argv[3] + '\\n');",
    '  await new Promise((resolve) => setTimeout(resolve, 120));',
    "  process.stdout.write('leave-' + process.argv[3] + '\\n');",
    '  await marker.close();',
    '  await unlink(process.argv[4]);',
    '}, { path: process.argv[1] });',
  ].join('\n');
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      source,
      lockPath,
      moduleUrl,
      id,
      `${lockPath}.active`,
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += String(chunk)));
  child.stderr.on('data', (chunk) => (output += String(chunk)));
  const code = await new Promise<number | null>((resolve) =>
    child.once('exit', (exitCode) => resolve(exitCode)),
  );
  return { code, output };
}

/**
 * #2694 against the real dependency closure: each prune rule must actually
 * fire on the installed tree (a renamed package or moved directory would
 * otherwise turn a rule into a silent no-op), and what the server does read
 * from the same packages must still be there and load.
 */
function assertRealRuntimePrune(release: string) {
  const modules = join(release, 'node_modules');
  const host = `${process.platform}-${process.arch}`;
  const sameOs = (entry: string) => entry.startsWith(`${process.platform}-`);
  const sourcePty = join(repoRoot, 'node_modules', 'node-pty');
  const stagedPty = join(modules, 'node-pty');
  const sourcePrebuilds = join(sourcePty, 'prebuilds');
  const stagedPrebuilds = join(stagedPty, 'prebuilds');
  if (existsSync(sourcePrebuilds)) {
    const source = readdirSync(sourcePrebuilds).sort();
    // The rule must have something to remove on this host.
    expect(source.some((entry) => !sameOs(entry))).toBe(true);
    const kept = existsSync(stagedPrebuilds)
      ? readdirSync(stagedPrebuilds).sort()
      : [];
    expect(kept).toEqual(source.filter(sameOs));
    expect(kept.includes(host)).toBe(source.includes(host));
  }
  // The loader resolves the native module from whatever survived the prune,
  // in a separate process so the addon never loads into this worker.
  execFileSync(
    process.execPath,
    [
      '-e',
      "const pty = require(process.argv[1]); if (typeof pty.spawn !== 'function') process.exit(2);",
      stagedPty,
    ],
    { stdio: 'pipe', windowsHide: true },
  );

  const flowAgents = join(modules, '@kontourai', 'flow-agents');
  // flow-agents 9.14 stopped publishing its harness bundles (`dist/`), its
  // TypeScript input (`src/`) and its test harness (`evals/`), so Station no
  // longer carries prune rules for them. If a release ships them again this
  // fails on the installed copy: restore rules rather than ship ~120 MB.
  for (const unpublished of ['dist', 'src', 'evals']) {
    expect(
      existsSync(
        join(repoRoot, 'node_modules/@kontourai/flow-agents', unpublished),
      ),
      unpublished,
    ).toBe(false);
    expect(existsSync(join(flowAgents, unpublished)), unpublished).toBe(false);
  }
  // 9.14 also declares an npm alias (`@kontourai/surface-knowledge`), which
  // the stager must place under the alias name with the real package inside.
  expect(
    JSON.parse(
      readFileSync(
        join(modules, '@kontourai/surface-knowledge/package.json'),
        'utf8',
      ),
    ).name,
  ).toBe('@kontourai/surface');
  for (const required of [
    'build/src/index.js',
    'build/src/cli/assignment-provider.js',
    'build/src/cli/effective-backlog-settings.js',
    'build/src/cli/pull-work-provider.js',
    'build/src/cli/workflow-sidecar.js',
    'scripts/hooks/run-hook.js',
    'kits/builder/kit.json',
    'skills',
    'schemas',
    'context',
  ]) {
    expect(existsSync(join(flowAgents, required)), required).toBe(true);
  }
  expect(existsSync(join(flowAgents, 'node_modules', 'esbuild'))).toBe(false);
  // The installed copy carries the harness bundle pack (so the rule has
  // something to remove); the staged copy does not. The packaged server this
  // fixture then boots runs without it.
  const bundlePack = join('bundles', 'flow-agents-bundles.pack');
  expect(
    existsSync(
      join(repoRoot, 'node_modules/@kontourai/flow-agents', bundlePack),
    ),
  ).toBe(true);
  expect(existsSync(join(flowAgents, bundlePack))).toBe(false);
  // Station's own externalized esbuild is untouched by the edge exclusion.
  expect(existsSync(join(modules, 'esbuild', 'package.json'))).toBe(true);
}

function writeFixturePackage(
  path: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
) {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'package.json'), JSON.stringify(manifest));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(path, file)), { recursive: true });
    writeFileSync(join(path, file), content);
  }
}

function createBudgetFixture(root: string) {
  const projectRoot = join(root, 'project');
  const packageRoot = join(projectRoot, 'node_modules', 'fixture-runtime');
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(
    join(packageRoot, 'package.json'),
    JSON.stringify({ name: 'fixture-runtime', version: '1.0.0' }),
  );
  writeFileSync(join(packageRoot, 'payload.txt'), 'release payload');
  return projectRoot;
}

function createDeepRuntimeFixture(root: string, depth = 7) {
  const projectRoot = join(root, 'project');
  const packageName = 'runtime-package-with-a-deliberately-long-name';
  let packageRoot = join(projectRoot, 'node_modules', packageName);
  for (let index = 0; index < depth; index += 1) {
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(
      join(packageRoot, 'package.json'),
      JSON.stringify({
        name: packageName,
        version: '1.0.0',
        dependencies: index < depth - 1 ? { [packageName]: '1.0.0' } : {},
      }),
    );
    writeFileSync(join(packageRoot, 'runtime.js'), 'export default true;');
    if (index < depth - 1) {
      packageRoot = join(packageRoot, 'node_modules', packageName);
    }
  }
  return { projectRoot, packageName };
}

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    const preparation = desktopPreparations.get(root);
    if (preparation) {
      preparation.controller.abort();
      await Promise.allSettled([preparation.completion]);
      desktopPreparations.delete(root);
    }
    if (unsettledDesktopRoots.has(root)) {
      throw new Error(
        `Packaged fixture tree did not settle; refusing cleanup of ${root}`,
      );
    }
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50,
    });
  }
}, 60_000);

describe('server build package portability', () => {
  it('treats signal exits as terminal process state', () => {
    expect(childExitDiagnostic({ exitCode: null, signalCode: 'SIGTERM' })).toBe(
      'code none, signal SIGTERM',
    );
  });

  it('fails immediately on liveness HTTP rejection without requesting identity', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 401 }));
    await expect(
      probeDesktopIdentityOnce(3142, '/unused', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        readCredentialRecord: () =>
          JSON.stringify({ credential: 'fixture-credential' }),
      }),
    ).rejects.toThrow(
      'liveness probe at http://127.0.0.1:3142/api/system/liveness failed with 401',
    );
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain(
      '/api/system/liveness',
    );
  });

  it('fails immediately on authenticated identity HTTP rejection', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ live: true }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(
      probeDesktopIdentityOnce(3142, '/unused', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        readCredentialRecord: () =>
          JSON.stringify({ credential: 'fixture-credential' }),
      }),
    ).rejects.toThrow(
      'identity probe at http://127.0.0.1:3142/api/system/identity failed with 401',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[1]?.[0])).toContain(
      '/api/system/identity',
    );
  });

  it('classifies a transient authenticated identity transport failure as retryable', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ live: true }))
      .mockRejectedValueOnce(
        new DOMException(
          'The operation was aborted due to timeout',
          'TimeoutError',
        ),
      );
    await expect(
      probeDesktopIdentityOnce(3142, '/unused', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        readCredentialRecord: () =>
          JSON.stringify({ credential: 'fixture-credential' }),
      }),
    ).rejects.toThrow(DesktopProbeTransportError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('fails on a missing persisted credential without requesting identity', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ live: true }));
    await expect(
      probeDesktopIdentityOnce(3142, '/unused', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        readCredentialRecord: () => JSON.stringify({}),
      }),
    ).rejects.toThrow('did not persist its operator credential');
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain(
      '/api/system/liveness',
    );
  });

  it('wires the staged runtime into the desktop resource bundle', () => {
    const {
      appImageTauriConfig,
      desktopTauriConfigs,
      packageConfig,
      releaseWorkflow,
      tauriConfig,
    } = loadDesktopReleaseConfig();

    expect(tauriConfig.build.beforeBuildCommand).toBe(
      'npm run build:native-client',
    );
    expect(tauriConfig.bundle.resources).toBeUndefined();
    for (const desktopConfig of desktopTauriConfigs) {
      expect(desktopConfig.build.beforeBuildCommand).toBe(
        'npm run build:desktop:resources',
      );
      expect(
        desktopConfig.bundle.resources['../dist-desktop-runtime/node_modules'],
      ).toBe('node_modules');
    }
    // The AppImage resource relocation is owned by
    // native-platform-boundary.mjs (findTauriResourceBoundaryViolations).
    expect(appImageTauriConfig.build.beforeBuildCommand).toBe(
      'npm run build:desktop:resources',
    );
    // The portable wrapper owns one immutable client-build transaction, then
    // delegates server staging after that stamp has been reused. Keep this
    // assertion at the package boundary and verify the nested staging command
    // rather than making the package script duplicate shell-specific env syntax.
    expect(packageConfig.scripts['build:desktop:resources']).toBe(
      'node scripts/build-desktop-resources.mjs',
    );
    expect(
      readFileSync(
        join(repoRoot, 'scripts', 'build-desktop-resources.mjs'),
        'utf8',
      ),
    ).toContain('scripts/stage-desktop-server-runtime.mjs');
    expect(packageConfig.scripts.clean).toContain('dist-desktop-runtime');
    expect(packageConfig.scripts.clean).toContain('dist-desktop-wix-resources');
    // station#3379: Tauri's NSIS template removes resources with `Delete`
    // (files only) then `RMDir` without /r (empty dirs only), so it cannot
    // remove a directory resource. Without these hooks, uninstall exits 0
    // leaving ~34k files behind and every upgrade overlays builds. Assert the
    // wiring AND that each directory resource is cleared pre-install, so a
    // future resource directory cannot be added without being handled.
    const windowsConfig = desktopTauriConfigs[1] as {
      bundle: {
        resources: Record<string, string>;
        windows?: { nsis?: { installerHooks?: string } };
      };
    };
    const hooksPath = windowsConfig.bundle.windows?.nsis?.installerHooks;
    expect(hooksPath).toBe('nsis-hooks.nsh');
    const hooks = readFileSync(
      join(repoRoot, 'src-desktop', hooksPath as string),
      'utf8',
    );
    // Anchored, because a substring match passes against a hooks file whose
    // every line is commented out: a commented `RMDir` line still contains
    // the bare command as a substring. Both macro names are pinned too — the
    // template inserts a hook only where its `!ifmacrodef` sees that exact
    // name, so a typo makes the hook silently never run while the file still
    // reads correctly.
    expect(hooks).toMatch(/^!macro NSIS_HOOK_PREINSTALL$/m);
    expect(hooks).toMatch(/^!macro NSIS_HOOK_POSTUNINSTALL$/m);
    expect(hooks).toMatch(/^ {2}RMDir \/r "\$INSTDIR"$/m);
    // The running-app check must precede the first destructive line: the
    // template's own check runs after this hook, so cancelling it later would
    // leave an install whose resources are already deleted.
    const firstDestructive = hooks.search(/^ {2}RMDir \/r /m);
    const runningCheck = hooks.search(
      /^ {2}!insertmacro CheckIfAppIsRunning /m,
    );
    expect(runningCheck).toBeGreaterThanOrEqual(0);
    expect(runningCheck).toBeLessThan(firstDestructive);
    // Station's server outlives the app, and Windows refuses to replace the
    // program it runs in. The wait for it must also come first.
    const serverWait = hooks.search(/^ {2}!insertmacro StationWaitForServer$/m);
    expect(serverWait).toBeGreaterThan(runningCheck);
    expect(serverWait).toBeLessThan(firstDestructive);
    for (const target of Object.values(windowsConfig.bundle.resources)) {
      expect(hooks).toMatch(
        new RegExp(`^ {2}RMDir \\/r "\\$INSTDIR\\\\${target}"$`, 'm'),
      );
    }
    expect(releaseWorkflow.jobs['desktop-windows']).toBeDefined();
    expect(releaseWorkflow.jobs['desktop-linux']).toBeDefined();
    expect(
      releaseWorkflow.jobs['desktop-macos'].strategy.matrix.include,
    ).toEqual([
      {
        runner: 'macos-15',
        target: 'aarch64-apple-darwin',
        artifact: 'station-desktop-macos-aarch64',
      },
      {
        runner: 'macos-15-intel',
        target: 'x86_64-apple-darwin',
        artifact: 'station-desktop-macos-x86_64',
      },
    ]);
  });

  it('fails desktop staging closed above either release budget', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-desktop-budget-'));
    temporaryRoots.push(root);
    const projectRoot = createBudgetFixture(root);
    const common = {
      projectRoot,
      packages: ['fixture-runtime'],
    };
    expect(() =>
      stageDesktopServerRuntime({
        ...common,
        outputRoot: join(root, 'bytes'),
        budget: { maxBytes: 0, maxFiles: Number.MAX_SAFE_INTEGER },
      }),
    ).toThrow(/exceeds its release budget/);
    expect(() =>
      stageDesktopServerRuntime({
        ...common,
        outputRoot: join(root, 'files'),
        budget: { maxBytes: Number.MAX_SAFE_INTEGER, maxFiles: 0 },
      }),
    ).toThrow(/exceeds its release budget/);
  });

  it('pins the declarative prune rule lists (#2694)', () => {
    // Every id has a behavioral keeper here or in desktop-runtime-pruning. A new rule must add
    // one; a dropped rule fails its test rather than only this list.
    expect(RUNTIME_PACKAGE_PRUNE_RULES.map((rule) => rule.id)).toEqual([
      'domino-test-fixtures',
      'telemetry-node-distributions',
      'compiled-sdk-development-sources',
      'cedar-node-runtime-only',
      'rxjs-node-runtime-only',
      'otlp-transformer-node-runtime-only',
      'semantic-conventions-node-runtime-only',
      'node-pty-foreign-prebuilds',
      'koffi-build-sources',
      'flow-agents-harness-bundle-pack',
      'koffi-linux-licenses',
    ]);
    expect(RUNTIME_DEPENDENCY_EXCLUSIONS.map((rule) => rule.id)).toEqual([
      'flow-agents-bundle-builder-esbuild',
    ]);
  });

  it('keeps a loadable koffi for macOS and Windows staging and license metadata on Linux', async () => {
    const root = makeTempDir('station-runtime-koffi-');
    const stage = (platform: NodeJS.Platform) => {
      const output = join(root, platform);
      stageDesktopServerRuntime({
        projectRoot: repoRoot,
        outputRoot: output,
        packages: ['koffi'],
        platform,
        arch: process.arch,
      });
      return join(output, 'node_modules');
    };

    for (const platform of ['win32', 'darwin'] as const) {
      const staged = stage(platform);
      // Use the installed host binary with each target's retention rules.
      const probe = await execFileAsync(
        process.execPath,
        ['-e', "console.log(require('koffi').sizeof('uint32_t'));"],
        { cwd: dirname(staged), windowsHide: true, timeout: 10_000 },
      );
      expect(probe.stdout.trim()).toBe('4');
      for (const dir of ['vendor', 'doc'])
        expect(existsSync(join(staged, 'koffi', dir))).toBe(false);
    }
    const linux = stage('linux');
    expect(readdirSync(join(linux, 'koffi')).sort()).toEqual([
      'LICENSE.txt',
      'package.json',
    ]);
    for (const native of readdirSync(join(linux, '@koromix'))) {
      expect(readdirSync(join(linux, '@koromix', native))).toEqual([
        'package.json',
      ]);
    }
  });

  it('ships compiled SDK entrypoints without their development sources and keeps Node Cedar assets', async () => {
    const root = makeTempDir('station-runtime-production-');
    const project = join(root, 'project');
    const output = join(root, 'release');
    const zod = join(project, 'node_modules/zod');
    writeFixturePackage(zod, {
      name: 'zod',
      version: '4.0.0',
      main: 'index.js',
    });
    writeFileSync(join(zod, 'index.js'), 'exports.parse = (value) => value;');
    mkdirSync(join(zod, 'src/tests'), { recursive: true });
    writeFileSync(
      join(zod, 'src/index.ts'),
      'export const parse = (v: unknown) => v;',
    );
    writeFileSync(
      join(zod, 'src/tests/parse.test.ts'),
      'throw new Error("test only");',
    );
    writeFileSync(join(zod, 'index.test.js'), 'throw new Error("test only");');
    writeFileSync(join(zod, 'LICENSE'), 'fixture license');
    const cedar = join(project, 'node_modules/@cedar-policy/cedar-wasm');
    writeFixturePackage(cedar, {
      name: '@cedar-policy/cedar-wasm',
      version: '4.0.0',
      exports: { './nodejs': './nodejs/index.cjs' },
    });
    for (const variant of ['nodejs', 'esm', 'web']) {
      mkdirSync(join(cedar, variant), { recursive: true });
      writeFileSync(join(cedar, variant, 'cedar.wasm'), 'fixture wasm');
    }
    writeFileSync(
      join(cedar, 'nodejs/index.cjs'),
      'exports.asset = require("node:fs").readFileSync(require("node:path").join(__dirname, "cedar.wasm"), "utf8");',
    );
    stageDesktopServerRuntime({
      projectRoot: project,
      outputRoot: output,
      packages: ['zod', '@cedar-policy/cedar-wasm'],
    });
    const probe = await execFileAsync(
      process.execPath,
      [
        '-e',
        'const z = require("zod"); const c = require("@cedar-policy/cedar-wasm/nodejs"); console.log(JSON.stringify([z.parse("value"), c.asset]));',
      ],
      { cwd: output, windowsHide: true },
    );
    expect(JSON.parse(probe.stdout)).toEqual(['value', 'fixture wasm']);
    expect(existsSync(join(output, 'node_modules/zod/src'))).toBe(false);
    expect(existsSync(join(output, 'node_modules/zod/index.test.js'))).toBe(
      false,
    );
    expect(readFileSync(join(output, 'node_modules/zod/LICENSE'), 'utf8')).toBe(
      'fixture license',
    );
    for (const variant of ['esm', 'web'])
      expect(
        existsSync(
          join(output, 'node_modules/@cedar-policy/cedar-wasm', variant),
        ),
      ).toBe(false);
  });

  it('loads a staged ESM entry under a CommonJS parent package', async () => {
    const project = makeTempDir('station-desktop-bridge-');
    writeFileSync(join(project, 'package.json'), '{"type":"commonjs"}');
    mkdirSync(join(project, 'dist-server'));
    const entry = 'dist-server/instance-registry-bridge.js';
    writeFileSync(
      join(project, entry),
      'import { basename } from "node:path"; console.log(basename(import.meta.filename));',
    );
    const output = join(project, 'release');
    stageDesktopServerBundle(project, output);
    const probe = await execFileAsync(process.execPath, [join(output, entry)], {
      cwd: output,
      windowsHide: true,
    });
    expect(probe.stdout.trim()).toBe('instance-registry-bridge.js');
  });

  it('omits server source maps from the installed tree while retaining the debug build output', async () => {
    const project = makeTempDir('station-desktop-server-maps-');
    mkdirSync(join(project, 'dist-server'));
    writeFileSync(
      join(project, 'dist-server/command-station.js'),
      'console.log("packaged server");',
    );
    writeFileSync(
      join(project, 'dist-server/command-station.js.map'),
      '{"sourcesContent":["debug only"]}',
    );
    const output = join(project, 'release');
    stageDesktopServerBundle(project, output);
    const probe = await execFileAsync(
      process.execPath,
      [join(output, 'dist-server/command-station.js')],
      { cwd: output, windowsHide: true },
    );
    expect(probe.stdout.trim()).toBe('packaged server');
    expect(existsSync(join(output, 'dist-server/command-station.js.map'))).toBe(
      false,
    );
    expect(
      existsSync(join(project, 'dist-server/command-station.js.map')),
    ).toBe(true);
  });

  it('drops the flow-agents esbuild edge but keeps what Station reads', () => {
    const root = makeTempDir('station-runtime-flow-agents-');
    const project = join(root, 'project');
    const flowAgents = join(project, 'node_modules/@kontourai/flow-agents');
    writeFixturePackage(
      flowAgents,
      {
        name: '@kontourai/flow-agents',
        version: '9.14.0',
        dependencies: { esbuild: '0.28.1' },
      },
      {
        'build/src/index.js': 'export {};',
        'build/src/cli/assignment-provider.js': '',
        'scripts/hooks/run-hook.js': '',
        'skills/example/SKILL.md': '# skill',
        'kits/builder/skills/deliver/SKILL.md': '# kit skill',
        'kits/builder/evals/workflow.test.mjs':
          'export const evaluation = true;',
        'bundles/flow-agents-bundles.pack': 'pack',
        'schemas/workflow.schema.json': '{}',
        'context/settings/backlog-provider-settings.json': '{}',
        LICENSE: 'MIT',
      },
    );
    // The edge's own copy, nested because it differs from the root one.
    writeFixturePackage(join(flowAgents, 'node_modules/esbuild'), {
      name: 'esbuild',
      version: '0.28.1',
    });
    writeFixturePackage(join(project, 'node_modules/esbuild'), {
      name: 'esbuild',
      version: '0.28.2',
    });
    // Another package's esbuild edge is not excluded.
    writeFixturePackage(join(project, 'node_modules/other-builder'), {
      name: 'other-builder',
      version: '1.0.0',
      dependencies: { esbuild: '0.27.0' },
    });
    writeFixturePackage(
      join(project, 'node_modules/other-builder/node_modules/esbuild'),
      { name: 'esbuild', version: '0.27.0' },
    );
    const output = join(root, 'release');
    stageDesktopServerRuntime({
      projectRoot: project,
      outputRoot: output,
      packages: ['esbuild', '@kontourai/flow-agents', 'other-builder'],
    });
    const staged = join(output, 'node_modules/@kontourai/flow-agents');
    for (const kept of [
      'build/src/index.js',
      'build/src/cli/assignment-provider.js',
      'scripts/hooks/run-hook.js',
      'skills/example/SKILL.md',
      'kits/builder/skills/deliver/SKILL.md',
      'schemas/workflow.schema.json',
      'context/settings/backlog-provider-settings.json',
      'LICENSE',
    ]) {
      expect(existsSync(join(staged, kept)), kept).toBe(true);
    }
    expect(existsSync(join(staged, 'node_modules/esbuild'))).toBe(false);
    // Only flow-agents' own CLI expands its harness bundle pack.
    expect(existsSync(join(staged, 'bundles/flow-agents-bundles.pack'))).toBe(
      false,
    );
    expect(
      readFileSync(
        join(staged, 'kits/builder/evals/workflow.test.mjs'),
        'utf8',
      ),
    ).toContain('evaluation = true');
    // A stray import from flow-agents still resolves, to Station's copy.
    expect(
      JSON.parse(
        readFileSync(
          createRequire(join(staged, 'build/src/index.js')).resolve(
            'esbuild/package.json',
          ),
          'utf8',
        ),
      ).version,
    ).toBe('0.28.2');
    expect(
      existsSync(
        join(
          output,
          'node_modules/other-builder/node_modules/esbuild/package.json',
        ),
      ),
    ).toBe(true);
  });

  it('stages npm alias dependencies by the identity their declaring package names', () => {
    // The installed layout pnpm (hoisted) produces for flow-agents 9.14: the
    // alias sits at the root under its alias name with the real package's
    // manifest inside, and the package's own older surface is nested.
    const root = makeTempDir('station-runtime-alias-');
    const project = join(root, 'project');
    const modules = join(project, 'node_modules');
    const surface = (version: string) => ({
      name: '@kontourai/surface',
      version,
      main: 'index.cjs',
    });
    const flowAgents = join(modules, '@kontourai/flow-agents');
    writeFixturePackage(
      flowAgents,
      {
        name: '@kontourai/flow-agents',
        version: '9.14.0',
        main: 'index.cjs',
        dependencies: {
          '@kontourai/surface': '5.0.0',
          '@kontourai/surface-knowledge': 'npm:@kontourai/surface@6.3.0',
        },
      },
      { 'index.cjs': 'module.exports = {};' },
    );
    writeFixturePackage(
      join(flowAgents, 'node_modules/@kontourai/surface'),
      surface('5.0.0'),
      { 'index.cjs': "module.exports = '5.0.0';" },
    );
    writeFixturePackage(
      join(modules, '@kontourai/surface-knowledge'),
      surface('6.3.0'),
      { 'index.cjs': "module.exports = '6.3.0';" },
    );
    writeFixturePackage(join(modules, '@kontourai/surface'), surface('6.3.0'), {
      'index.cjs': "module.exports = '6.3.0';",
    });
    // An unscoped alias declared by the project itself, as a root import.
    writeFixturePackage(project, {
      name: 'fixture-project',
      version: '0.0.0',
      dependencies: { 'json-schema-v3': 'npm:zod-from-json-schema@^0.0.5' },
    });
    writeFixturePackage(
      join(modules, 'json-schema-v3'),
      { name: 'zod-from-json-schema', version: '0.0.5', main: 'index.cjs' },
      { 'index.cjs': "module.exports = 'v3';" },
    );
    const output = join(root, 'release');
    stageDesktopServerRuntime({
      projectRoot: project,
      outputRoot: output,
      packages: [
        '@kontourai/surface',
        '@kontourai/flow-agents',
        'json-schema-v3',
      ],
    });
    const request = createRequire(
      join(output, 'node_modules/@kontourai/flow-agents/index.cjs'),
    );
    expect(request('@kontourai/surface-knowledge')).toBe('6.3.0');
    expect(request('@kontourai/surface')).toBe('5.0.0');
    expect(request('json-schema-v3')).toBe('v3');

    // Negative control: an alias directory holding a package other than the
    // one the spec names is refused, not staged.
    writeFixturePackage(join(modules, '@kontourai/surface-knowledge'), {
      name: '@kontourai/other',
      version: '6.3.0',
    });
    expect(() =>
      stageDesktopServerRuntime({
        projectRoot: project,
        outputRoot: join(root, 'refused'),
        packages: ['@kontourai/flow-agents'],
      }),
    ).toThrow(
      'Runtime dependency @kontourai/surface-knowledge required by @kontourai/flow-agents is not installed',
    );
  });

  it('prunes Windows debug symbols but keeps the binaries beside them', () => {
    const root = makeTempDir('station-runtime-pdb-');
    const project = join(root, 'project');
    writeFixturePackage(
      join(project, 'node_modules/native-addon'),
      { name: 'native-addon', version: '1.0.0' },
      {
        'bin/addon.node': 'binary',
        'bin/addon.pdb': 'symbols',
        'bin/helper.exe': 'binary',
        'bin/helper.PDB': 'symbols',
      },
    );
    const output = join(root, 'release');
    stageDesktopServerRuntime({
      projectRoot: project,
      outputRoot: output,
      packages: ['native-addon'],
    });
    expect(
      readdirSync(join(output, 'node_modules/native-addon/bin')).sort(),
    ).toEqual(['addon.node', 'helper.exe']);
  });

  it('reuses a compatible nearest ancestor instead of duplicating its dependency tree', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-runtime-ancestor-'));
    temporaryRoots.push(root);
    const project = join(root, 'project');
    const output = join(root, 'release');
    const put = (
      path: string,
      name: string,
      version: string,
      dependencies = {},
      entry = `module.exports = '${version}';`,
    ) => {
      mkdirSync(path, { recursive: true });
      writeFileSync(
        join(path, 'package.json'),
        JSON.stringify({ name, version, dependencies, main: 'index.cjs' }),
      );
      writeFileSync(join(path, 'index.cjs'), entry);
    };
    put(join(project, 'node_modules/shared'), 'shared', '2.0.0');
    put(join(project, 'node_modules/bridge'), 'bridge', '2.0.0');
    const owner = join(project, 'node_modules/owner');
    put(owner, 'owner', '1.0.0', { shared: '1.0.0', bridge: '1.0.0' });
    put(join(owner, 'node_modules/shared'), 'shared', '1.0.0');
    put(
      join(owner, 'node_modules/bridge'),
      'bridge',
      '1.0.0',
      { shared: '1.0.0' },
      "module.exports = require('shared');",
    );
    stageDesktopServerRuntime({
      projectRoot: project,
      outputRoot: output,
      packages: ['shared', 'bridge', 'owner'],
    });
    const bridge = join(
      output,
      'node_modules/owner/node_modules/bridge/index.cjs',
    );
    const request = createRequire(bridge);
    expect(request(bridge)).toBe('1.0.0');
    expect(request.resolve('shared')).toBe(
      realpathSync(
        join(output, 'node_modules/owner/node_modules/shared/index.cjs'),
      ),
    );
    expect(existsSync(join(dirname(bridge), 'node_modules/shared'))).toBe(
      false,
    );
  });

  it('plans sibling shadows before hoisting a child dependency', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-runtime-shadow-'));
    temporaryRoots.push(root);
    const project = join(root, 'project');
    const output = join(root, 'release');
    const put = (
      path: string,
      name: string,
      version: string,
      dependencies = {},
      entry = `module.exports = '${version}';`,
    ) => {
      mkdirSync(path, { recursive: true });
      writeFileSync(
        join(path, 'package.json'),
        JSON.stringify({ name, version, dependencies, main: 'index.cjs' }),
      );
      writeFileSync(join(path, 'index.cjs'), entry);
    };
    const shared = join(project, 'node_modules/shared');
    put(shared, 'shared', '1.0.0');
    put(join(project, 'node_modules/child'), 'child', '2.0.0');
    const owner = join(project, 'node_modules/owner');
    put(owner, 'owner', '1.0.0', { child: '1.0.0', shared: '2.0.0' });
    put(join(owner, 'node_modules/shared'), 'shared', '2.0.0');
    const child = join(owner, 'node_modules/child');
    put(
      child,
      'child',
      '1.0.0',
      { shared: '1.0.0' },
      "module.exports = require('shared');",
    );
    mkdirSync(join(child, 'node_modules'), { recursive: true });
    symlinkSync(
      shared,
      join(child, 'node_modules/shared'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    stageDesktopServerRuntime({
      projectRoot: project,
      outputRoot: output,
      packages: ['shared', 'child', 'owner'],
    });
    const entry = join(
      output,
      'node_modules/owner/node_modules/child/index.cjs',
    );
    expect(createRequire(entry)(entry)).toBe('1.0.0');
  });

  it('reserves explicit runtime roots before their transitive versions', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-runtime-roots-'));
    temporaryRoots.push(root);
    const project = join(root, 'project');
    const output = join(root, 'release');
    for (const [path, name, version, dependencies] of [
      ['owner', 'owner', '1.0.0', { shared: '1.0.0' }],
      ['owner/node_modules/shared', 'shared', '1.0.0', {}],
      ['shared', 'shared', '2.0.0', {}],
    ] as const) {
      const target = join(project, 'node_modules', path);
      mkdirSync(target, { recursive: true });
      writeFileSync(
        join(target, 'package.json'),
        JSON.stringify({ name, version, dependencies, main: 'index.cjs' }),
      );
      writeFileSync(
        join(target, 'index.cjs'),
        `module.exports = '${version}';`,
      );
    }
    stageDesktopServerRuntime({
      projectRoot: project,
      outputRoot: output,
      packages: ['owner', 'shared'],
    });
    const request = createRequire(join(output, 'entry.cjs'));
    expect(request('shared')).toBe('2.0.0');
    expect(
      createRequire(join(output, 'node_modules/owner/index.cjs'))('shared'),
    ).toBe('1.0.0');
  });

  it('rejects Windows runtime destinations that cannot fit below an ordinary install root', () => {
    const root = makeTempDir('station-desktop-install-path-');
    const { projectRoot, packageName } = createDeepRuntimeFixture(root);
    expect(() =>
      stageDesktopServerRuntime({
        projectRoot,
        outputRoot: join(root, 'runtime'),
        packages: [packageName],
        platform: 'win32',
        windowsWixResourceRoot: join(root, 'wix-resources'),
      }),
    ).toThrow(/Windows installer path exceeds/);
    expect(
      existsSync(
        join(root, 'wix-resources', WINDOWS_DESKTOP_RUNTIME_TAURI_CONFIG),
      ),
    ).toBe(false);
    expect(() =>
      stageDesktopServerRuntime({
        projectRoot,
        outputRoot: join(root, 'linux-runtime'),
        packages: [packageName],
        platform: 'linux',
      }),
    ).not.toThrow();
  });

  it.each([
    ['file', 213],
    ['directory', 201],
  ] as const)(
    'enforces the Windows %s destination boundary independently of build-host paths',
    (kind, relativeLength) => {
      const root = makeTempDir('station-desktop-path-boundary-');
      const projectRoot = createBudgetFixture(root);
      const outputRoot = join(root, 'runtime');
      const wixRoot = join(root, 'wix-resources');
      const packagePath = 'node_modules/fixture-runtime/';
      const name = 'x'.repeat(relativeLength - packagePath.length);
      const addEntry = (entryName: string) => {
        const entryPath = join(projectRoot, packagePath, entryName);
        if (kind === 'directory') mkdirSync(entryPath);
        else writeFileSync(entryPath, 'payload');
      };
      addEntry(name);
      stageDesktopServerRuntime({
        projectRoot,
        outputRoot,
        packages: ['fixture-runtime'],
        platform: 'win32',
        windowsWixResourceRoot: wixRoot,
      });
      expect(
        inspectDesktopServerRuntime(outputRoot, undefined, 'win32')
          .maxInstallRootLength,
      ).toBe(45);
      expect(
        readFileSync(join(wixRoot, 'installer-path-budget.nsh'), 'utf8'),
      ).toBe('!define STATION_WINDOWS_MAX_INSTALL_ROOT 45\n');
      addEntry(`${name}x`);
      expect(() =>
        stageDesktopServerRuntime({
          projectRoot,
          outputRoot,
          packages: ['fixture-runtime'],
          platform: 'win32',
          windowsWixResourceRoot: wixRoot,
        }),
      ).toThrow(/Windows installer path exceeds/);
      expect(existsSync(join(wixRoot, 'installer-path-budget.nsh'))).toBe(
        false,
      );
    },
  );

  it('budgets all configured resource destinations after staging and invalidates unsafe headers', () => {
    const root = makeTempDir('station-desktop-all-paths-');
    const projectRoot = createBudgetFixture(root);
    const outputRoot = join(projectRoot, 'dist-desktop-runtime');
    const resourceRoot = join(
      projectRoot,
      WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR,
    );
    const configRoot = join(projectRoot, 'src-desktop');
    mkdirSync(configRoot);
    writeFileSync(
      join(configRoot, 'tauri.windows.conf.json'),
      JSON.stringify({ bundle: { resources: { '../schemas': 'schemas' } } }),
    );
    const schemas = join(projectRoot, 'schemas');
    mkdirSync(schemas);
    writeFileSync(join(schemas, 'x'.repeat(180)), 'schema');
    stageDesktopServerRuntime({
      projectRoot,
      outputRoot,
      packages: ['fixture-runtime'],
      platform: 'win32',
      windowsWixResourceRoot: resourceRoot,
    });
    expect(
      finalizeWindowsDesktopResourcePaths({ projectRoot, bundlerRoot: 'D:' })
        .maxInstallRootLength,
    ).toBe(70);
    expect(
      readFileSync(join(resourceRoot, 'installer-path-budget.nsh'), 'utf8'),
    ).toBe('!define STATION_WINDOWS_MAX_INSTALL_ROOT 70\n');
    writeFileSync(join(schemas, 'x'.repeat(206)), 'too deep');
    expect(() =>
      finalizeWindowsDesktopResourcePaths({ projectRoot, bundlerRoot: 'D:' }),
    ).toThrow(/Windows installer path exceeds/);
    expect(existsSync(join(resourceRoot, 'installer-path-budget.nsh'))).toBe(
      false,
    );
  });

  it('uses shallow WiX sources while keeping installable runtime destinations', () => {
    const root = mkdtempSync(join(tmpdir(), 'station-desktop-wix-path-'));
    temporaryRoots.push(root);
    const { projectRoot, packageName } = createDeepRuntimeFixture(
      join(root, 'build-host-'.repeat(15)),
      2,
    );
    const outputRoot = join(projectRoot, 'runtime');
    const wixRoot = join(root, 'wix-resources');
    const configRoot = join(projectRoot, 'src-desktop');
    mkdirSync(configRoot, { recursive: true });

    stageDesktopServerRuntime({
      projectRoot,
      outputRoot,
      packages: [packageName],
      windowsWixResourceRoot: wixRoot,
      windowsTauriConfigRoot: configRoot,
    });

    const config = JSON.parse(
      readFileSync(join(wixRoot, WINDOWS_DESKTOP_RUNTIME_TAURI_CONFIG), 'utf8'),
    ) as { bundle: { resources: Record<string, string | null> } };
    expect(
      config.bundle.resources['../dist-desktop-runtime/node_modules'],
    ).toBeNull();

    const deepTarget = ['node_modules', packageName, 'node_modules'].join('/');
    const [aliasSource] =
      Object.entries(config.bundle.resources).find(
        ([, target]) => target === deepTarget,
      ) ?? [];
    expect(aliasSource).toMatch(/wix-resources\/modules-0001$/);
    expect(
      readFileSync(
        join(wixRoot, 'modules-0001', packageName, 'runtime.js'),
        'utf8',
      ),
    ).toBe('export default true;');

    // This is the failing pre-fix shape: WiX receives the whole nested source
    // path. The generated map instead gives it a single shallow alias.
    const legacyWixSource = `${outputRoot}/${deepTarget}/${packageName}/runtime.js`;
    const shallowWixSource = `E:/station/src-desktop/${aliasSource}/${packageName}/runtime.js`;
    expect(legacyWixSource.length).toBeGreaterThan(260);
    expect(shallowWixSource.length).toBeLessThanOrEqual(259);
  });

  it('refuses a bundler source path of 260 characters, with the package name counted', () => {
    const root = makeTempDir('station-desktop-wix-source-');
    const projectRoot = join(root, 'project');
    const name = `@station-fixture/${'long-package-name-'.repeat(3)}runtime`;
    const packageRoot = join(projectRoot, 'node_modules', name);
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(
      join(packageRoot, 'package.json'),
      JSON.stringify({ name, version: '1.0.0' }),
    );
    const configRoot = join(projectRoot, 'src-desktop');
    mkdirSync(configRoot);
    writeFileSync(
      join(configRoot, 'tauri.windows.conf.json'),
      JSON.stringify({ bundle: { resources: {} } }),
    );
    // GitHub's checkout, and the path as Tauri writes it for WiX.
    const bundlerRoot = 'D:\\a\\station\\station\\src-desktop';
    const prefix = `${bundlerRoot}\\..\\${WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR}\\modules-0000\\${name}\\`;
    const stage = (length: number) => {
      const file = 'x'.repeat(length - prefix.length);
      writeFileSync(join(packageRoot, file), 'payload');
      stageDesktopServerRuntime({
        projectRoot,
        outputRoot: join(projectRoot, 'dist-desktop-runtime'),
        packages: [name],
        platform: 'win32',
        windowsWixResourceRoot: join(
          projectRoot,
          WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR,
        ),
      });
      return finalizeWindowsDesktopResourcePaths({ projectRoot, bundlerRoot });
    };
    expect(stage(259).maxSourceLength).toBe(259);
    expect(() => stage(260)).toThrow(
      /source path has 260 characters, more than 259/,
    );
  });

  it('lists each node_modules directory once, installs every file and keeps the Tauri overrides short', async () => {
    const root = makeTempDir('station-desktop-wix-list-');
    const projectRoot = join(root, 'project');
    const packages: string[] = [];
    const addPackage = (
      path: string,
      name: string,
      version: string,
      dependencies: Record<string, string> = {},
    ) => {
      const directory = join(projectRoot, 'node_modules', path);
      mkdirSync(join(directory, 'lib'), { recursive: true });
      writeFileSync(
        join(directory, 'package.json'),
        JSON.stringify({ name, version, dependencies }),
      );
      writeFileSync(join(directory, 'lib', 'main.js'), `${name}@${version}`);
    };
    // As many packages as Station's runtime has at the top level.
    for (let index = 0; index < 430; index += 1) {
      const name = `${index % 3 === 0 ? '@station-fixture/' : ''}runtime-package-${index}`;
      packages.push(name);
      addPackage(name, name, '1.0.0');
    }
    addPackage('@station-fixture/owner', '@station-fixture/owner', '1.0.0', {
      'runtime-package-1': '2.0.0',
      '@station-fixture/runtime-package-3': '2.0.0',
    });
    for (const name of [
      'runtime-package-1',
      '@station-fixture/runtime-package-3',
    ])
      addPackage(`@station-fixture/owner/node_modules/${name}`, name, '2.0.0');
    packages.push('@station-fixture/owner');
    const outputRoot = join(projectRoot, 'dist-desktop-runtime');
    const wixRoot = join(projectRoot, WINDOWS_DESKTOP_RUNTIME_RESOURCE_DIR);
    const configRoot = join(projectRoot, 'src-desktop');
    mkdirSync(configRoot);
    stageDesktopServerRuntime({
      projectRoot,
      outputRoot,
      packages,
      platform: 'win32',
      arch: 'x64',
      windowsWixResourceRoot: wixRoot,
    });
    const configPath = join(wixRoot, WINDOWS_DESKTOP_RUNTIME_TAURI_CONFIG);
    const overlay = JSON.parse(readFileSync(configPath, 'utf8'));
    const listed = Object.entries(
      overlay.bundle.resources as Record<string, string | null>,
    ).filter((entry): entry is [string, string] => entry[1] !== null);
    expect(listed.map(([, target]) => target).sort()).toEqual([
      'node_modules',
      'node_modules/@station-fixture/owner/node_modules',
    ]);

    // The installer receives each runtime file exactly once, with its bytes.
    const filesBelow = (directory: string) =>
      readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name));
    const installed = listed
      .flatMap(([source, target]) => {
        const alias = resolve(configRoot, source);
        return filesBelow(alias).map((file) => [
          join(target, relative(alias, file)),
          readFileSync(file, 'utf8'),
        ]);
      })
      .sort();
    const runtime = filesBelow(join(outputRoot, 'node_modules'))
      .map((file) => [relative(outputRoot, file), readFileSync(file, 'utf8')])
      .sort();
    expect(runtime).toHaveLength((packages.length + 2) * 2);
    expect(installed).toEqual(runtime);

    // Nightly lists the deep directory again. The staged list comes last and
    // still removes it. The Tauri CLI keeps the nulls in what it hands on.
    const nightly = JSON.parse(
      readFileSync(
        new URL('../../src-desktop/tauri.nightly.conf.json', import.meta.url),
        'utf8',
      ),
    );
    const handedOn = {
      ...nightly,
      build: { ...nightly.build, ...overlay.build },
      bundle: {
        ...nightly.bundle,
        resources: { ...nightly.bundle.resources, ...overlay.bundle.resources },
      },
    };
    const platform = JSON.parse(
      readFileSync(
        new URL('../../src-desktop/tauri.windows.conf.json', import.meta.url),
        'utf8',
      ),
    );
    const merged = mergeJsonPatch(platform, handedOn);
    expect(merged.bundle.resources).toEqual({
      '../dist-desktop-runtime/dist-server': 'dist-server',
      '../dist-desktop-runtime/examples': 'examples',
      '../schemas': 'schemas',
      ...Object.fromEntries(listed),
    });
    expect(merged.build.beforeBuildCommand).toBe('');
    expect(merged.bundle.windows).toEqual(platform.bundle.windows);
    const limit = readFileSync(
      new URL('../../src-desktop/build.rs', import.meta.url),
      'utf8',
    ).match(/LONGEST_WINDOWS_TAURI_CONFIG: usize = ([\d_]+);/)?.[1];
    expect(JSON.stringify(handedOn).length).toBeLessThan(
      Number(limit?.replaceAll('_', '')) / 2,
    );

    // The Nightly NSIS block takes the same directories out of the list.
    await stageWindowsRuntimeInstaller(projectRoot, outputRoot, wixRoot);
    const header = readFileSync(
      join(wixRoot, 'installer-path-budget.nsh'),
      'utf8',
    );
    for (const [source, target] of listed)
      expect(header).toContain(
        [
          `  SetOutPath "$INSTDIR\\${target.replaceAll('/', '\\')}"`,
          `  File /r "${resolve(configRoot, source)}\\*"`,
        ].join('\n'),
      );
    expect(
      JSON.parse(readFileSync(configPath, 'utf8')).bundle.resources,
    ).toEqual({ '../dist-desktop-runtime/node_modules': null });
  });

  async function buildProbe(release: string) {
    const source = join(release, 'review-probe.mjs');
    const output = join(release, 'dist-server', 'review-probe.mjs');
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(
      source,
      [
        "import { normalizeTrustBundle } from '@kontourai/flow';",
        "import { discoverSurveyGateReviewWork } from '@kontourai/flow-agents';",
        "import { classifyNodes } from '@kontourai/veritas/engine';",
        "if (typeof normalizeTrustBundle !== 'function') process.exit(2);",
        "if (typeof discoverSurveyGateReviewWork !== 'function') process.exit(2);",
        "if (typeof classifyNodes !== 'function') process.exit(2);",
      ].join('\n'),
    );

    await esbuild.build({
      bundle: true,
      platform: 'node',
      target: 'node24',
      format: 'esm',
      entryPoints: [source],
      outfile: output,
      external: STATION_SERVER_EXTERNALS,
      banner: {
        js: "import { createRequire as __stationCreateRequire } from 'node:module'; const require = __stationCreateRequire(import.meta.url);",
      },
    });
    expect(readFileSync(output, 'utf8')).toContain(
      'from "@kontourai/veritas/engine"',
    );

    expect(() =>
      execFileSync(process.execPath, [output], {
        cwd: release,
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    ).not.toThrow();
  }

  it('preserves package-relative helpers from an immutable source release', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-server-release-'));
    temporaryRoots.push(root);
    const release = join(root, 'releases', 'candidate');
    mkdirSync(release, { recursive: true });
    symlinkSync(join(repoRoot, 'node_modules'), join(release, 'node_modules'));
    await buildProbe(release);
  }, 20_000);

  it('stages a self-contained runtime beside the desktop server resources', async ({
    signal,
  }) => {
    const root = mkdtempSync(join(tmpdir(), 'dr-'));
    temporaryRoots.push(root);
    const release = await buildDesktopResourceFixture(root, signal);
    await yieldToEventLoop(undefined, { signal });
    assertRuntimeContainment(release, root);
    const launched = await startPackagedRuntimeUnderLease(
      release,
      root,
      `desktop-smoke-${randomUUID()}`,
    );
    try {
      expect(launched.launched.expectedIdentity.sha).not.toBe(
        launched.launched.conflictingCheckoutSha,
      );
      expect(launched.identity).toEqual(launched.launched.expectedIdentity);
      expect(launched.identity).toMatchObject({
        sha: readStagedServerBuildStamp(release).sha,
        shaSource: 'build-stamp',
      });
    } finally {
      await terminateDesktopServer(launched.launched.child);
    }
  }, 150_000);

  it('serializes lease ownership across concurrent fixture processes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-desktop-port-lease-'));
    temporaryRoots.push(root);
    const lockPath = join(root, 'listeners.lock');
    const moduleUrl = new URL(
      '../lib/desktop-runtime-port-lease.mjs',
      import.meta.url,
    ).href;
    const results = await Promise.all([
      runPortLeaseChild(lockPath, moduleUrl, 'a'),
      runPortLeaseChild(lockPath, moduleUrl, 'b'),
    ]);
    expect(results.map((result) => result.code)).toEqual([0, 0]);
    const events = results
      .flatMap((result) => result.output.trim().split(/\r?\n/))
      .sort();
    expect(events).toEqual(['enter-a', 'enter-b', 'leave-a', 'leave-b']);
  }, 20_000);

  it('serializes concurrent packaged-runtime fixture starts until each listener block is owned', async ({
    signal,
  }) => {
    const root = mkdtempSync(join(tmpdir(), 'dc-'));
    temporaryRoots.push(root);
    const release = await buildDesktopResourceFixture(root, signal);
    await yieldToEventLoop(undefined, { signal });
    assertRuntimeContainment(release, root);
    const results = await Promise.allSettled([
      startPackagedRuntimeUnderLease(
        release,
        root,
        `desktop-left-${randomUUID()}`,
      ),
      startPackagedRuntimeUnderLease(
        release,
        root,
        `desktop-right-${randomUUID()}`,
      ),
    ]);
    if (results.some((result) => result.status === 'rejected')) {
      await Promise.all(
        results.flatMap((result) =>
          result.status === 'fulfilled'
            ? [terminateDesktopServer(result.value.launched.child)]
            : [],
        ),
      );
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [String(result.reason)] : [],
      );
      throw new Error(
        `Concurrent packaged Station startup failed: ${failures.join('; ')}`,
      );
    }
    const [left, right] = results.map((result) =>
      result.status === 'fulfilled' ? result.value : undefined,
    );
    if (!left || !right)
      throw new Error('Concurrent Station results did not settle');
    try {
      expect(left.port).not.toBe(right.port);
      expect(left.identity.bootId).not.toBe(right.identity.bootId);
      expect(left.identity.instanceId).not.toBe(right.identity.instanceId);
      expect(left.identity).toEqual(left.launched.expectedIdentity);
      expect(right.identity).toEqual(right.launched.expectedIdentity);
    } finally {
      await Promise.all([
        terminateDesktopServer(left.launched.child),
        terminateDesktopServer(right.launched.child),
      ]);
    }
  }, 210_000);
});

describe('optional plugin release staging', () => {
  const id = 'sample';
  const version = '1.0.0';
  const tag = 'sample-release-v1.0.0';
  const origin = 'https://github.com/kontourai/station-plugins';
  const workflow = origin + '/.github/workflows/release.yml@refs/tags/' + tag;
  const source = origin + '.git#sample-v1.0.0';
  const access = {
    permissions: ['navigation.dock'],
    capabilities: ['navigation'],
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function release(change = '') {
    const projectRoot = makeTempDir('optional-package-');
    const outputRoot = join(projectRoot, 'output');
    const registry = 'examples/registry';
    const output = join(outputRoot, registry);
    mkdirSync(join(projectRoot, registry), { recursive: true });
    mkdirSync(output, { recursive: true });
    const catalog = join(output, 'kontour.json');
    const other = { id: 'other', source: 'https://example.org/other.git#v1' };
    writeFileSync(
      catalog,
      JSON.stringify({ version: 1, plugins: [{ id, version, source }, other] }),
    );
    const manifest = {
      name: id,
      version,
      entrypoint: 'app.js',
      layout: { slug: id, source: './layout.json' },
      ...access,
      ...(change === 'permission' ? { permissions: ['plugin.server'] } : {}),
    };
    const bytes = JSON.stringify({
      'plugin.json': JSON.stringify(manifest),
      'layout.json': JSON.stringify({ slug: id }),
      'app.js': 'export default 1',
      'app.css': '.example {}',
      LICENSE: 'Sample',
      ...(change === 'path' ? { '../outside': 'hidden' } : {}),
    });
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(
      join(projectRoot, registry, 'optional-packages.json'),
      JSON.stringify([
        {
          id,
          version,
          workflow: 'release.yml',
          entrypoint: 'app.js',
          sha256,
          ...access,
        },
      ]),
    );
    const base = origin + '/releases/download/' + tag + '/sample';
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === base + '.json')
        return new Response(change === 'digest' ? bytes + ' ' : bytes);
      if (url === base + '.sigstore.json') return new Response('proof');
      throw Error('Unexpected URL ' + url);
    });
    // Substitute only the cryptographic result. Pin matching, digest checks
    // and the package written for the registry all run in the real stager.
    if (change !== 'invalid proof') {
      vi.spyOn(sigstore, 'createPluginSigstoreVerifier').mockReturnValue({
        verify({ artifactDigest, bundleBytes }) {
          expect(artifactDigest).toBe('sha256:' + sha256);
          expect(new TextDecoder().decode(bundleBytes)).toBe('proof');
          return {
            state: 'verified',
            signedAt: '2026-12-16T14:28:26.000Z',
            identity: {
              subjectAlternativeName: workflow,
              buildConfigUri: workflow,
              issuer: 'https://token.actions.githubusercontent.com',
              runnerEnvironment: 'github-hosted',
              sourceRepositoryUri: origin,
              sourceRepositoryRef: 'refs/tags/' + tag,
              repositoryId: change === 'signer' ? '123' : '1496784990',
              ownerId: '278266410',
              trigger: 'push',
            },
          };
        },
      });
    }
    return {
      stage: () => stageOptionalPluginPackages({ projectRoot, outputRoot }),
      other,
      output,
      catalog,
    };
  }

  it('makes only the selected layout available locally without an install record or dependency scripts', async () => {
    const { stage, other, output, catalog } = release();
    await stage();
    expect(JSON.parse(readFileSync(catalog, 'utf8')).plugins).toEqual([
      { id, version, source: './packages/sample' },
      other,
    ]);
    const dir = join(output, 'packages/sample');
    expect(readdirSync(dir).sort()).toEqual([
      'LICENSE',
      'app.css',
      'app.js',
      'layout.json',
      'plugin.json',
    ]);
    expect(readFileSync(join(dir, 'app.js'), 'utf8')).toBe('export default 1');
  });
  it.each([
    ['digest', /digest/],
    ['invalid proof', /Refused provenance/],
    ['signer', /signer/],
    ['permission', /reviewed manifest/],
    ['path', /package files/],
  ] as const)(
    'refuses a changed %s before publishing any local source',
    async (change, error) => {
      const { stage, output, catalog } = release(change);
      await expect(stage()).rejects.toThrow(error);
      expect(JSON.parse(readFileSync(catalog, 'utf8')).plugins[0].source).toBe(
        source,
      );
      expect(readdirSync(join(output, 'packages'))).toEqual([]);
    },
  );
});

describe('bundled registry distribution', () => {
  function sourceFixture() {
    const root = makeTempDir('station-bundled-registry-');
    mkdirSync(join(root, 'examples/registry/integrations/tool'), {
      recursive: true,
    });
    mkdirSync(join(root, 'examples/rounds/skills/rounds'), { recursive: true });
    writeFileSync(
      join(root, 'examples/registry/default.json'),
      JSON.stringify({
        version: 1,
        plugins: [{ id: 'rounds', source: '../rounds' }],
        tools: [{ id: 'tool', source: './integrations/tool' }],
      }),
    );
    writeFileSync(
      join(root, 'examples/registry/kontour.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          { id: 'external', source: 'https://example.org/plugin.git#v1' },
        ],
      }),
    );
    writeFileSync(
      join(root, 'examples/rounds/plugin.json'),
      '{"name":"rounds","version":"1.0.0"}',
    );
    writeFileSync(
      join(root, 'examples/rounds/skills/rounds/SKILL.md'),
      'Review the plan.',
    );
    writeFileSync(
      join(root, 'examples/registry/integrations/tool/mcp.json'),
      '{"command":"review"}',
    );
    for (const args of [
      ['init', '-q'],
      ['add', 'examples'],
    ])
      execFileSync('git', args, {
        cwd: root,
        windowsHide: true,
        stdio: 'ignore',
      });
    return root;
  }

  it('stages the tracked default catalog, plugins and integration bytes without build-host extras', () => {
    const root = sourceFixture();
    writeFileSync(
      join(root, 'examples/rounds/private-untracked.txt'),
      'must not ship',
    );
    const outputRoot = join(root, 'staged');
    stageBundledRegistry({ projectRoot: root, outputRoot });
    expect(
      readFileSync(
        join(outputRoot, 'examples/rounds/skills/rounds/SKILL.md'),
        'utf8',
      ),
    ).toBe('Review the plan.');
    expect(
      readFileSync(
        join(outputRoot, 'examples/registry/integrations/tool/mcp.json'),
        'utf8',
      ),
    ).toBe('{"command":"review"}');
    expect(
      JSON.parse(
        readFileSync(
          join(outputRoot, 'examples/registry/default.json'),
          'utf8',
        ),
      ).plugins[0].source,
    ).toBe('../rounds');
    expect(
      readFileSync(join(outputRoot, 'examples/registry/kontour.json'), 'utf8'),
    ).toBe(readFileSync(join(root, 'examples/registry/kontour.json'), 'utf8'));
    expect(existsSync(join(outputRoot, 'examples/external'))).toBe(false);
    expect(
      existsSync(join(outputRoot, 'examples/rounds/private-untracked.txt')),
    ).toBe(false);
  });

  it('keeps a contained tracked file link relocatable after the source is removed', () => {
    const root = sourceFixture();
    symlinkSync(
      'skills/rounds/SKILL.md',
      join(root, 'examples/rounds/entry.md'),
    );
    execFileSync('git', ['add', 'examples'], {
      cwd: root,
      windowsHide: true,
      stdio: 'ignore',
    });
    const outputRoot = join(root, 'staged');
    stageBundledRegistry({ projectRoot: root, outputRoot });
    const link = join(outputRoot, 'examples/rounds/entry.md');
    expect(readlinkSync(link).replaceAll('\\', '/')).toBe(
      'skills/rounds/SKILL.md',
    );
    rmSync(join(root, 'examples'), { recursive: true });
    expect(readFileSync(link, 'utf8')).toBe('Review the plan.');
  });

  it('refuses an absolute build-host catalog locator even inside examples', () => {
    const root = sourceFixture();
    writeFileSync(
      join(root, 'examples/registry/default.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          { id: 'rounds', source: realpathSync(join(root, 'examples/rounds')) },
        ],
      }),
    );
    expect(() =>
      stageBundledRegistry({
        projectRoot: root,
        outputRoot: join(root, 'staged'),
      }),
    ).toThrow('source must be relative');
  });

  it('refuses a declared local package with no tracked bytes', () => {
    const root = sourceFixture();
    writeFileSync(
      join(root, 'examples/registry/default.json'),
      JSON.stringify({
        version: 1,
        plugins: [{ id: 'missing', source: '../missing' }],
      }),
    );
    expect(() =>
      stageBundledRegistry({
        projectRoot: root,
        outputRoot: join(root, 'staged'),
      }),
    ).toThrow('no tracked files: examples/missing');
  });

  it('refuses a catalog target outside the distributable examples tree', () => {
    const root = sourceFixture();
    writeFileSync(
      join(root, 'examples/registry/default.json'),
      JSON.stringify({
        version: 1,
        plugins: [{ id: 'escape', source: '../../private' }],
      }),
    );
    expect(() =>
      stageBundledRegistry({
        projectRoot: root,
        outputRoot: join(root, 'staged'),
      }),
    ).toThrow('source escapes examples');
  });
});
