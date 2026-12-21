import assert from 'node:assert/strict';

const HOUR_MS = 3_600_000;

export function scenarioDuration(value, flag) {
  if (value === undefined) return undefined;
  assert(
    typeof value === 'string' &&
      /^[1-9]\d*$/.test(value) &&
      Number(value) <= 3600,
    `--${flag} requires 1 to 3600 whole seconds`,
  );
  return Number(value) * 1000;
}

export function hourlyStalls({ elapsedMs, eventLoopDelayMs }) {
  const { samples, stallsOverOneSecond } = eventLoopDelayMs;
  assert(
    Number.isFinite(elapsedMs) && elapsedMs > 0,
    'missing observation time',
  );
  assert(Number.isSafeInteger(samples) && samples > 0, 'missing delay samples');
  assert(
    Number.isSafeInteger(stallsOverOneSecond) && stallsOverOneSecond >= 0,
    'missing stall count',
  );
  return elapsedMs < HOUR_MS
    ? null
    : (stallsOverOneSecond * HOUR_MS) / elapsedMs;
}

export function handshakeSummary(samples) {
  assert(samples.length, 'missing handshake samples');
  samples.sort((a, b) => a - b);
  const percentile = (fraction) =>
    samples[Math.ceil(fraction * samples.length) - 1];
  return {
    samples: samples.length,
    p50: percentile(0.5),
    p99: percentile(0.99),
    max: samples.at(-1),
  };
}

// One probe reset spans all batches. Its checkpoints are cumulative, never
// summed. The receipt retains the last verified boundary on an interrupted run.
export async function sustainedReads(
  progress,
  rounds,
  batch,
  sample,
  { identity = false } = {},
) {
  const observed = {
    samples: [],
    identity: undefined,
    ...(identity ? { identitySamples: [] } : {}),
  };
  let listReads = 0;
  while (progress.observedMs < progress.requestedMs) {
    const index = progress.completedBatches + 1;
    progress.pendingBatch = index;
    await batch(`perf-sustained-${index}`, observed);
    assert.equal(
      observed.samples.length,
      index * rounds,
      'missing batch handshakes',
    );
    if (identity)
      assert.equal(
        observed.identitySamples.length,
        index * rounds,
        'missing batch identity reads',
      );
    const checkpoint = await sample();
    assert(
      Number.isFinite(checkpoint.elapsedMs) &&
        checkpoint.elapsedMs > progress.observedMs,
      'missing probe interval',
    );
    progress.observedMs = checkpoint.elapsedMs;
    progress.completedBatches = index;
    progress.pendingBatch = null;
    listReads += Math.ceil(rounds / 10);
  }
  return {
    windowReads: observed.samples.length,
    listReads,
    handshakeMs: handshakeSummary(observed.samples),
    ...(identity
      ? { identityMs: handshakeSummary(observed.identitySamples) }
      : {}),
  };
}
