import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { runServerScenario } from '../bench/server-scenario.mjs';
import {
  hourlyStalls,
  scenarioDuration,
  sustainedReads,
} from '../bench/server-scenario-sustained.mjs';

const makeTempDir = trackTempDirs();

// Owns the real build, EventStore writer, authenticated HTTP reads, probe IPC,
// and process cleanup. Tiny corpus; the manual benchmark owns the 10k run.
test('real-server scenario records observed phases and reads seeded images and sessions', async () => {
  const out = makeTempDir('server-scenario-test-');
  const receipt = await runServerScenario({
    out,
    sessions: 5,
    turns: 30,
    images: 20,
    idleMs: 100,
    allowDirty: true,
  });
  expect(receipt.outcome).toBe('completed');
  // Without the option, the seed keeps the build's default deadline.
  expect(receipt.setup).toEqual({
    buildTimeoutMs: 180_000,
    seedTimeoutMs: 180_000,
    seedTimeoutOverridden: false,
  });
  expect(receipt.spawnToBootMs).toBeGreaterThan(receipt.spawnToReadyMs);
  expect(receipt.fixture).toMatchObject({
    sessions: 5,
    events: 121,
    totalEvents: 125,
    images: 20,
  });
  expect(receipt.phases.concurrentReads).toBeUndefined();
  expect(receipt.phases.streaming).toBeUndefined();
  expect(receipt.sustained).toBeUndefined();
  expect(receipt.phases.idle.eventLoopDelayMs.stallsPerHour).toBeNull();
  expect(receipt.phases.sessionDetail.eventCount).toBe(121);
  expect(receipt.phases.eventWindow).toMatchObject({
    imageCount: 20,
    hasMore: true,
  });
  expect(receipt.phases.sessionList.sessionCount).toBe(5);
  expect(receipt.phases.idle.requests).toBe(0);
  expect(receipt.phases.sessionList.requests).toBe(1);
  for (const [name, phase] of Object.entries(receipt.phases)) {
    const context = `${name}: ${JSON.stringify(phase)}`;
    expect(phase.elapsedMs, context).toBeGreaterThan(0);
    expect(phase.rssBytes, context).toBeGreaterThan(0);
    expect(phase.eventLoopDelayMs.samples, context).toBeGreaterThan(0);
    if (phase.eventLoopDelayMs.p99 === null)
      throw Error(`missing delay samples: ${context}`);
    expect(phase.eventLoopDelayMs.max, context).toBeGreaterThanOrEqual(
      phase.eventLoopDelayMs.p99,
    );
  }
  expect(receipt.cleanup.settled).toBe(true);
  expect(
    JSON.parse(readFileSync(join(out, 'receipt.json'), 'utf8')).outcome,
  ).toBe('completed');
}, 180_000);

test('busy scenario serves populated histories and concurrent public handshakes', async () => {
  const receipt = await runServerScenario({
    out: makeTempDir('busy-server-scenario-'),
    sessions: 5,
    turns: 2,
    images: 1,
    busy: { histories: 3, turns: 53, rounds: 11 },
    streamMs: 1000,
    idleMs: 100,
    allowDirty: true,
  });
  expect(receipt.fixture.totalEvents).toBe(5 + 4 * (2 + 3 * 53));
  expect(receipt.seedMs).toBeGreaterThan(0);
  expect(receipt.phases.idle.requests).toBe(0);
  const counters = receipt.readCounters!;
  const before = counters.beforeConcurrent['session-list'];
  const after = counters.afterConcurrent['session-list'];
  expect(after.reads - before.reads).toBeGreaterThanOrEqual(2);
  expect(after.projectionReused).toBeGreaterThan(before.projectionReused);
  expect(after.countReused).toBeGreaterThan(before.countReused);
  const phase = receipt.phases.concurrentReads;
  expect(phase).toMatchObject({
    requests: 24,
    windowReads: 11,
    listReads: 2,
    handshakeMs: { samples: 11 },
  });
  expect(receipt.phases.streaming).toMatchObject({
    requests: 24,
    windowReads: 11,
    listReads: 2,
    handshakeMs: { samples: 11 },
    eventLoopDelayMs: { stallsOverOneSecond: expect.any(Number) },
  });
  const streaming = counters.afterStreaming['session-list'];
  expect(streaming.reads - after.reads).toBe(2);
  expect(streaming.projectionRefolded - after.projectionRefolded).toBe(2);
  expect(streaming.countRefreshed - after.countRefreshed).toBe(2);
  expect(streaming.projectionReused - after.projectionReused).toBe(8);
  const { completedBatches, observedMs, pendingBatch } = receipt.sustained!;
  expect(observedMs).toBeGreaterThanOrEqual(1000);
  expect(completedBatches).toBeGreaterThan(0);
  expect(pendingBatch).toBeNull();
  const sustained = receipt.phases.sustainedStreaming;
  expect(sustained.elapsedMs).toBeGreaterThanOrEqual(observedMs);
  expect(sustained).toMatchObject({
    requests: completedBatches * 25,
    listReads: completedBatches * 2,
    windowReads: completedBatches * 11,
    handshakeMs: { samples: completedBatches * 11 },
    eventLoopDelayMs: { stallsPerHour: null },
  });
  const latest = counters.afterSustained!['session-list'];
  expect(latest.reads - streaming.reads).toBe(sustained.listReads);
  expect(latest.projectionRefolded - streaming.projectionRefolded).toBe(
    sustained.listReads,
  );
  const latency = phase.handshakeMs!;
  expect(latency.p50).toBeGreaterThan(0);
  expect(latency.p99).toBeGreaterThanOrEqual(latency.p50);
  expect(latency.max).toBe(latency.p99);
  // The default workload sends no identity reads and sets no boot id.
  expect(receipt.workload.identityProbe).toBe(false);
  expect(receipt.identity).toBeUndefined();
  expect(phase.identityMs).toBeUndefined();
  expect(receipt.cleanup.settled).toBe(true);
}, 180_000);

// Owns a real build, server, writer and authenticated identity reads.
test('the opt-in identity probe times authenticated identity beside each handshake and checks every answer', async () => {
  const receipt = await runServerScenario({
    out: makeTempDir('identity-server-scenario-'),
    sessions: 5,
    turns: 2,
    images: 1,
    busy: { histories: 3, turns: 53, rounds: 11 },
    streamMs: 1000,
    identity: true,
    idleMs: 100,
    allowDirty: true,
  });
  expect(receipt.outcome).toBe('completed');
  expect(receipt.workload.identityProbe).toBe(true);
  expect(receipt.identity).toEqual({
    instanceId: `perf-${receipt.runId}`,
    bootId: `perf-boot-${receipt.runId}`,
    sha: receipt.sourceRevision,
  });
  // One more request per round than the default workload's 24.
  for (const name of ['concurrentReads', 'streaming'] as const) {
    const phase = receipt.phases[name];
    expect(phase).toMatchObject({
      requests: 35,
      handshakeMs: { samples: 11 },
      identityMs: { samples: 11 },
    });
    const identity = phase.identityMs!;
    expect(identity.p50).toBeGreaterThan(0);
    expect(identity.p99).toBeGreaterThanOrEqual(identity.p50);
  }
  const { completedBatches } = receipt.sustained!;
  expect(receipt.phases.sustainedStreaming).toMatchObject({
    requests: completedBatches * 36,
    handshakeMs: { samples: completedBatches * 11 },
    identityMs: { samples: completedBatches * 11 },
  });
  expect(receipt.cleanup.settled).toBe(true);
}, 180_000);

test('only a full observed hour earns a stall rate, normalized by actual elapsed time', () => {
  const eventLoopDelayMs = { samples: 8, stallsOverOneSecond: 3 };
  expect(hourlyStalls({ elapsedMs: 3_599_999, eventLoopDelayMs })).toBeNull();
  expect(hourlyStalls({ elapsedMs: 3_600_000, eventLoopDelayMs })).toBe(3);
  expect(hourlyStalls({ elapsedMs: 5_400_000, eventLoopDelayMs })).toBe(2);
  expect(() =>
    hourlyStalls({
      elapsedMs: 3_600_000,
      eventLoopDelayMs: { ...eventLoopDelayMs, samples: 0 },
    }),
  ).toThrow('missing delay samples');
});

test('sustained sampling pools handshakes across distinct turns without summing cumulative time', async () => {
  const progress = {
    requestedMs: 3000,
    observedMs: 0,
    completedBatches: 0,
    pendingBatch: null,
  };
  const turns: string[] = [];
  const result = await sustainedReads(
    progress,
    50,
    async (id: string, observed: { samples: number[] }) => {
      turns.push(id);
      observed.samples.push(...Array(49).fill(10), turns.length * 100);
    },
    async () => ({ elapsedMs: turns.length * 1000 }),
  );
  expect(turns).toEqual([
    'perf-sustained-1',
    'perf-sustained-2',
    'perf-sustained-3',
  ]);
  expect(result.handshakeMs).toEqual({
    samples: 150,
    p50: 10,
    p99: 200,
    max: 300,
  });
});

test('sustained sampling pools identity reads separately and refuses a batch missing them', async () => {
  const progress = {
    requestedMs: 2000,
    observedMs: 0,
    completedBatches: 0,
    pendingBatch: null,
  };
  const result = await sustainedReads(
    progress,
    2,
    async (
      _id: string,
      observed: { samples: number[]; identitySamples: number[] },
    ) => {
      observed.samples.push(10, 10);
      observed.identitySamples.push(20, 40 * (progress.completedBatches + 1));
    },
    async () => ({ elapsedMs: (progress.completedBatches + 1) * 1000 }),
    { identity: true },
  );
  expect(result.handshakeMs).toMatchObject({ samples: 4, p99: 10 });
  expect(result.identityMs).toEqual({ samples: 4, p50: 20, p99: 80, max: 80 });
  await expect(
    sustainedReads(
      { ...progress, observedMs: 0, completedBatches: 0 },
      1,
      async (_id: string, observed: { samples: number[] }) => {
        observed.samples.push(10);
      },
      async () => ({ elapsedMs: 1000 }),
      { identity: true },
    ),
  ).rejects.toThrow('missing batch identity reads');
});

test('an incomplete batch preserves the last successful interval and cannot supply a rate', async () => {
  const progress = {
    requestedMs: 2000,
    observedMs: 0,
    completedBatches: 0,
    pendingBatch: null,
  };
  await expect(
    sustainedReads(
      progress,
      1,
      async (_id: string, observed: { samples: number[] }) => {
        if (!progress.completedBatches) observed.samples.push(8);
      },
      async () => ({ elapsedMs: 1000 }),
    ),
  ).rejects.toThrow('missing batch handshakes');
  expect(progress).toMatchObject({
    completedBatches: 1,
    observedMs: 1000,
    pendingBatch: 2,
  });
});

// Owns a real build and server start; the seed child is stopped at the
// configured deadline and the failed receipt names that deadline.
test('an explicit seed timeout bounds only the seed command and is recorded in the failed receipt', async () => {
  const out = makeTempDir('server-scenario-seed-timeout-');
  await expect(
    runServerScenario({
      out,
      sessions: 5,
      turns: 30,
      images: 20,
      idleMs: 100,
      seedTimeoutMs: 1,
      allowDirty: true,
    }),
  ).rejects.toThrow('scenario setup exceeded 1ms during seed');
  const receipt = JSON.parse(readFileSync(join(out, 'receipt.json'), 'utf8'));
  expect(receipt.outcome).toBe('failed');
  expect(receipt.setup).toEqual({
    buildTimeoutMs: 180_000,
    seedTimeoutMs: 1,
    seedTimeoutOverridden: true,
  });
  // The build ran under its own deadline and the server was cleaned up.
  expect(receipt.serverBundleSha256).toMatch(/^[0-9a-f]{64}$/);
  expect(receipt.seedMs).toBeUndefined();
  expect(receipt.cleanup.settled).toBe(true);
}, 180_000);

test('observation flags require an explicit bounded duration and streaming requires a busy home', async () => {
  expect(scenarioDuration(undefined, 'idle-seconds')).toBeUndefined();
  expect(scenarioDuration('3600', 'stream-seconds')).toBe(3_600_000);
  for (const value of [true, '', '0', '1.5', '3601'])
    expect(() => scenarioDuration(value, 'stream-seconds')).toThrow(
      'whole seconds',
    );
  await expect(runServerScenario({ streamMs: 1000 })).rejects.toThrow(
    'requires --busy',
  );
  expect(scenarioDuration('900', 'seed-timeout-seconds')).toBe(900_000);
  await expect(runServerScenario({ identity: true })).rejects.toThrow(
    '--identity requires --busy',
  );
  await expect(
    runServerScenario({ identity: 'yes' as unknown as boolean }),
  ).rejects.toThrow('invalid identity option');
  for (const seedTimeoutMs of [0, -1, 1.5, Number.NaN, 3_600_001])
    await expect(runServerScenario({ seedTimeoutMs })).rejects.toThrow(
      'invalid seed timeout',
    );
});
