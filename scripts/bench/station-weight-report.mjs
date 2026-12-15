import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { invokedDirectly } from '../lib/module-entry.mjs';
import {
  evaluateBudgets,
  gateOutcome,
  STATION_WEIGHT_BUDGETS,
} from './station-weight-budgets.mjs';

const requestIds = new Set(
  STATION_WEIGHT_BUDGETS.filter((budget) => budget.scope === 'request').map(
    (budget) => budget.id,
  ),
);

function amount(value, label) {
  assert(Number.isFinite(value) && value >= 0, `Missing or invalid ${label}`);
  return value;
}

// Raw results contain request excerpts, local paths and process arguments.
// Build both public outputs from a numeric allowlist, never from the raw tree.
export function weightReport(result, baseline, revision) {
  assert(
    result.kind === 'station-weight' && result.schemaVersion === 2,
    'Unknown weight result',
  );
  assert(
    typeof revision === 'string' &&
      /^[a-f0-9]{40}$/.test(revision) &&
      result.sourceRevision === revision &&
      result.dirty === false,
    'Expected a clean measurement of this revision',
  );
  assert(
    result.outcome === 'completed' &&
      result.gate?.passed === true &&
      result.reportOnly === true,
    'Incomplete diagnostic run',
  );
  const { metrics, requestConversation } = result;
  const fingerprint = result.host?.fingerprint;
  assert(
    typeof fingerprint === 'string' && /^[a-f0-9]{16}$/.test(fingerprint),
    'Invalid host fingerprint',
  );
  const idle = metrics.idleSessionsMemoryBytes;
  assert(
    result.settings.idleSessions === 5 && idle.sessions === 5,
    'Expected five idle sessions',
  );
  assert(
    ['rss', 'phys_footprint'].includes(idle.basis) &&
      metrics.restMemoryBytes.basis === idle.basis,
    'Inconsistent memory basis',
  );
  assert(
    Array.isArray(idle.byRole) && idle.byRole.length > 0,
    'Missing process attribution',
  );
  const engine = idle.byRole.find((row) => row.role === 'claude');
  const claude = engine
    ? {
        memoryBytes: amount(engine.memoryBytes, 'Claude bytes'),
        processCount: amount(engine.processCount, 'Claude count'),
      }
    : null;
  const measurements = {};
  for (const id of [
    'serverReadyMs',
    'restMemoryBytes',
    'idleSessionsMemoryBytes',
    'idleCpuPercent',
    'leftoverAfterStopMemoryBytes',
    ...requestIds,
  ]) {
    assert(metrics[id]?.status === 'measured', `Missing measurement for ${id}`);
    measurements[id] = amount(metrics[id].value, id);
  }
  assert(
    requestConversation?.status === 'measured' &&
      requestConversation.turns.length === 3,
    'Expected three paired turns',
  );
  const addedTextBytesByTurn = requestConversation.turns.map((turn, i) => {
    assert(
      turn.status === 'measured' && turn.ordinal === i + 1,
      'Incomplete paired turn',
    );
    return amount(turn.stationAdded.addedText.bytes, 'paired text bytes');
  });
  // The recorded host baseline uses three sessions and a particular machine.
  const requests = evaluateBudgets(result, baseline).filter((row) =>
    requestIds.has(row.id),
  );
  const gate = gateOutcome(result, requests);
  assert.equal(gate.comparedCount, requestIds.size, 'Missing request baseline');
  assert(
    result.repoRules?.status !== 'not_measured' &&
      result.repoRules?.claudeMd === true &&
      result.repoRules.agentsMd === true,
    'Missing repository instructions',
  );
  return {
    schemaVersion: 1,
    revision,
    claude,
    fingerprint,
    memoryBasis: idle.basis,
    measurements,
    addedTextBytesByTurn,
    requests,
    passed: gate.passed && measurements.leftoverAfterStopMemoryBytes === 0,
  };
}

function summary(report) {
  const m = report.measurements;
  const mib = (bytes) => (bytes / 2 ** 20).toFixed(1);
  return [
    `## Station weight · ${report.passed ? 'Passed' : 'Review required'}`,
    `${report.revision} · local Claude stub · ${report.memoryBasis} · host ${report.fingerprint}`,
    '',
    '| Ready (ms) | Rest (MiB) | 5 idle (MiB) | Claude (MiB / processes) | Idle CPU (%) | After stop (bytes) |',
    '| ---: | ---: | ---: | ---: | ---: | ---: |',
    '| ' +
      [
        Math.round(m.serverReadyMs),
        mib(m.restMemoryBytes),
        mib(m.idleSessionsMemoryBytes),
        report.claude
          ? `${mib(report.claude.memoryBytes)} / ${report.claude.processCount}`
          : 'Unobserved',
        m.idleCpuPercent.toFixed(2),
        m.leftoverAfterStopMemoryBytes,
      ].join(' | ') +
      ' |',
    '',
    '| First request | Baseline | Measured | Limit | Result |',
    '| --- | ---: | ---: | ---: | --- |',
    ...report.requests.map(
      (row) =>
        '| ' +
        [
          row.id.slice('request.'.length),
          row.baseline,
          row.value,
          Math.floor(row.limit),
          row.verdict,
        ].join(' | ') +
        ' |',
    ),
    '',
    'Extra UTF-8 text bytes in each paired request (includes history) · ' +
      report.addedTextBytesByTurn.join(' → '),
    '',
    'Both repository instructions reached the model stub. Host timings and memory are diagnostic. After stop must be zero.',
    '',
  ].join('\n');
}

if (invokedDirectly(import.meta.url)) {
  const [input, output, revision] = process.argv.slice(2);
  const baseline = JSON.parse(
    readFileSync(
      new URL('./station-weight-baseline.json', import.meta.url),
      'utf8',
    ),
  );
  const report = weightReport(
    JSON.parse(readFileSync(input, 'utf8')),
    baseline,
    revision,
  );
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(report));
  else process.stdout.write(summary(report));
  if (!report.passed) process.exitCode = 1;
}
