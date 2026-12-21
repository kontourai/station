#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cpus, loadavg, platform, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as idleWait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { tsImport } from 'tsx/esm/api';
import { execFileSyncBounded } from '../lib/bounded-capture.mjs';
import { findFreePortBlock } from '../lib/free-ports.mjs';
import { invokedDirectly } from '../lib/module-entry.mjs';
import {
  captureOwnedProcessOutput,
  executeOwnedProcess,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from '../lib/owned-process.mjs';
import { STATION_SERVER_EXTERNALS } from '../lib/server-build-config.mjs';
import {
  handshakeSummary,
  hourlyStalls,
  scenarioDuration,
  sustainedReads,
} from './server-scenario-sustained.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const git = (root, ...args) =>
  execFileSyncBounded('git', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
const digest = (path) =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

async function stop(owned) {
  const result = await terminateSuiteExecution(owned, {
    processLabel: 'server scenario',
    terminationGraceMs: 5000,
    terminationForceMs: 5000,
    waitForSuiteSettlement,
  });
  assert(
    result.settled && !result.errors.length,
    `process cleanup failed: ${JSON.stringify(result)}`,
  );
  return result;
}

// Build and seed deadlines. Only the seed deadline can be raised, and only
// by an explicit option; runtime phases keep their own deadlines.
const SETUP_TIMEOUT_MS = 180_000;
const MAX_SEED_TIMEOUT_MS = 3_600_000;

async function command(root, args, env, signal, timeoutMs = SETUP_TIMEOUT_MS) {
  signal?.throwIfAborted();
  const owned = executeOwnedProcess(
    process.execPath,
    args,
    undefined,
    'scenario setup',
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const output = captureOwnedProcessOutput(owned);
  const onAbort = () => {
    void owned.forceTerminate();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void owned.forceTerminate();
  }, timeoutMs);
  try {
    const result = await owned.completion;
    signal?.throwIfAborted();
    const captured = output.finish();
    assert(
      !timedOut,
      `scenario setup exceeded ${timeoutMs}ms during ${args[1] === 'run' ? 'build' : 'seed'}`,
    );
    assert.equal(result.status, 0, `setup failed: ${captured.stderr.text}`);
    assert(
      !captured.truncated && !captured.invalidUtf8,
      'setup output incomplete',
    );
    return captured.stdout.text;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    await stop(owned);
  }
}

function children(pid) {
  const rows = execFileSyncBounded('ps', ['-A', '-o', 'pid=,ppid='], {
    encoding: 'utf8',
    windowsHide: true,
  })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));
  const ids = new Set([pid]);
  let previous;
  do {
    previous = ids.size;
    for (const [child, parent] of rows) if (ids.has(parent)) ids.add(child);
  } while (ids.size !== previous);
  return ids.size - 1;
}

// Store only the numeric read model counters. The diagnostics bundle also
// contains unrelated installation metadata that must stay out of receipts.
async function readCounters(call) {
  const { json } = await call('/api/diagnostics/bundle');
  const totals = json.sessionReadModel?.byPurpose;
  assert(totals && typeof totals === 'object', 'missing read counters');
  return Object.fromEntries(
    Object.entries(totals).map(([purpose, values]) => [
      purpose,
      Object.fromEntries(
        [
          'reads',
          'threadScopedReads',
          'totalMs',
          'maxTotalMs',
          'buildMs',
          'maxBuildMs',
          'threadsConsidered',
          'projectionRefolded',
          'projectionReused',
          'countRefreshed',
          'countReused',
        ].map((name) => {
          assert(
            Number.isFinite(values[name]) && values[name] >= 0,
            'invalid read counter',
          );
          return [name, values[name]];
        }),
      ),
    ]),
  );
}

function verifyRefresh(before, after, listReads) {
  for (const counter of ['reads', 'projectionRefolded', 'countRefreshed']) {
    assert(
      after[counter] - before[counter] >= listReads,
      `missing serving worker refresh during writes: ${counter}`,
    );
  }
}

// Keep the writer off both the timing client and the serving worker. Require
// the real HTTP window to agree with the tape before accepting a sample.
async function streamWhileReading({
  seedPath,
  env,
  home,
  busy,
  signal,
  measure,
  turnId = 'perf-stream',
  observed,
  call,
  readList,
  identityProbe,
}) {
  const writer = new Worker(seedPath, {
    env,
    argv: [JSON.stringify({ home, rounds: busy.rounds, turnId })],
    execArgv: [],
  });
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  // Hold failures until the client has settled any concurrent HTTP requests.
  const exit = once(writer, 'exit', { signal: lifetime }).then(
    ([code]) => ({ code }),
    (error) => ({ error }),
  );
  const receive = async (expected) => {
    const [actual] = await once(writer, 'message', { signal: lifetime });
    assert.equal(actual, expected, 'unexpected stream acknowledgment');
  };
  try {
    await receive('ready');
    await measure(() =>
      concurrentReads(
        call,
        readList,
        busy,
        (i) => {
          const committed = receive(i);
          writer.postMessage(i);
          return committed;
        },
        observed,
        identityProbe,
      ),
    );
    const result = await exit;
    if ('error' in result) throw result.error;
    assert.equal(result.code, 0, 'stream writer exited unsuccessfully');
    const { json } = await call(
      '/api/orchestration/sessions/perf-history/event-window?turnLimit=1',
    );
    const events = json.data.events
      .map((row) => row.event)
      .filter((event) => event.turnId === turnId);
    assert.deepEqual(
      events.map((event) => event.eventId),
      [
        `${turnId}-start`,
        ...Array.from({ length: busy.rounds }, (_, i) => `${turnId}-${i}`),
        `${turnId}-end`,
      ],
      'served stream incomplete or out of order',
    );
  } finally {
    await writer.terminate();
  }
}

// Launch the reads first so a fast handshake cannot finish before the batch starts.
// Each round settles before the next one, with at most three HTTP requests,
// or four when an identity probe is enabled.
async function concurrentReads(
  call,
  readList,
  busy,
  append,
  observed = {},
  identityProbe,
) {
  observed.contract ??= await tsImport(
    '@kontourai/station-contracts/environment-security',
    import.meta.url,
  );
  const { PUBLIC_STATION_HANDSHAKE_PATH, parsePublicStationHandshake } =
    observed.contract;
  const samples = [];
  const identitySamples = [];
  async function handshake() {
    const start = performance.now();
    const { json } = await call(
      PUBLIC_STATION_HANDSHAKE_PATH,
      undefined,
      false,
    );
    const elapsed = performance.now() - start;
    const parsed = parsePublicStationHandshake(json);
    assert(parsed?.environmentId, 'invalid public handshake');
    observed.identity ??= parsed.environmentId;
    assert.equal(
      parsed.environmentId,
      observed.identity,
      'Station changed during measurement',
    );
    samples.push(elapsed);
  }
  async function readWindow(id) {
    const { json } = await call(
      `/api/orchestration/sessions/${id}/event-window?turnLimit=20`,
    );
    const data = json.data;
    assert.equal(data?.session?.threadId, id, 'wrong busy transcript');
    assert.equal(data.hasMore, busy.turns > 20, 'wrong busy pagination');
    assert(
      data.events.some(
        ({ event }) =>
          event.turnId === `${id}-turn-${busy.turns - 1}` &&
          event.method === 'turn.completed',
      ),
      'missing latest completed turn',
    );
  }
  for (let i = 0; i < busy.rounds; i += 1) {
    await Promise.all([
      readWindow(`perf-session-${1 + (i % busy.histories)}`),
      i % 10 === 0 ? readList() : undefined,
      handshake(),
      identityProbe?.(identitySamples),
      append?.(i),
    ]);
  }
  assert.equal(samples.length, busy.rounds);
  observed.samples?.push(...samples);
  if (identityProbe) {
    assert.equal(identitySamples.length, busy.rounds, 'missing identity reads');
    observed.identitySamples?.push(...identitySamples);
  }
  return {
    windowReads: busy.rounds,
    listReads: Math.ceil(busy.rounds / 10),
    handshakeMs: handshakeSummary(samples),
    ...(identityProbe ? { identityMs: handshakeSummary(identitySamples) } : {}),
  };
}

/**
 * @typedef {{ elapsedMs: number, cpuMs: number, requests: number, rssBytes: number, sampleSettlementMs: number, eventLoopDelayMs: { samples: number, stallsOverOneSecond: number, stallsPerHour?: number|null, p50: number|null, p99: number|null, max: number|null }, latencyMs?: number, eventCount?: number, imageCount?: number, sessionCount?: number, hasMore?: boolean, childProcessCount?: number, windowReads?: number, listReads?: number, handshakeMs?: { samples: number, p50: number, p99: number, max: number }, identityMs?: { samples: number, p50: number, p99: number, max: number } }} ScenarioPhase
 * @typedef {Record<string, Record<string, number>>} ReadCounters
 * @typedef {{ outcome: string, runId: string, sourceRevision: string, serverBundleSha256?: string, workload: { sessions: number, turns: number, images: number, idleMs: number, busy?: { histories: number, turns: number, rounds: number }, engine: string, turnDispatch: boolean, identityProbe: boolean, stream?: { writer: string, deltas: number, threadId: string } }, setup: { buildTimeoutMs: number, seedTimeoutMs: number, seedTimeoutOverridden: boolean }, identity?: { instanceId: string, bootId: string, sha: string }, seedMs: number, readCounters?: {beforeIdle: ReadCounters, afterIdle: ReadCounters, beforeConcurrent: ReadCounters, afterConcurrent: ReadCounters, afterStreaming: ReadCounters, afterSustained?: ReadCounters}, sustained?: {requestedMs: number, observedMs: number, completedBatches: number, pendingBatch: number|null}, spawnToReadyMs: number, spawnToBootMs: number, fixture: { sessions: number, events: number, totalEvents: number, images: number }, phases: Record<string, ScenarioPhase>, cleanup: { settled: boolean } }} ServerScenarioReceipt
 */

/**
 * A failed HTTP read or incomplete fixture never becomes a timing sample.
 * @param {{ root?: string, out?: string, sessions?: number, turns?: number, images?: number, idleMs?: number, streamMs?: number, seedTimeoutMs?: number, identity?: boolean, busy?: { histories: number, turns: number, rounds: number }, allowDirty?: boolean }} options
 * @returns {Promise<ServerScenarioReceipt>}
 */
export async function runServerScenario({
  root = ROOT,
  out,
  sessions = 1000,
  turns = 2500,
  images = 20,
  idleMs = 60_000,
  streamMs,
  seedTimeoutMs,
  identity = false,
  busy,
  allowDirty = false,
} = {}) {
  assert(
    ['darwin', 'linux'].includes(process.platform),
    'scenario requires POSIX ps (Linux/macOS)',
  );
  for (const [name, value] of Object.entries({
    sessions,
    turns,
    images,
    idleMs,
  }))
    assert(Number.isSafeInteger(value) && value > 0, `invalid ${name}`);
  assert(images <= turns, 'images must fit the turn count');
  if (streamMs !== undefined) {
    assert(busy, '--stream-seconds requires --busy');
    assert(
      Number.isSafeInteger(streamMs) && streamMs > 0 && streamMs <= 3_600_000,
      'invalid stream duration',
    );
  }
  assert(
    seedTimeoutMs === undefined ||
      (Number.isSafeInteger(seedTimeoutMs) &&
        seedTimeoutMs > 0 &&
        seedTimeoutMs <= MAX_SEED_TIMEOUT_MS),
    'invalid seed timeout',
  );
  assert(typeof identity === 'boolean', 'invalid identity option');
  assert(!identity || busy, '--identity requires --busy');
  if (busy) {
    const { histories, turns, rounds } = busy;
    for (const [name, value] of Object.entries({ histories, turns, rounds }))
      assert(Number.isSafeInteger(value) && value > 0, `invalid busy ${name}`);
    assert(histories < sessions, 'reserve one session for the main history');
  }
  root = resolve(root);
  const sha = git(root, 'rev-parse', 'HEAD');
  const dirty = git(root, 'status', '--porcelain');
  assert(
    allowDirty || !dirty,
    'commit first: scenario requires a clean source tree',
  );
  const runId = randomUUID();
  const outputDir = resolve(
    out ?? join(ROOT, '.kontourai/server-scenario', sha, runId),
  );
  mkdirSync(outputDir, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), 'station-server-scenario-'));
  const home = join(scratch, 'instances', 'scenario');
  const generated = join(root, '.kontourai/server-scenario-build', runId);
  mkdirSync(generated, { recursive: true });
  const port = await findFreePortBlock(4);
  assert(![3000, 3141].some((p) => p >= port && p < port + 4), 'reserved port');
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: join(scratch, 'user'),
    TMPDIR: scratch,
    DOTENV_CONFIG_PATH: join(scratch, 'no-inherited-dotenv'),
    STATION_ROOT: scratch,
    STATION_HOME: home,
    STATION_INSTANCE_ID: `perf-${runId}`,
    PORT: String(port),
    MCP_UI_FRAME_PORT: String(port + 2),
    STATION_STDOUT_HANDSHAKE: '1',
    STATION_TELEMETRY_ENABLED: 'false',
    STATION_TELEMETRY_ENDPOINT: '',
    STATION_USAGE_TELEMETRY_KEY: '',
    OTEL_EXPORTER_OTLP_ENDPOINT: '',
    CODEX_HOME: join(scratch, 'codex'),
    CLAUDE_CONFIG_DIR: join(scratch, 'claude'),
    STATION_EXTERNAL_CODEX_SOURCE_ROOT: join(scratch, 'codex'),
    STATION_EXTERNAL_CLAUDE_SOURCE_ROOT: join(scratch, 'claude'),
    STATION_EXTERNAL_OPENCODE_SOURCE_ROOT: join(scratch, 'opencode'),
    STATION_EXTERNAL_GROK_SOURCE_ROOT: join(scratch, 'grok'),
    // The identity route answers only with a boot id. The CLI normally
    // assigns one; this direct spawn sets it only for the opt-in probe so
    // the default workload's environment is unchanged.
    ...(identity ? { STATION_BOOT_ID: `perf-boot-${runId}` } : {}),
  };
  for (const path of [
    home,
    env.HOME,
    env.CODEX_HOME,
    env.CLAUDE_CONFIG_DIR,
    env.STATION_EXTERNAL_OPENCODE_SOURCE_ROOT,
    env.STATION_EXTERNAL_GROK_SOURCE_ROOT,
  ])
    mkdirSync(path, { recursive: true, mode: 0o700 });
  const receipt = {
    schemaVersion: 1,
    scenario: 'station-server-v1',
    sourceRevision: sha,
    harnessRevision: git(ROOT, 'rev-parse', 'HEAD'),
    harnessDigest: createHash('sha256')
      .update(
        [
          'server-scenario.mjs',
          'server-scenario-probe.mjs',
          'server-scenario-seed.mjs',
          'server-scenario-sustained.mjs',
        ]
          .map((name) => digest(join(HERE, name)))
          .join(':'),
      )
      .digest('hex'),
    harnessDirty: Boolean(git(ROOT, 'status', '--porcelain')),
    dirty: Boolean(dirty),
    runId,
    startedAt: new Date().toISOString(),
    outcome: 'failed',
    setup: {
      buildTimeoutMs: SETUP_TIMEOUT_MS,
      seedTimeoutMs: seedTimeoutMs ?? SETUP_TIMEOUT_MS,
      seedTimeoutOverridden: seedTimeoutMs !== undefined,
    },
    host: {
      platform: platform(),
      release: release(),
      arch: process.arch,
      node: process.version,
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model,
      totalMemoryBytes: totalmem(),
      loadStart: loadavg(),
    },
    workload: {
      sessions,
      turns,
      images,
      idleMs,
      busy,
      engine: 'deterministic-canonical-event-tape',
      turnDispatch: false,
      identityProbe: identity,
      ...(busy
        ? {
            stream: {
              writer: 'independent-event-store',
              deltas: busy.rounds,
              threadId: 'perf-history',
            },
          }
        : {}),
    },
    ...(streamMs
      ? {
          sustained: {
            requestedMs: streamMs,
            observedMs: 0,
            completedBatches: 0,
            pendingBatch: null,
          },
        }
      : {}),
    instrumentation: {
      eventLoopResolutionMs: 1,
      stallsOverOneSecond:
        'gaps above 1000ms between 10ms probe ticks, including sample boundary',
      sampleWindow:
        'probe reset (preload for startup) through actual sample observation; includes sampler settlement',
      sampleSettlement:
        'child monotonic time from sample IPC handling to actual histogram observation; not IPC round trip',
      idle: 'process.cpuUsage delta; no HTTP polling',
      startup:
        'spawn to structured listening handshake; excludes build and seed',
      latency: 'HTTP round trip through full JSON body parse',
      ...(identity
        ? {
            identity:
              'authenticated GET /api/system/identity beside each handshake; every sample must name the expected instance, boot and source revision',
          }
        : {}),
      childCount: 'all descendants from ps snapshot; excludes server itself',
    },
    phases: {},
  };
  let owned;
  let capture;
  const controller = new AbortController();
  const onSignal = () => {
    controller.abort(Error('scenario interrupted'));
    if (owned) void owned.forceTerminate();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    // Always rebuild the selected tree: a stale dist-server must not acquire
    // the current checkout SHA simply because it already exists on disk.
    const npmCli = process.env.npm_execpath;
    assert(npmCli, 'run through npm run perf:server-scenario');
    await command(
      root,
      [npmCli, 'run', 'build:server'],
      {
        ...process.env,
        STATION_BUILD_SERVER_DIR: generated,
      },
      controller.signal,
    );
    const serverPath = join(generated, 'command-station.js');
    receipt.serverBundleSha256 = digest(serverPath);
    const seedPath = join(generated, 'seed.mjs');
    await build({
      entryPoints: [join(HERE, 'server-scenario-seed.mjs')],
      outfile: seedPath,
      bundle: true,
      platform: 'node',
      format: 'esm',
      external: STATION_SERVER_EXTERNALS,
      alias: {
        '@scenario/event-store': join(
          root,
          'src-server/services/orchestration/event-store.ts',
        ),
        '@scenario/database-path': join(
          root,
          'src-server/domain/migrations/003-orchestration-events.ts',
        ),
        '@scenario/principal': join(
          root,
          'src-server/services/identity/principal-resolver.ts',
        ),
      },
      banner: {
        js: "import { createRequire as __scenarioCreateRequire } from 'node:module'; const require = __scenarioCreateRequire(import.meta.url);",
      },
    });
    const spawned = performance.now();
    owned = executeOwnedProcess(
      process.execPath,
      ['--import', join(HERE, 'server-scenario-probe.mjs'), serverPath],
      undefined,
      'real Station scenario',
      { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
    );
    controller.signal.throwIfAborted();
    capture = captureOwnedProcessOutput(owned);
    const server = owned.child;
    let sequence = 0;
    const probe = (action) =>
      new Promise((done, reject) => {
        const id = ++sequence;
        const deadline = performance.now() + 30_000;
        let settled = false;
        const finish = (error, sample) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          server.off('message', onMessage);
          server.off('exit', onExit);
          server.off('disconnect', onDisconnect);
          controller.signal.removeEventListener('abort', onAbort);
          sample === undefined ? reject(error) : done(sample);
        };
        const cancel = () => {
          if (!server.connected) return;
          try {
            server.send(
              { type: 'server-scenario-probe', id, action: 'cancel' },
              () => {},
            );
          } catch {
            // Cancellation is best effort; owned-process cleanup is authoritative.
          }
        };
        const refuse = (error) => {
          cancel();
          finish(error);
        };
        const canAccept = () => {
          if (settled) return false;
          if (controller.signal.aborted) {
            refuse(controller.signal.reason);
            return false;
          }
          if (performance.now() >= deadline) {
            refuse(Error(`probe ${action} timed out`));
            return false;
          }
          return true;
        };
        let timer;
        const onDeadline = () => {
          if (!canAccept()) return;
          timer = setTimeout(
            onDeadline,
            Math.max(1, deadline - performance.now()),
          );
        };
        timer = setTimeout(
          onDeadline,
          Math.max(1, deadline - performance.now()),
        );
        const onExit = () =>
          finish(
            controller.signal.aborted
              ? controller.signal.reason
              : Error(`server exited during probe ${action}`),
          );
        const onDisconnect = () =>
          finish(
            controller.signal.aborted
              ? controller.signal.reason
              : Error(`server disconnected during probe ${action}`),
          );
        const onAbort = () => refuse(controller.signal.reason);
        function onMessage(value) {
          if (!canAccept()) return;
          if (value?.type !== 'server-scenario-probe' || value.id !== id)
            return;
          if (value.error) {
            const error = Error(value.error);
            if (canAccept()) finish(error);
            return;
          }
          const { type: _type, id: _id, ...sample } = value;
          if (canAccept()) finish(undefined, sample);
        }
        server.on('message', onMessage);
        server.once('exit', onExit);
        server.once('disconnect', onDisconnect);
        controller.signal.addEventListener('abort', onAbort, { once: true });
        if (!canAccept()) return;
        if (!server.connected) return onDisconnect();
        const remainingBudgetMs = deadline - performance.now();
        if (!canAccept()) return;
        try {
          server.send(
            { type: 'server-scenario-probe', id, action, remainingBudgetMs },
            (error) => {
              if (!canAccept()) return;
              if (error) finish(error);
            },
          );
        } catch (error) {
          if (canAccept()) finish(error);
        }
      });
    await new Promise((done, reject) => {
      let buffer = '';
      const timer = setTimeout(
        () => finish(Error('structured readiness handshake timed out')),
        120_000,
      );
      const onData = (chunk) => {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('{')) continue;
          let value;
          try {
            value = JSON.parse(line);
          } catch {
            continue;
          }
          if (value.event === 'listening') {
            if (value.port !== port)
              return finish(Error('readiness port mismatch'));
            receipt.spawnToReadyMs = performance.now() - spawned;
            finish();
          }
        }
      };
      const finish = (error) => {
        clearTimeout(timer);
        server.stdout.off('data', onData);
        error ? reject(error) : done();
      };
      server.stdout.on('data', onData);
      owned.completion.then((result) =>
        finish(
          Error(
            `server exited before scenario completed: ${JSON.stringify(result)}`,
          ),
        ),
      );
    });
    receipt.phases.startup = await probe('sample');
    const api = `http://127.0.0.1:${port}`;
    let credential;
    const call = async (path, body, authenticated = true) => {
      const response = await fetch(`${api}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          'content-type': 'application/json',
          ...(authenticated && credential
            ? { authorization: `Bearer ${credential}` }
            : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(60_000),
        ]),
      });
      const text = await response.text();
      assert(
        response.ok,
        `${path}: HTTP ${response.status}: ${text.slice(0, 300)}`,
      );
      const json = JSON.parse(text);
      assert(json.success !== false, `${path}: unsuccessful payload`);
      return { json, bytes: Buffer.byteLength(text) };
    };
    const phase = async (name, action) => {
      await probe('reset');
      const start = performance.now();
      const facts = await action();
      const elapsedMs = performance.now() - start;
      receipt.phases[name] = {
        ...(await probe('sample')),
        latencyMs: elapsedMs,
        ...facts,
      };
    };
    await phase('homeBoot', async () => {
      const grant = await call('/.well-known/station/v1/pairing/local-grant', {
        secret: readFileSync(
          join(home, 'runtime/local-grant.secret'),
          'utf8',
        ).trim(),
        deviceName: 'server-scenario',
        clientInstanceId: runId,
      });
      credential = grant.json.credential;
      assert(credential, 'local grant must issue credential');
      const start = performance.now();
      const boot = await call('/api/boot');
      receipt.spawnToBootMs = performance.now() - spawned;
      assert.equal(boot.json.version, 1, 'Home boot version');
      for (const name of [
        'auth',
        'config',
        'capabilities',
        'branding',
        'agents',
        'projects',
        'models',
      ])
        assert(
          boot.json.sections?.[name] && !boot.json.sections[name].error,
          `Home boot section ${name} unavailable`,
        );
      return {
        bootLatencyMs: performance.now() - start,
        responseBytes: boot.bytes,
      };
    });
    let identityProbe;
    if (identity) {
      const expected = {
        instanceId: env.STATION_INSTANCE_ID,
        bootId: env.STATION_BOOT_ID,
        sha,
      };
      const readIdentity = async () => {
        const start = performance.now();
        const { json } = await call('/api/system/identity');
        const elapsed = performance.now() - start;
        assert.equal(json.instanceId, expected.instanceId, 'identity instance');
        assert.equal(json.bootId, expected.bootId, 'identity boot');
        assert.equal(json.sha, expected.sha, 'identity source revision');
        return elapsed;
      };
      await readIdentity();
      receipt.identity = expected;
      identityProbe = async (samples) => {
        samples.push(await readIdentity());
      };
    }
    const seedStart = performance.now();
    const seedOutput = await command(
      root,
      [seedPath, JSON.stringify({ home, sessions, turns, images, busy })],
      env,
      controller.signal,
      receipt.setup.seedTimeoutMs,
    );
    receipt.seedMs = performance.now() - seedStart;
    receipt.fixture = JSON.parse(seedOutput.trim().split('\n').at(-1));
    assert.equal(receipt.fixture.sessions, sessions, 'seeded session count');
    if (busy) receipt.readCounters = { beforeIdle: await readCounters(call) };
    await phase('idle', async () => {
      await idleWait(idleMs, undefined, { signal: controller.signal });
      return { childProcessCount: children(server.pid) };
    });
    if (busy) receipt.readCounters.afterIdle = await readCounters(call);
    await phase('sessionDetail', async () => {
      const response = await call('/api/orchestration/sessions/perf-history');
      assert.equal(
        response.json.data?.events?.length,
        1 + turns * 4,
        'detail must reach seeded history',
      );
      const media = response.json.data.events.flatMap(
        (event) => event.attachments ?? [],
      );
      assert.equal(media.length, images, 'detail must reach seeded images');
      assert(
        media.every(
          (image) =>
            image.blobRef &&
            image.dataUrl?.startsWith('data:image/png;base64,'),
        ),
        'detail must hydrate real image blobs',
      );
      return {
        eventCount: response.json.data.events.length,
        imageCount: media.length,
        responseBytes: response.bytes,
      };
    });
    await phase('eventWindow', async () => {
      const response = await call(
        '/api/orchestration/sessions/perf-history/event-window?turnLimit=20',
      );
      const data = response.json.data;
      assert.equal(data?.session?.threadId, 'perf-history', 'window identity');
      assert(data.events.length > 0, 'transcript window must contain history');
      assert.equal(data.hasMore, turns > 20, 'transcript must be paginated');
      const media = data.events.flatMap((row) => row.event.attachments ?? []);
      assert.equal(
        media.length,
        Math.min(images, 20),
        'transcript must reach seeded images',
      );
      assert(
        media.every((image) => image.blobRef && !image.dataUrl),
        'window must contain projected image references',
      );
      return {
        eventCount: data.events.length,
        imageCount: media.length,
        hasMore: data.hasMore,
        responseBytes: response.bytes,
      };
    });
    const readList = async () => {
      const response = await call('/api/orchestration/sessions/read-model');
      assert.equal(
        response.json.data?.filter((s) => s.threadId.startsWith('perf-'))
          .length,
        sessions,
        'read model must reach seeded sessions',
      );
      return {
        sessionCount: response.json.data.length,
        responseBytes: response.bytes,
      };
    };
    await phase('sessionList', readList);
    if (busy) {
      receipt.readCounters.beforeConcurrent = await readCounters(call);
      await phase('concurrentReads', () =>
        concurrentReads(call, readList, busy, undefined, {}, identityProbe),
      );
      receipt.readCounters.afterConcurrent = await readCounters(call);
      const stream = {
        seedPath,
        env,
        home,
        busy,
        signal: controller.signal,
        call,
        readList,
        identityProbe,
      };
      await streamWhileReading({
        ...stream,
        measure: (action) => phase('streaming', action),
      });
      if (receipt.sustained) {
        receipt.readCounters.afterStreaming = await readCounters(call);
        await phase('sustainedStreaming', () =>
          sustainedReads(
            receipt.sustained,
            busy.rounds,
            (turnId, observed) =>
              streamWhileReading({
                ...stream,
                turnId,
                observed,
                measure: (action) => action(),
              }),
            () => probe('sample'),
            { identity },
          ),
        );
        receipt.readCounters.afterSustained = await readCounters(call);
      }
    }
    receipt.afterWorkload = {
      ...(await probe('sample')),
      childProcessCount: children(server.pid),
    };
    if (busy) {
      receipt.readCounters.afterStreaming ??= await readCounters(call);
      const { beforeConcurrent, afterConcurrent, afterStreaming } =
        receipt.readCounters;
      const warm = afterConcurrent['session-list'];
      const streaming = afterStreaming['session-list'];
      verifyRefresh(warm, streaming, receipt.phases.streaming.listReads);
      if (receipt.sustained)
        verifyRefresh(
          streaming,
          receipt.readCounters.afterSustained['session-list'],
          receipt.phases.sustainedStreaming.listReads,
        );
      assert(
        afterConcurrent['session-list']?.reads -
          (beforeConcurrent['session-list']?.reads ?? 0) >=
          receipt.phases.concurrentReads.listReads,
        'missing measured list reads',
      );
    }
    assert.equal(
      git(root, 'rev-parse', 'HEAD'),
      sha,
      'source SHA changed during scenario',
    );
    assert.equal(
      git(root, 'status', '--porcelain'),
      dirty,
      'source tree changed during scenario',
    );
    for (const phase of Object.values(receipt.phases))
      phase.eventLoopDelayMs.stallsPerHour = hourlyStalls(phase);
    receipt.outcome = 'completed';
  } catch (error) {
    receipt.error = error.stack ?? String(error);
    throw error;
  } finally {
    try {
      if (owned) receipt.cleanup = await stop(owned);
    } catch (error) {
      receipt.outcome = 'failed';
      receipt.cleanupError = error.stack ?? String(error);
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      if (capture) {
        const logs = capture.finish();
        writeFileSync(join(outputDir, 'server.stdout.log'), logs.stdout.text);
        writeFileSync(join(outputDir, 'server.stderr.log'), logs.stderr.text);
        if (logs.truncated || logs.invalidUtf8) {
          receipt.outcome = 'failed';
          receipt.logCaptureIncomplete = true;
        }
      }
      receipt.host.loadEnd = loadavg();
      writeFileSync(
        join(outputDir, 'receipt.json'),
        `${JSON.stringify(receipt, null, 2)}\n`,
      );
      rmSync(scratch, { recursive: true, force: true });
      rmSync(generated, { recursive: true, force: true });
      console.log(
        `Server scenario receipt: ${join(outputDir, 'receipt.json')}`,
      );
    }
  }
  assert.equal(receipt.outcome, 'completed', 'scenario incomplete');
  return receipt;
}

if (invokedDirectly(import.meta.url)) {
  const args = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
      const index = arg.indexOf('=');
      return index < 0
        ? [arg.replace(/^--/, ''), true]
        : [arg.slice(2, index), arg.slice(index + 1)];
    }),
  );
  await runServerScenario({
    idleMs: scenarioDuration(args['idle-seconds'], 'idle-seconds'),
    streamMs: scenarioDuration(args['stream-seconds'], 'stream-seconds'),
    // A bare flag; any value (`--identity=yes`) is refused as invalid.
    identity: args.identity ?? false,
    seedTimeoutMs: scenarioDuration(
      args['seed-timeout-seconds'],
      'seed-timeout-seconds',
    ),
    root: args.root,
    out: args.out,
    busy:
      args.busy === true
        ? { histories: 120, turns: 500, rounds: 120 }
        : undefined,
    allowDirty: args['allow-dirty'] === true,
  });
}
