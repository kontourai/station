import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { runServerScenario } from '../bench/server-scenario.mjs';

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
  expect(receipt.spawnToBootMs).toBeGreaterThan(receipt.spawnToReadyMs);
  expect(receipt.fixture).toMatchObject({
    sessions: 5,
    events: 121,
    totalEvents: 125,
    images: 20,
  });
  expect(receipt.phases.concurrentReads).toBeUndefined();
  expect(receipt.phases.streaming).toBeUndefined();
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
  const latency = phase.handshakeMs!;
  expect(latency.p50).toBeGreaterThan(0);
  expect(latency.p99).toBeGreaterThanOrEqual(latency.p50);
  expect(latency.max).toBe(latency.p99);
  expect(receipt.cleanup.settled).toBe(true);
}, 180_000);
